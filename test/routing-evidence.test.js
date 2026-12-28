import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { automaticContext } from "../integrations/routing.js"
import { indexedRanker } from "../src/routing-index.ts"
import { restoreRankingText } from "../src/skill-description.ts"
import { kitExports, symbolReferences } from "../src/documentation/sdk-symbols.ts"
import { discoverSkillFiles, loadSidecarContracts, parseSkillFile, SkillRanker } from "@skillcontract/core"

const root = fileURLToPath(new URL("../", import.meta.url))

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "verikit-routing-experiment-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, "build-profile.json5"), "{ app: { products: [{ name:'default', targetSdkVersion:22, compatibleSdkVersion:12 }] } }")
  const invoke = (...args) => spawnSync(process.execPath, [join(root, "dist", "verikit-cli.js"), ...args],
    { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, VERIKIT_DOCS_CACHE_DIR: join(dir, "cache"),
      VERIKIT_DOCS_MODE: "offline", VERIKIT_FEEDBACK_DIR: join(dir, "choices") } })
  const route = (task, ...args) => JSON.parse(invoke("route", "--task=" + task, "--compose", "--deep", ...args).stdout)
  return { dir, invoke, route }
}

test("bundled and live rankers agree per Kit, including negative and multilingual triggers", async () => {
  const files = (await discoverSkillFiles([root])).sort()
  const skills = await Promise.all(files.map(async path => restoreRankingText(await parseSkillFile(path))))
  await loadSidecarContracts(skills, join(root, "dist/contracts"))
  const live = new SkillRanker(skills)
  const indexed = indexedRanker(JSON.parse(await readFile(join(root, "dist/routing-index.json"), "utf8")))
  for (const instruction of ["", "toString constructor __proto__", "读取文件并朗读文本，立即显示搜索结果。",
    "Add OCR and an HTTPS request. Turn the pages of an ebook.", "Use ArkUI and ArkData. Parse JSON in ArkTS."]) {
    const rank = engine => engine.rank({ instruction, files: [] }).map(({ skill, ...score }) => score)
    assert.deepEqual(rank(indexed), rank(live), instruction)
  }
})

test("multi-action choices retain common responsibilities and reject incomplete preferences", async t => {
  const { route } = await fixture(t)
  for (const [task, expected] of [
    ["Import tasks from a text file using a button.", ["arkui","core-file-kit"]],
    ["Make a button that opens the share sheet after the user confirms who they are using their fingerprint.",
      ["arkui","share-kit","user-authentication-kit"]],
    ["Add an ArkUI switch labeled Haptics. Turn off vibration feedback when I disable it.", ["arkui"]],
    ["Remember the Haptics switch with ArkData Preferences.", ["arkdata"]],
    ["Persist GPS location and pedometer steps to track a walking route.", ["arkdata","location-kit","sensor-service-kit"]],
    ["用系统文档选择器打开一份清单，把文件里的第一行复制到剪贴板。", ["basic-services-kit","core-file-kit"]],
  ]) {
    const r = route(task)
    assert.deepEqual(new Set(r.bundle), new Set(expected), task)
    assert.equal(r.coverage.blocked.length, 0)
    assert.ok(r.routing.confidence.score > 0)
  }
  const task = "Use ArkUI and choose ArkData or Core File Kit for local persistence."
  const first = route(task)
  assert.deepEqual(first.routing.choices, [["arkdata","arkui"],["core-file-kit","arkui"]])
  assert.equal(first.routing.confidence.band, "low")
  for (const kits of ["arkdata", "arkui,arkdata,core-file-kit"]) {
    assert.equal(route(task, "--kit", kits, "--remember").feedback.status, "unavailable")
  }
  assert.equal(route(task, "--kit", "arkui,arkdata", "--remember").feedback.status, "recorded")
  assert.equal(route(task).routing.status, "remembered")
})

