import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { DocumentationCache } from "../src/documentation/cache.ts"
import { adaptDocumentation, readCachedAdaptiveDocumentation, refreshCachedKit } from "../src/documentation/adaptive.ts"
import { HUAWEI_INDEX_URL } from "../src/documentation/huawei.ts"
import { rebuildKit } from "../src/documentation/kit-build.ts"
import { officialDocumentation } from "../src/documentation/runtime.ts"
import { discoverWorkspaceSdk } from "../src/documentation/workspace-sdk.ts"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const apiUrl = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"
const guideUrl = "https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/data-persistence-by-preferences.md"
const markdown = [
  "# @ohos.data.preferences (User Preferences)",
  "The initial APIs of this module are supported since API version 9.",
  "",
  "## getPreferences",
  "Create the Preferences instance.",
  "",
  "| options | [Options](#options10) | Preserve the store name。dataGroupId和storageType为可选字段。 |",
  "",
  "## Options^10+^",
  "| Name | Description |",
  "| --- | --- |",
  "| name | Store name. |",
  "| storageType^18+^ | Optional storage mode. |",
  "",
  "## StorageType^18+^",
  "Storage format.",
].join("\n")

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "verikit-adaptive-"))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const cacheRoot = join(temp, "cache")
  const cache = new DocumentationCache(cacheRoot)
  const environment = {}
  function createWorkspace(name, products) {
    const root = join(temp, name)
    const nested = join(root, "entry", "src", "main")
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(root, "build-profile.json5"), JSON.stringify({ app: { products } }))
    writeFileSync(join(root, "entry", "build-profile.json5"), "{ apiType: 'stageMode', targets: [] }")
    return nested
  }
  function route(workspace, ...options) {
    const result = spawnSync(process.execPath, [
      cli, "route", "--task", "Use ArkData Preferences for local settings in an ArkTS app.",
      "--deep", "--kit", "arkdata", "--docs", "offline", "--workspace", workspace, ...options,
    ], {
      encoding: "utf8",
      env: { ...process.env, VERIKIT_DOCS_CACHE_DIR: cacheRoot, VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "", ...environment },
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { cache, createWorkspace, environment, route, temp }
}

const api12 = { name: "legacy", compileSdkVersion: "5.0.0(12)", compatibleSdkVersion: "5.0.0(12)", runtimeOS: "HarmonyOS" }
const api18 = { name: "modern", compileSdkVersion: "5.1.0(18)", compatibleSdkVersion: "5.0.0(12)", runtimeOS: "HarmonyOS" }

function readApi(kit) {
  const ref = kit.references.find(value => value.url === apiUrl)
  assert.ok(ref, "projected Preferences API should be ranked")
  return readFileSync(ref.local_path, "utf8")
}

test("the same official article rebuilds different Kits for different workspace APIs offline", async t => {
  const f = fixture(t)
  await f.cache.write({ url: apiUrl, content: markdown, title: "User Preferences", checkedAt: Date.now() - 100 })
  const oldWorkspace = f.createWorkspace("old app", [api12])
  const newWorkspace = f.createWorkspace("new app", [api18])
  const old = f.route(oldWorkspace)
  const modern = f.route(newWorkspace)
  assert.equal(old.workspace_sdk.api_version, "12")
  assert.equal(modern.workspace_sdk.api_version, "18")
  assert.equal(modern.workspace_sdk.minimum_api, "12")
  assert.deepEqual(old.official_references, {})
  assert.equal(old.documentation.adaptive_status, "ready")
  assert.equal(old.adaptive_kits.arkdata.api_version, "12")
  assert.equal(modern.adaptive_kits.arkdata.api_version, "18")
  assert.equal(old.adaptive_kits.arkdata.references[0].check_runtime_guards, undefined)
  assert.equal(modern.adaptive_kits.arkdata.references[0].check_runtime_guards, true)
  assert.equal(modern.adaptive_kits.arkdata.references[0].highest_annotated_api, "18")
  assert.notEqual(old.adaptive_kits.arkdata.skill_path, modern.adaptive_kits.arkdata.skill_path)
  assert.doesNotMatch(readApi(old.adaptive_kits.arkdata), /storageType|StorageType/)
  assert.match(readApi(old.adaptive_kits.arkdata), /Preserve the store name。dataGroupId为可选字段。/)
  assert.match(readApi(modern.adaptive_kits.arkdata), /dataGroupId和storageType为可选字段。/)
  assert.equal(f.route(oldWorkspace).adaptive_kits.arkdata.skill_path, old.adaptive_kits.arkdata.skill_path)

  await f.cache.write({ url: apiUrl, content: markdown + "\nRevised upstream examples.\n", title: "User Preferences", checkedAt: Date.now() })
  assert.equal(f.route(oldWorkspace).adaptive_kits.arkdata.skill_path, old.adaptive_kits.arkdata.skill_path)
  assert.notEqual(f.route(newWorkspace).adaptive_kits.arkdata.skill_path, modern.adaptive_kits.arkdata.skill_path)
  await f.cache.write({
    url: apiUrl,
    content: markdown.replace("Create the Preferences instance.", "Revised upstream examples."),
    title: "User Preferences",
    checkedAt: Date.now(),
  })
  const rebuilt = f.route(oldWorkspace).adaptive_kits.arkdata
  assert.notEqual(rebuilt.skill_path, old.adaptive_kits.arkdata.skill_path)
  assert.equal(rebuilt.api_version, "12")
  assert.match(readApi(rebuilt), /Revised upstream examples/)
  assert.doesNotMatch(readApi(old.adaptive_kits.arkdata), /Revised upstream examples/)
})

test("cold offline routes filter bundled ArkTS Preferences examples without changing newer APIs or native guides", t => {
  const f = fixture(t)
  const legacy = f.createWorkspace("legacy", [api12])
  const result = f.route(legacy)
  assert.equal(result.documentation.cache_status, "miss")
  assert.deepEqual(result.documentation.missing_topics, { arkdata: ["Preferences"] })
  const ref = result.deep_references.arkdata[0]
  assert.equal(ref.path, undefined)
  assert.equal(ref.compatibility, "filtered-bundle")
  assert.equal(ref.api_version, "12")
  const content = readFileSync(ref.local_path, "utf8")
  assert.doesNotMatch(content, /GSKV|storageType|HW-CC-Sign/i)
  assert.match(content, /getPreferencesSync/)
  assert.match(content, /dataPreferences\.flush/)
  assert.equal(content.match(/let observer =/g)?.length, 1)
  assert.equal(f.route(legacy).deep_references.arkdata[0].local_path, ref.local_path)
  for (const api of [18, 22]) {
    const modern = f.createWorkspace("modern " + api, [{ ...api18, compileSdkVersion: api }])
    const first = f.route(modern).deep_references.arkdata[0]
    const path = join(dirname(cli), "..", "skills", "arkdata", first.path)
    assert.match(readFileSync(path, "utf8"), /preferences\.StorageType\.GSKV/)
  }
  const native = f.route(legacy, "--task", "Use native C++ Preferences for local settings.").deep_references.arkdata[0]
  assert.match(native.path, /C_C\+\+/)
  // A cache failure should never restore the unsafe original relative path.
  f.environment.VERIKIT_DOCS_CACHE_DIR = join(f.temp, "not-a-directory")
  writeFileSync(f.environment.VERIKIT_DOCS_CACHE_DIR, "read only")
  const degraded = f.route(legacy)
  assert.equal(degraded.documentation.adaptive_status, "bundled-fallback")
  assert.ok(!degraded.deep_references.arkdata.some(item => item.title === ref.title))
})

test("an ambiguous product and an unannotated guide preserve the bundled fallback", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("multiple products", [api12, api18])
  await f.cache.write({
    url: guideUrl,
    content: "# Preferences\n\nA general guide without an established API baseline.\n",
    checkedAt: Date.now(),
  })
  const ambiguous = f.route(workspace)
  assert.equal(ambiguous.workspace_sdk.status, "ambiguous")
  assert.deepEqual(ambiguous.adaptive_kits, {})
  assert.deepEqual(ambiguous.official_references, {})
  assert.deepEqual(ambiguous.documentation.bundled_fallback_kits, ["arkdata"])
  const selected = f.route(workspace, "--product", "legacy")
  assert.equal(selected.workspace_sdk.api_version, "12")
  assert.equal(selected.documentation.adaptive_status, "bundled-fallback")
  assert.equal(selected.documentation.unverified_articles.arkdata, 1)
  assert.ok(selected.deep_references.arkdata.length > 0)
})

test("auto returns the stale exact Kit before a detached worker publishes fresh references", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("old app", [api12])
  await f.cache.write({
    url: apiUrl,
    content: markdown,
    title: "User Preferences",
    checkedAt: Date.now() - 48 * 60 * 60 * 1_000,
  })
  const stale = f.route(workspace).adaptive_kits.arkdata
  const log = join(f.temp, "requests.jsonl")
  const release = join(f.temp, "release")
  const preload = join(f.temp, "fetch.mjs")
  const freshBody = markdown.replace("Create the Preferences instance.", "Create a refreshed Preferences instance.")
  writeFileSync(preload, `
    import { appendFileSync, existsSync } from "node:fs"
    import { setTimeout as delay } from "node:timers/promises"
    globalThis.fetch = async (url, { signal }) => {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ command: process.argv[2], url }) + "\\n")
      if (process.argv[2] !== "__refresh-docs" || url !== ${JSON.stringify(apiUrl)}) {
        throw new TypeError("Unexpected request")
      }
      while (!existsSync(${JSON.stringify(release)})) await delay(10, undefined, { signal })
      return new Response(${JSON.stringify(freshBody)}, { headers: { "content-type": "text/markdown" } })
    }
  `)
  f.environment.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`

  assert.equal(f.route(workspace).adaptive_kits.arkdata.skill_path, stale.skill_path)
  assert.equal(existsSync(log), false)
  const immediate = f.route(workspace, "--docs", "auto")
  assert.equal(immediate.documentation.cache_status, "stale-cache")
  assert.equal(immediate.adaptive_kits.arkdata.skill_path, stale.skill_path)
  assert.doesNotMatch(readApi(stale), /refreshed Preferences instance/)
  writeFileSync(release, "")

  // Observe publication directly. An offline route also knows how to build
  // from raw docs and would otherwise hide a failure in the detached worker.
  const generation = dirname(stale.skill_path)
  const pointer = join(dirname(generation), "current.json")
  const oldGeneration = basename(generation)
  const until = Date.now() + 6_000
  while (Date.now() < until && JSON.parse(readFileSync(pointer, "utf8")).generation === oldGeneration) await delay(20)
  assert.notEqual(JSON.parse(readFileSync(pointer, "utf8")).generation, oldGeneration)
  assert.ok(existsSync(log))
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map(JSON.parse), [{ command: "__refresh-docs", url: apiUrl }])

  const cached = f.route(workspace, "--docs", "auto")
  assert.equal(cached.documentation.cache_status, "fresh-cache")
  assert.notEqual(cached.adaptive_kits.arkdata.skill_path, stale.skill_path)
  assert.match(readApi(cached.adaptive_kits.arkdata), /refreshed Preferences instance/)
  assert.equal(f.route(workspace).adaptive_kits.arkdata.skill_path, cached.adaptive_kits.arkdata.skill_path)
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1)
})

test("a cached topic match does not mask missing topics or a different SDK", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("old app", [api12])
  await f.cache.write({ url: apiUrl, content: markdown, title: "User Preferences", checkedAt: Date.now() })
  assert.equal(f.route(workspace).documentation.adaptive_status, "ready")
  const input = {
    directory: join(f.temp, "cache"),
    sdk: await discoverWorkspaceSdk(workspace),
    task: "Use ArkData Preferences in ArkTS",
    kits: ["arkdata"],
    refs: 5,
  }
  assert.equal((await readCachedAdaptiveDocumentation(input)).result.documentation.cache_status, "fresh-cache")
  assert.equal(await readCachedAdaptiveDocumentation({
    ...input, task: "Use ArkData Preferences for theme settings and a relational database (RDB) to store Todo items.",
  }), undefined)
  const other = f.createWorkspace("new app", [api18])
  assert.equal(await readCachedAdaptiveDocumentation({ ...input, sdk: await discoverWorkspaceSdk(other) }), undefined)
})

test("an unrelated adaptive snapshot preserves bundled fallback in every documentation mode", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("API 22 app", [{ ...api18, name: "api22", compileSdkVersion: 22 }])
  const sdk = await discoverWorkspaceSdk(workspace)
  const directory = join(f.temp, "cache")
  const task = "Use ArkData relational database and SQLite queries for invoices."
  const input = { directory, cache: f.cache, sdk, task, kits: ["arkdata"], refs: 5 }
  const built = await rebuildKit({
    directory, kit: "arkdata",
    target: { api: "22", minApi: "12", runtime: "HarmonyOS", product: "api22", compileApi: "22" },
    documents: [{
      url: apiUrl, title: "User Preferences", markdown, compatibility: "projected", checkedAt: Date.now(),
    }],
  })
  assert.ok(built)
  assert.equal(await f.cache.read(apiUrl), undefined)
  assert.equal(await readCachedAdaptiveDocumentation(input), undefined)
  for (const mode of ["offline", "auto", "refresh"]) {
    const fetched = await officialDocumentation({
      mode, task, refsByKit: { arkdata: [] }, cache: f.cache, sdkScoped: true,
      fetchResource: async () => { throw new TypeError("Network unavailable") },
    })
    const result = await adaptDocumentation({ ...input, fetched })
    assert.equal(result.documentation.mode, mode)
    assert.equal(result.documentation.adaptive_status, "bundled-fallback")
    assert.deepEqual(result.documentation.bundled_fallback_kits, ["arkdata"])
    assert.deepEqual(Object.keys(result.adaptive_kits), [])
  }

  const fallback = f.route(workspace, "--task", task)
  assert.equal(fallback.documentation.adaptive_status, "bundled-fallback")
  assert.deepEqual(fallback.adaptive_kits, {})
  assert.match(fallback.deep_references.arkdata[0].title, /relational|关系型数据库/i)
})

test("partial adaptive coverage retains matching references and advertises bundled fallback", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("API 12 app", [api12])
  await f.cache.write({ url: apiUrl, content: markdown, title: "用户首选项", checkedAt: Date.now() })
  assert.equal(f.route(workspace).documentation.adaptive_status, "ready")
  const missingTopic = f.route(workspace, "--task", "Use ArkData Preferences and a relational database (RDB) to store Todo items.")
  assert.equal(missingTopic.documentation.adaptive_status, "partial")
  assert.deepEqual(missingTopic.documentation.bundled_fallback_kits, ["arkdata"])
  assert.deepEqual(missingTopic.documentation.missing_topics, { arkdata: ["RelationalStore"] })
  assert.deepEqual(missingTopic.adaptive_kits.arkdata.references.map(ref => ref.url), [apiUrl])

  const missingKit = f.route(workspace, "--kit", "arkdata,crypto-architecture-kit", "--task", "Use ArkData Preferences and verify a cryptographic signature.")
  assert.equal(missingKit.documentation.adaptive_status, "partial")
  assert.deepEqual(missingKit.documentation.bundled_fallback_kits, ["crypto-architecture-kit"])
  assert.deepEqual(Object.keys(missingKit.adaptive_kits), ["arkdata"])

  const partial = f.route(workspace, "--kit", "arkdata,arkui", "--task",
    "Remember the filter with getPreferencesSync and add a Search box to a list in ArkUI.")
  assert.deepEqual(partial.documentation.bundled_fallback_kits, ["arkui"])
  assert.deepEqual(partial.documentation.missing_topics, { arkui: ["List", "Search"] })
  assert.equal(partial.documentation.cache_status, "fresh-cache")
  assert.equal(partial.adaptive_kits.arkdata.references[0].url, apiUrl)
})

test("unchanged projections avoid rebuilding and newer incompatible evidence retires the old Kit offline", async t => {
  const f = fixture(t)
  const directory = join(f.temp, "cache")
  const workspace = f.createWorkspace("legacy", [api12])
  const title = "User Preferences"
  await f.cache.write({ url: apiUrl, content: markdown, title, checkedAt: Date.now() - 1_000 })
  const first = f.route(workspace).adaptive_kits.arkdata
  const task = "Use ArkData Preferences"
  const fetched = await officialDocumentation({ mode: "offline", task, refsByKit: { arkdata: [] }, cache: f.cache, sdkScoped: true })
  const unchanged = await adaptDocumentation({
    directory, sdk: await discoverWorkspaceSdk(workspace), task, kits: ["arkdata"], refs: 2, fetched,
    cache: { read: async () => assert.fail("An unchanged article should not be read and projected again") },
  })
  assert.equal(unchanged.adaptive_kits.arkdata.skill_path, first.skill_path)
  await f.cache.write({
    url: apiUrl, content: markdown.replace("since API version 9", "since API version 18"), title, checkedAt: Date.now(),
  })
  const incompatible = f.route(workspace)
  assert.equal(incompatible.documentation.adaptive_status, "bundled-fallback")
  assert.deepEqual(incompatible.adaptive_kits, {})
  assert.ok(existsSync(first.skill_path), "previously emitted paths should remain readable")
  assert.equal(await readCachedAdaptiveDocumentation({
    directory, sdk: await discoverWorkspaceSdk(workspace), task, kits: ["arkdata"], refs: 2,
  }), undefined)
})

test("the worker fills a missing topic while keeping the current Preferences projection", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("legacy", [api12])
  const directory = join(f.temp, "cache")
  await f.cache.write({ url: apiUrl, content: markdown, title: "User Preferences", checkedAt: Date.now() })
  const built = f.route(workspace).adaptive_kits.arkdata
  const { target } = JSON.parse(readFileSync(built.manifest_path, "utf8"))
  const rdbUrl = apiUrl.replace("preferences.md", "relationalstore.md")
  const requests = []
  t.mock.method(globalThis, "fetch", async url => {
    requests.push(url)
    if (url !== rdbUrl) throw new TypeError("unavailable")
    return new Response("# @ohos.data.relationalStore\n本模块首批接口从API version 9开始支持。\n## getRdbStore\nCreate a relational store.\n", {
      headers: { "content-type": "text/markdown" },
    })
  })
  const task = "Use ArkData Preferences and a relational database in ArkTS"
  const seed = f.route(workspace, "--task", task, "--refs", "2").deep_references.arkdata
  await refreshCachedKit({ directory, kit: "arkdata", target, urls: [] }, seed)
  assert.deepEqual(requests.filter(url => url.endsWith(".md")), [rdbUrl])
  const hit = await readCachedAdaptiveDocumentation({
    directory, sdk: await discoverWorkspaceSdk(workspace), task, kits: ["arkdata"], refs: 2,
  })
  assert.deepEqual(hit.result.adaptive_kits.arkdata.references.map(ref => ref.url).sort(), [apiUrl, rdbUrl].sort())
  assert.doesNotMatch(readApi(hit.result.adaptive_kits.arkdata), /storageType/)
})

test("a compatible replacement retires a missing reference even after raw cache eviction", async t => {
  const f = fixture(t)
  const directory = join(f.temp, "cache")
  const workspace = f.createWorkspace("old app", [api12])
  const title = "@ohos.data.preferences (User Preferences)"
  await f.cache.write({ url: apiUrl, content: markdown, title, checkedAt: Date.now() })
  const previous = f.route(workspace).adaptive_kits.arkdata
  const { target } = JSON.parse(readFileSync(previous.manifest_path, "utf8"))
  const rawFile = `doc-v1-${createHash("sha256").update(apiUrl).digest("hex")}.json`
  rmSync(join(directory, rawFile))

  const host = "https://developer.huawei.com/consumer/cn"
  const guides = host + "/llms/docs-capabilities.txt"
  const refs = host + "/llms/docs-references.txt"
  const moved = host + "/doc/doccenter-references/api/user-preferences-reference.md"
  const pages = new Map([
    [HUAWEI_INDEX_URL, `# Root\n- [Guides](${guides})\n- [API Reference](${refs})\n`],
    [guides, `# Guides\n- [Guides-ArkData-Preferences](${moved}): Preferences\n`],
    [refs, `# API Reference\n- [Reference-ArkData-Preferences](${moved}): Preferences\n`],
    [moved, markdown],
  ])
  t.mock.method(globalThis, "fetch", async url => {
    const text = pages.get(url)
    return text ? new Response(text, { headers: { "content-type": "text/markdown" } })
      : new Response(null, { status: 410 })
  })

  await refreshCachedKit({ directory, kit: "arkdata", target, urls: [apiUrl] })
  const result = await readCachedAdaptiveDocumentation({
    directory, sdk: await discoverWorkspaceSdk(workspace), task: "Use ArkData Preferences in ArkTS",
    kits: ["arkdata"], refs: 5,
  })
  const current = result.result.adaptive_kits.arkdata
  assert.notEqual(current.skill_path, previous.skill_path)
  assert.deepEqual(current.references.map(ref => ref.url), [moved])
  assert.ok(existsSync(previous.skill_path))
})

