import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { verifySkill } from "@skillcontract/core"
import { modulePermissions, sdkDeclarations, verifyChange } from "../src/implementation-check.ts"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const sdk = { status: "resolved", apiVersion: 22, sdkVersion: "22", compatibleApi: 12 }
const success = "> hvigor BUILD SUCCESSFUL in 2 s"
const failure = "Error Message: Cannot find module '/private/internal/file'\n> hvigor ERROR: BUILD FAILED in 1 s"
const task = "Add two tasks with an ArkUI button"
const ui = { scenario: "add", all: ["private-seed"], added: ["a", "b"],
  observed: { initial: ["private-seed"], afterFirst: ["private-seed", "a"], afterSecond: ["private-seed", "a", "b"] } }
const missed = { ...ui, observed: { ...ui.observed, afterSecond: ui.observed.afterFirst } }
const search = { scenario: "search", all: ["a", "b"], matching: ["a"],
  observed: { initial: ["a", "b"], filtered: ["a"], cleared: ["a", "b"], noMatch: [], restored: ["a", "b"] } }

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), "verikit-verify-"))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function fixture(t) {
  const root = temporary(t)
  const cwd = join(root, "workspace")
  const store = join(root, "store")
  mkdirSync(cwd)
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  const read = file => readFileSync(join(cwd, file), "utf8")
  const exists = file => existsSync(join(cwd, file))
  const script = (name, text) => {
    const path = join(root, name + ".mjs")
    writeFileSync(path, 'import { appendFileSync, readFileSync, writeFileSync } from "node:fs"\n' + text)
    return JSON.stringify([process.execPath, path])
  }
  write("build-profile.json5", "{ app: { products: [{name:'default', targetSdkVersion:22, compatibleSdkVersion:12}] } }")
  write("Page.ets", "ForEach(this.rows, render)")
  write("hvigorfile.ts", "throw Error('untrusted')")
  const build = script("build", 'appendFileSync("calls", "B"); console.log(' + JSON.stringify(success) + ')')
  const behavior = script("behavior", 'appendFileSync("calls", "T"); console.log(' + JSON.stringify(JSON.stringify(ui)) + ')')
  const judge = JSON.parse(script("judge", `
    const { text, prompt } = JSON.parse(readFileSync(0, 'utf8'))
    if (text && prompt && !prompt.includes('private-seed')) console.log(JSON.stringify({ verdict: 'pass' }))
  `))[1]
  const env = { ...process.env, VERIKIT_FEEDBACK: "workspace", VERIKIT_FEEDBACK_DIR: store, VERIKIT_DOCS_MODE: "offline",
    VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "", VERIKIT_FEEDBACK_MAX_AGE_DAYS: "" }
  const run = (args, overrides) => {
    const result = spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...overrides }, cwd, encoding: "utf8", timeout: 12000 })
    assert.ifError(result.error)
    const json = JSON.parse(result.stdout)
    if (args[0].startsWith("verify")) assert.equal(result.status, { pass: 0, fail: 1, inconclusive: 2 }[json.status], result.stderr)
    return json
  }
  const verify = (args = [], overrides) =>
    run(["verify-run", "--output", "@Page.ets", "--build", build, "--trust-commands", ...args], overrides)
  const record = ["--behavior", behavior, "--judge", judge, "--kit", "arkui", "--task", task, "--record-outcome"]
  return { root, store, cwd, write, read, exists, script, build, behavior, judge, run, verify, record }
}