test("a saved preference cannot omit an action, a shared prerequisite or an excluded requirement", async t => {
  const { route } = await fixture(t)
  const task = "Add a button that opens the system share sheet after a fingerprint check."
  for (const kits of ["arkui", "arkui,share-kit", "share-kit,user-authentication-kit"]) {
    assert.equal(route(task, "--kit", kits, "--remember").feedback.status, "unavailable", kits)
  }
  const bundle = ["arkui", "share-kit", "user-authentication-kit"]
  assert.equal(route(task, "--kit", bundle.join(","), "--remember").feedback.status, "recorded")
  assert.deepEqual(route(task).bundle, bundle)
  const denied = task + " Do not use User Authentication Kit."
  assert.equal(route(denied, "--kit", "arkui,share-kit", "--remember").feedback.status, "unavailable")
  const result = route(denied)
  assert.equal(result.routing.status, "clarify")
  assert.ok(result.coverage.missing.includes("user-authentication-kit"))
  assert.deepEqual(result.coverage.blocked, ["user-authentication-kit"])
  assert.deepEqual(result.deep_references, {})
  assert.equal(result.feedback_scope, undefined)
  const nested = "Add a button. Ask me whether to open the share sheet directly or after a fingerprint check."
  for (const kits of [bundle.slice(0, 2), bundle]) {
    assert.equal(route(nested, "--kit", kits.join(","), "--remember").feedback.status, "recorded")
    assert.deepEqual(route(nested).bundle, kits)
  }
  assert.equal(route(nested, "--kit", "arkui,user-authentication-kit", "--remember").feedback.status, "unavailable")
  assert.deepEqual(route(nested).bundle, bundle)
  const calendar = "Write an event to the system calendar."
  assert.equal(route(calendar, "--kit", "calendar-kit", "--remember").feedback.status, "unavailable")
})

test("independent menu options cannot veto one another through global catalog triggers", async t => {
  const { route } = await fixture(t)
  const result = route("Add a Calendar button. Ask me whether to create an event in the system calendar or scan a QR code.")
  assert.deepEqual(result.routing.choices, [["calendar-kit", "arkui"], ["scan-kit", "arkui"]])
  assert.deepEqual(result.coverage.required, ["arkui"])
  const transport = route("Make an HTTP GET request and render a JSON list.")
  assert.deepEqual(transport.routing.choices, [["network-kit", "arkui"], ["remote-communication-kit", "arkui"]])
  assert.deepEqual(transport.coverage.required, ["arkui"])
  assert.deepEqual(transport.deep_references, {})
})

test("SDK declarations require an exact version, verified exports and supported overloads", async t => {
  const { dir, route, invoke } = await fixture(t)
  const sdk = { status: "resolved", sdkVersion: "22", compatibleSdkVersion: "12" }
  const module = "@kit.ArkData"
  for (const name of ["kits","api"]) await mkdir(join(dir,name))
  await writeFile(join(dir,"oh-uni-package.json"), JSON.stringify({ apiVersion: "22", path: "ets" }))
  await writeFile(join(dir,"kits",module + ".d.ts"), "import preferences from '@ohos.data.preferences'; export {preferences};")
  const path = join(dir,"api","@ohos.data.preferences.d.ts")
  await writeFile(path, [
    "declare namespace preferences {",
    "/** @since 9 */ function getPreferences(name: string): Promise<Preferences>;",
    "/** @since 18 */ function getPreferences(opts: Options): Promise<Preferences>;",
    "/** @since 23 */ function getPreferences(future: string): number;",
    "/** @since 12 @systemapi */ function getPreferences(internal: string): void;",
    "function getPreferences(undated: string): number;",
    "namespace agent { /** @since 14 */ function create(nested: boolean): number; }",
    "} export default preferences;",
  ].join("\n"))
  const task = "Use preferences.getPreferences in ArkData."
  assert.deepEqual(await kitExports(dir, module, sdk), new Set(["preferences"]))
  assert.equal(await kitExports(dir, "@kit.../ArkData", sdk), undefined)
  assert.equal(await symbolReferences(dir, { ...sdk, sdkVersion: "18" }, task, ["arkdata"]), undefined)
  assert.equal(await symbolReferences(dir, sdk, "preferences.create", ["arkdata"]), undefined)
  const nested = await symbolReferences(dir, sdk, "preferences.agent.create", ["arkdata"])
  assert.equal(nested.arkdata[0].symbol, "preferences.agent.create")
  const out = route(task, "--sdk-root", dir)
  const rows = out.sdk_symbols.arkdata[0].overloads
  assert.deepEqual(rows.map(r => r.since), ["9","18"])
  assert.equal(rows[1].check_runtime_guards, true)
  const inventory = JSON.parse(invoke("docs-coverage").stdout)
  assert.equal(inventory.target.api, "22")
  assert.equal(inventory.kits.find(row => row.kit === "arkdata").freshness, "missing")
  assert.deepEqual(inventory.queued, [])
  assert.equal(invoke("docs-coverage", "--prefetch").status, 1)
  assert.equal(invoke("docs-coverage", "--prefetch", "false").status, 1)
})

