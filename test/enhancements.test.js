import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { tokenize } from "../vendor/skillcontract-core/router/bm25.ts"
import { matchTriggers } from "../vendor/skillcontract-core/router/trigger_matcher.ts"
import { validateContract } from "../vendor/skillcontract-core/contracts/parser.ts"
import { catalogRoles } from "../src/operation-roles.ts"
import { analyzeTask } from "../src/routing-policy.ts"
import { verifyChange } from "../src/implementation-check.ts"
import { projectHuaweiArticle } from "../src/documentation/api-compatibility.ts"
import { chooseSectionIndexes, documentationLanguage } from "../src/documentation/sources.ts"
import { symbolReferences, corroborateArticleApi } from "../src/documentation/sdk-symbols.ts"
import { adaptDocumentation } from "../src/documentation/adaptive.ts"
import { DocumentationCache } from "../src/documentation/cache.ts"
import { findLinearChains } from "../vendor/skillcontract-core/policy/composition.ts"
import { automaticContext } from "../integrations/routing.js"
import { budgetContext } from "../integrations/context-budget.js"
import { handleMcpMessage } from "../integrations/mcp/server.js"
import { extractUiTrace } from "../examples/adapters/uitest-behavior.mjs"
import opencodePlugin from "@verikit/claude-code-plugin/server"

const root = fileURLToPath(new URL("../", import.meta.url))
const cli = join(root, "dist", "verikit-cli.js")
const claudeHook = join(root, "integrations", "claude-code", "hooks", "run-hook.js")

test("BM25 preserves 2-letter technical acronyms and 2D/3D while dropping short function words", () => {
  const tokens = tokenize("Build an AR and 3D UI with KV storage and QR codes; IF OR IN OK TO BE")
  for (const expected of ["ar", "3d", "ui", "kv", "qr"]) {
    assert.ok(tokens.includes(expected), `expected ${expected} in ${JSON.stringify(tokens)}`)
  }
  for (const dropped of ["if", "or", "in", "ok", "to", "be", "an"]) {
    assert.ok(!tokens.includes(dropped), `unexpected ${dropped} in ${JSON.stringify(tokens)}`)
  }
})

test("positive trigger matcher splits ordinary compounds while keeping negated compounds and Kit slugs safe", () => {
  const contract = {
    version: "1.0.0",
    use_when: ["Support pull-to-refresh and KV-Store persistence"],
    do_not_use_when: ["Use reader-kit for ebook reading instead", "Skip non-USGS streams"],
    postconditions: [],
  }
  const hit = matchTriggers("demo", contract, { files: [], instruction: "Add pull refresh support" })
  assert.equal(hit.disqualified, false)
  assert.equal(hit.positiveHits, 1)

  const kvHit = matchTriggers("demo", contract, { files: [], instruction: "Persist KV entries" })
  assert.equal(kvHit.disqualified, false)
  assert.equal(kvHit.positiveHits, 1)

  const safeRead = matchTriggers("demo", contract, { files: [], instruction: "Read local config file" })
  assert.equal(safeRead.disqualified, false)

  const negatedSkip = matchTriggers("demo", contract, { files: [], instruction: "Process USGS waveform" })
  assert.equal(negatedSkip.disqualified, false)
})

test("catalogRoles indexes unique English concepts for long-tail Kits with affirmative actions", () => {
  const skills = [
    { name: "nearlink-kit", contract: { use_when: ["星闪连接 / NearLink discovery"] } },
    { name: "drm-kit", contract: { use_when: ["数字版权保护 / MediaKeySession"] } },
    { name: "shared-a", contract: { use_when: ["Shared Concept"] } },
    { name: "shared-b", contract: { use_when: ["Shared Concept"] } },
  ]
  const found = catalogRoles("Implement NearLink discovery and initialize MediaKeySession.", skills)
  assert.deepEqual(found.map(f => f.kit).sort(), ["drm-kit", "nearlink-kit"])
  assert.deepEqual(catalogRoles("The existing NearLink discovery already works.", skills), [])
  assert.deepEqual(catalogRoles("Use Shared Concept in the app.", skills), [])
})

