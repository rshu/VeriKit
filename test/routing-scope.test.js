import assert from "node:assert/strict"
import test from "node:test"
import { analyzeTask } from "../src/routing-policy.ts"

const auth = "user-authentication-kit"
const kits = new Set(["arkui", "arkdata", "share-kit", auth, "calendar-kit", "ability-kit", "core-file-kit", "core-speech-kit",
  "basic-services-kit", "network-kit", "network-boost-kit", "scan-kit"])
const analyze = task => analyzeTask(task, kits, true)

test("scope separates planned, completed and explicitly deferred work from current actions", () => {
  for (const task of [
    "Add a button that opens the system share sheet. We may add fingerprint authentication next quarter.",
    "Add a button that opens the system share sheet. Fingerprint authentication is already implemented.",
    "In the near future, we'll integrate fingerprint verification. For now, add a button to open the system share sheet.",
    "We have already integrated fingerprint verification, but add a button to open the share sheet.",
    "Fingerprint authentication isn't required. Add a button to open the system share sheet.",
    "先实现打开系统分享面板的按钮。指纹认证下个版本再做。",
    "指纹认证已经实现了，目前只新增一个按钮打开系统分享面板。",
    "下个季度我们可能接入指纹认证。新增一个按钮打开系统分享面板。",
    "指纹认证暂时不用实现。新增一个按钮打开系统分享面板。",
  ]) {
    const result = analyze(task)
    assert.deepEqual(new Set(result.evidence.keys()), new Set(["arkui", "share-kit"]), task)
    assert.deepEqual(result.contradictions, [], task)
    assert.doesNotMatch(result.searchTask, /fingerprint|指纹/i)
  }
  const later = analyze("In the near future we'll add a button and a fingerprint check. For now, just put the ID on the clipboard.")
  assert.deepEqual([...later.evidence.keys()], ["basic-services-kit"])
})

test("changes to existing features and runtime scheduling still count as work", () => {
  for (const task of [
    "Fix the already implemented fingerprint authentication.",
    "Extend the existing fingerprint verification to handle cancellation.",
    "修复已实现的指纹认证，处理取消。",
    "Add a button and open the system share sheet only after fingerprint authentication.",
  ]) assert.ok(analyze(task).evidence.has(auth), task)
  assert.ok(analyze("Add a meeting next quarter to the system calendar.").evidence.has("calendar-kit"))
  assert.deepEqual([...analyze("We already have calendar permission. Write an event to the system calendar.").evidence.keys()], ["calendar-kit"])
})

test("an explicit veto on a required action, semantic owner or permission survives scoring", () => {
  for (const [task, blocked] of [
    ["Add a button to open the system share sheet after implementing fingerprint authentication. Do not use User Authentication Kit.", auth],
    ["新增一个按钮，先实现指纹认证再打开系统分享面板。禁止使用 User Authentication Kit。", auth],
    ["Open the system share sheet and authenticate with a fingerprint. Do not implement authentication.", auth],
    ["先做指纹认证再分享。不要实现身份认证。", auth],
    ["Show a new dropdown. Don’t use ArkUI.", "arkui"],
    ["Write an event to the system calendar. Do not use Ability Kit.", "ability-kit"],
    ["Use @kit.ShareKit. Do not use @kit.ShareKit.", "share-kit"],
    ["使用 ArkUI 和 Network Kit。请勿使用 Network Kit。", "network-kit"],
    ["使用 Network Kit。不得使用 Network Kit。", "network-kit"],
  ]) {
    const result = analyze(task)
    assert.deepEqual(result.contradictions, [blocked], task)
    assert.ok(result.excludedKits.has(blocked), task)
    assert.ok(result.evidence.has(blocked), task)
  }
})