test("verification requires explicit trust, bounded retry settings and workspace-contained files before running any command", t => {
  const f = fixture(t)
  writeFileSync(join(f.root, "Outside.ets"), "const x = 1")
  if (process.platform !== "win32") symlinkSync(join(f.root, "Outside.ets"), join(f.cwd, "Linked.ets"))
  assert.match(f.run(["verify-run", "--build", f.build, "--output", "@Page.ets"]).note, /trust-commands/)
  const positional = spawnSync(process.execPath, [cli, "verify-run", "--build", f.build,
    "--output", "@Page.ets", "--trust-commands", "false"], { cwd: f.cwd, encoding: "utf8", timeout: 12000 })
  assert.equal(positional.status, 2)
  assert.match(positional.stderr, /Unexpected verify-run argument/)
  for (const args of [
    ["--trust-commands=false"], ["--build", "npm run build"], ["--behavior", '["node","test.js"]'],
    ["--build", JSON.stringify([process.execPath, null])], ["--output", "@../Outside.ets"], ["--output", "@Linked.ets"],
    ["--module", "../Outside.ets"], ["--trace", "saved.json"], ["--build-log", "saved.txt"], ["--kit", "unknown-kit"],
    ["--judge", f.judge], ["--kit", "arkui", "--judge", "judge.mjs"], ["--record-outcome"],
    ["--max-repairs", "1"], ["--repair", f.build, "--max-repairs", "3"], ["--repair", f.build, "--max-repairs", "0"],
    ["--sdk-root", "relative"], ["--task", "Search the list and add two tasks"],
  ]) assert.equal(f.verify(args).status, "inconclusive", JSON.stringify(args))
  assert.equal(f.exists("calls"), false)
  assert.equal(existsSync(f.store), false)
})

test("a failing compiler runs only the trusted repair once before rebuilding and testing fresh output", t => {
  const f = fixture(t)
  f.write("Page.ets", "import { bad } from 'missing'")
  const build = f.script("compile", `
    appendFileSync("calls", "B")
    if (readFileSync("Page.ets", "utf8").includes("bad")) {
      console.error(${JSON.stringify(failure)})
      process.exit(1)
    }
    console.log(${JSON.stringify(success)})
  `)
  const repair = f.script("repair", `
    appendFileSync("calls", "R")
    const input = readFileSync(0, "utf8")
    const report = JSON.parse(input)
    if (report.findings[0].code !== "import" || /private|missing/.test(input)) process.exit(2)
    writeFileSync("Page.ets", "ForEach(this.rows, render)")
  `)
  const result = f.verify(["--build", build, "--repair", repair, "--behavior", f.behavior])
  assert.equal(result.status, "pass")
  assert.deepEqual(result.attempts.map(a => a.status), ["fail", "pass"])
  assert.equal(f.read("calls"), "BRBT")
  assert.doesNotMatch(JSON.stringify(result), /private|missing/)
  assert.equal(existsSync(f.store), false)
})

test("a real interaction failure is repairable, while a no-op or exhausted repair budget stops safely", t => {
  const f = fixture(t)
  const behavior = f.script("stale", `
    appendFileSync("calls","T")
    console.log(JSON.stringify(readFileSync("Page.ets","utf8").includes("getTasks") ?
      ${JSON.stringify(ui)} : ${JSON.stringify(missed)}))
  `)
  const apply = f.script("correct", `
    const data = JSON.parse(readFileSync(0, "utf8"))
    if (data.ui.step !== "afterSecond" || data.ui.scenario !== "add") process.exit(1)
    appendFileSync("Page.ets", "; this.rows = DataModel.getTasks().slice()")
  `)
  const ok = f.verify(["--repair", apply, "--behavior", behavior])
  assert.deepEqual(ok.attempts.map(a => a.ui.status), ["fail", "pass"])
  assert.equal(ok.status, "pass")
  f.write("Page.ets", "ForEach(this.rows, render)")
  const noop = f.verify(["--repair", f.script("noop", ""), "--behavior", behavior])
  assert.equal(noop.status, "fail")
  assert.match(noop.note, /did not change/)
  assert.equal(noop.attempts.length, 1)
  const repair = f.script("wrong", 'appendFileSync("Page.ets", ";")')
  const fail = f.verify(["--behavior", behavior, "--repair", repair, "--max-repairs", "2"])
  assert.equal(fail.status, "fail")
  assert.deepEqual(fail.attempts.map(a => a.ui.step), ["afterSecond", "afterSecond", "afterSecond"])
})

