import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { verifyChange } from "../src/implementation-check.ts"

const sdk = { status: "resolved", compileApi: 22, compatibleApi: 12, apiVersion: 22 }
const success = "> hvigor BUILD SUCCESSFUL in 3 s 84 ms "
const failure = "> hvigor ERROR: BUILD FAILED in 2 s 818 ms"
const stale = [
  "DataModel.add(this.newTaskTitle);",
  "this.newTaskTitle = '';",
  "this.totalTasks = this.totalTasks.slice();",
].join("\n")
const add = {
  scenario: "add", all: [], added: ["a", "b"],
  observed: { initial: [], afterFirst: ["a"], afterSecond: ["a", "b"] },
}
const search = {
  scenario: "search", all: ["a", "b"], matching: ["a"],
  observed: { initial: ["a", "b"], filtered: ["a"], cleared: ["a", "b"], noMatch: [], restored: ["a", "b"] },
}
const check = (source, inputs) => verifyChange({ sdk, source, buildLog: success, ...inputs })
const codes = result => result.findings.map(f => f.code)

test("Row minimum-height advice follows the receiver through nested children and modifiers", () => {
  const source = [
    "Row({ space: gap() }) {",
    "  Column() { Text('}').fontSize(14) }",
    "}.onClick(() => { update({ ready: true }) }).width('100%')",
    "  .minHeight(48)",
  ].join("\n")
  const result = verifyChange({ source, sdk })
  assert.equal(result.status, "inconclusive")
  assert.deepEqual(codes(result), ["row-height"])
  assert.equal(result.findings[0].evidence, "source")
  assert.equal(result.findings[0].line, 4)
  assert.match(result.findings[0].correction, /constraintSize/)
  assert.deepEqual(codes(check("Row().minHeight(40)")), ["row-height"])
  for (const safe of [
    "Row() { Text('ok') }.constraintSize({ minHeight: 48 })",
    "Row() { Column() {}.minHeight(8) }.width(32)",
    "Row().width(other.minHeight(20)); other().minHeight(8)",
    "this.Row().minHeight(8); new Row().minHeight(8)",
    "function Row() { return widget }; Row().minHeight(8)",
    "import { Row } from './other'; Row().minHeight(8)",
    "const label = 'Row().minHeight(8)'; /* Row() {}.minHeight(8) */",
  ]) assert.deepEqual(codes(check(safe)), [], safe)
})

test("network event advice requires an imported connection module as the receiver", () => {
  const named = "import { connection } from '@kit.NetworkKit'\n"
  for (const source of [
    named + "connection.on('netAvailable', cb)",
    "import { connection as link } from '@kit.NetworkKit'\nlink.off('netLost', cb)",
    "import network from '@ohos.net.connection'\nnetwork.on('netLost', cb)",
  ]) {
    const result = verifyChange({ source, sdk })
    assert.equal(result.status, "inconclusive")
    assert.deepEqual(codes(result), ["connection"])
    assert.equal(result.findings[0].evidence, "source")
    assert.equal(result.findings[0].line, 2)
    assert.match(result.findings[0].correction, /createNetConnection/)
  }
  for (const safe of [
    named + "const watch = connection.createNetConnection(); watch.on('netLost', cb)",
    named + "connection.createNetConnection().on('netLost', cb)",
    named + "this.connection.on(event, cb); other?.connection.off(event, cb)",
    named + "function watch(connection: Emitter) { connection.on(event, cb) }",
    named + "logger.info('connection.on(event, cb)') // connection.off(event, cb)",
    "import { connection } from './socket'; connection.on(event, cb)",
    "import { http as connection } from '@kit.NetworkKit'; connection.on(event, cb)",
    "const connection = emitter; connection.on(event, cb)",
  ]) assert.deepEqual(codes(check(safe)), [], safe)
  const result = check(named + "connection.on(event, cb)", {
    buildLog: "Error Message: Property 'on' does not exist on type 'typeof connection'.\n" + failure,
  })
  assert.deepEqual(codes(result), ["connection"])
  assert.equal(result.findings[0].evidence, "build")
})

