// Independent project transfer evaluation. Run with --help for the protocol.
// Score the context delivered by each adapter, never the CLI's ranked list.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

const root = fileURLToPath(new URL("../", import.meta.url))
const adapters = ["claude", "codex", "opencode"]
const load = path => JSON.parse(readFileSync(path, "utf8"))
const kitList = kits => Array.isArray(kits) && new Set(kits).size === kits.length &&
  kits.every(kit => typeof kit === "string" && /^[a-z0-9][a-z0-9-]*$/.test(kit))
const alternatives = choices => choices.map(kits => kits.toSorted().join("+")).sort().join("|")
const sum = (rows, fn) => rows.reduce((total, row, index) => total + Number(fn(row, index)), 0)
const ratio = (a, b) => b ? +(a / b).toFixed(4) : null
const groups = (rows, key, fn) => Object.fromEntries(
  Object.entries(Object.groupBy(rows, key)).map(([name, members]) => [name, fn(members)]))
const check = (ok, why) => { if (!ok) throw Error(why) }

export function validChoices(required, optional, choices) {
  if (!kitList(required) || !kitList(optional) || optional.length || !Array.isArray(choices) ||
      choices.length < 2 || !choices.every(c => kitList(c) && c.length)) return false
  // A simpler implementation can be a strict subset of another. Labels
  // must still describe distinct complete bundles and their exact overlap.
  const distinct = new Set(choices.map(c => alternatives([c])))
  const common = choices[0].filter(kit => choices.every(c => c.includes(kit)))
  return distinct.size === choices.length && alternatives([common]) === alternatives([required])
}

// Never send IDs, labels, rationales, or project-specific prompts to the report.
export function validate(dataset, development) {
  const ids = new Set()
  const prompts = new Set()
  const projects = new Set()
  const normalize = text => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
  check(dataset.schema === 1 && dataset.split === (development ? "holdout" : "development"), "Unexpected dataset")
  check(dataset.cases?.length >= (development ? 300 : 60), "Incomplete dataset")
  if (development) {
    for (const item of development.cases) {
      prompts.add(normalize(item.prompt))
      projects.add(item.project)
    }
  }
  for (const { id, project, language, api, prompt, kind, required, optional, choices, blocked = [], rationale } of dataset.cases) {
    check(id && !ids.has(id) && /^[A-Za-z0-9_-]+$/.test(project) && !projects.has(project) &&
      Object.hasOwn(dataset.sources, project), "Duplicate ID, invalid project or overlapping splits")
    check([12, 18, 22].includes(api) && ["en", "zh-CN"].includes(language) &&
      /\p{Script=Han}/u.test(prompt) === (language === "zh-CN"), "Invalid locale or SDK")
    check(typeof prompt === "string" && normalize(prompt) && prompt.length <= 4000 &&
      !prompts.has(normalize(prompt)) && rationale?.trim(), "Missing rationale or invalid or repeated prompt")
    ids.add(id)
    prompts.add(normalize(prompt))
    check(kitList(required) && kitList(optional) && kitList([...required, ...optional]) && kitList(blocked) &&
      (kind === "clarify" || !blocked.length) &&
      Array.isArray(choices) && choices.every(c => kitList(c) && c.length), "Invalid Kit labels")
    for (const kit of [...required, ...optional, ...choices.flat(), ...blocked]) {
      check(dataset.evidence[kit] === "skills/" + kit + "/SKILL.md" &&
        existsSync(join(root, dataset.evidence[kit])), "Missing Kit evidence")
    }
    const cardinality = !required.length ? "none" : required.length === 1 ? "single" : "multi"
    if (kind === "clarify") {
      check(!choices.length && !optional.length && !required.length, "A clarification has no final Kit list")
    } else if (kind !== "choice") {
      check(kind === cardinality && !choices.length && (kind !== "none" || !optional.length), "Invalid cardinality")
    } else {
      check(validChoices(required, optional, choices), "Choice must specify distinct alternatives and their intersection")
    }
  }
  const byProject = Object.groupBy(dataset.cases, item => item.project)
  check(Object.keys(byProject).length >= (development ? 10 : 2), "Too few distinct projects")
  for (const rows of Object.values(byProject)) {
    for (const api of [12, 18, 22]) {
      const en = rows.filter(r => r.api === api && r.language === "en").length
      check(en > 0 && en === rows.filter(r => r.api === api && r.language === "zh-CN").length, "Unbalanced SDK and language")
    }
    const kinds = new Set(rows.map(r => r.kind))
    check(["none", "single", "multi", "choice"].every(kind => kinds.has(kind)), "Missing task kind")
  }
  if (development) validateAllocation(dataset.cases)
}

