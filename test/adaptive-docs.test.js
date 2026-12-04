import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { DocumentationCache } from "../src/documentation/cache.ts"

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
      env: { ...process.env, VERIKIT_DOCS_CACHE_DIR: cacheRoot, VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "" },
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { cache, createWorkspace, route }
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