test("compiler output identifies independent fixes and deduplicates repeated diagnostics", () => {
  const buildLog = [
    "1 ERROR: 10505001 ArkTS Compiler Error",
    "Error Message: '\"@kit.ArkUI\"' has no exported member named 'AppStorage'. At File: /private/cache/src/EntryAbility.ts:19:10",
    "2 ERROR: 10505001 ArkTS Compiler Error",
    "Error Message: Property 'stopPropagation' does not exist on type 'ClickEvent'. At File: entry/ToDoItem.ets:119:17",
    "3 ERROR: 10505001 ArkTS Compiler Error",
    "Error Message: Property 'minHeight' does not exist on type 'RowAttribute'. At File: entry/ToDoItem.ets:126:6",
    "4 ERROR: ArkTS:ERROR File: entry/EntryAbility.ts:19:10",
    "Error Message: 'AppStorage' is not exported from Kit '@kit.ArkUI'.",
    "Error Message: Cannot find module 'UNTRUSTED_TEXT'",
    "COMPILE RESULT:FAIL {ERROR:5 WARN:32}",
    failure,
  ].join("\n")
  const result = check("import { AppStorage } from '@kit.ArkUI'", { buildLog })
  assert.equal(result.status, "fail")
  assert.equal(result.build.status, "fail")
  assert.deepEqual(codes(result), ["app-storage", "click-event", "row-height", "import"])
  assert.ok(result.findings.every(f => f.evidence === "build"))
  assert.equal(result.findings[0].file, "EntryAbility.ts")
  assert.equal(result.findings[2].line, 126)
  assert.match(result.next.join(" "), /fresh --build-log/)
  assert.doesNotMatch(JSON.stringify(result), /UNTRUSTED_TEXT|private\/cache/)
})

test("build-only success and reported failures have separate, scoped verdicts", () => {
  const source = "const count = 1"
  const result = check(source, { buildLog: "\x1b[32m" + success + "\x1b[0m" })
  assert.equal(result.status, "pass")
  assert.equal(result.ui.status, "not_requested")
  assert.equal(result.semantic_checks, "not_run")
  assert.equal(check(source, { sdk: { status: "ambiguous" } }).status, "inconclusive")
  assert.equal(check(source, { buildLog: "COMPILE RESULT:FAIL {ERROR:1}" }).status, "fail")
  for (const buildLog of [undefined, "", "BUILD SUCCESSFUL", "echo " + success, success + "\n" + failure, success + "\n" + success]) {
    assert.equal(check(source, { buildLog }).status, "inconclusive")
  }
  for (const empty of ["", "\0", " ", "// test", "/* omitted */", "a".repeat(512 * 1024 + 1)]) assert.equal(check(empty).status, "inconclusive")
})

test("detached self-copies request an add trace, and only observed behavior can confirm the failure", () => {
  const warning = check(stale)
  assert.equal(warning.status, "inconclusive")
  assert.deepEqual(codes(warning), ["detached-list"])
  assert.equal(warning.findings[0].evidence, "source")
  assert.equal(warning.findings[0].line, 3)
  assert.match(warning.next.join(" "), /add trace/)
  assert.equal(check(stale, { trace: search }).status, "inconclusive")
  const observed = check(stale, { trace: { ...add, observed: { ...add.observed, afterSecond: ["a"] } } })
  assert.equal(observed.build.status, "pass")
  assert.equal(observed.ui.step, "afterSecond")
  assert.equal(observed.ui.scenario, "add")
  assert.equal(observed.status, "fail")
  assert.equal(check(stale, { trace: add }).status, "pass")
  assert.equal(check("ForEach(this.rows, render)", { trace: search }).status, "pass")
  assert.equal(check("LazyForEach(this.rows, render)").status, "inconclusive")
  assert.equal(check("store.insert(row)\nthis.rows = [...this.rows]").status, "inconclusive")
  assert.deepEqual(codes(check("store.insert({ id: nextId() }); this.rows = [...this.rows]")), ["detached-list"])
  for (const source of [
    "DataModel.add(item); this.totalTasks = DataModel.getTasks().slice();",
    "DataModel.toggle(id); this.totalTasks = this.totalTasks.slice();",
    "store.insert(row); this.rows.push(row); this.rows = this.rows.slice()",
    "store.add(row); this.rows = store.rows; this.rows = [...this.rows]",
    "add(){ store.add(row) } other(){ this.rows = [...this.rows] }",
    "/* " + stale + " */ const label = 'ForEach(this.rows)'",
  ]) assert.deepEqual(codes(check(source)), [], source)
})