export function validateAllocation(rows) {
  check(rows.every(r => adapters.includes(r.agent)), "Missing adapter allocation")
  // Assignment is frozen with the labels. A rerun or a different plugin must
  // use the same projects, languages, SDKs and tasks for each adapter.
  for (const property of ["project", "language", "api", "kind"]) {
    for (const group of Object.values(Object.groupBy(rows, r => r[property]))) {
      const counts = adapters.map(agent => group.filter(r => r.agent === agent).length)
      check(Math.max(...counts) - Math.min(...counts) <= 1, "Unbalanced adapter allocation")
    }
  }
}

export function score(item, route) {
  const { project, language, api, kind, required, optional = [], choices = [], blocked = [] } = item
  const status = route?.routing.status ?? "silent"
  const automatic = !!route && status !== "conflict" && status !== "clarify"
  const predicted = route?.bundle ?? []
  check(kitList(predicted) && (!automatic || predicted.length), "Invalid recommendation")
  const offered = route?.routing.choices ?? []
  check(Array.isArray(offered) && offered.every(kitList), "Malformed choice")
  const reported = status === "clarify" ? route.coverage?.blocked ?? [] : []
  check(kitList(reported), "Malformed blocked Kit list")
  const menu = status === "conflict" && !predicted.length && alternatives(offered) === alternatives(choices)
  const clarification = status === "clarify" && route.routing.relevant === true && !!route.routing.directive?.trim() &&
    !predicted.length && !offered.length && !route.selected_kits?.length && !route.feedback &&
    blocked.every(kit => reported.includes(kit))
  const hits = automatic ? required.filter(k => predicted.includes(k)) : []
  const extra = predicted.filter(k => !required.includes(k) && !optional.includes(k)).length
  const passed = kind === "none" ? !route : kind === "choice" ? menu : kind === "clarify" ? clarification :
    automatic && hits.length === required.length && extra === 0
  const confidence = automatic && route.routing.confidence
  if (confidence) check(["low", "medium", "high"].includes(confidence.band) &&
    Number.isFinite(confidence.score) && confidence.score >= 0 && confidence.score <= 1, "Invalid confidence")
  // An unchanged bundled reference may be useful but lacks version evidence.
  const guides = hits.filter(k => route.deep_references?.[k]?.length || route.adaptive_kits?.[k]?.references?.length)
  const scoped = guides.filter(k => {
    const rebuilt = route.adaptive_kits?.[k]
    const verified = Number(rebuilt?.api_version) === api && rebuilt?.references?.some(r => r.local_path && existsSync(r.local_path))
    return verified || route.deep_references?.[k]?.some(r => Number(r.api_version) === api &&
      r.compatibility === "filtered-bundle" && r.local_path && existsSync(r.local_path))
  })
  return { project, language, api, kind, status, automatic, passed,
    exact: passed && (kind === "choice" || predicted.length === required.length),
    // Choices have no final Kit list yet. Report their exact menu accuracy separately.
    required: kind === "choice" ? 0 : required.length, hits: kind === "choice" ? 0 : hits.length,
    extra: kind === "choice" ? 0 : extra, guides: kind === "choice" ? 0 : guides.length,
    scoped: kind === "choice" ? 0 : scoped.length,
    band: confidence?.band, score: confidence?.score,
    decision: [status, predicted.toSorted().join("+"), alternatives(offered), ...reported.toSorted()].join(":") }
}

function accuracy(rows) {
  const passed = sum(rows, r => r.passed)
  const required = sum(rows, r => r.required)
  const hits = sum(rows, r => r.hits)
  const extra = sum(rows, r => r.extra)
  return { count: rows.length, passed, accuracy: ratio(passed, rows.length), required, hits, extra,
    required_recall: ratio(hits, required), precision_excluding_optional: ratio(hits, hits + extra) }
}