test("declarative contract routing rules validate and drive prerequisites and vetoes", () => {
  const { contract, warnings } = validateContract({
    version: "1.0.0",
    use_when: ["Use custom-sensor for telemetry"],
    postconditions: [],
    routing: {
      prerequisites: [{ kit: "ability-kit", reason: "request sensor permission", when: ["background sampling"] }],
      permissions: ["ohos.permission.ACTIVITY_MOTION", "invalid-perm"],
      veto_phrases: ["telemetry sampling"],
    },
  })
  assert.ok(contract?.routing)
  assert.deepEqual(contract.routing.permissions, ["ohos.permission.ACTIVITY_MOTION"])
  assert.equal(warnings.filter(w => w.includes("routing")).length, 0)

  const names = new Set(["custom-sensor", "ability-kit"])
  const catalog = [{ name: "custom-sensor", contract }, { name: "ability-kit", contract: { version: "1.0.0", use_when: [], postconditions: [] } }]
  const intent = analyzeTask("Use custom-sensor for background sampling.", names, true, true, catalog)
  assert.ok(intent.directKits.includes("ability-kit"))
  assert.equal(intent.evidence.get("ability-kit")?.source, "prerequisite")

  const vetoed = analyzeTask("Use custom-sensor without telemetry sampling.", names, true, true, catalog)
  assert.ok(vetoed.excludedKits.has("custom-sensor"))
  assert.ok(vetoed.contradictions.includes("custom-sensor"))
})

test("per-reference session reuse compacts repeated references across evolving turns without leaking plaintext", t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-per-ref-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prev = { dir: process.env.VERIKIT_CONTEXT_DIR, reuse: process.env.VERIKIT_CONTEXT_REUSE, bytes: process.env.VERIKIT_CONTEXT_BYTES }
  process.env.VERIKIT_CONTEXT_DIR = dir
  process.env.VERIKIT_CONTEXT_REUSE = ""
  process.env.VERIKIT_CONTEXT_BYTES = "4096"
  t.after(() => {
    for (const [key, val] of [["VERIKIT_CONTEXT_DIR", prev.dir], ["VERIKIT_CONTEXT_REUSE", prev.reuse], ["VERIKIT_CONTEXT_BYTES", prev.bytes]]) {
      if (val === undefined) delete process.env[key]
      else process.env[key] = val
    }
  })

  const scope = { session: "sess-1", agent: "claude", workspace: dir, message: "m1" }
  const firstCtx = {
    routing: { status: "single_kit", relevant: true },
    bundle: ["arkui"],
    workspace_sdk: { api_version: "22" },
    adaptive_kits: {
      arkui: { references: [{ local_path: "/cache/arkui-list.md", url: "https://example.com/list", title: "List", check_runtime_guards: true }] },
    },
  }
  const first = budgetContext(firstCtx, scope)
  assert.equal(first.adaptive_kits.arkui.references[0].title, "List")

  const secondCtx = {
    routing: { status: "multi_kit", relevant: true },
    bundle: ["arkui", "arkdata"],
    workspace_sdk: { api_version: "22" },
    adaptive_kits: {
      arkui: { references: [{ local_path: "/cache/arkui-list.md", url: "https://example.com/list", title: "List", check_runtime_guards: true }] },
      arkdata: { references: [{ local_path: "/cache/arkdata-prefs.md", url: "https://example.com/prefs", title: "Preferences" }] },
    },
  }
  const second = budgetContext(secondCtx, { ...scope, message: "m2" })
  assert.equal(second.reuse, undefined)
  assert.deepEqual(second.adaptive_kits.arkui.references, [{ local_path: "/cache/arkui-list.md", check_runtime_guards: true }])
  assert.equal(second.adaptive_kits.arkdata.references[0].title, "Preferences")

  for (const file of readdirSync(join(dir, "context-v1"))) {
    assert.doesNotMatch(readFileSync(join(dir, "context-v1", file), "utf8"), /arkui-list|arkdata-prefs|sess-1/)
  }
})