test("a late load can replace filtered rows while the user is already typing", () => {
  const page = (load, rows = "shown") => `struct TaskPage {
    aboutToAppear() {
      ${load}
    }
    apply(query: string) {
      this.shown = this.tasks.filter(row => row.content.includes(query))
    }
    build() {
      Search({ value: this.query }).onChange(q => { this.query = q; this.apply(q) })
      ForEach(this.${rows}, render)
    }
  }`
  const source = page("model.load().then((items: Row[]) => { this.tasks = items; this.shown = items; })")
  for (const input of [
    source,
    page("model.load().then(items => { this.tasks = items\nthis.shown = this.tasks })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items.slice(); })"),
    page("model.load().then(items => { if (!items) return; this.tasks = items; this.shown = items; })"),
    page("model.load().then(items => { if (this.disposed) return; this.tasks = items; this.shown = items.slice(); })"),
    page("model.load().then(items => { if (!this.active) { return; } this.tasks = items; this.shown = items; })"),
    page("const data = await model.read(); if (!data) return; this.tasks = data; this.shown = data;").replace("aboutToAppear", "async aboutToAppear"),
    page("model.load().then(items => { this.tasks = [...items]; this.shown = this.tasks.slice(); })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items; this.loading = false; })"),
    page("model.load().then(items => { this.tasks = items; this.shown = [...items]; this.ready = true; this.error = null })"),
    page("model.load().then(items => { this.tasks = items\nthis.shown = Array.from(this.tasks)\nthis.loading = false })"),
    page("model.load().then(items => { this.tasks = items; this.shown = this.tasks.concat(); })"),
    page("const data = await model.read(); this.tasks = data; this.shown = data;").replace("aboutToAppear", "async aboutToAppear"),
    page("const data = await model.read(); this.tasks = data; this.shown = this.tasks.slice(0); this.count = data.length").replace("aboutToAppear", "async aboutToAppear"),
    page("this.tasks = await model.read(); this.shown = [...this.tasks]; this.loading = false;").replace("aboutToAppear", "async aboutToAppear"),
    page("this.tasks = await model.read(); this.shown = this.tasks;").replace("aboutToAppear", "async aboutToAppear"),
    page("this.tasks = await this.read()\nthis.shown = this.tasks").replace("aboutToAppear", "async aboutToAppear"),
  ]) {
    const result = check(input)
    assert.deepEqual(codes(result), ["async-search-reset"])
    assert.match(result.findings[0].correction, /current query/)
    assert.equal(result.status, "inconclusive")
    assert.match(result.next.join(" "), /queryBeforeSeed/)
    const partial = check(input, { trace: search })
    assert.equal(partial.status, "inconclusive")
    assert.equal(partial.ui.step, "queryBeforeSeed")
    const early = check(input, { trace: { ...search, observed: { ...search.observed, queryBeforeSeed: search.all } } })
    assert.equal(early.status, "fail")
    assert.equal(early.ui.step, "queryBeforeSeed")
  }
  assert.equal(check(source).findings[0].line, 3)
  const observed = queryBeforeSeed => check(source, {
    trace: { ...search, observed: { ...search.observed, queryBeforeSeed } },
  })
  assert.equal(observed(["a"]).status, "pass")
  assert.equal(observed(["a", "b"]).status, "fail")
  assert.equal(observed(["a", "b"]).ui.step, "queryBeforeSeed")
  for (const safe of [
    page("model.load().then(items => { this.tasks = items; this.apply(this.query) })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items; this.apply(this.query) })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items.slice(); this.apply(this.query) })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items; this.loading = false; this.apply(this.query) })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items.slice().filter(matches); this.loading = false })"),
    page("model.load().then(items => { this.tasks = items; this.shown = items.slice(0, limit) })"),
    page("model.load().then(items => { this.tasks = items; this.shown = [...items.filter(matches)] })"),
    page("model.load().then(items => { this.tasks = items; this.shown = Array.from(other) })"),
    page("model.load().then(items => { this.tasks = items; if (!this.query) this.shown = items.slice(); this.loading = false })"),
    page("model.load().then(items => { if (this.query) return; this.tasks = items; this.shown = items.slice() })"),
    page("model.load().then(items => { if (this.term) { return; } this.tasks = items; this.shown = items })").replaceAll("this.query", "this.term"),
    page("model.load().then(items => { this.tasks = items; this.shown = items.filter(matches) })"),
    page("model.load().then(items => { this.tasks = items; if (!this.query) this.shown = items })"),
    page("this.tasks = items; this.shown = items;"),
    page("model.load().then(items => { this.tasks = items; this.shown = items })", "other"),
    source.replace("this.tasks.filter", "this.unrelated.filter"),
    source.replace("Search(", "Label(") + " struct Other { build() { Search() } }",
    page("/* model.load().then(items => { this.tasks = items; this.shown = items }) */"),
  ]) assert.deepEqual(codes(check(safe)), [], safe)
})