// Estimate empirical correctness per ordinal band on separate projects. A raw
// evidence score is not a probability. Never fit a mapping on assessment cases.
export function calibrate(rows, development) {
  const automatic = rows.filter(r => r.automatic)
  const rated = automatic.filter(r => r.band)
  const bands = groups(rated, r => r.band, members => {
    const passed = sum(members, r => r.passed)
    return { count: members.length, passed, accuracy: ratio(passed, members.length),
      min_score: Math.min(...members.map(r => r.score)), max_score: Math.max(...members.map(r => r.score)) }
  })
  const result = { automatic: automatic.length, missing_confidence: automatic.length - rated.length, bands }
  if (!development) return result
  let n = 0, squared = 0, error = 0
  for (const [band, bucket] of Object.entries(bands)) {
    const sample = development.filter(r => r.automatic && r.band === band)
    bucket.calibration_count = sample.length
    if (!sample.length) continue
    // Laplace smoothing within a band. Unsupported bands are excluded and counted.
    const p = (sum(sample, r => r.passed) + 1) / (sample.length + 2)
    bucket.estimated_accuracy = +p.toFixed(4)
    n += bucket.count
    squared += bucket.passed * (1 - p) ** 2 + (bucket.count - bucket.passed) * p ** 2
    error += Math.abs(bucket.passed - bucket.count * p)
  }
  return { ...result, calibrated: n, brier: ratio(squared, n), expected_calibration_error: ratio(error, n) }
}

function summarize(rows, development) {
  const times = rows.map(r => r.ms).sort((a, b) => a - b)
  const percentile = p => +times[Math.ceil(p * rows.length) - 1].toFixed(1)
  return { ...accuracy(rows), exact: sum(rows, r => r.exact), triggered: sum(rows, r => r.status !== "silent"),
    conflicts: sum(rows, r => r.status === "conflict"), context_bytes: sum(rows, r => r.bytes),
    median_ms: percentile(.5), p95_ms: percentile(.95),
    required_with_guides: sum(rows, r => r.guides), required_with_versioned_guides: sum(rows, r => r.scoped),
    by_kind: groups(rows, r => r.kind, accuracy), by_api: groups(rows, r => r.api, accuracy),
    by_project: groups(rows, r => r.project, accuracy), by_language: groups(rows, r => r.language, accuracy),
    by_status: groups(rows, r => r.status, accuracy), confidence: calibrate(rows, development) }
}

export function summarizeAgents(split, results, calibration, assigned = false) {
  const agents = Object.fromEntries(Object.entries(results).map(([agent, rows]) =>
    [agent, summarize(rows, calibration?.[agent])]))
  if (assigned) {
    const unique = Object.values(results).flat()
    // Only pool a single shared calibration sample when the adapters agree.
    // Otherwise report the separately calibrated per-adapter results above.
    const same = calibration?.claude.every((row, i) => adapters.every(agent => {
      const other = calibration[agent][i]
      return other.decision === row.decision && other.band === row.band
    }))
    return { split, cases: unique.length, allocation: "one-adapter-per-case", agents,
      overall: summarize(unique, same ? calibration.claude : undefined) }
  }
  const identical = sum(results.claude, (row, index) => Object.values(results).every(rows => rows[index].decision === row.decision))
  return { split, cases: results.claude.length, identical_decisions: identical, agents }
}

function workspaces(dataset, corpus, data) {
  const paths = new Map()
  const base = realpathSync(corpus)
  for (const { project, api } of dataset.cases) {
    const key = project + "-" + api
    if (paths.has(key)) continue
    const source = join(base, project, "entry/src/main/ets")
    const cwd = join(data, key)
    check(realpathSync(source) === source, "Workspace source must not be a symlink")
    // Copy ArkTS source only. Never open credentials, signing profiles or the build system.
    cpSync(source, join(cwd, "entry/src/main/ets"), { recursive: true, filter(path) {
      const stat = lstatSync(path)
      return stat.isDirectory() || stat.isFile() && /\.(ets|ts)$/.test(path)
    } })
    check(dataset.sources[project].some(file => /^entry\/src\/main\/ets\/(?:[\w-]+\/)*[\w-]+\.ets$/.test(file) &&
      existsSync(join(cwd, file))), "Workspace source differs from the annotated project")
    const product = { name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: api, targetSdkVersion: api, compatibleSdkVersion: 12 }
    writeFileSync(join(cwd, "build-profile.json5"), JSON.stringify({ app: { products: [product] } }))
    writeFileSync(join(cwd, "oh-package.json5"), "{}")
    paths.set(key, cwd)
  }
  return item => paths.get(item.project + "-" + item.api)
}

