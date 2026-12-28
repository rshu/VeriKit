// Offline end-to-end regression probes. Writes the complete result to stdout.
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual as same, parseArgs, promisify } from "node:util"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const cases = JSON.parse(await readFile(new URL("../test/fixtures/feedback-cases.json", import.meta.url), "utf8"))
const execute = promisify(execFile)
const { values } = parseArgs({ options: { workspace: { type: "string" }, help: { type: "boolean" } } })
if (values.help || !values.workspace) {
  console.error("Usage: node scripts/evaluate-feedback.mjs --workspace <HarmonyOS project>")
  process.exit(values.help ? 0 : 1)
}
const workspace = resolve(values.workspace)

async function check({ name, language, request, variant, changed, unrelated, kits }) {
  const scratch = await mkdtemp(join(tmpdir(), "verikit-choice-"))
  const env = { VERIKIT_FEEDBACK: "workspace", VERIKIT_FEEDBACK_DIR: join(scratch, "feedback"),
    VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(scratch, "docs") }
  const invoke = async (action, task, ...args) => {
    const { stdout } = await execute(process.execPath, [cli, action, "--workspace", workspace, "--task", task, ...args],
      { env, timeout: 30_000 })
    return JSON.parse(stdout)
  }
  const route = async task => {
    const data = await invoke("route", task, "--deep", "--compose")
    const sdk = data.workspace_sdk
    if (sdk?.status !== "resolved" || !sdk.api_version) throw Error("Requires a resolved HarmonyOS SDK")
    return { task, sdk: sdk.api_version, status: data.routing.status, source: data.bundle_source,
      bundle: data.bundle, feedback: data.feedback ?? null,
      deepReferences: data.bundle.filter(kit => data.deep_references?.[kit]?.length) }
  }
  try {
    const initial = await route(request)
    const saved = (await invoke("route", request, "--deep", "--kit", kits.join(","), "--remember")).feedback?.status
    const exact = await route(request)
    const polite = await route((language === "en" ? "Please " : "请") + request)
    const paraphrase = await route(variant)
    const nearby = await route(changed)
    const other = await route(unrelated)
    const forgotten = (await invoke("forget-feedback", request)).status
    const restored = await route(request)
    const cleared = await route(variant)
    const reused = (r, match) => r.feedback?.status === "reused" && r.feedback.match === match &&
      r.source === "feedback" && r.status === "remembered" && same(r.bundle, kits)
    const leaked = r => r.status === "remembered" || r.source === "feedback" || !!r.feedback
    return { name, language, kits,
      results: { recorded: saved === "recorded", exact: reused(exact, "exact"),
        changed: reused(exact, "exact") && !same(initial.bundle, exact.bundle),
        completeReferences: reused(exact, "exact") && same(exact.deepReferences, kits),
        polite: reused(polite, "similar"), paraphrase: reused(paraphrase, "similar"),
        changedIntentLeaks: leaked(nearby), unrelatedLeaks: leaked(other),
        restored: forgotten === "forgotten" && same(initial, restored) && !leaked(initial) && !leaked(cleared) },
      initial, saved, exact, polite, paraphrase, nearby, other, forgotten, restored, cleared }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

// Rotate prewritten requests for the unrelated controls. Each choice gets
// a separate feedback store, even when two requests use the same Kits.
const tasks = ["en", "zh"].flatMap(language => cases.map(({ id, kits, ...tasks }, i) =>
  ({ name: id, language, kits, ...tasks[language], unrelated: cases[(i + 3) % cases.length][language].request })))
const records = []
for (let i = 0; i < tasks.length; i += 4) records.push(...await Promise.all(tasks.slice(i, i + 4).map(check)))
const totals = items => Object.fromEntries(Object.keys(items[0].results).map(key =>
  [key, items.filter(row => row.results[key]).length]))
const summary = { samples: records.length, total: totals(records),
  en: totals(records.filter(row => row.language === "en")), zh: totals(records.filter(row => row.language === "zh")) }
console.log(JSON.stringify({ summary, records }, null, 2))
const { recorded, exact, polite, restored, changedIntentLeaks, unrelatedLeaks } = summary.total
if (changedIntentLeaks || unrelatedLeaks || [recorded, exact, polite, restored].some(n => n !== records.length)) {
  process.exitCode = 1
}
