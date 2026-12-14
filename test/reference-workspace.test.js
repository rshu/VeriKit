import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { referenceTaskForWorkspace } from "../src/reference-ranking.ts"
import { readCachedAdaptiveDocumentation } from "../src/documentation/adaptive.ts"
import { rebuildKit } from "../src/documentation/kit-build.ts"
import { matchesCachedArticle, selectOfficialArticles } from "../src/documentation/sources.ts"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const preferences = "Use ArkData Preferences to remember the Show Completed toggle on the ToDoList page."
const search = "Use ArkUI to add a search box to the ToDoList page."
const prefix = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/"

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "verikit-arkts-references-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "entry/src/main/ets/pages"), { recursive: true })
  writeFileSync(join(root, "build-profile.json5"), "{ app: { targetSdkVersion: 22 } }")
  return root
}

test("the workspace selects ArkTS Preferences and declarative controls without overriding explicit API requests", t => {
  const root = workspace(t)
  function top(task, kit = "arkui") {
    const out = JSON.parse(execFileSync(process.execPath, [
      cli, "route", "--deep", "--kit", kit, "--task", task,
      "--workspace", join(root, "entry"), "--docs", "offline",
    ], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, VERIKIT_DOCS_CACHE_DIR: join(root, "cache") } }))
    assert.equal(out.task, task)
    return out.deep_references[kit][0]?.title
  }
  assert.match(top(preferences, "arkdata"), /\(ArkTS\)/)
  assert.match(top(search), /TextInput.*Search/)
  assert.match(top("在待办列表中使用 ArkUI 添加搜索框，清空关键词后恢复所有任务。"), /TextInput.*Search/)
  assert.match(top("Use ArkUI to add a Show completed switch to the ToDoList page."), /Toggle/)
  assert.match(top(preferences + " Use C++.", "arkdata"), /C\+\+/)
  assert.match(top(preferences + " Use ArkTS. Read native/store.cpp.", "arkdata"), /\(ArkTS\)/)
  assert.match(top(preferences + " Use C++. Read pages/Settings.ets.", "arkdata"), /C\+\+/)
  assert.match(top(preferences + " Do not edit src/store.cpp.", "arkdata"), /\(ArkTS\)/)
  assert.match(top("Use ArkUI for a button. Read Search.ets."), /Button/i)
  assert.equal(top(search + " Use legacy JavaScript and HML."), "search开发指导")
  assert.match(top("Search the source first. Switch to a list page."), /列表|list/i)
  mkdirSync(join(root, "entry/src/main/cpp"))
  assert.match(top(preferences + " Update only pages/Settings.ets.", "arkdata"), /\(ArkTS\)/)
  assert.match(top(preferences + " Update only lib/settings.cpp.", "arkdata"), /C\+\+/)
})

test("workspace hints need an unambiguous production layout and cannot supply topical evidence", async t => {
  const root = workspace(t)
  const task = "Add a native Search control"
  const input = await referenceTaskForWorkspace(task, root)
  assert.equal(matchesCachedArticle(input, "arkui", { title: "Search", url: prefix + "ts-basic-components-search.md" }), true)
  assert.equal(matchesCachedArticle(input, "arkui", { title: "Search", url: prefix + "capi-search.md" }), false)
  const explicit = await referenceTaskForWorkspace("Implement Search in ArkTS. Inspect .cpp.", root)
  assert.ok(matchesCachedArticle(explicit, "arkui", { title: "Search", url: prefix + "ts-basic-components-search.md" }))
  assert.ok(!matchesCachedArticle(explicit, "arkui", { title: "Search", url: prefix + "capi-search.md" }))
  const unknown = await referenceTaskForWorkspace("xyzzy", root)
  assert.equal(matchesCachedArticle(unknown, "arkui", { title: "ArkTS Button", url: prefix + "ts-basic-components-button.md" }), false)
  mkdirSync(join(root, "lib/src/main/cpp"), { recursive: true })
  assert.equal(await referenceTaskForWorkspace(preferences, root), preferences)
  assert.equal(await referenceTaskForWorkspace(preferences), preferences)
})

test("official UI selection maps a switch to Toggle without selecting legacy or native APIs", async t => {
  const task = await referenceTaskForWorkspace("Add a Show completed switch", workspace(t))
  const entry = (title, slug) => ({
    title: "指南-ArkUI-" + title, url: prefix + slug + ".md", description: title, kind: "document",
  })
  const modern = entry("Toggle", "ts-basic-components-toggle")
  const legacy = entry("switch", "js-components-basic-switch")
  const native = entry("Switch", "capi-switch")
  const pages = selectOfficialArticles(task, { arkui: [] }, [legacy, native, modern], 3, true)
  assert.deepEqual(pages.map(page => page.url), [modern.url])
})

test("a cached legacy, native or incomplete Kit cannot mask missing ArkTS topic coverage", async t => {
  const root = workspace(t)
  const directory = join(root, "cache")
  const sdk = { status: "resolved", sdkVersion: "22" }
  const doc = (title, slug) => ({
    url: prefix + slug + ".md", title, markdown: "# " + title, compatibility: "projected", checkedAt: Date.now(),
  })
  for (const [kit, task, wrong, right] of [
    ["arkui", "Add a search box to a list", [
      doc("Search", "js-components-basic-search"), doc("List", "ts-container-list"),
    ], doc("Search", "ts-basic-components-search")],
    ["arkdata", preferences, [doc("Preferences (C/C++)", "capi-preferences")], doc("Preferences (ArkTS)", "js-apis-data-preferences")],
  ]) {
    const input = { directory, sdk, kits: [kit], refs: 5, task: await referenceTaskForWorkspace(task, root) }
    const target = { directory, kit, target: { api: "22" } }
    assert.ok(await rebuildKit({ ...target, documents: wrong }))
    assert.equal(await readCachedAdaptiveDocumentation(input), undefined)
    assert.ok(await rebuildKit({ ...target, documents: [right] }))
    const hit = await readCachedAdaptiveDocumentation(input)
    assert.equal(hit.result.adaptive_kits[kit].references[0].url, right.url)
    assert.equal(hit.result.documentation.cache_status, "fresh-cache")
  }
})
