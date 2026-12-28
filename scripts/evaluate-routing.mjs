// Replay independent labels through the installed-format Claude hook. Do not
// send prompts to a model or let cached documentation and choices affect scores.
import { replayWorkspace, score, validChoices } from "./evaluate-transfer.mjs"
import { parseArgs } from "node:util"
import { spawnSync } from "node:child_process"
import { accessSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const { positionals: [input, project, build], values } = parseArgs({
  allowPositionals: true, options: { "all-agents": { type: "boolean" }, api: { type: "string" } },
})
if (!input || !project || !!values["all-agents"] !== (values.api !== undefined)) {
  throw Error("Usage: node scripts/evaluate-routing.mjs cases.json <workspace> [plugin-directory] [--all-agents --api 22]")
}
const root = build ? resolve(build) : fileURLToPath(new URL("../", import.meta.url))
accessSync(join(root, "dist/verikit-cli.js"))
const source = JSON.parse(readFileSync(input, "utf8"))
const workspace = resolve(project)
const groups = source.truth ? {
  replay: source.rows.map(row => {
    const truth = source.truth.rows.find(item => item.number === row.number)
    if (!truth) throw Error("Missing reviewed labels")
    return { ...truth, prompt: row.prompt }
  }),
  challenge: source.challenge.cases,
} : { evaluation: source.cases }
const data = mkdtempSync(join(tmpdir(), "verikit-evaluation-"))
function replay({ prompt, required, optional = [], choices = [], blocked = [], kind }, index) {
  if (!prompt?.trim() || !Array.isArray(required) || !Array.isArray(optional) ||
      !Array.isArray(choices) || !Array.isArray(blocked) ||
      [...required, ...optional, ...blocked].some(kit => typeof kit !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(kit)) ||
      new Set([...required, ...optional, ...blocked]).size !== required.length + optional.length + blocked.length) {
    throw Error("Invalid case " + (index + 1))
  }
  if ((kind === "choice" || choices.length) && !validChoices(required, optional, choices)) throw Error("Invalid choice in case " + (index + 1))
  if (kind === "clarify" ? choices.length || required.length || optional.length : blocked.length) throw Error("Invalid clarification in case " + (index + 1))
  const env = { PATH: process.env.PATH, HOME: data, CLAUDE_PLUGIN_DATA: data,
    VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(data, "docs"), VERIKIT_FEEDBACK: "off" }
  const start = performance.now()
  const result = spawnSync(process.execPath, [join(root, "integrations/claude-code/hooks/run-hook.js")], {
    cwd: workspace, encoding: "utf8", env, timeout: 20_000,
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: workspace, session_id: "eval-" + index, prompt }),
  })
  const ms = +(performance.now() - start).toFixed(1)
  if (result.status !== 0) throw result.error ?? Error(result.stderr)
  const output = JSON.parse(result.stdout)
  const context = output.hookSpecificOutput?.additionalContext ?? ""
  if (!context && output.continue !== true) throw Error("Invalid hook output")
  const route = context ? JSON.parse(context.split("\n")[1]) : undefined
  const status = route?.routing.status ?? "silent"
  const predicted = route?.bundle ?? []
  if (kind === "clarify") {
    const { passed, exact } = score({ kind, required, optional, choices, blocked }, route)
    return { id: index + 1, status, blocked, reported: route?.coverage?.blocked ?? [], passed, exact, chars: context.length, ms }
  }
  if (choices.length) {
    const { passed, exact } = score({ kind: "choice", required, optional, choices }, route)
    return { id: index + 1, status, choices, offered: route?.routing.choices ?? [], passed, exact, chars: context.length, ms }
  }
  const missing = required.filter(kit => !predicted.includes(kit))
  const extra = predicted.filter(kit => !required.includes(kit) && !optional.includes(kit))
  const passed = !missing.length && !extra.length && status !== "conflict" && status !== "clarify" &&
    (!route || required.length + optional.length > 0)
  return { id: index + 1, status, required, optional, predicted, missing, extra, passed,
    exact: passed && predicted.length === required.length, chars: context.length, ms }
}
function evaluate(cases) {
  if (!cases?.length) throw Error("Expected nonempty cases")
  // Hook failures deliberately fail open. Check the CLI for every silent
  // decision before counting an abstention as correct.
  const rows = cases.map(replay)
  for (const row of rows.filter(row => row.status === "silent")) {
    const task = cases[row.id - 1].prompt
    const result = spawnSync(process.execPath, [join(root, "dist/verikit-cli.js"), "route", "--compose", "--deep",
      "--interactive", "--workspace=" + workspace, "--task=" + task], { cwd: workspace, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: data, VERIKIT_DOCS_MODE: "offline", VERIKIT_FEEDBACK: "off" }, timeout: 20_000 })
    if (result.status !== 0) throw result.error ?? Error(result.stderr)
    const { routing } = JSON.parse(result.stdout)
    if (routing.relevant && routing.status !== "uncertain") throw Error("Hook missed an active route in case " + row.id)
  }
  const sum = fn => rows.reduce((n, row) => n + fn(row), 0)
  const times = rows.map(row => row.ms).sort((a, b) => a - b)
  const percentile = p => times[Math.ceil(p * rows.length) - 1]
  const selections = rows.filter(row => !row.choices && !row.blocked)
  const menus = rows.filter(row => row.choices)
  const clarifications = rows.filter(row => row.blocked)
  const summary = { count: rows.length, triggered: sum(row => row.chars > 0), passed: sum(row => row.passed),
    exact: sum(row => row.exact), conflicts: sum(row => row.status === "conflict"),
    required: sum(row => row.required?.length ?? 0), missing: sum(row => row.missing?.length ?? 0), extra: sum(row => row.extra?.length ?? 0),
    chars: sum(row => row.chars), median_ms: percentile(0.5), p95_ms: percentile(0.95) }
  summary.by_size = {}
  for (const [group, predicate] of [["none", n => n === 0], ["single", n => n === 1], ["multi", n => n > 1]]) {
    const selected = selections.filter(row => predicate(row.required.length))
    summary.by_size[group] = { count: selected.length, passed: selected.filter(row => row.passed).length }
  }
  if (menus.length) summary.by_size.choice = { count: menus.length, passed: menus.filter(row => row.passed).length }
  if (clarifications.length) summary.by_size.clarify = { count: clarifications.length, passed: clarifications.filter(row => row.passed).length }
  console.error(summary)
  return { summary, rows }
}
try {
  const results = {}
  for (const [key, cases] of Object.entries(groups)) {
    results[key] = values["all-agents"] ? await replayWorkspace(cases, workspace, root, Number(values.api)) : evaluate(cases)
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  rmSync(data, { recursive: true, force: true })
}
