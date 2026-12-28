import assert from "node:assert/strict"
import test from "node:test"
import { exceedsApi, filterBundledGuide, projectHuaweiArticle } from "../src/documentation/api-compatibility.ts"

test("bundled release markers exclude future sections, rows and unlabeled examples without promoting guides", () => {
  const guide = [
    "# Guide",
    "## Current",
    "| working | available |",
    "| future^26.0.1+^ | unsupported |",
    "```",
    "// Requires API version 26.0.1.",
    "future();",
    "```",
    "## Later^26.1.0+^",
    "Parent and child excluded.",
    "### Child",
    "Unsupported.",
  ].join("\n")
  assert.equal(projectHuaweiArticle(guide, "26.0.0").status, "unverified")
  assert.equal(filterBundledGuide(guide, "26.0.0", "arkui", "Guide"), "# Guide\n## Current\n| working | available |")
  assert.equal(filterBundledGuide(guide, "26.1.0", "arkui", "Guide"), guide)
  assert.equal(filterBundledGuide("# Guide^18+^\nUnavailable.", "12", "arkui", "Guide"), undefined)
  assert.equal(exceedsApi("26.0.1", "26.0.0"), true)
  assert.equal(exceedsApi("26.0.0", "26.0.1"), false)
  assert.equal(exceedsApi("18", "5.1.0(18)"), false)
  assert.equal(exceedsApi("18", undefined), false)
})