test("unavailable, stale, mismatched, malformed or excessive evidence cannot certify a build", t => {
  const f = fixture(t)
  const badBuilds = [
    'console.log(' + JSON.stringify(success) + '); process.exit(1)',
    'console.log(' + JSON.stringify(failure) + ')',
    'console.log(' + JSON.stringify(success + "\n" + failure) + ')',
    'console.log("BUILD SUCCESSFUL")',
    'console.log("x".repeat(2097153))',
  ]
  for (const source of badBuilds) {
    const r = f.verify(["--build", f.script("build-test", source), "--behavior", f.behavior])
    assert.equal(r.status, "inconclusive")
  }
  assert.equal(f.exists("calls"), false)
  assert.equal(f.verify().status, "inconclusive")
  assert.equal(f.verify(["--behavior", f.behavior, "--kit", "arkui"]).status, "inconclusive")
  assert.equal(f.verify(["--behavior", f.behavior, "--kit", "arkui", "--judge", f.judge]).status, "pass")
  for (const adapter of ['console.log("invalid")', 'process.exit(1)', 'console.log(JSON.stringify(' + JSON.stringify(search) + '))']) {
    const r = f.verify([...f.record, "--behavior", f.script("untrusted-evidence", adapter)])
    assert.equal(r.status, "inconclusive")
    assert.notEqual(r.outcome, "recorded")
  }
  const mutate = f.script("mutate", 'appendFileSync("Page.ets",";"); console.log(' + JSON.stringify(success) + ')')
  assert.match(f.verify([...f.record, "--build", mutate]).note, /changed during/)
  const wrong = { ...search, observed: { ...search.observed, cleared: [] } }
  const adapter = f.script("wrong-scenario", 'console.log(JSON.stringify(' + JSON.stringify(wrong) + '))')
  const repair = f.script("unsuitable", 'writeFileSync("repaired", "")')
  const mismatch = f.verify([...f.record, "--behavior", adapter, "--repair", repair])
  assert.equal(mismatch.status, "inconclusive")
  assert.equal(f.exists("repaired"), false)
})

test("an unrelated list trace cannot verify or certify an unsupported task", t => {
  const f = fixture(t)
  for (const flags of [["--behavior", f.behavior], f.record]) {
    const result = f.verify([...flags, "--task", "Download a file over HTTPS."])
    assert.equal(result.status, "inconclusive")
    assert.match(result.note, /search, filter or add/)
    assert.notEqual(result.outcome, "recorded")
  }
  assert.equal(f.exists("calls"), false)
  assert.equal(existsSync(f.store), false)
})

test("recorded evidence stays local, scoped to task, product, API, catalog and exact Kit set, and is never a user preference", t => {
  const f = fixture(t)
  const verify = () => f.verify([...f.record, "--kit", "arkui,arkdata"])
  const evidence = (label = task, kits = "arkdata,arkui", extra = [], env = {}) =>
    f.run(["route", "--deep", "--kit", kits, "--task", label, ...extra], env).verified_outcome
  const result = verify()
  assert.equal(result.status, "pass")
  assert.equal(result.outcome, "recorded")
  assert.equal(result.attempts[0].semantic_checks.length, 2)
  assert.equal(evidence()?.status, "verified")
  assert.equal(evidence().scenario, "add")
  assert.equal(evidence(task, "arkui"), undefined)
  assert.equal(evidence(task + " but keep the old rows"), undefined)
  assert.equal(evidence(task, undefined, ["--api-version", "18"]), undefined)
  assert.equal(evidence(task, undefined, [], { VERIKIT_FEEDBACK: "off" }), undefined)
  assert.equal(evidence(task, undefined, [], { VERIKIT_FEEDBACK: "session", VERIKIT_FEEDBACK_SESSION: "temp" }), undefined)
  assert.equal(evidence(task, undefined, [], { VERIKIT_CONTRACTS_DIR: fileURLToPath(new URL("../dist/contracts", import.meta.url)) }), undefined)
  assert.equal(f.run(["review-feedback", "--task", task]).status, "not-found")
  const folder = join(f.store, "outcomes", "v1")
  const names = readdirSync(folder)
  assert.equal(names.length, 1)
  const record = join(folder, names[0])
  const raw = readFileSync(record, "utf8")
  assert.doesNotMatch(raw, /two tasks|private-seed|Page.ets|workspace|ForEach/)
  const value = JSON.parse(raw)
  for (const patch of [{ at: Date.now() + 10000 }, { expires: Date.now() - 1000 }, { checks: 0 }, { scenario: "bogus" },
    { scenario: "search" }, { scenario: "filter" }, { kits: ["arkdata"] }]) {
    writeFileSync(record, JSON.stringify({ ...value, ...patch }))
    assert.equal(evidence(), undefined)
  }
  writeFileSync(record, raw)
  f.write("build-profile.json5", "{app:{products:[{name:'other',targetSdkVersion:22, compatibleSdkVersion:12}]}}")
  assert.equal(evidence(), undefined)
  f.write("build-profile.json5", "{app:{products:[{name:'default',targetSdkVersion:22, compatibleSdkVersion:12}]}}")
  assert.equal(evidence()?.status, "verified")
  const failed = f.verify([...f.record, "--kit", "arkui,arkdata", "--behavior", f.script("stale", 'console.log(JSON.stringify(' + JSON.stringify(missed) + '))')])
  assert.equal(failed.status, "fail")
  assert.equal(failed.outcome, "cleared")
  assert.equal(evidence(), undefined)
  assert.equal(verify().outcome, "recorded")
  assert.equal(evidence()?.status, "verified")
  const uncertain = f.verify([...f.record, "--kit", "arkui,arkdata", "--behavior", f.script("missing", "")])
  assert.equal(uncertain.status, "inconclusive")
  assert.equal(evidence(), undefined)
})

