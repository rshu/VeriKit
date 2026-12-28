import assert from "node:assert/strict"
import test from "node:test"
import { chooseSectionIndexes, matchesCachedArticle, selectOfficialArticles } from "../src/documentation/sources.ts"
import { missingReferenceTopics, rankTaskReferences } from "../src/reference-ranking.ts"
import { discoveryHeadings, discoverySeeds, indexedSeeds } from "../src/documentation/adaptive.ts"

const owner = "https://developer.huawei.com/consumer/cn"
const file = (name) => `${owner}/llms/docs-${name}.txt`
const section = (title, slug) => ({ title, url: file(slug), description: "", kind: "index" })
const article = (kit, title, slug) => ({
  title: `指南与API参考-指南-应用框架-${kit}-用法-${title}`,
  description: title,
  url: `${owner}/doc/doccenter-capabilities/${slug}.md`,
  kind: "document",
})

test("the Test Kit introduction seeds real testing guides without claiming framework coverage", () => {
  const pages = ["单元测试框架使用指导", "UI测试框架使用指导"].map((title, i) => ({
    ...article("单元测试和UI测试", title, "unused"),
    url: owner + "/doc/doccenter-testing/" + (i ? "uitest" : "unittest") + "-guidelines.md",
  }))
  const kit = "test-kit"
  const intro = { title: "Test Kit简介", snippet: pages.map(page => page.description).join(" - "), path: "test.md" }
  const fallback = rankTaskReferences("Extend the Hypium suite", [intro], 1, kit)
  assert.deepEqual(missingReferenceTopics("Extend the Hypium suite", kit, fallback), ["UnitTest"])
  assert.equal(indexedSeeds("Hypium and UiTest", kit, fallback, [intro]).length, 2)
  for (const [task, desired] of [["Hypium suite", 0], ["单元测试", 0], ["Use UiTest", 1], ["界面自动化测试", 1]]) {
    const seeds = indexedSeeds(task, kit, fallback, [intro])
    assert.equal(seeds.length, 1)
    const heading = discoveryHeadings(kit, [intro])[seeds[0].index].title
    assert.equal(heading, pages[desired].description)
    const [page] = selectOfficialArticles(heading, { [kit]: seeds }, pages, 1, true)
    assert.equal(page?.url, pages[desired].url)
  }
})

test("worker seeds preserve requested topics and drop incidental or already-cached headings", () => {
  const refs = ["按钮 (Button)", "创建列表 (List)", "列表与网格概述", "文本输入 (TextInput/TextArea/Search)", "弹窗概述"]
    .map((title, index) => ({ title, score: 1, path: String(index) }))
  const task = "Display a list with a Search box and a button in ArkTS"
  assert.deepEqual(discoverySeeds(task, "arkui", refs), [refs[0], refs[1], refs[3]])
  const cached = [{ title: "Button" }, { title: "List" }]
  assert.deepEqual(discoverySeeds(task, "arkui", refs, cached), [refs[3]])
  assert.deepEqual(discoverySeeds(task, "arkui", refs, [...cached, { title: "Search" }]), [])
  assert.deepEqual(discoverySeeds("Add a vibration", "sensor-service-kit", [
    { ...refs[0], title: "振动开发指导(ArkTS)" }, { ...refs[1], title: "振动开发指导(C/C++)" },
  ]).map(ref => ref.path), ["0"])
})

test("an English or Chinese request and its public worker heading both reach the intended SDK module", () => {
  const cases = [
    ["core-file-kit", "Write a UTF-8 export.txt, close the file handle", "应用文件访问(ArkTS)", "@ohos.file.fs (文件管理)"],
    ["performance-analysis-kit", "Record the error with HiLog", "使用HiLog打印日志（ArkTS）", "@ohos.hilog (HiLog日志打印)"],
    ["notification-kit", "发布本地文本通知", "发布文本类型通知", "@ohos.notificationManager (NotificationManager模块)"],
    ["image-kit", "Decode the downloaded PNG image", "使用ImageSource完成图片解码", "Interface (ImageSource)"],
    ["share-kit", "Open the system share sheet", "通过分享面板发起分享", "systemShare（分享）"],
    ["arkui", "Let titles wrap with an ellipsis", "文本显示 (Text/Span)", "Text"],
    ["arkweb", "Use a WebviewController", "使用Web组件加载页面", "Class (WebviewController)"],
    ["ability-kit", "Handle onForeground", "UIAbility组件基本用法", "@ohos.app.ability.UIAbility (带界面的应用组件)"],
  ]
  for (const [kit, task, guide, title] of cases) {
    const refs = rankTaskReferences(task, [{ title: guide, path: "guide.md", snippet: "" }], 1, kit)
    assert.equal(refs.length, 1, kit)
    const heading = kit.replaceAll("-", " ")
    const api = { ...article(heading, title, "module"), url: owner + "/doc/doccenter-references/api/module.md" }
    const found = selectOfficialArticles(guide, { [kit]: refs }, [api, article(heading, guide, "guide")], 1, true)
    assert.equal(found[0]?.url, api.url, kit)
    assert.equal(matchesCachedArticle(task, kit, found[0]), true, kit)
    assert.equal(missingReferenceTopics(task, kit, []).length, 1, kit)
    assert.deepEqual(missingReferenceTopics(task, kit, found), [], kit)
  }
})