function run(args, cwd, env, input) {
  const result = spawnSync(process.execPath, args, { cwd, env, input, encoding: "utf8", timeout: 20_000, maxBuffer: 8 * 1024 * 1024 })
  check(result.status === 0, "Adapter or CLI execution failed")
  return JSON.parse(result.stdout)
}

async function adapter(agent, plugin, env) {
  if (agent === "opencode") {
    // Host the real server module's prompt and context handlers with a local
    // session surface. Startup is excluded for this long-lived integration.
    const server = (await import(pathToFileURL(join(plugin, "integrations/opencode/server.js")))).default
    const handlers = {}
    let directory
    const registry = { transform() {} }
    await server.setup({ options: { nodePath: process.execPath }, command: registry, tool: registry,
      session: { hook(name, handler) { handlers[name] = handler }, get() { return { location: { directory } } } } })
    let sequence = 0
    return async (prompt, cwd, sessionID) => {
      directory = cwd
      const event = { sessionID, messageID: "message-" + ++sequence, prompt: { text: prompt }, metadata: {} }
      await handlers.prompt?.(event)
      const turn = { sessionID, system: [], messages: [{ id: event.messageID, role: "user", content: prompt, metadata: event.metadata }] }
      await handlers.context(turn)
      check(turn.system.length <= 1, "Duplicate context")
      return turn.system[0]?.text ?? ""
    }
  }
  const hook = join(plugin, "integrations", agent === "claude" ? "claude-code/hooks" : "codex", "run-hook.js")
  return (prompt, cwd, session_id) => {
    const output = run([hook], cwd, env, JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd, session_id, prompt }))
    const context = output.hookSpecificOutput?.additionalContext
    check(context || output.continue === true, "Malformed hook response")
    return context ?? ""
  }
}

async function replay(cases, settings, agent, getWorkspace, data) {
  const home = join(data, agent)
  mkdirSync(home)
  const env = { HOME: home, PATH: process.env.PATH, VERIKIT_DOCS_CACHE_DIR: join(home, "docs"),
    VERIKIT_FEEDBACK: "off", VERIKIT_DOCS_MODE: "offline" }
  if (agent === "claude") env.CLAUDE_PLUGIN_DATA = home
  // OpenCode's server inherits the host's environment. Use the same clean
  // process environment as the standalone hooks, including an empty cache.
  const previous = process.env
  process.env = env
  try {
    const invoke = await adapter(agent, settings.plugin, env)
    const rows = []
    for (const item of cases) {
      const cwd = getWorkspace(item)
      const start = performance.now()
      const context = await invoke(item.prompt, cwd, settings.session ?? "trial-" + rows.length)
      const ms = performance.now() - start
      let route
      if (context) {
        const block = /^<verikit-routing>\n([^\n]+)\n<\/verikit-routing>/.exec(context)
        check(block, "Malformed routing block")
        route = JSON.parse(block[1])
        check(route.routing?.relevant === true && route.routing.status && route.routing.status !== "uncertain", "Invalid active route")
      }
      // Hooks fail open. Never reward silent errors. Check identical routing
      // flags outside the timed section whenever an adapter has abstained.
      const result = route ?? run([join(settings.plugin, "dist/verikit-cli.js"), "route", "--interactive", "--compose", "--deep",
        "--refs=" + (agent === "codex" ? 3 : 5), ...(agent === "claude" ? ["--project"] : []),
        "--workspace=" + cwd, "--task=" + item.prompt], cwd, env)
      check(result.routing && (route || result.routing.relevant === false || result.routing.status === "uncertain"),
        "Hook failed open on an active route")
      check(result.workspace_sdk?.status === "resolved" && Number(result.workspace_sdk.api_version) === item.api,
        "Incorrect workspace API")
      rows.push({ ...score(item, route), ms, bytes: Buffer.byteLength(context) })
    }
    return rows
  } finally {
    process.env = previous
  }
}