test("every semantic postcondition must pass, and disabled feedback prevents opt-in persistence", t => {
  const f = fixture(t)
  for (const mode of ["off", "session"]) {
    const result = f.verify(f.record, { VERIKIT_FEEDBACK: mode })
    assert.equal(result.status, "inconclusive")
    assert.equal(f.exists("calls"), false)
  }
  for (const [verdict, status] of [["fail","fail"],["uncertain","inconclusive"],["broken","inconclusive"]]) {
    const script = JSON.parse(f.script("verdict", 'console.log(JSON.stringify({ verdict: "' + verdict + '" }))'))[1]
    const r = f.verify([...f.record, "--judge", script])
    assert.equal(r.status, status)
    assert.notEqual(r.outcome, "recorded")
  }
})

test("semantic failure alone sends only safe check statuses to a repair and rechecks the changed source", t => {
  const f = fixture(t)
  f.write("Page.ets", "ForEach(this.rows, render) // PRIVATE_SOURCE")
  const judge = JSON.parse(f.script("reactive check", `
    const { text, prompt } = JSON.parse(readFileSync(0, "utf8"))
    if (!prompt.includes("Add two tasks")) process.exit(1)
    console.log(JSON.stringify({ verdict: text.includes("@State") ? "pass" : "fail" }))
  `))[1]
  const repair = f.script("state repair", `
    const raw = readFileSync(0, "utf8")
    const evidence = JSON.parse(raw)
    if (/PRIVATE_SOURCE|private-seed|Add two tasks/.test(raw)) process.exit(1)
    if (evidence.ui.status !== "pass" || !evidence.semantic_checks[0].statuses.includes("fail")) process.exit(1)
    writeFileSync("Page.ets", "@State rows: string[] = []; ForEach(this.rows, render)")
  `)
  const r = f.verify([...f.record, "--judge", judge, "--repair", repair])
  assert.equal(r.status, "pass")
  assert.deepEqual(r.attempts.map(a => a.status), ["fail", "pass"])
  assert.deepEqual(r.attempts.map(a => a.semantic_checks[0].statuses[0]), ["fail", "pass"])
  assert.equal(r.outcome, "recorded")
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE_SOURCE|private-seed/)
  assert.equal(f.read("calls"), "BTBT")
})

