import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { calibrate, score, summarizeAgents, validate, validateAllocation } from "../scripts/evaluate-transfer.mjs"

const data = JSON.parse(readFileSync(new URL("fixtures/transfer-development.json", import.meta.url), "utf8"))
const route = (bundle, status = "single_kit", choices) => ({ bundle, routing: { status, choices } })

test("public transfer cases are unique, balanced and grounded in the bundled catalog", () => {
  validate(data)
  const duplicate = structuredClone(data)
  duplicate.cases[1] = { ...duplicate.cases[0], id: "different", prompt: duplicate.cases[0].prompt + "!" }
  assert.throws(() => validate(duplicate), /repeated prompt/)
  const overlap = { ...data, split: "holdout", cases: Array(5).fill(data.cases).flat() }
  assert.throws(() => validate(overlap, data), /overlapping splits/)
})

test("the transfer scorer distinguishes abstention, incomplete, optional and unsupported capabilities", () => {
  const none = data.cases.find(item => item.kind === "none")
  assert.ok(score(none).passed)
  assert.equal(score(none, route([], "conflict")).passed, false)
  const multiple = { ...data.cases.find(item => item.kind === "multi"), optional: ["optional-kit"] }
  const partial = score(multiple, route(multiple.required.slice(1)))
  assert.equal(partial.hits, multiple.required.length - 1)
  assert.equal(partial.passed, false)
  const allowed = score(multiple, route([...multiple.required, ...multiple.optional], "multi_kit"))
  assert.ok(allowed.passed)
  assert.equal(allowed.exact, false)
  const excess = score(multiple, route([...multiple.required, "unrelated-kit"], "multi_kit"))
  assert.equal(excess.passed, false)
  assert.equal(excess.extra, 1)
})

test("the choice scorer requires an explicit conflict with complete bundles, independent of order", () => {
  const item = data.cases.find(item => item.kind === "choice" && item.required.length)
  const menu = item.choices.toReversed().map(option => option.toReversed())
  assert.ok(score(item, route([], "conflict", menu)).passed)
  assert.equal(score(item, route(menu[0])).passed, false)
  assert.equal(score(item, route([], "conflict", menu.map(option => option.slice(1)))).passed, false)
  assert.equal(score(item, route([], "conflict")).passed, false)
  assert.equal(score(item, route([], "conflict", menu)).required, 0)
})

test("nested and three-way labels keep the exact common Kits and reject duplicate options", () => {
  const changed = structuredClone(data)
  const item = changed.cases.find(row => row.kind === "choice" && row.required.length)
  const [a, b] = item.choices
  item.choices = [a, item.required]
  validate(changed)
  assert.ok(score(item, route([], "conflict", [item.required, a])).passed)
  item.choices.push(b)
  validate(changed)
  assert.ok(score(item, route([], "conflict", [b, a, item.required])).passed)
  assert.equal(score(item, route([], "conflict", [a, b])).passed, false)
  assert.equal(score(item, route([], "conflict", [b, a, a])).passed, false)
  item.choices.push(a.toReversed())
  assert.throws(() => validate(changed), /distinct alternatives/)
  item.choices.pop()
  item.required = []
  assert.throws(() => validate(changed), /intersection/)
})

test("a clarification requires the blocked capability and cannot earn silence, menu or automatic credit", () => {
  const item = { kind: "clarify", required: [], blocked: ["user-authentication-kit"] }
  const request = { routing: { status: "clarify", relevant: true, directive: "Resolve the authentication requirement." },
    coverage: { blocked: item.blocked } }
  const result = score(item, request)
  assert.ok(result.passed)
  assert.equal(result.automatic, false)
  assert.equal(score(item).passed, false)
  assert.equal(score(item, { ...request, coverage: { blocked: [] } }).passed, false)
  assert.equal(score(item, { ...request, bundle: ["arkui"] }).passed, false)
  assert.equal(score(item, { ...request, feedback: { status: "recorded" } }).passed, false)
  for (const kind of ["none", "choice", "single", "multi"]) {
    assert.equal(score(data.cases.find(row => row.kind === kind), request).passed, false)
  }
})