test("static analyzer supports compound && guards, early-return guards, new permissions, and multi-file CLI checks", t => {
  const sdk = { status: "resolved", compileApi: 22, compatibleApi: 12, apiVersion: 22 }
  const ok = "> hvigor BUILD SUCCESSFUL in 1 s"
  const check = (source, extra) => verifyChange({ sdk, source, buildLog: ok, ...extra })

  const compound = "if (ready && deviceInfo.sdkApiVersion >= 18) { preferences.isStorageTypeSupported(type) }"
  assert.deepEqual(check(compound).findings, [])

  const unsafeOr = "if (ready || deviceInfo.sdkApiVersion >= 18) { preferences.isStorageTypeSupported(type) }"
  assert.deepEqual(check(unsafeOr).findings.map(f => f.code), ["api-isStorageTypeSupported"])

  const earlyReturn = "function init() {\n  if (deviceInfo.sdkApiVersion < 18) return\n  preferences.isStorageTypeSupported(type)\n}"
  assert.deepEqual(check(earlyReturn).findings, [])

  const earlyBlock = "function init() {\n  if (deviceInfo.sdkApiVersion < 19) { return; }\n  hiTraceMeter.startAsyncTrace(name, 1);\n}"
  assert.deepEqual(check(earlyBlock).findings, [])

  const permsSource = [
    "import { camera } from '@kit.CameraKit'",
    "import { audio } from '@kit.AudioKit'",
    "camera.getCameraManager(ctx)",
    "audio.createAudioCapturer(opts)",
  ].join("\n")
  assert.deepEqual(check(permsSource).findings.map(f => f.code), ["permission-camera", "permission-microphone"])
  assert.deepEqual(check(permsSource, { permissions: new Set(["ohos.permission.CAMERA", "ohos.permission.MICROPHONE"]) }).findings, [])

  const dir = mkdtempSync(join(tmpdir(), "verikit-multi-check-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12 }] } }")
  writeFileSync(join(dir, "a.ets"), "Row().minHeight(48)")
  writeFileSync(join(dir, "b.ets"), "import { AppStorage } from '@kit.ArkUI'")
  writeFileSync(join(dir, "hvigor.log"), ok)
  const run = spawnSync(process.execPath, [cli, "verify-change", "--workspace", dir, "--output", "@a.ets,b.ets", "--build-log", "hvigor.log"], { cwd: dir, encoding: "utf8" })
  const out = JSON.parse(run.stdout)
  assert.equal(out.files, 2)
  assert.deepEqual(out.findings.map(f => [f.file, f.code]), [["a.ets", "row-height"], ["b.ets", "app-storage"]])
})

test("Claude Code PostToolUse emits static ArkTS advisories on broken edits and stays silent on clean edits", t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-post-edit-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12 }] } }")
  writeFileSync(join(dir, "oh-package.json5"), "{}")
  const badFile = join(dir, "RowItem.ets")
  const goodFile = join(dir, "GoodItem.ets")
  writeFileSync(badFile, "Row().minHeight(48)\n")
  writeFileSync(goodFile, "Row().constraintSize({ minHeight: 48 })\n")

  const invoke = (filePath, envOverride = {}) => {
    const res = spawnSync(process.execPath, [claudeHook], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, ...envOverride },
      input: JSON.stringify({ hook_event_name: "PostToolUse", cwd: dir, session_id: "s1", tool_name: "Edit", tool_input: { file_path: filePath } }),
    })
    assert.equal(res.status, 0, res.stderr)
    return JSON.parse(res.stdout)
  }

  const bad = invoke("RowItem.ets")
  assert.equal(bad.hookSpecificOutput?.hookEventName, "PostToolUse")
  assert.match(bad.hookSpecificOutput.additionalContext, /<verikit-static-check>/)
  assert.match(bad.hookSpecificOutput.additionalContext, /row-height/)
  assert.match(bad.hookSpecificOutput.additionalContext, /constraintSize/)

  assert.deepEqual(invoke("GoodItem.ets"), { continue: true })
  assert.deepEqual(invoke("RowItem.ets", { VERIKIT_POST_EDIT_CHECK: "off" }), { continue: true })

  const page = `struct ListPage {
    aboutToAppear() { load().then(rows => { this.all = rows; this.visible = rows }) }
    filter() { this.visible = this.all.filter(item => item.content.includes(this.query)) }
    build() {
      Search().onChange(q => { this.query = q; this.filter() })
      ForEach(this.visible, render)
    }
  }`
  writeFileSync(badFile, page)
  assert.match(invoke("RowItem.ets").hookSpecificOutput.additionalContext, /async-search-reset.*current query/)
  writeFileSync(badFile, page.replace("this.visible = rows", "this.filter()"))
  assert.deepEqual(invoke("RowItem.ets"), { continue: true })
})