test("an API override keeps mixed-runtime workspaces ambiguous until a product is chosen", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("mixed runtimes", [
    { ...api12, name: "harmony", compileSdkVersion: 22 },
    { ...api12, name: "open", compileSdkVersion: 22, runtimeOS: "OpenHarmony" },
  ])
  await f.cache.write({ url: apiUrl, content: markdown, title: "User Preferences", checkedAt: Date.now() })

  const ambiguous = f.route(workspace, "--api-version", "22")
  assert.equal(ambiguous.workspace_sdk.status, "ambiguous")
  assert.deepEqual(ambiguous.workspace_sdk.products, ["harmony", "open"])
  assert.equal(ambiguous.documentation.adaptive_status, "ambiguous")
  assert.deepEqual(ambiguous.adaptive_kits, {})

  const open = f.route(workspace, "--product", "open", "--api-version", "22")
  assert.equal(open.workspace_sdk.runtime, "OpenHarmony")
  assert.equal(open.documentation.adaptive_status, "unsupported-runtime")
  assert.deepEqual(open.adaptive_kits, {})

  const harmony = f.route(workspace, "--product", "harmony", "--api-version", "22")
  assert.equal(harmony.workspace_sdk.runtime, "HarmonyOS")
  assert.equal(harmony.adaptive_kits.arkdata.api_version, "22")
})

