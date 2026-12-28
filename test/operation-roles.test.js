import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { catalogRoles } from "../src/operation-roles.ts"
import { implementationOptions } from "../src/implementation-options.ts"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
function route(task) {
  return JSON.parse(execFileSync(process.execPath, [cli, "route", "--project", "--compose", "--task=" + task], {
    env: { ...process.env, VERIKIT_DOCS_MODE: "offline", VERIKIT_FEEDBACK: "off" },
  }))
}

test("actions attach to the local resource, excluding incidental mentions and supplied controls", () => {
  for (const [task, expected] of [
    ["Parse the URL https://example.org/foo into its hostname and path. Pure function only.", []],
    ["Calculate the radius where two boundaries cross. Return only a number.", []],
    ["Localize the error shown when an HTTP request fails. Keep networking unchanged.", ["localization-kit"]],
    ["Add a new row to the local database for each signup.", ["arkdata"]],
    ["Use an existing button to take a photo and post it to our server.", ["camera-kit", "network-kit"]],
    ["Get the device position, draw its pin on the map, then record it in SQLite.", ["location-kit", "map-kit", "arkdata"]],
    ["请接入开屏广告，同时使用华为账号一键登录。", ["account-kit", "ads-kit"]],
    ["Add a button to write an event to the system calendar. Calendar access is already granted.", ["arkui", "calendar-kit"]],
    ["从图库选择图片，再识别印刷文字，复制到系统剪贴板。", ["media-library-kit", "core-vision-kit", "basic-services-kit"]],
  ]) {
    const current = route(task)
    assert.deepEqual(current.bundle.toSorted(), expected.toSorted(), task)
    assert.notEqual(current.routing.status, "conflict", task)
  }
})

test("only an affirmative permission grant removes the direct calendar prerequisite", () => {
  for (const state of ["已申请过日历权限", "日历权限已过期", "日历权限已被收回", "日历权限已经授予，后来失效了"]) {
    const result = route("将预约写入系统日历。" + state + "。")
    assert.deepEqual(result.bundle.toSorted(), ["ability-kit", "calendar-kit"], state)
  }
  for (const state of ["已获得日历权限", "日历权限已经授予"]) {
    assert.deepEqual(route("将预约写入系统日历。" + state + "。").bundle, ["calendar-kit"], state)
  }
})

test("compound choices only share requirements outside the alternatives", () => {
  const task = "Ask me whether to fetch the title over HTTP and store it using ArkData or read it with Core File Kit."
  const result = route(task)
  assert.equal(result.routing.status, "conflict")
  assert.deepEqual(result.routing.choices, [["arkdata", "network-kit"], ["core-file-kit"]])
  const shared = route("Use a new button, then choose either ArkData + Network Kit or Core File Kit + Share Kit.")
  assert.deepEqual(shared.routing.choices, [["arkdata", "network-kit", "arkui"], ["core-file-kit", "share-kit", "arkui"]])
  assert.deepEqual(shared.coverage.required, ["arkui"])
  assert.deepEqual(shared.coverage.missing, [])
  const branch = route("Add a button. Ask me whether to write the event into the system calendar or issue a local notification.")
  assert.deepEqual(branch.routing.choices, [["calendar-kit", "ability-kit", "arkui"], ["notification-kit", "arkui"]])
  assert.deepEqual(branch.bundle, [])
  const localized = route("用系统分享面板发给其他应用，或复制到剪贴板，先让我决定。")
  assert.deepEqual(localized.routing.choices, [["share-kit"], ["basic-services-kit"]])
})

test("a runtime choice needs both paths, a developer decision waits for an answer", () => {
  const both = route("Allow the user to either choose a picture from the gallery or open the camera. Build both paths.")
  assert.deepEqual(both.bundle.toSorted(), ["camera-kit", "media-library-kit"])
  const menu = route("Ask me whether to show a QR code or copy the URL to the clipboard. The user can choose a theme afterwards.")
  assert.deepEqual(menu.routing.choices, [["scan-kit"], ["basic-services-kit"]])
  assert.deepEqual(implementationOptions("Let me choose either face ID or a fingerprint.", [], () => [], () => ["auth"]), [])
})

test("catalog enrichment needs a unique owner and a local action", () => {
  const skills = [{ name: "a", contract: { use_when: ["开屏广告", "插屏广告"] } },
    { name: "b", contract: { use_when: ["开屏广告", "申请权限", "如何配置"] } }]
  assert.deepEqual(catalogRoles("请接入开屏广告", skills), [])
  assert.deepEqual(catalogRoles("沿用已有插屏广告，接入新页面。", skills), [])
  assert.deepEqual(catalogRoles("帮我配置插屏广告。", skills).map(row => row.kit), ["a"])
})

test("short copy actions recognize the text object and preserve the requested UI", () => {
  for (const [task, ui] of [
    ["Copy the highlighted text.", false],
    ["一键复制当前选中的文本。", false],
    ["Add a button to copy selected text.", true],
    ["Add a Copy button for the selected text.", true],
    ["添加按钮，复制选中的文字。", true],
    ["新增按钮把选中的文字复制。", true],
    ["Add a button to copy the task title.", true],
    ["添加一个按钮复制待办标题。", true],
  ]) {
    const expected = ui ? ["arkui", "basic-services-kit"] : ["basic-services-kit"]
    const result = route(task)
    assert.deepEqual(result.bundle.toSorted(), expected, task)
    assert.deepEqual(result.coverage.required.toSorted(), expected, task)
  }
})