// This probes contract dispatch and verdict handling only. A deterministic
// stub cannot measure the quality of any semantic judgment.
test("every shipped postcondition reaches its judge and otherwise defers", async t => {
  const folder = fileURLToPath(new URL("../dist/contracts/", import.meta.url))
  const files = readdirSync(folder).filter(name => name.endsWith(".json"))
  const counts = { contracts: files.length, checks: 0, withoutJudge: 0, invoked: 0, unsupported: 0 }
  for (const file of files) {
    const { skill, contract } = JSON.parse(readFileSync(join(folder, file), "utf8"))
    const conditions = contract.postconditions
    assert.ok(conditions.length, skill)
    const context = { text: "Dispatch probe only", safetyTier: contract.safety_tier }
    const passive = await verifySkill(skill, conditions, context, { mode: "gated" })
    counts.checks += conditions.length
    counts.withoutJudge += passive.results.filter(c => c.status === "deferred").length
    const calls = []
    const active = await verifySkill(skill, conditions, context, {
      mode: "always", enableModelJudge: true,
      modelJudgeInvoker: async prompt => {
        calls.push(prompt)
        return ["pass", "fail", "uncertain"][(calls.length - 1) % 3]
      },
    })
    counts.invoked += calls.length
    counts.unsupported += active.results.filter(c => c.status === "skipped").length
    assert.deepEqual(calls, conditions.map(c => c.judge_prompt), skill)
    assert.deepEqual(active.results.map(c => c.status), calls.map((_, i) => ["pass", "fail", "deferred"][i % 3]), skill)
  }
  t.diagnostic(JSON.stringify(counts))
  assert.ok(counts.checks > 0)
  assert.equal(counts.withoutJudge, counts.checks)
  assert.equal(counts.invoked, counts.checks)
  assert.equal(counts.unsupported, 0)
})

test("module permissions, asynchronous file calls and HTTP and image ownership are advisory", () => {
  const source = [
    "import { http as web } from '@kit.NetworkKit'",
    "import { vibrator as haptic } from '@kit.SensorServiceKit'",
    "import { image } from '@kit.ImageKit'",
    "import { fileIo as io } from '@kit.CoreFileKit'",
    "const client = web.createHttp(); client.request(url);",
    "const img = image.createImageSource(path);",
    "haptic.startVibration(effect, options); io.close(file);",
  ].join("\n")
  const empty = modulePermissions("{module:{}}")
  const result = verifyChange({ source, sdk, permissions: empty, buildLog: success })
  assert.equal(result.status, "inconclusive")
  assert.deepEqual(result.findings.map(f => f.code), ["permission-internet", "permission-vibrate", "unhandled-promise", "http-destroy", "image-release"])
  const permissions = modulePermissions("{module:{requestPermissions:[{name:'ohos.permission.INTERNET'}, {name:'ohos.permission.VIBRATE'}]}}")
  const fixed = source.replace("io.close(file)", "await io.close(file)") + "\nclient.destroy(); await img.release(); io.close(file, cb);"
  assert.equal(verifyChange({ source: fixed, sdk, permissions, buildLog: success }).status, "pass")
  assert.equal(verifyChange({ source: "// " + source.split("\n").join("\n// ") + "\nconst img = 'image.createImageSource(x)'", sdk, permissions: empty, buildLog: success }).status, "pass")
  assert.throws(() => modulePermissions("{module:{requestPermissions:[{}]}}"))
})

test("matching trusted declarations check original exports before aliases and reject other SDK versions", async t => {
  const root = temporary(t)
  const dir = join(root, "ets", "kits")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, "ets", "oh-uni-package.json"), '{"apiVersion":"22","path":"ets"}')
  writeFileSync(join(dir, "@kit.ArkData.d.ts"), "/* export { fake } */ export { preferences, real as alias }")
  const verify = async (symbol, version = sdk) => {
    const source = "import { " + symbol + " as local } from '@kit.ArkData'"
    const declarations = await sdkDeclarations(source, version, root)
    return verifyChange({ source, sdk: version, declarations, buildLog: success })
  }
  assert.equal((await verify("preferences")).status, "pass")
  assert.equal((await verify("alias")).status, "pass")
  assert.equal((await verify("fake")).findings[0].code, "sdk-export")
  assert.equal((await verify("preferences", { ...sdk, sdkVersion: "18" })).findings[0].code, "sdk-unavailable")
})