test("API level checks use executable call sites, product minimums and scoped device guards", () => {
  const guarded = "if (deviceInfo.sdkApiVersion >= 18) { preferences.isStorageTypeSupported(type) }"
  assert.deepEqual(codes(check(guarded)), [])
  assert.deepEqual(codes(check(guarded, { sdk: { ...sdk, compileApi: 12 } })), ["api-isStorageTypeSupported"])
  const result = check([
    guarded, "preferences.isStorageTypeSupported(type)", "Text(label).accessibilityStateDescription(value)",
    "hiTraceMeter.startAsyncTrace(name)", "Intl.DateTimeFormat.getSystemLocaleInstance()",
  ].join("\n"))
  assert.deepEqual(codes(result), ["api-isStorageTypeSupported", "api-accessibilityStateDescription", "api-startAsyncTrace", "api-getSystemLocaleInstance"])
  assert.equal(result.findings[0].line, 2)
  assert.equal(result.status, "inconclusive")
  assert.deepEqual(codes(check([
    "// hiTraceMeter.startAsyncTrace(name)", "other.startAsyncTrace(name)",
    "const label = 'preferences.isStorageTypeSupported(type)'", "const storageType = 2",
    "Text(label).accessibilitySelected(true)",
  ].join("\n"), { sdk: { ...sdk, compatibleApi: 13 } })), [])
})

test("SDK aliases preserve minimum API checks, runtime guards and connection ownership", () => {
  const imports = [
    "import { preferences as prefs } from '@kit.ArkData'",
    "import { deviceInfo as device } from '@kit.BasicServicesKit'",
    "import { connection as link } from '@kit.NetworkKit'",
    "import { hiTraceMeter as trace } from '@kit.PerformanceAnalysisKit'",
  ].join("\n") + "\n"
  const setup = "const c = link.createNetConnection(); c.register(cb);"
  const access = "prefs.isStorageTypeSupported(type);"
  assert.deepEqual(codes(check(imports + access + setup + "trace.startAsyncTrace(name, id);")),
    ["api-isStorageTypeSupported", "api-startAsyncTrace", "connection-teardown"])
  assert.deepEqual(codes(check("import prefs from '@ohos.data.preferences'; " + access)),
    ["api-isStorageTypeSupported"])
  const guarded = "if (device.sdkApiVersion >= 18) { " + access + " }"
  assert.equal(check(imports + guarded + setup + "c.unregister(cb)").status, "pass")
  assert.deepEqual(codes(check(imports + guarded, { sdk: { ...sdk, compileApi: 12 } })),
    ["api-isStorageTypeSupported"])
  assert.deepEqual(codes(check(imports + "this." + access + "this.trace.startAsyncTrace(name, id)")), [])
})

