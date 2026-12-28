import assert from "node:assert/strict"
import test from "node:test"
import { implementationOptions } from "../src/implementation-options.ts"
import { analyzeTask } from "../src/routing-policy.ts"

const kits = new Set([
  "arkui", "arkdata", "core-file-kit", "network-kit", "share-kit", "user-authentication-kit",
  "basic-services-kit", "scan-kit", "calendar-kit", "ability-kit",
])
const analyze = text => analyzeTask(text, kits, true)

test("keep complete nested options when an action is repeated, abbreviated or mixed with a Kit name", () => {
  for (const task of [
    "Ask me whether to open the system share sheet directly or after verifying the fingerprint.",
    "Ask me whether to use Share Kit or Share Kit with a fingerprint check.",
    "Should we use Share Kit or Share Kit and add fingerprint authentication?",
    "Ask me whether to open the share sheet directly or do a fingerprint check before opening it.",
    "先让我决定直接调起系统分享面板，还是先做指纹认证再分享。",
  ]) {
    const { optionGroups, alternatives } = analyze(task)
    assert.deepEqual(optionGroups, [["share-kit"], ["share-kit", "user-authentication-kit"]], task)
    assert.deepEqual(alternatives, ["share-kit", "user-authentication-kit"])
  }
  const reversed = analyze("Ask me whether to use ArkUI + Share Kit + User Authentication Kit or ArkUI + Share Kit.")
  assert.deepEqual(reversed.optionGroups, [["arkui", "share-kit", "user-authentication-kit"], ["arkui", "share-kit"]])
  const common = analyze("Ask me whether to write a new event to the system calendar or write a new event to the system calendar and read the clipboard.")
  assert.ok(common.optionGroups.length === 2 && common.optionGroups.every(group => group.includes("ability-kit")))
})

test("enumerations separate approaches from work common to all of them", () => {
  const picker = analyze("Ask me whether to choose a text file or scan a QR code.")
  assert.deepEqual(picker.optionGroups, [["core-file-kit"], ["scan-kit"]])
  for (const task of [
    "Let me choose: read a text file, scan a QR code, or read the clipboard.",
    "Ask me whether to import a text file, scan a QR code or read the clipboard.",
    "先让我在导入文本文件、扫描二维码和读取剪贴板之间选一个。",
    "先让我决定：导入文本文件、扫描二维码、读取剪贴板，三选一。",
  ]) {
    const intent = analyze("Use ArkUI. " + task)
    assert.deepEqual(intent.optionGroups, [["core-file-kit"], ["scan-kit"], ["basic-services-kit"]], task)
    assert.ok(intent.namedKits.includes("arkui"))
  }
  for (const task of [
    "Ask me to choose one of ArkData, Core File Kit, Network Kit.",
    "先让我在 ArkData、Core File Kit、Network Kit 中选一种。",
  ]) {
    assert.deepEqual(analyze(task).optionGroups, [["arkdata"], ["core-file-kit"], ["network-kit"]], task)
  }
})

test("a prohibited branch cannot promote its other Kits to common work", () => {
  const result = analyze("Use ArkUI and choose ArkData or Core File Kit + Share Kit or Network Kit. Do not use Share Kit.")
  assert.deepEqual(result.optionGroups, [["arkdata"], ["network-kit"]])
  assert.deepEqual(result.namedKits, ["arkui", "arkdata", "network-kit"])
  assert.deepEqual(result.contradictions, [])
  assert.ok(!result.directKits.includes("core-file-kit"))
})

test("same-set alternatives, runtime choices and fallback instructions require no menu", () => {
  for (const task of [
    "Let me choose ArkData + Share Kit or Share Kit + ArkData.",
    "Allow the user to either import a text file or read the clipboard.",
    "Use either ArkData or Core File Kit at runtime.",
    "让用户决定是读取文本文件还是读取剪贴板。",
    "Use Network Kit or fall back to ArkData if offline.",
  ]) {
    const result = analyze(task)
    assert.deepEqual(result.optionGroups, [], task)
    assert.equal(result.unresolvedChoice, false, task)
  }
})

test("unknown branches and overly long menus require clarification without partial selection", () => {
  const missing = analyze("Ask me whether to import a text file or use my own implementation.")
  assert.equal(missing.unresolvedChoice, true)
  assert.deepEqual(missing.optionGroups, [])
  const tokens = Array.from("ABCDEFGHI")
  const named = part => part.match(/\b[A-I]\b/g) ?? []
  let unresolved = 0
  const parse = values => implementationOptions(values.join(" or "), tokens, named, () => [], () => { unresolved++ })
  assert.deepEqual(parse(tokens.slice(0, 8)), tokens.slice(0, 8).map(token => [token]))
  assert.equal(unresolved, 0)
  assert.deepEqual(parse(tokens), [])
  assert.equal(unresolved, 1)
})

test("an unsupported Kit name cannot disappear from a simple, compound or implicit alternative", () => {
  for (const task of [
    "Use ArkData or Imaginary Kit.",
    "Use either ArkData or Imaginary Kit.",
    "Use ArkData or Core File Kit or Imaginary Kit.",
    "Ask me whether to use Share Kit or Share Kit + Imaginary Kit.",
    "Use ArkData or @kit.UnknownStore.",
    "Ask me whether to use VaultKit + Share Kit or Share Kit.",
    "先让我决定使用 ArkUI + Share Kit 还是 ArkUI + Share Kit + unknown-kit。",
  ]) {
    const intent = analyze(task)
    assert.deepEqual(intent.optionGroups, [], task)
    assert.equal(intent.unresolvedChoice, true, task)
  }
})

test("generic Kit descriptions and recognized multi-word display names remain usable", () => {
  for (const prefix of [
    "Which Kit should I use", "VeriKit", "For another kit", "For a development kit", "For a test kit",
  ]) {
    const task = prefix + ", Core File Kit or scan kit?"
    const result = analyze(task)
    assert.equal(result.unresolvedChoice, false, task)
    assert.deepEqual(result.optionGroups, [["core-file-kit"], ["scan-kit"]], task)
  }
  for (const task of [
    "Ask me whether to use User Authentication Kit or @kit.ShareKit.",
    "Ask me whether to use UserAuthenticationKit or share-kit.",
  ]) {
    assert.deepEqual(analyze(task).optionGroups, [["user-authentication-kit"], ["share-kit"]], task)
  }
})