test("a cold automatic prompt serves the fallback before an isolated worker warms the SDK cache", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("private project", [api12])
  const log = join(f.temp, "requests")
  const release = join(f.temp, "release")
  const preload = join(f.temp, "fetch.mjs")
  writeFileSync(preload, `
    import { appendFileSync, existsSync } from "node:fs"
    import { setTimeout as delay } from "node:timers/promises"
    globalThis.fetch = async (url, { signal }) => {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), url }) + "\\n")
      if (process.argv[2] !== "__refresh-docs" || url !== ${JSON.stringify(apiUrl)}) throw new TypeError()
      while (!existsSync(${JSON.stringify(release)})) await delay(10, undefined, { signal })
      return new Response(${JSON.stringify(markdown)}, { headers: { "content-type": "text/markdown" } })
    }
  `)
  f.environment.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`
  const offline = f.route(workspace, "--interactive")
  assert.equal(offline.documentation.background_refresh, undefined)
  assert.equal(existsSync(log), false)
  const first = f.route(workspace, "--interactive", "--docs", "auto")
  assert.equal(first.documentation.mode, "auto")
  assert.deepEqual(first.documentation.bundled_fallback_kits, ["arkdata"])
  assert.deepEqual(first.documentation.background_refresh, ["arkdata"])
  writeFileSync(release, "")
  const until = Date.now() + 6_000
  let cached
  while (Date.now() < until && !cached) {
    await delay(40)
    cached = await readCachedAdaptiveDocumentation({
      directory: join(f.temp, "cache"), sdk: await discoverWorkspaceSdk(workspace),
      task: "Use ArkData Preferences", kits: ["arkdata"], refs: 3,
    })
  }
  assert.equal(cached?.result.documentation.cache_status, "fresh-cache")
  const requests = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
  assert.ok(requests.length > 0)
  for (const { args } of requests) {
    assert.equal(args[0], "__refresh-docs")
    assert.doesNotMatch(args[1], /private project|local settings|Preferences/)
    assert.ok(JSON.parse(args[1]).referenceIndices.length)
  }
  assert.doesNotMatch(readApi(f.route(workspace).adaptive_kits.arkdata), /storageType/)
})

test("automatic routing shares the article budget across stale projections and missing Kits", async t => {
  const f = fixture(t)
  const workspace = f.createWorkspace("mixed cache", [api12])
  // No built Kit yet. The foreground can project this expired raw snapshot
  // while two other Kits have only bundled material.
  await f.cache.write({
    url: apiUrl, title: "User Preferences", content: markdown,
    checkedAt: Date.now() - 48 * 60 * 60 * 1_000,
  })
  const preload = join(f.temp, "fetch.mjs")
  writeFileSync(preload, `
    globalThis.fetch = async url => {
      if (process.argv[2] !== "__refresh-docs" || url !== ${JSON.stringify(apiUrl)}) throw new TypeError()
      return new Response(${JSON.stringify(markdown)}, { headers: { "content-type": "text/markdown" } })
    }
  `)
  f.environment.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`
  const selected = ["arkdata", "arkui", "notification-kit"]
  const first = f.route(workspace, "--interactive", "--docs", "auto", "--kit", selected.join(","),
    "--task", "Use ArkData Preferences for local settings and add an ArkUI button for a notification.")
  assert.equal(first.documentation.adaptive_status, "partial")
  assert.equal(first.documentation.cache_status, "stale-cache")
  assert.deepEqual(first.documentation.stale_kits, ["arkdata"])
  assert.deepEqual(first.documentation.bundled_fallback_kits, selected.slice(1))
  assert.deepEqual(first.documentation.background_refresh, selected)
  assert.equal(first.adaptive_kits.arkdata.references[0].url, apiUrl)
  const leases = join(f.temp, "cache", "background-refresh", "v1")
  const until = Date.now() + 6_000
  let completed = []
  while (Date.now() < until && completed.length < selected.length) {
    await delay(30)
    completed = readdirSync(leases, { recursive: true }).filter(path => basename(path).startsWith("cooldown-"))
  }
  const jobs = completed.map(path => JSON.parse(readFileSync(join(leases, path), "utf8")))
  assert.equal(jobs.length, selected.length)
  assert.deepEqual(jobs.find(job => job.kit === "arkdata").urls, [apiUrl])
  assert.equal(jobs.reduce((sum, job) => sum + job.urls.length + (job.referenceIndices?.length ?? 0), 0), 3)
})