test("chained HTTP requests still need permission and a releasable request instance", () => {
  const imports = "import { http as web } from '@kit.NetworkKit'; "
  for (const method of ["request", "requestInStream"]) {
    const expression = "web.createHttp()." + method + "(url);"
    assert.deepEqual(codes(check(imports + "const reply = await " + expression)), ["permission-internet", "http-destroy"])
    assert.deepEqual(codes(check(imports + expression, { permissions: new Set(["ohos.permission.INTERNET"]) })), ["http-destroy"])
    assert.equal(check(imports + "client." + expression).status, "pass")
    assert.equal(check("http.createHttp()." + method + "(url)").status, "pass")
  }
})

test("import, resource and lifecycle findings are conservative and never reported as compiler failures", () => {
  const result = check([
    "import { Foo, AppStorage as Store } from '@kit.ArkUI'",
    "resourceManager.getStringSync($r('app.color.primary').id)",
    "const f = await fileIo.open(path); fileIo.closeSync(other)",
    "const conn = connection.createNetConnection(); conn.register(cb); unrelated.unregister(cb)",
  ].join("\n"))
  assert.deepEqual(codes(result), ["app-storage", "resource-type", "connection-teardown", "file-close"])
  assert.equal(result.status, "inconclusive")
  const fixed = check([
    "import { AppStorageV2 as AppStorage } from '@kit.ArkUI'",
    "resourceManager.getStringSync($r('app.string.title').id)",
    "const f = fileIo.openSync(path); try { write(f) } finally { fileIo.closeSync(f) }",
    "const conn = connection.createNetConnection(); conn.register(cb); this.netConnection = conn;",
    "this.netConnection?.unregister(cb)",
  ].join("\n"))
  assert.deepEqual(codes(fixed), [])
  assert.equal(fixed.status, "pass")
})

test("packaged verify-change reads bounded explicit evidence without running project code", t => {
  const cwd = mkdtempSync(join(tmpdir(), "verikit-check-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, "build-profile.json5"), "{ app: { targetSdkVersion: 22 } }")
  writeFileSync(join(cwd, "hvigorfile.ts"), "throw Error('untrusted build')")
  writeFileSync(join(cwd, "page.ets"), "require('node:fs').writeFileSync('executed', '')\n" + stale)
  writeFileSync(join(cwd, "log"), success)
  writeFileSync(join(cwd, "trace.json"), JSON.stringify(add))
  writeFileSync(join(cwd, "oversize"), "x".repeat(2 * 1024 * 1024 + 1))
  const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
  const run = (args, input = "") => {
    const result = spawnSync(process.execPath, [cli, "verify-change", ...args], { cwd, input, encoding: "utf8", timeout: 10000 })
    const output = JSON.parse(result.stdout)
    assert.equal(result.status, { pass: 0, fail: 1, inconclusive: 2 }[output.status], result.stderr)
    return output
  }
  const args = ["--output", "@page.ets", "--build-log", "log"]
  assert.equal(run([...args, "--trace", "trace.json"]).status, "pass")
  assert.equal(run([...args, "--trace", "-"], "{").status, "inconclusive")
  assert.equal(run(["--output", "-", "--build-log", "log"], "const x = 1").status, "pass")
  assert.equal(run(["--output", "@page.ets", "--build-log", "-"], failure).status, "fail")
  for (const flags of [["--output", "@."], ["--output", "@missing"], ["--output", "@oversize"],
    ["--output", "-", "--build-log", "-"], ["--output", "@page.ets", "--build-log", "oversize"]]) {
    assert.equal(run(flags).status, "inconclusive")
  }
  assert.equal(existsSync(join(cwd, "executed")), false)
})
