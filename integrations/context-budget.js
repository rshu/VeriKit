import { createHash, randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const shortDigest = value => digest(value).slice(0, 16)
const lifetime = 30 * 60 * 1000
const size = data => Buffer.byteLength(JSON.stringify(data).replace(/</g, "\\u003c"))

function referenceDigests(context) {
  const seen = new Set()
  const add = ref => {
    const key = ref?.local_path || ref?.path || ref?.url
    if (typeof key === "string" && key) seen.add(shortDigest(key))
  }
  for (const table of [context.deep_references, context.official_references]) {
    for (const refs of Object.values(table ?? {})) for (const ref of refs ?? []) add(ref)
  }
  for (const item of Object.values(context.adaptive_kits ?? {})) {
    for (const ref of item?.references ?? []) add(ref)
  }
  return [...seen].slice(0, 16)
}

// Persist only fingerprints. A compacted conversation must still have a
// usable pointer to each reference and every applicable runtime guard.
function sessionMemory(context, { session, agent, workspace, message }) {
  const empty = { repeat: false, seenRefs: new Set() }
  if (!session || typeof session !== "string" || !workspace || !agent || process.env.VERIKIT_CONTEXT_REUSE === "off") return empty
  const directory = join(process.env.VERIKIT_CONTEXT_DIR || process.env.CLAUDE_PLUGIN_DATA ||
    process.env.VERIKIT_DOCS_CACHE_DIR || join(homedir(), ".verikit"), "context-v1")
  const path = join(directory, digest([agent, session, resolve(workspace), context.workspace_sdk]) + ".json")
  const staging = path + "." + randomUUID()
  const fingerprint = digest(context)
  const id = message && digest(message)
  const currentRefs = referenceDigests(context)
  let repeat = false
  let seenRefs = new Set()
  let mergedRefs = currentRefs
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (!lstatSync(directory).isDirectory()) return empty
    try {
      const info = lstatSync(path)
      if (info.isFile() && info.size < 1024 && Math.abs(Date.now() - info.mtimeMs) < lifetime) {
        const last = JSON.parse(readFileSync(path, "utf8"))
        const sameMessage = Boolean(id && id === last.id)
        // The same OpenCode message may render again for each tool call.
        repeat = last.fingerprint === fingerprint && (!sameMessage || last.repeat === true)
        const prior = Array.isArray(last.refs) ? last.refs.filter(item => typeof item === "string" && /^[a-f0-9]{16}$/.test(item)) : []
        if (!sameMessage) {
          seenRefs = new Set(prior)
        } else if (Array.isArray(last.priorRefs)) {
          seenRefs = new Set(last.priorRefs.filter(item => typeof item === "string" && /^[a-f0-9]{16}$/.test(item)))
        }
        mergedRefs = [...new Set([...currentRefs, ...prior])].slice(0, 16)
      }
    } catch {
      // Prune only old fingerprints created by this cache.
      for (const name of readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
        const entry = join(directory, name)
        try {
          if (Date.now() - lstatSync(entry).mtimeMs > lifetime) rmSync(entry, { force: true })
        } catch { /* Another session may have finished pruning. */ }
      }
    }
    const priorRefs = [...seenRefs].slice(0, 16)
    writeFileSync(staging, JSON.stringify({ fingerprint, id, repeat, refs: mergedRefs, priorRefs }), { mode: 0o600, flag: "wx" })
    renameSync(staging, path)
    return { repeat, seenRefs }
  } catch {
    return empty
  } finally {
    try { rmSync(staging, { force: true }) } catch { /* Best effort only. */ }
  }
}

export function budgetContext(context, scope = {}) {
  const raw = Number(process.env.VERIKIT_CONTEXT_BYTES)
  const budget = Number.isInteger(raw) && raw >= 512 && raw <= 65536 ? raw : 4096
  const { repeat: reuse, seenRefs } = sessionMemory(context, scope)
  let working = context
  if (working.micro_excerpts && size(working) > budget) {
    const { micro_excerpts, ...withoutExcerpts } = working
    working = withoutExcerpts
  }
  const overBudget = size(working) > budget
  const refSeen = ref => {
    const key = ref?.local_path || ref?.path || ref?.url
    return typeof key === "string" && key.length > 0 && seenRefs.has(shortDigest(key))
  }
  const hasReusedRefs = !reuse && seenRefs.size > 0 && referenceDigests(working).some(d => seenRefs.has(d))
  if (!reuse && !overBudget && !hasReusedRefs) return working
  // Paths are sufficient to reopen unchanged references. Never clip JSON,
  // drop a requested topic or hide safety-critical implementation guidance.
  const compact = (ref, force) => {
    if (!force && !overBudget && !refSeen(ref)) return ref
    if ((reuse || !overBudget) && ref.path && !ref.local_path && !overBudget) return ref
    const { checked_at, title, ...rest } = ref
    if (rest.local_path) { delete rest.path; delete rest.url }
    if (!rest.path && !rest.local_path && !rest.url) return ref
    return rest
  }
  const shrink = (table, force) => table && Object.fromEntries(Object.entries(table).map(([kit, refs]) => [kit, refs.map(ref => compact(ref, force))]))
  const forceCompact = reuse || overBudget
  const output = { ...working, deep_references: shrink(working.deep_references, forceCompact),
    official_references: shrink(working.official_references, forceCompact),
    adaptive_kits: working.adaptive_kits && Object.fromEntries(Object.entries(working.adaptive_kits)
      .map(([kit, item]) => [kit, { ...item, references: item.references.map(ref => compact(ref, forceCompact)) }])) }
  if (reuse) {
    output.reuse = true
    delete output.why
    delete output.micro_excerpts
    if (output.recipe) {
      const { id, lifecycle, evidence_level } = output.recipe
      output.recipe = { id, lifecycle, evidence_level }
    }
  } else if (hasReusedRefs && output.micro_excerpts) {
    const remainingExcerpts = {}
    for (const [kit, text] of Object.entries(output.micro_excerpts)) {
      const topRef = context.adaptive_kits?.[kit]?.references?.[0] ?? context.deep_references?.[kit]?.[0]
      if (!refSeen(topRef)) remainingExcerpts[kit] = text
    }
    if (Object.keys(remainingExcerpts).length) output.micro_excerpts = remainingExcerpts
    else delete output.micro_excerpts
  }
  if (size(output) > budget && output.micro_excerpts) {
    delete output.micro_excerpts
  }
  if (size(output) > budget && output.recipe?.source_example) {
    const { source_example, ...recipe } = output.recipe
    output.recipe = recipe
  }
  if (size(output) > budget) {
    delete output.why
    for (const field of ["official_references", "deep_references", "adaptive_kits", "sdk_symbols"]) {
      if (!Object.keys(output[field] ?? {}).length) delete output[field]
    }
    if (size(output) > budget) output.budget_exceeded = true
  }
  return output
}