test("docs language selection, English field-list cleanup, and class/interface SDK symbol lookup work", async t => {
  assert.equal(documentationLanguage("Use Preferences", {}), "cn")
  assert.equal(documentationLanguage("Use Preferences", { VERIKIT_DOCS_LANG: "en" }), "en")
  assert.equal(documentationLanguage("Use Preferences", { VERIKIT_DOCS_LANG: "auto" }), "en")
  assert.equal(documentationLanguage("使用首选项", { VERIKIT_DOCS_LANG: "auto" }), "cn")
  const enSections = chooseSectionIndexes(["arkdata"], [], "en")
  assert.ok(enSections.every(s => s.url.includes("/consumer/en/")))

  const enArticle = [
    "# @ohos.data.preferences",
    "The initial APIs of this module are supported since API version 9.",
    "## Options^10+^",
    "| Name | Description |",
    "| --- | --- |",
    "| dataGroupId | Group id. |",
    "| storageType^18+^ | Storage mode. |",
    "## getPreferences",
    "| options | [Options](#options10) | `dataGroupId` and `storageType` are optional fields. |",
  ].join("\n")
  const projected = projectHuaweiArticle(enArticle, 12)
  assert.equal(projected.status, "projected")
  assert.match(projected.content, /`dataGroupId` is an optional field\./)
  assert.doesNotMatch(projected.content, /storageType/)

  const unannotated = "# Guide\n## Feature\nBasic usage.\n## Future^20+^\nNewer usage."
  assert.equal(projectHuaweiArticle(unannotated, 12).status, "unverified")
  const corroborated = projectHuaweiArticle(unannotated, 12, 9)
  assert.equal(corroborated.status, "projected")
  assert.doesNotMatch(corroborated.content, /Newer usage/)

  const dir = mkdtempSync(join(tmpdir(), "verikit-sdk-types-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "kits"), { recursive: true })
  mkdirSync(join(dir, "api"), { recursive: true })
  writeFileSync(join(dir, "oh-uni-package.json"), JSON.stringify({ apiVersion: "22", path: "ets" }))
  writeFileSync(join(dir, "kits", "@kit.ArkData.d.ts"), "import relationalStore from '@ohos.data.relationalStore'; export { relationalStore };")
  writeFileSync(join(dir, "api", "@ohos.data.relationalStore.d.ts"), [
    "declare namespace relationalStore {",
    "  interface RdbStore {",
    "    /** @since 9 */ query(predicates: RdbPredicates): Promise<ResultSet>;",
    "    /** @since 18 */ query(predicates: RdbPredicates, columns: Array<string>): Promise<ResultSet>;",
    "    /** @since 24 */ query(future: boolean): void;",
    "  }",
    "}",
    "export default relationalStore;",
  ].join("\n"))
  const refs = await symbolReferences(dir, { status: "resolved", sdkVersion: "22", compatibleSdkVersion: "12" }, "Call RdbStore.query to read rows.", ["arkdata"])
  assert.equal(refs?.arkdata?.[0]?.symbol, "RdbStore.query")
  assert.deepEqual(refs.arkdata[0].overloads.map(o => o.since), ["9", "18"])
  assert.equal(refs.arkdata[0].overloads[1].check_runtime_guards, true)
})

test("workspace profile resolves ambiguous HTTP Kit conflict using existing project imports", t => {
  for (const [imported, expected] of [
    ["import { http } from '@kit.NetworkKit'\nhttp.createHttp()", "network-kit"],
    ["import { rcp } from '@kit.RemoteCommunicationKit'\nrcp.createSession()", "remote-communication-kit"],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), "verikit-ws-http-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, "entry", "src", "main", "ets", "net"), { recursive: true })
    writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', targetSdkVersion: 22, compatibleSdkVersion: 12 }] } }")
    writeFileSync(join(dir, "entry", "src", "main", "ets", "net", "Client.ets"), imported)
    const res = spawnSync(process.execPath, [
      cli, "route", "--workspace", dir, "--task", "Make an HTTP GET request and render a JSON list.", "--compose", "--deep", "--docs", "offline",
    ], { cwd: dir, encoding: "utf8" })
    assert.equal(res.status, 0, res.stderr)
    const route = JSON.parse(res.stdout)
    assert.notEqual(route.routing.status, "conflict")
    assert.equal(route.bundle_source, "workspace")
    assert.deepEqual(new Set(route.bundle), new Set([expected, "arkui"]))
  }
})

test("verikit doctor reports catalog, SDK, workspace profile, feedback, and gate.log advisories", t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-doctor-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "entry", "src", "main", "ets"), { recursive: true })
  writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12, runtimeOS: 'HarmonyOS' }] } }")
  writeFileSync(join(dir, "entry", "src", "main", "module.json5"), JSON.stringify({ module: { requestPermissions: [{ name: "ohos.permission.INTERNET" }] } }))
  writeFileSync(join(dir, "entry", "src", "main", "ets", "App.ets"), "import { preferences } from '@kit.ArkData'\npreferences.getPreferences(ctx, 'prefs')")
  writeFileSync(join(dir, "gate.log"), JSON.stringify({ kits: ["arkdata"], file: "App.ets" }) + "\n" + JSON.stringify({ kits: ["network-kit"], status: "unverified" }) + "\n")

  const res = spawnSync(process.execPath, [cli, "doctor", "--workspace", dir], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, VK_LOG_DIR: dir, VERIKIT_DOCS_CACHE_DIR: join(dir, "cache"), VERIKIT_FEEDBACK_DIR: join(dir, "fb") },
  })
  assert.equal(res.status, 0, res.stderr)
  const report = JSON.parse(res.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.node.supported, true)
  assert.equal(report.catalog.routing_index_present, true)
  assert.equal(report.workspace_sdk.api_version, "22")
  assert.equal(report.workspace_profile.kits.arkdata, 1)
  assert.deepEqual(report.workspace_profile.permissions, ["ohos.permission.INTERNET"])
  assert.equal(report.edit_advisories.total, 2)
  assert.equal(report.edit_advisories.unverified, 1)
  assert.equal(report.edit_advisories.by_kit.arkdata, 1)
})