test("labels, neighboring features and prohibited alternatives do not create false contradictions", () => {
  for (const task of [
    "Only add a fingerprint authentication button. Do not implement authentication.",
    "Add a button labeled 'Fingerprint authentication'. Do not use User Authentication Kit.",
    "只添加指纹认证按钮，暂时不要实现指纹认证。",
    "新增一个名为“指纹认证”的按钮。禁止使用 User Authentication Kit。",
  ]) {
    const result = analyze(task)
    assert.deepEqual(result.contradictions, [], task)
    assert.deepEqual([...result.evidence.keys()], ["arkui"], task)
  }
  for (const task of [
    "Implement fingerprint authentication. Do not implement face authentication.",
    "Implement fingerprint authentication. Do not log fingerprint data.",
    "先进行指纹认证。不要使用人脸认证。",
  ]) {
    const result = analyze(task)
    assert.deepEqual(result.contradictions, [], task)
    assert.ok(!result.excludedKits.has(auth), task)
    assert.ok(result.evidence.has(auth), task)
  }
  assert.ok(!analyze("Use Network Boost Kit. Avoid Network Kit.").excludedKits.has("network-boost-kit"))
  const one = analyze("Use ArkData or Core File Kit. Avoid ArkData.")
  assert.deepEqual(one.contradictions, [])
  assert.deepEqual(one.namedKits, ["core-file-kit"])
  assert.deepEqual(one.optionGroups, [])
  const two = analyze("Use ArkData or Core File Kit or Network Kit. Do not use Network Kit.")
  assert.deepEqual(two.optionGroups, [["arkdata"], ["core-file-kit"]])
  const none = analyze("Use ArkData or Core File Kit. No local storage.")
  assert.deepEqual(new Set(none.contradictions), new Set(["arkdata", "core-file-kit"]))
})

test("negative subjects and neither/nor lists cannot supply positive Kits", () => {
  for (const [task, excluded] of [
    ["Use neither ArkData nor Core File Kit.", ["arkdata", "core-file-kit"]],
    ["Neither option can use Share Kit.", ["share-kit"]],
  ]) {
    const result = analyze(task)
    assert.deepEqual([...result.excludedKits], excluded, task)
    assert.deepEqual(result.namedKits, [], task)
    assert.deepEqual([...result.evidence], [], task)
  }
})

test("specific prohibitions distinguish independent operations sharing the same owner", () => {
  for (const [task, kit] of [
    ["Read unfinished tasks aloud. Do not implement speech synthesis.", "core-speech-kit"],
    ["朗读所有待办标题。不要接入语音合成。", "core-speech-kit"],
    ["Open the system share sheet. Do not implement sharing.", "share-kit"],
    ["打开系统分享面板。不要实现系统分享。", "share-kit"],
    ["Create a local SQLite repository. Do not use a database.", "arkdata"],
    ["Use local SQLite to persist settings. No local storage.", "arkdata"],
    ["使用 SQLite 记录待办事项。不要使用数据库。", "arkdata"],
    ["Fetch data over HTTPS. Do not send any network requests.", "network-kit"],
    ["Make an HTTP GET request. No outbound requests.", "network-kit"],
    ["通过 HTTP 请求获取待办事项。禁止发起网络请求。", "network-kit"],
  ]) {
    const result = analyze(task)
    assert.deepEqual(result.contradictions, [kit], task)
    assert.ok(result.excludedKits.has(kit), task)
  }
  for (const [task, kit] of [
    ["Use speech recognition. Do not implement speech synthesis.", "core-speech-kit"],
    ["Read the task aloud. Do not implement speech recognition.", "core-speech-kit"],
    ["朗读任务标题。不要接入语音识别。", "core-speech-kit"],
    ["Open the system share sheet. Do not share automatically.", "share-kit"],
    ["Use Preferences to store filter settings. Do not use a local database.", "arkdata"],
    ["Use SQLite for storage. Do not use Preferences.", "arkdata"],
    ["使用首选项保存排序方式。不要使用数据库。", "arkdata"],
    ["Watch the default network connection. Do not make any network requests.", "network-kit"],
    ["Fetch a URL over HTTPS. Do not upload anything.", "network-kit"],
    ["监听网络连接变化。禁止发起网络请求。", "network-kit"],
  ]) {
    const result = analyze(task)
    assert.ok(result.evidence.has(kit), task)
    assert.ok(!result.excludedKits.has(kit), task)
    assert.deepEqual(result.contradictions, [], task)
  }
})