test("the installed-format Claude hook preserves nested and three-way decisions and explains blocked work", t => {
  const workspace = mkdtempSync(join(tmpdir(), "verikit-decisions-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  writeFileSync(join(workspace, "oh-package.json5"), "{}")
  const script = fileURLToPath(new URL("../scripts/evaluate-routing.mjs", import.meta.url))
  const cases = fileURLToPath(new URL("./fixtures/routing-decisions.json", import.meta.url))
  const { evaluation } = JSON.parse(execFileSync(process.execPath, [script, cases, workspace], { stdio: ["ignore", "pipe", "pipe"] }))
  assert.deepEqual(evaluation.rows.filter(row => !row.passed), [])
  assert.deepEqual(evaluation.summary.by_size.choice, { count: 14, passed: 14 })
  assert.deepEqual(evaluation.summary.by_size.clarify, { count: 4, passed: 4 })
  assert.deepEqual(evaluation.summary.by_size.multi, { count: 6, passed: 6 })
  assert.deepEqual(evaluation.summary.by_size.single, { count: 2, passed: 2 })
  assert.equal(evaluation.summary.by_size.none.count, 0)
})

test("ordered replay checks SDK, abstention and per-turn references in all adapters", t => {
  const workspace = mkdtempSync(join(tmpdir(), "verikit-replay-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const product = { name: "default", runtimeOS: "HarmonyOS", targetSdkVersion: 22, compatibleSdkVersion: 12 }
  writeFileSync(join(workspace, "build-profile.json5"), JSON.stringify({ app: { products: [product] } }))
  writeFileSync(join(workspace, "oh-package.json5"), "{}")
  const script = fileURLToPath(new URL("../scripts/evaluate-routing.mjs", import.meta.url))
  const file = join(workspace, "cases.json")
  const cases = [
    { prompt: "Extend the Hypium suite to check that removing an unknown ID is harmless.", required: ["test-kit"] },
    { prompt: "Fix a typo in the repository README.", required: [] },
    { prompt: "Clear the completed_items table in ArkData.", required: ["arkdata"] },
  ]
  writeFileSync(file, JSON.stringify({ cases }))
  const run = api => execFileSync(process.execPath, [script, file, workspace, "--all-agents", "--api", api],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  assert.throws(() => run("12"), /Incorrect workspace API/)
  const output = run("22")
  assert.ok(!output.includes(workspace) && !output.includes(cases[0].prompt))
  const { summary, results } = JSON.parse(output).evaluation
  assert.equal(summary.identical_decisions, 3)
  for (const agent of ["claude", "codex", "opencode"]) {
    assert.equal(summary.agents[agent].passed, 3, agent)
    assert.equal(summary.agents[agent].triggered, 2)
    assert.deepEqual(results[agent].map(row => row.guides), [1, 0, 1])
  }
})

test("confidence estimates use only development outcomes and exclude unsupported bands and menus", () => {
  const rated = { automatic: true, score: .95, band: "high", passed: true }
  const development = [rated, rated, { automatic: false, passed: true, band: "medium" }]
  const heldOut = [rated, { ...rated, passed: false }, { ...rated, band: "medium", score: .65 }, { automatic: true }]
  const result = calibrate(heldOut, development)
  assert.equal(result.bands.high.estimated_accuracy, .75)
  assert.equal(result.bands.high.accuracy, .5)
  assert.equal(result.bands.medium.calibration_count, 0)
  assert.equal(result.calibrated, 2)
  assert.equal(result.missing_confidence, 1)
  assert.equal(result.brier, .3125)
  assert.equal(result.expected_calibration_error, .25)
})

test("a repeated request counts once and a different decision cannot hide behind equal accuracy", () => {
  const item = data.cases.find(item => item.kind === "multi")
  const one = { ...score(item, route(item.required.slice(1))), ms: 1, bytes: 20 }
  const other = { ...score(item, route(item.required.slice(0, 1))), ms: 2, bytes: 25 }
  const result = summarizeAgents("holdout", { claude: [one, one], codex: [one, other], opencode: [one, one] })
  assert.equal(result.cases, 2)
  assert.equal(result.identical_decisions, 1)
  assert.equal(result.agents.codex.passed, result.agents.claude.passed)
  assert.equal(result.agents.codex.p95_ms, 2)
  assert.ok(!JSON.stringify(result).includes(item.prompt))
})

test("disjoint assignments pool once, use one common calibration sample and enforce balance", () => {
  const groups = Object.fromEntries(["claude", "codex", "opencode"].map(agent => [agent, [{
    ...score(data.cases.find(r => r.kind === "none")), ms: 2, bytes: 0, agent,
  }]]))
  validateAllocation(Object.values(groups).flat())
  assert.throws(() => validateAllocation([...groups.claude, ...groups.claude]), /Unbalanced/)
  const result = summarizeAgents("holdout", groups, groups, true)
  assert.equal(result.cases, 3)
  assert.equal(result.overall.passed, 3)
  assert.equal(result.identical_decisions, undefined)
})