test("MCP stdio server and OpenCode verikit_check_file expose routing, static checks, UI verification, doctor, and allowlisted reference reads", async t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-mcp-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12, runtimeOS: 'HarmonyOS' }] } }")
  writeFileSync(join(dir, "Page.ets"), "Row().minHeight(40)\n")
  writeFileSync(join(dir, "secret.md"), "should not be readable via verikit_read_reference")

  const init = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })
  assert.equal(init.result.serverInfo.name, "verikit")

  const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })
  const toolNames = listed.result.tools.map(tool => tool.name)
  assert.ok(toolNames.includes("verikit_route"))
  assert.ok(toolNames.includes("verikit_check_file"))
  assert.ok(toolNames.includes("verikit_read_reference"))
  assert.ok(toolNames.includes("verikit_doctor"))

  const routed = await handleMcpMessage({
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "verikit_route", arguments: { task: "Persist a setting with ArkData Preferences.", workspace: dir } },
  })
  assert.match(routed.result.content[0].text, /"arkdata"/)

  const checked = await handleMcpMessage({
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "verikit_check_file", arguments: { file: "Page.ets", workspace: dir } },
  })
  assert.equal(JSON.parse(checked.result.content[0].text).findings[0].code, "row-height")

  const ui = await handleMcpMessage({
    jsonrpc: "2.0", id: 5, method: "tools/call",
    params: {
      name: "verikit_verify_ui",
      arguments: {
        trace: {
          scenario: "add", all: ["1"], added: ["2", "3"],
          observed: { initial: ["1"], afterFirst: ["1", "2"], afterSecond: ["1", "2", "3"] },
        },
      },
    },
  })
  assert.equal(JSON.parse(ui.result.content[0].text).status, "pass")

  const allowedRead = await handleMcpMessage({
    jsonrpc: "2.0", id: 6, method: "tools/call",
    params: { name: "verikit_read_reference", arguments: { path: join(root, "skills", "arkdata", "SKILL.md") } },
  })
  assert.equal(allowedRead.result.isError, undefined)
  assert.match(allowedRead.result.content[0].text, /name: arkdata/)

  const blockedRead = await handleMcpMessage({
    jsonrpc: "2.0", id: 7, method: "tools/call",
    params: { name: "verikit_read_reference", arguments: { path: join(dir, "secret.md") } },
  })
  assert.equal(blockedRead.result.isError, true)

  const coverage = await handleMcpMessage({
    jsonrpc: "2.0", id: 8, method: "tools/call",
    params: { name: "verikit_docs_coverage", arguments: { workspace: dir } },
  })
  assert.equal(coverage.result.isError, undefined)
  assert.equal(JSON.parse(coverage.result.content[0].text).target.api, "22")

  // Verify reference adapter CLI entrypoints work cleanly with relative/absolute paths
  const hvHelp = spawnSync(process.execPath, [join(root, "examples", "adapters", "hvigorw-build.mjs"), "--help"], { encoding: "utf8" })
  assert.equal(hvHelp.status, 0)
  const uiLog = join(dir, "uitest.log")
  writeFileSync(uiLog, 'I/UiTest: VERIKIT_UI_TRACE:{"scenario":"add","all":["1"],"added":["2","3"],"observed":{"initial":["1"],"afterFirst":["1","2"],"afterSecond":["1","2","3"]}}\n')
  const uiAdapter = spawnSync(process.execPath, [join(root, "examples", "adapters", "uitest-behavior.mjs"), "--from-log", uiLog], { encoding: "utf8" })
  assert.equal(uiAdapter.status, 0, uiAdapter.stderr)
  assert.equal(JSON.parse(uiAdapter.stdout).scenario, "add")

  // Verify OpenCode also exposes verikit_check_file, verikit_verify_ui, verikit_doctor, verikit_docs_coverage
  const ocTools = new Map()
  const ocCommands = new Map()
  const ocHooks = new Map()
  await opencodePlugin.setup({
    location: { directory: dir },
    session: {
      async hook(name, cb) { ocHooks.set(name, cb) },
      async prompt() {},
    },
    command: { async transform(cb) { cb({ add: def => ocCommands.set(def.name, def) }) } },
    tool: { async transform(cb) { cb({ add: def => ocTools.set(def.name, def) }) } },
  })
  for (const name of ["verikit_route", "verikit_check_file", "verikit_verify_ui", "verikit_doctor", "verikit_docs_coverage"]) {
    assert.ok(ocTools.has(name), `missing OpenCode tool ${name}`)
  }
  assert.ok(ocCommands.has("verikit-doctor"))
  const ocCheck = await ocTools.get("verikit_check_file").execute({ file: "Page.ets" }, { sessionID: "s1" })
  assert.equal(JSON.parse(ocCheck.content).findings[0].code, "row-height")
  const ocDoc = JSON.parse((await ocTools.get("verikit_doctor").execute({}, { sessionID: "s1" })).content)
  assert.equal(ocDoc.ok, true)
  const ocUi = JSON.parse((await ocTools.get("verikit_verify_ui").execute({
    trace: {
      scenario: "add", all: ["1"], added: ["2", "3"],
      observed: { initial: ["1"], afterFirst: ["1", "2"], afterSecond: ["1", "2", "3"] },
    },
  }, { sessionID: "s1" })).content)
  assert.equal(ocUi.status, "pass")

  // Stateful OpenCode conflict-menu confirmation when assistant displays numbered menu
  const contextHook = ocHooks.get("context")
  const conflictMsg = { id: "m1", role: "user", content: [{ type: "text", text: "Make an HTTP GET request and render a JSON list." }] }
  const firstSystem = []
  await contextHook({ sessionID: "conflict-sess", messages: [conflictMsg], system: firstSystem })
  assert.equal(firstSystem.length, 1)
  assert.match(firstSystem[0].text, /"status":"conflict"/)
  const assistantMenu = {
    id: "m2", role: "assistant",
    content: [{ type: "text", text: "Choose an option:\n1. network-kit, arkui\n2. remote-communication-kit, arkui\n3. Choose custom Kits" }],
  }
  const replyMsg = { id: "m3", role: "user", content: [{ type: "text", text: "1" }] }
  const confirmedSystem = []
  await contextHook({ sessionID: "conflict-sess", messages: [conflictMsg, assistantMenu, replyMsg], system: confirmedSystem })
  assert.equal(confirmedSystem.length, 1)
  const confirmedJson = JSON.parse(confirmedSystem[0].text.split("\n")[1])
  assert.equal(confirmedJson.routing.status, "confirmed")
  assert.deepEqual(confirmedJson.bundle, ["network-kit", "arkui"])
})

