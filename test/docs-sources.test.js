import assert from "node:assert/strict"
import test from "node:test"
import { chooseSectionIndexes, selectOfficialArticles } from "../src/documentation/sources.ts"

const owner = "https://developer.huawei.com/consumer/cn"
const file = (name) => `${owner}/llms/docs-${name}.txt`
const section = (title, slug) => ({ title, url: file(slug), description: "", kind: "index" })
const article = (kit, title, slug) => ({
  title: `指南与API参考-指南-应用框架-${kit}-用法-${title}`,
  description: title,
  url: `${owner}/doc/doccenter-capabilities/${slug}.md`,
  kind: "document",
})

test("uses the relevant official section indexes and a known fallback", () => {
  const guide = section("Guides", "capabilities")
  const api = section("API Reference", "references")
  const testing = section("Testing", "testing")
  const untrusted = { ...guide, url: "https://elsewhere.example/docs-guides.txt" }
  assert.deepEqual(
    chooseSectionIndexes(["arkdata"], [untrusted, testing, api, guide]).map(row => row.url),
    [guide.url, api.url],
  )
  assert.deepEqual(
    chooseSectionIndexes(["test-kit"], [testing]).map(row => row.url),
    [testing.url, api.url],
  )
  assert.deepEqual(
    chooseSectionIndexes(["arkdata", "test-kit"], [guide, testing]).map(row => row.url),
    [testing.url, api.url],
  )
  assert.deepEqual(chooseSectionIndexes([], [guide]), [])
})

test("a moved official article supersedes the built-in URL and cross-Kit titles are ignored", () => {
  const title = "通过用户首选项实现数据持久化 (ArkTS)"
  const bundled = { path: "references/settings.md", title, score: 1 }
  const current = article("ArkData（方舟数据管理）", title, "updated-preferences")
  const unrelated = article("Network Kit（网络服务）", title, "unrelated-preferences")
  const found = selectOfficialArticles("Use ArkData Preferences in ArkTS", { arkdata: [bundled] }, [unrelated, current], 3)
  assert.equal(found[0].url, current.url)
  assert.equal(found[0].bundledPath, bundled.path)
  assert.equal(found.some(item => item.url === unrelated.url), false)
  assert.equal(found.some(item => item.url.includes("data-persistence-by-preferences")), false)
})

test("a live title can discover a new page when no bundled counterpart exists", () => {
  const buttons = article("ArkUI（方舟UI框架）", "Adaptive Button Layout", "adaptive-button-layout")
  const unrelated = article("ArkUI（方舟UI框架）", "Image preview", "image-preview")
  const found = selectOfficialArticles("Use adaptive button layout", { arkui: [] }, [unrelated, buttons], 2)
  assert.deepEqual(found.map(item => item.url), [buttons.url])
  assert.equal(found[0].bundledPath, undefined)
})

test("a cold cache seed can be paired with a bundled article without an index", () => {
  const title = "使用HTTP访问网络"
  const bundled = { path: "references/访问网络.md", title, score: 0.8 }
  const found = selectOfficialArticles("Download an HTTPS JSON feed", { "network-kit": [bundled] }, [], 1)
  assert.equal(found[0].url, `${owner}/doc/doccenter-capabilities/http-request.md`)
  assert.equal(found[0].bundledPath, bundled.path)
})

test("matching new URLs share the document budget across routed Kits", () => {
  const guide = article("Camera Kit（相机服务）", "Capture a photo", "capture-photo")
  const api = article("Camera Kit（相机服务）", "Photo capture options", "capture-photo-options")
  const edit = article("Image Kit（图片处理服务）", "Compress a photo", "compress-photo")
  const found = selectOfficialArticles("Capture and compress a photo", { "camera-kit": [], "image-kit": [] }, [guide, api, edit], 2)
  assert.deepEqual(found.map(item => item.kit), ["camera-kit", "image-kit"])
})

test("an unqualified UI task prefers ArkTS over native and legacy variants", () => {
  const kit = "ArkUI（方舟UI框架）"
  const native = article(kit, "Button", "capi-button-h")
  const legacy = article(kit, "Button", "js-components-basic-button")
  const declarative = article(kit, "Button", "ts-basic-components-button")
  const found = selectOfficialArticles("Build a button", { arkui: [] }, [native, legacy, declarative], 1)
  assert.deepEqual(found.map(item => item.url), [declarative.url])
})

test("explicit ArkTS avoids native APIs when compatible articles exist and native tasks keep native results", () => {
  const kit = "Camera Kit（相机服务）"
  const native = article(kit, "Camera Photo", "capi-photo")
  const arkts = article(kit, "Camera Photo (ArkTS)", "arkts-photo-guide")
  const refs = { "camera-kit": [] }
  assert.deepEqual(
    selectOfficialArticles("Use the Camera Kit to take a photo in ArkTS", refs, [native, arkts], 3)
      .map(item => item.url),
    [arkts.url],
  )
  assert.equal(
    selectOfficialArticles("Use the Camera Kit to take a photo in native C++", refs, [arkts, native], 3)[0].url,
    native.url,
  )
  assert.deepEqual(
    selectOfficialArticles("Use the Camera Kit to take a photo in ArkTS", refs, [native], 3)
      .map(item => item.url),
    [native.url],
  )
})

test("ArkTS list tasks exclude legacy Lite components and legacy JavaScript tasks can find them", () => {
  const kit = "ArkUI（方舟UI框架）"
  const reference = (title, slug) => ({
    ...article(kit, title, slug),
    url: `${owner}/doc/doccenter-references/api/${slug}.md`,
  })
  const liteList = reference("list", "js-lite-components-container-list")
  const liteItem = reference("list-item", "js-lite-components-container-list-item")
  const arktsList = reference("List", "ts-container-list")
  const arktsItem = reference("ListItem", "ts-container-listitem")
  const forEach = reference("ForEach", "ts-rendering-control-foreach")
  const entries = [liteList, liteItem, arktsList, arktsItem, forEach]
  const refs = { arkui: [] }

  const arkts = selectOfficialArticles("Use ArkUI List, ListItem and ForEach in ArkTS", refs, entries, 3, true)
  assert.deepEqual(arkts.map(item => item.url).sort(), [arktsList.url, arktsItem.url, forEach.url].sort())

  const legacy = selectOfficialArticles("Use ArkUI list and list-item in legacy JavaScript Lite", refs, entries, 2, true)
  assert.deepEqual(legacy.map(item => item.url).sort(), [liteList.url, liteItem.url].sort())
})