test("session reuse keeps actionable paths and guards, and never crosses a workspace or agent", async t => {
  const { dir } = await fixture(t)
  const env = { VERIKIT_CONTEXT_DIR: dir, VERIKIT_CONTEXT: "", VERIKIT_CONTEXT_REUSE: "", VERIKIT_CONTEXT_BYTES: "4096" }
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key]
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original })
    process.env[key] = value
  }
  const scope = { session: "secret session", agent: "opencode", workspace: dir, message: "1" }
  const r = { routing: { status: "single_kit", relevant: true }, bundle: ["arkdata"],
    evidence: [{ kit: "arkdata", reason: "private reason" }], workspace_sdk: { api_version: "22" },
    adaptive_kits: { arkdata: { references: [{ local_path: "v1.md", url: "https://example.com", title: "Title", check_runtime_guards: true }] } } }
  const first = automaticContext(r, scope)
  assert.equal(first.reuse, undefined)
  assert.deepEqual(automaticContext(r, scope), first)
  const again = automaticContext(r, { ...scope, message: "2" })
  assert.equal(again.reuse, true)
  assert.deepEqual(again.adaptive_kits.arkdata.references, [{local_path:"v1.md", check_runtime_guards:true}])
  assert.ok(JSON.stringify(again).length < JSON.stringify(first).length)
  for (const change of [{ agent: "codex" }, { session: "B" }, { workspace: dir + "/other" }]) {
    assert.equal(automaticContext(r, { ...scope, ...change, message:"3" }).reuse, undefined)
  }
  r.adaptive_kits.arkdata.references[0].local_path = "v2.md"
  assert.equal(automaticContext(r, { ...scope, message: "4" }).reuse, undefined)
  for (const file of await readdir(join(dir, "context-v1"))) {
    assert.doesNotMatch(await readFile(join(dir,"context-v1",file),"utf8"), /session|reason|arkdata|v2\.md/)
  }
  process.env.VERIKIT_CONTEXT_BYTES = "512"
  r.ui_checks = { required: "test both rows ".repeat(48) }
  const short = automaticContext(r)
  assert.equal(short.budget_exceeded, true)
  assert.deepEqual(short.ui_checks, r.ui_checks)
})

test("prefetch scans production calls, skips tests and sends only a catalog identifier to the worker", async t => {
  const { dir } = await fixture(t)
  const { coverageInventory } = await import("../src/documentation/inventory.ts")
  const { discoverWorkspaceSdk } = await import("../src/documentation/workspace-sdk.ts")
  const previous = process.env.VERIKIT_DOCS_CACHE_DIR
  t.after(() => {
    if (previous === undefined) delete process.env.VERIKIT_DOCS_CACHE_DIR
    else process.env.VERIKIT_DOCS_CACHE_DIR = previous
  })
  process.env.VERIKIT_DOCS_CACHE_DIR = join(dir, "docs")
  for (const [folder, content] of [
    ["main", "import { preferences } from '@kit.ArkData'\npreferences.getPreferences('private-database-name')"],
    ["ohosTest", "import { http } from '@kit.NetworkKit'\nhttp.createHttp()"],
  ]) {
    const path = join(dir,"entry","src",folder,"ets")
    await mkdir(path,{ recursive:true })
    await writeFile(join(path,"PrivatePage.ets"),content)
  }
  const entry = join(dir,"probe.mjs")
  await writeFile(entry, "import { writeFileSync } from 'node:fs';writeFileSync(new URL('payload',import.meta.url),process.argv[3])")
  const calls = []
  const inventory = await coverageInventory(await discoverWorkspaceSdk(dir), new Set(["arkdata","network-kit"]),entry,true,
    async (kit,symbols) => { calls.push([kit,symbols]);return 4 })
  assert.deepEqual(calls,[["arkdata",["getPreferences"]]])
  assert.deepEqual(inventory.queued,["arkdata"])
  let payload
  for (let i=0;i<100 && !payload;i++) {
    await new Promise(resolve => setTimeout(resolve,25))
    payload = await readFile(join(dir,"payload"),"utf8").catch(() => undefined)
  }
  assert.ok(payload)
  assert.deepEqual(JSON.parse(payload).referenceIndices,[4])
  assert.doesNotMatch(payload,/PrivatePage|private-database-name|getPreferences/)
})