test("canIUse guards, Arm B compiler error classes, and --changed-files git verification work", t => {
  const sdk = { status: "resolved", compileApi: 22, compatibleApi: 12, apiVersion: 22 }
  const canIUseBlock = `if (canIUse("SystemCapability.ArkData.Preferences")) { preferences.isStorageTypeSupported(type) }`
  assert.deepEqual(verifyChange({ source: canIUseBlock, sdk }).findings, [])

  const canIUseEarly = `if (!canIUse("SystemCapability.ArkData.Preferences")) return;\npreferences.isStorageTypeSupported(type)`
  assert.deepEqual(verifyChange({ source: canIUseEarly, sdk }).findings, [])

  // De Morgan soundness: `if (deviceInfo.sdkApiVersion < 18 && ready) return` does NOT guarantee >= 18 after `if`
  const unsoundEarly = `if (deviceInfo.sdkApiVersion < 18 && ready) return;\npreferences.isStorageTypeSupported(type)`
  assert.deepEqual(verifyChange({ source: unsoundEarly, sdk }).findings.map(f => f.code), ["api-isStorageTypeSupported"])

  // Arm B v0.0.12 compiler errors caught statically
  const armB = [
    "import systemShare from '@ohos.systemShare'",
    "import tts from '@ohos.ai.textToSpeech'",
    "import { webview } from '@kit.ArkWeb'",
    "import { calendarManager } from '@kit.CalendarKit'",
    "const item: any = {} as unknown",
    "const ctrl = new webview.WebviewController(); ctrl.setJavaScriptAccess(true)",
    "const ev: calendarManager.CalendarEvent = {}; calendarManager.editEvent(ev)",
  ].join("\n")
  const codes = verifyChange({ source: armB, sdk }).findings.map(f => f.code)
  for (const expected of ["legacy-module", "explicit-type", "webview-controller", "calendar-type", "calendar"]) {
    assert.ok(codes.includes(expected), `expected ${expected} in ${JSON.stringify(codes)}`)
  }

  // --changed-files discovers modified .ets files via git status
  const repo = mkdtempSync(join(tmpdir(), "verikit-git-changed-"))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  spawnSync("git", ["init"], { cwd: repo, encoding: "utf8" })
  mkdirSync(join(repo, "entry", "src", "main", "ets"), { recursive: true })
  writeFileSync(join(repo, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12, runtimeOS: 'HarmonyOS' }] } }")
  writeFileSync(join(repo, "entry", "src", "main", "module.json5"), "{ module: { requestPermissions: [] } }")
  writeFileSync(join(repo, "entry", "src", "main", "ets", "Broken.ets"), "Row().minHeight(48)\n")
  const res = spawnSync(process.execPath, [cli, "verify-change", "--workspace", repo, "--changed-files"], {
    cwd: repo, encoding: "utf8",
  })
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.findings[0].code, "row-height")

  // Reference UiTest adapter extracts VERIKIT_UI_TRACE JSON lines
  const extracted = extractUiTrace("I/UiTest: start\nI/UiTest: VERIKIT_UI_TRACE:{\"scenario\":\"search\",\"all\":[\"a\"],\"matching\":[\"a\"],\"observed\":{\"initial\":[\"a\"]}}\n")
  assert.equal(extracted.scenario, "search")
})