test("Huawei superscripts omit newer API sections, nested content, and fields", () => {
  const markdown = [
    "# @ohos.data.preferences",
    "",
    "> 本模块首批接口从API version 9开始支持。后续版本的新增接口，采用上角标单独标记接口的起始版本。",
    "",
    "## Options^10+^",
    "",
    "|名称|说明|",
    "|---|---|",
    "|name|Preferences file name.|",
    "|storageType^18+^|Storage backend.|",
    "|stageOnly|Model restriction. 起始版本： 26.0.0|",
    "|ordinary|Atomic service API: This API can be used in atomic services since API version 20.|",
    "|dataGroupId|Shared group identifier.|",
    "",
    "## StorageType^18+^",
    "### Members",
    "GSKV",
    "",
    "## preferences.getPreferences",
    "Still works without an options object.",
    "```ts",
    "const unsupported = {storageType: preferences.StorageType.GSKV};",
    "```",
    "",
    "| Parameter | Type | Description |",
    "| --- | --- | --- |",
    "|options|[Options](#options10) | undefined|name字段为必填字段。dataGroupId和storageType为可选字段。|",
  ].join("\n")
  const result = projectHuaweiArticle(markdown, "12")
  assert.equal(result.status, "projected")
  assert.equal(result.minimumApi, "9")
  assert.equal(result.highestAnnotatedApi, "10")
  assert.equal(result.removedSections, 2)
  assert.equal(result.removedRows, 2)
  assert.doesNotMatch(result.content, /StorageType|Members|GSKV|storageType|stageOnly/)
  assert.match(result.content, /ordinary\|Atomic service API/)
  assert.match(result.content, /preferences\.getPreferences/)
  assert.match(result.content, /Still works without an options object\./)
  assert.match(result.content, /\|options\|\[Options\]\(#options10\) \| undefined\|name字段为必填字段。dataGroupId为可选字段。\|/)

  const newer = projectHuaweiArticle(markdown, "5.1.0(18)")
  assert.equal(newer.status, "projected")
  assert.equal(newer.highestAnnotatedApi, "18")
  assert.match(newer.content, /const unsupported/)
  assert.match(newer.content, /StorageType\^18\+\^/)
  assert.match(newer.content, /storageType\^18\+\^/)
  assert.match(newer.content, /dataGroupId和storageType为可选字段/)
  assert.doesNotMatch(newer.content, /stageOnly/)
})

test("field-list cleanup uses the parameter's local type and keeps signatures and example notes", () => {
  const markdown = [
    "# Preferences",
    "The initial APIs of this module are supported since API version 9.",
    "## read",
    "read(options?: [Options](#options10)): string",
    "| options | [Options](#options10) | `dataGroupId` 和 `storageType` 均为可选字段。 |",
    "| alternate | [OtherOptions](#otheroptions) | storageType为可选字段。 |",
    "| unknown | [Options](#elsewhere) | storageType为可选字段。 |",
    "从API version 18开始，可使用[storageType](#storagetype18)。",
    "## Options^10+^",
    "| dataGroupId | Group identifier. |",
    "| storageType^18+^ | Storage backend. |",
    "## OtherOptions",
    "| storageType | Other setting. |",
  ].join("\n")
  const result = projectHuaweiArticle(markdown, 12)
  assert.match(result.content, /\| options \| \[Options\]\(#options10\) \| `dataGroupId`为可选字段。 \|/)
  assert.match(result.content, /\| alternate \| \[OtherOptions\]\(#otheroptions\) \| storageType为可选字段。/)
  assert.match(result.content, /\| unknown \| \[Options\]\(#elsewhere\) \| storageType为可选字段。/)
  assert.match(result.content, /read\(options\?: \[Options\]\(#options10\)\): string/)
  assert.match(result.content, /从API version 18开始，可使用\[storageType\]\(#storagetype18\)。/)
})

test("modern API versions independently compare major, minor, and patch", () => {
  const markdown = [
    "# Example module",
    "",
    "The initial APIs of this module are supported since API version 12. Newly added APIs are marked with superscripts.",
    "",
    "## Base",
    "Since: 26.0.0",
    "Base behavior.",
    "",
    "## Patch",
    "**Since:** 26.0.1",
    "Patch behavior.",
    "",
    "## Minor<sup>26.1.0</sup>",
    "Minor behavior.",
    "",
    "## Later^{26.2.0+}",
    "Later behavior.",
  ].join("\n")
  const base = projectHuaweiArticle(markdown, "26.0.0")
  assert.equal(base.status, "projected")
  assert.match(base.content, /Base behavior/)
  assert.doesNotMatch(base.content, /Patch behavior|Minor behavior|Later behavior/)
  const minor = projectHuaweiArticle(markdown, "26.1.0")
  assert.match(minor.content, /Patch behavior/)
  assert.match(minor.content, /Minor behavior/)
  assert.doesNotMatch(minor.content, /Later behavior/)
})

test("native overview baselines can exclude a complete article", () => {
  const markdown = "# FileIO\n\n## 概述\n\n基础文件能力。\n\n起始版本： 12\n\n## 文件汇总\nexample.h\n"
  const result = projectHuaweiArticle(markdown, 11)
  assert.equal(result.status, "incompatible")
  assert.equal(result.minimumApi, "12")
  assert.equal(result.content, undefined)
  assert.equal(projectHuaweiArticle(markdown, 12).status, "projected")
})

test("ArkUI component baselines qualify List references for API projection", () => {
  for (const note of ["> 该组件从API version 7开始支持。", "> * 该组件从API version 7开始支持。"]) {
    const markdown = [
      "# List",
      "",
      "> 说明",
      ">",
      note,
      "",
      "Call `contentStartOffset` to change the offset.",
      "",
      "## 属性",
      "### contentStartOffset^11+^",
      "contentStartOffset(value: number)",
      "### contentStartOffset^22+^",
      "contentStartOffset(offset: LengthMetrics)",
    ].join("\n")
    assert.equal(projectHuaweiArticle(markdown, 6).status, "incompatible")
    const older = projectHuaweiArticle(markdown, 12)
    assert.equal(older.status, "projected")
    assert.equal(older.minimumApi, "7")
    assert.match(older.content, /contentStartOffset\(value: number\)/)
    assert.match(older.content, /Call `contentStartOffset`/)
    assert.doesNotMatch(older.content, /LengthMetrics/)
    assert.match(projectHuaweiArticle(markdown, 22).content, /contentStartOffset\(offset: LengthMetrics\)/)
  }
})

test("guides without an article baseline remain explicitly unverified", () => {
  const guide = "# Preferences guide\n\n## Storage mode\nSince API version 18, GSKV is supported.\n\n## Details\nExample.\n"
  const result = projectHuaweiArticle(guide, "12")
  assert.equal(result.status, "unverified")
  assert.equal(result.content, guide)
  assert.equal(result.minimumApi, undefined)
  assert.equal(projectHuaweiArticle(guide, "5.0.0").status, "unverified")
})

test("version annotation lookalikes inside examples are retained as code", () => {
  const markdown = [
    "# Sample",
    "The initial APIs of this module are supported since API version 12.",
    "## Example",
    "````text",
    "    ````",
    "## Not an API^99+^",
    "Since: 99.0.0",
    "|key^99+^|literal|",
    "// 自API 99开始支持。",
    "````",
    "## Upcoming^29+^",
    "Removed.",
  ].join("\n")
  const result = projectHuaweiArticle(markdown, "12")
  assert.equal(result.status, "projected")
  assert.equal(result.removedSections, 1)
  assert.equal(result.removedRows, 0)
  assert.match(result.content, /Not an API\^99\+\^/)
  assert.match(result.content, /自API 99开始支持/)
  assert.doesNotMatch(result.content, /Upcoming/)
})

test("fenced HTTP examples are kept only when their explicit API requirements are met", () => {
  const base = [
    "# @ohos.net.http",
    "本模块首批接口从API version 6开始支持。",
    "## 请求示例",
  ]
  const compatible = [
    "```ts",
    "const httpRequest = http.createHttp();",
    "// 从API 26开始，可以使用其他可选的写法。",
    'const text = "// 自API 99开始支持。";',
    "```",
  ]
  const newer = [
    "```ts",
    "const options = {",
    "  body: 'data to send', // 自API 26开始支持。",
    "  queryParams: { page: 1 }, // 自API 26开始支持。",
    "};",
    "```",
  ]
  const patch = [
    "~~~arkts",
    "/*",
    " * This is a second example.",
    " * Requires API version 26.0.1.",
    " */",
    "const patchOnly = newExample();",
    "~~~",
  ]
  const rest = ["## 其他说明", "Independent documentation."]
  const article = [...base, ...compatible, ...newer, ...patch, ...rest].join("\n")

  assert.equal(projectHuaweiArticle(article, 12).content, [...base, ...compatible, ...rest].join("\n"))
  assert.equal(projectHuaweiArticle(article, "26.0.0").content, [...base, ...compatible, ...newer, ...rest].join("\n"))
  assert.equal(projectHuaweiArticle(article, "26.0.1").content, article)
})