test("local copies, data sharing, UI-only edits and file operations do not require external transfer", () => {
  for (const [task, expected] of [
    ["Copy selected contacts into the local database.", ["arkdata"]],
    ["Copy the selected text file to the sandbox.", ["core-file-kit"]],
    ["Copy the task title into a new text field.", ["arkui"]],
    ["复制文本文件到应用沙箱。", ["core-file-kit"]],
    ["把文字复制到另一个输入框。", ["arkui"]],
    ["Share text between two view models.", []],
    ["Share text with the parent component.", []],
    ["Localize the ‘Copy text’ and ‘Share text’ button labels.", ["localization-kit"]],
    ["只修改“复制文字”按钮的文案。", ["arkui"]],
    ["Disable the copy text button while the selection is empty.", ["arkui"]],
    ["输入为空时禁用复制按钮。", ["arkui"]],
    ["所有任务都完成时，禁用 ArkUI 朗读按钮。重新打开任一任务后马上恢复可用。", ["arkui"]],
    ["Disable the ArkUI read-aloud button when all tasks are complete.", ["arkui"]],
    ["禁用 ArkUI 搜索输入框。", ["arkui"]],
  ]) {
    const result = route(task)
    assert.deepEqual(result.bundle.toSorted(), expected, task)
    assert.equal(result.routing.choices, undefined, task)
  }
})

test("elided objects and shared controls produce complete choices before editing", () => {
  for (const [task, common] of [
    ["Let me choose whether the button copies or shares text.", ["arkui"]],
    ["Ask me whether the button should copy or share the task title.", ["arkui"]],
    ["让我选择按钮是复制文字还是分享文字。", ["arkui"]],
    ["请先问我按钮该复制还是分享文字。", ["arkui"]],
    ["Let me choose between copying and sharing the selection.", []],
    ["Let me choose whether to copy the selected text or share it.", []],
    ["先问我是复制还是分享选中的文字。", []],
    ["请先让我决定是复制这段文字，还是分享它。", []],
  ]) {
    const result = route(task)
    assert.equal(result.coverage.decision, "choose", task)
    assert.deepEqual(result.coverage.required, common, task)
    assert.deepEqual(result.routing.choices, [["basic-services-kit", ...common], ["share-kit", ...common]], task)
    assert.deepEqual(result.bundle, [], task)
  }
  for (const task of [
    "Ask me whether to share directly or after a fingerprint check.",
    "先问我是直接分享，还是先验证指纹再分享。",
  ]) {
    assert.deepEqual(route(task).routing.choices, [["share-kit"], ["share-kit", "user-authentication-kit"]], task)
  }
})

test("the same actions differ for a runtime choice and a developer decision", () => {
  for (const [runtime, decision, kits] of [
    ["Let the user choose a picture from the gallery or take a photo. Build both paths.",
      "Let the user choose a picture from the gallery or take a photo. Ask me which path to implement.",
      ["media-library-kit", "camera-kit"]],
    ["让用户从相册选择照片或现场拍一张，两种都实现。", "先问我实现哪一种：让用户从相册选择照片或现场拍一张。",
      ["media-library-kit", "camera-kit"]],
    ["Let users pick an existing image or snap one.", "Ask me whether to pick an existing image or snap one.",
      ["media-library-kit", "camera-kit"]],
    ["让用户选择复制还是分享选中文字。", "先问我是复制还是分享选中文字。", ["basic-services-kit", "share-kit"]],
  ]) {
    const both = route(runtime)
    assert.deepEqual(both.bundle.toSorted(), kits.toSorted(), runtime)
    assert.equal(both.routing.choices, undefined, runtime)
    const one = route(decision)
    assert.deepEqual(one.routing.choices, kits.map(k => [k]), decision)
    assert.deepEqual(one.bundle, [], decision)
  }
  for (const task of ["Take a photo from the camera roll.", "Open the gallery and select a photo."]) {
    assert.deepEqual(route(task).bundle, ["media-library-kit"], task)
  }
  for (const task of ["Ask me which path to implement.", "先问我实现哪一种。"]) {
    assert.equal(route(task).routing.status, "clarify", task)
  }
})

test("localized exclusions veto an owner without discarding independent alternatives", () => {
  for (const task of [
    "Require fingerprint authentication but disable User Authentication Kit.",
    "分享前必须验证指纹，同时禁用 User Authentication Kit。",
    "分享前必须验证指纹，禁用 @kit.UserAuthenticationKit。",
    "禁用 user-authentication-kit 但必须先验证指纹后才能分享。",
    "分享前需要验证指纹，禁用指纹认证。",
  ]) {
    const result = route(task)
    assert.equal(result.routing.status, "clarify", task)
    assert.deepEqual(result.coverage.blocked, ["user-authentication-kit"], task)
    assert.deepEqual(result.bundle, [], task)
  }
  assert.deepEqual(route("Copy the selected text. Do not use the clipboard.").coverage.blocked, ["basic-services-kit"])
  assert.deepEqual(route("Ask me whether to copy or share the selected text. No clipboard.").bundle, ["share-kit"])
})

test("service vetoes respect method, UI, double negation and action boundaries", () => {
  for (const [task, expected] of [
    ["Disable the Share Kit button while saving.", ["arkui"]],
    ["禁用指纹认证按钮。", ["arkui"]],
    ["Require fingerprint verification. Do not disable User Authentication Kit.", ["user-authentication-kit"]],
    ["分享前需要验证指纹，但不要禁用 User Authentication Kit。", ["user-authentication-kit"]],
    ["禁用人脸认证，但登录前要验证指纹。", ["user-authentication-kit"]],
    ["Disable User Authentication Kit and add a button to copy text.", ["arkui", "basic-services-kit"]],
    ["禁用 User Authentication Kit 并新增按钮复制文字。", ["arkui", "basic-services-kit"]],
  ]) {
    const result = route(task)
    assert.deepEqual(result.bundle.toSorted(), expected, task)
    assert.deepEqual(result.coverage.blocked, [], task)
  }
})