test("SDK-root corroborates unannotated guides, indexes enums, and caches declarations", async t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-sdk-corroborate-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "kits"), { recursive: true })
  mkdirSync(join(dir, "api"), { recursive: true })
  mkdirSync(join(dir, "cache"), { recursive: true })
  writeFileSync(join(dir, "oh-uni-package.json"), JSON.stringify({ apiVersion: "22", path: "ets" }))
  writeFileSync(join(dir, "kits", "@kit.TestKit.d.ts"), "import hypium from '@ohos.hypium'; export { hypium };")
  writeFileSync(join(dir, "api", "@ohos.hypium.d.ts"), [
    "declare namespace hypium {",
    "  /** @since 9 */ function describe(name: string, fn: () => void): void;",
    "  /** @since 18 */ enum TestMode { /** @since 18 */ UNIT = 0, /** @since 20 */ UI = 1 }",
    "}",
    "export default hypium;",
  ].join("\n"))

  const sdk = { status: "resolved", sdkVersion: "22", compatibleSdkVersion: "12" }
  const enumRefs = await symbolReferences(dir, sdk, "Check hypium.TestMode and TestMode.UI.", ["test-kit"])
  assert.ok(enumRefs?.["test-kit"]?.length >= 1)

  const unannotatedHypium = "# 单元测试框架使用指导\n\n```ts\nimport { describe } from '@ohos/hypium';\n```\nRun unit tests.\n"
  const corroborated = await corroborateArticleApi(dir, sdk, "test-kit", unannotatedHypium)
  assert.equal(corroborated, "9")

  const prevSdk = process.env.VERIKIT_SDK_ROOT
  process.env.VERIKIT_SDK_ROOT = dir
  t.after(() => {
    if (prevSdk === undefined) delete process.env.VERIKIT_SDK_ROOT
    else process.env.VERIKIT_SDK_ROOT = prevSdk
  })
  const cacheDir = join(dir, "cache")
  const cache = new DocumentationCache(cacheDir)
  const url = "https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/hypium-guide.md"
  await cache.write({ url, title: "单元测试框架使用指导", content: unannotatedHypium, checkedAt: Date.now() })
  const adapted = await adaptDocumentation({
    directory: cacheDir,
    cache,
    sdk: { ...sdk, runtimeOS: "HarmonyOS", product: "default" },
    task: "Write Hypium unit tests",
    kits: ["test-kit"],
    refs: 3,
    fetched: {
      official_references: { "test-kit": [{ title: "单元测试框架使用指导", url, source: "cache", checked_at: new Date().toISOString() }] },
      documentation: { mode: "offline", bundled_fallback_kits: [] },
    },
  })
  assert.equal(adapted.documentation.adaptive_status, "ready")
  assert.equal(adapted.adaptive_kits["test-kit"]?.references[0]?.minimum_api, "9")
})