// Keep one session per adapter for an ordered workspace replay. Transfer
// cases use independent sessions so unrelated tasks cannot influence them.
export async function replayWorkspace(cases, workspace, plugin, api) {
  check(Number.isSafeInteger(api) && api > 0, "Supply the target SDK with --api")
  check(cases?.length, "Expected nonempty cases")
  const labeled = cases.map(({ prompt, required, optional = [], choices = [], blocked = [], kind }) => {
    check(typeof prompt === "string" && prompt.trim() && kitList(required) && kitList(optional) &&
      kitList([...required, ...optional]) && kitList(blocked) && Array.isArray(choices), "Invalid replay case")
    const label = choices.length ? "choice" : kind === "clarify" ? "clarify" :
      !required.length ? "none" : required.length > 1 ? "multi" : "single"
    check((!kind || kind === label) && (label !== "choice" || validChoices(required, optional, choices)) &&
      (label === "clarify" ? !required.length && !optional.length : !blocked.length) &&
      (label !== "none" || !optional.length), "Inconsistent replay labels")
    return { prompt, api, required, optional, choices, blocked, kind: label,
      project: "workspace", language: /\p{Script=Han}/u.test(prompt) ? "zh-CN" : "en" }
  })
  const data = mkdtempSync(join(tmpdir(), "verikit-workspace-"))
  try {
    const results = {}
    for (const agent of adapters) {
      results[agent] = await replay(labeled, { plugin, session: "replay" }, agent, () => workspace, data)
    }
    return { summary: summarizeAgents("workspace", results), results }
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
}

async function evaluate(dataset, settings, calibration) {
  const data = mkdtempSync(join(tmpdir(), "verikit-transfer-"))
  try {
    const getWorkspace = workspaces(dataset, settings.corpus, data)
    const results = {}
    const assigned = dataset.split === "holdout" && !settings.all
    for (const agent of adapters) {
      console.error("Replaying", dataset.split, "through", agent)
      const cases = assigned ? dataset.cases.filter(item => item.agent === agent) : dataset.cases
      results[agent] = await replay(cases, settings, agent, getWorkspace, data)
    }
    return { results, summary: summarizeAgents(dataset.split, results, calibration, assigned) }
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
}

const usage = [
  "node scripts/evaluate-transfer.mjs --corpus <codelabs> [--plugin <built-directory>] [--holdout <sealed-file> [--all-agents]]",
  "Default run scores the public development set on three local plugin adapters. Run npm run build first.",
  "Supply --holdout only after freezing a candidate. Projects and prompt texts must be disjoint.",
  "Default holdout runs use one preassigned adapter per case. --all-agents checks parity on every request instead.",
  "Holdout results show aggregate scores only. Never tune on held-out cases or count repeated adapters as independent requests.",
  "The harness copies ArkTS sources into temporary workspaces with API 12, 18 and 22 profiles and minimum API 12.",
  "The run is serial with offline docs, feedback disabled, one fresh session per request and a separate initially empty cache per agent.",
  "Wall time measures prompt delivery through each adapter. OpenCode runs as a resident module. No model or desktop is invoked.",
  "Coverage counts required Kit instances with delivered references. Versioned coverage additionally requires a local SDK-marked guide.",
  "Confidence calibration uses only automatic development decisions and additive smoothing per band. Unsupported bands are excluded.",
].join("\n")

async function main() {
  const { values } = parseArgs({ options: {
    corpus: { type: "string" }, plugin: { type: "string", default: root }, holdout: { type: "string" }, help: { type: "boolean" },
    "all-agents": { type: "boolean" },
  } })
  if (values.help) return console.log(usage)
  check(values.corpus && values.holdout !== "", usage)
  const settings = { plugin: resolve(values.plugin), corpus: resolve(values.corpus), all: values["all-agents"] }
  const development = load(join(root, "test/fixtures/transfer-development.json"))
  validate(development)
  const training = await evaluate(development, settings)
  const report = { development: training.summary }
  if (values.holdout) {
    try {
      const sealed = load(values.holdout)
      validate(sealed, development)
      report.holdout = (await evaluate(sealed, settings, training.results)).summary
    } catch {
      // JSON parse errors and child process diagnostics can include prompt fragments.
      throw Error("Sealed evaluation failed. Check dataset structure, source availability, SDK detection and hook operation.")
    }
  }
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