test("a one-article budget prefers active APIs to retired modules and error code appendices", () => {
  const pages = ["@system.vibrator (振动)", "振动错误码", "@ohos.vibrator (振动)"].map((title, index) => ({
    ...article("Sensor Service Kit", title, "vibrator"),
    url: owner + "/doc/doccenter-references/api/" + ["js-apis-system-vibrator", "errorcode-vibrator", "js-apis-vibrator"][index] + ".md",
  }))
  const kit = "sensor-service-kit"
  assert.equal(selectOfficialArticles("振动开发指导(ArkTS)", { [kit]: [] }, pages, 1, true)[0]?.url, pages[2].url)
  assert.equal(matchesCachedArticle("Trigger a vibration", kit, pages[1]), false)
  assert.equal(matchesCachedArticle("Explain vibrator error codes", kit, pages[1]), true)
  assert.equal(matchesCachedArticle("Read a file from the project source", "core-file-kit", {
    title: "@ohos.file.picker (选择器)", url: owner + "/doc/doccenter-references/api/js-apis-file-picker.md",
  }), false)
})

test("uses the relevant official section indexes and a known fallback", () => {
  const guide = section("Guides", "capabilities")
  const api = section("API Reference", "references")
  const testing = section("Testing", "testing")
  assert.deepEqual(chooseSectionIndexes(["test-kit"], []).map(row => row.url), [testing.url, api.url])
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

test("a two-article budget covers both a Search box and its enclosing List", () => {
  const pages = ["Search", "Search options", "Search controller", "List"].map((title, i) =>
    article("ArkUI", title, `control-${i}`))
  const found = selectOfficialArticles("Add a Search box with Search options and a Search controller to a List in ArkTS",
    { arkui: [] }, pages, 2)
  assert.match(found[0].title, /Search/)
  assert.equal(found[1].title, "List")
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

test("resource and locale guide headings discover related SDK APIs without treating prose as a resource lookup", () => {
  const kit = "localization-kit"
  const entries = [
    ["@ohos.resourceManager (资源管理)", "js-apis-resource-manager"],
    ["@ohos.intl (国际化-Intl)", "js-apis-intl"],
    ["@ohos.i18n (国际化-I18n)", "js-apis-i18n"],
    ["ResourceManager", "capi-resourcemanager"],
  ].map(([title, slug]) => ({
    ...article("Localization Kit", title, slug),
    url: owner + "/doc/doccenter-references/api/" + slug + ".md",
  }))
  for (const [i, heading, task] of [
    [0, "多语言适配", "Show English and Chinese string resources in ArkTS"],
    [1, "时间日期国际化", "Use intl.DateTimeFormat to show local time"],
    [2, "系统语言与区域", "Read the system language"],
  ]) {
    const found = selectOfficialArticles(heading, { [kit]: [] }, entries, 1, true)
    assert.equal(found[0]?.url, entries[i].url)
    assert.equal(matchesCachedArticle(task, kit, found[0]), true)
    assert.deepEqual(missingReferenceTopics(task, kit, found), [])
  }
  assert.equal(matchesCachedArticle("Translate a sentence to Spanish", kit, entries[0]), false)
  assert.deepEqual(missingReferenceTopics("Translate a sentence to Spanish", kit, []), [])
})

test("an ArkUI worker with a public component heading avoids legacy and native variants", () => {
  const pages = ["js-components-basic-button", "capi-button-h", "ts-basic-components-button"].map(slug => article("ArkUI", "Button", slug))
  const found = selectOfficialArticles("按钮 (Button)", { arkui: [] }, pages, 3, true)
  assert.deepEqual(found.map(page => page.url), [pages[2].url])
  assert.deepEqual(missingReferenceTopics("切换按钮 (Toggle)", "arkui", []), ["Toggle"])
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