test("declarative contract permissions surface missing_permissions, micro_excerpts fit budget, and bilingual chains match", t => {
  const dir = mkdtempSync(join(tmpdir(), "verikit-perms-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "entry", "src", "main", "ets"), { recursive: true })
  writeFileSync(join(dir, "oh-package.json5"), '{ dependencies: { "@ohos/axios": "2.2.0" } }')
  writeFileSync(join(dir, "build-profile.json5"), "{ app: { products: [{ name: 'default', compileSdkVersion: 22, compatibleSdkVersion: 12, runtimeOS: 'HarmonyOS' }] } }")
  writeFileSync(join(dir, "entry", "src", "main", "module.json5"), JSON.stringify({
    module: {
      requestPermissions: [{ name: "ohos.permission.INTERNET" }],
      extensionAbilities: [{ name: "EntryForm", type: "form" }],
    },
  }))
  writeFileSync(join(dir, "entry", "src", "main", "ets", "Storage.ets"), "import { preferences } from '@kit.ArkData'\n")

  const routed = spawnSync(process.execPath, [cli, "route", "--workspace", dir, "--task", "Build a custom camera viewfinder to capture a new photo.", "--compose", "--deep", "--project"], {
    cwd: dir, encoding: "utf8", env: { ...process.env, VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(dir, "docs") },
  })
  assert.equal(routed.status, 0, routed.stderr)
  const routeOut = JSON.parse(routed.stdout)
  assert.deepEqual(routeOut.missing_permissions?.["camera-kit"], ["ohos.permission.CAMERA"])

  const docOut = JSON.parse(spawnSync(process.execPath, [cli, "doctor", "--workspace", dir], {
    cwd: dir, encoding: "utf8", env: { ...process.env, VERIKIT_DOCS_CACHE_DIR: join(dir, "docs"), VERIKIT_FEEDBACK_DIR: join(dir, "fb") },
  }).stdout)
  assert.deepEqual(docOut.workspace_profile.extension_abilities, ["form"])
  assert.deepEqual(docOut.workspace_profile.dependencies, ["@ohos/axios"])
  assert.equal(docOut.workspace_profile.storage_style, "preferences")

  // Budget-aware micro_excerpts
  const md = join(dir, "guide.md")
  writeFileSync(md, "# Preferences API\n\n```ts\nimport { preferences } from '@kit.ArkData'\n```\n")
  const ctx = automaticContext({
    routing: { status: "single_kit", relevant: true, directive: "Use arkdata" },
    bundle: ["arkdata"],
    adaptive_kits: { arkdata: { api_version: "22", skill_path: md, references: [{ local_path: md, title: "Preferences" }] } },
  })
  assert.match(ctx.micro_excerpts?.arkdata ?? "", /Preferences API/)

  // Bilingual + short acronym I/O chaining
  const chains = findLinearChains([
    { name: "camera-kit", combinedScore: 0.8, triggerScore: 0.8, bm25Score: 0.8, disqualified: false, trigger: { skillName: "camera-kit", score: 0.8, positiveHits: 1, totalPositive: 1, matchedClauses: [], negativeHits: [], disqualified: false }, skill: { name: "camera-kit", description: "", body: "", filePath: "", warnings: [], contract: { version: "1.0.0", use_when: [], postconditions: [], inputs: [], outputs: ["拍摄照片 URI 和像素图"] } } },
    { name: "image-kit", combinedScore: 0.7, triggerScore: 0.7, bm25Score: 0.7, disqualified: false, trigger: { skillName: "image-kit", score: 0.7, positiveHits: 1, totalPositive: 1, matchedClauses: [], negativeHits: [], disqualified: false }, skill: { name: "image-kit", description: "", body: "", filePath: "", warnings: [], contract: { version: "1.0.0", use_when: [], postconditions: [], inputs: ["输入像素图或 URI"], outputs: [] } } },
  ])
  assert.equal(chains.length, 1)
  assert.deepEqual(chains[0].skills.map(s => s.name), ["camera-kit", "image-kit"])
})
