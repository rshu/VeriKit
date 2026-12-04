import assert from "node:assert/strict"
import { test } from "node:test"
import {
  fetchHuaweiResource,
  HUAWEI_INDEX_URL,
  huaweiResourceKind,
  parseHuaweiIndex,
} from "../src/documentation/huawei.ts"

const index = "https://developer.huawei.com/consumer/cn/llms/docs-references.txt"
const article = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"
const body = "# @ohos.data.preferences (用户首选项)\n\nPreferences application data storage.\n"

test("Huawei's root index and section index only accept official links of the next level", () => {
  const root = [
    `- [API Reference](${index}): Interface definitions`,
    `- [Wrong level](${article})`,
    `- [Wrong origin](${index.replace("developer.huawei.com", "developer.huawei.com.example.org")})`,
    `- [Duplicate](${index})`,
  ].join("\n")
  assert.deepEqual(parseHuaweiIndex(root, HUAWEI_INDEX_URL), [{
    title: "API Reference", url: index, description: "Interface definitions", kind: "index",
  }])

  const section = [
    `- [ArkData（方舟数据管理）-首选项 [ArkTS]](${article})：用户首选项 (ArkTS)`,
    `- [Wrong level](${HUAWEI_INDEX_URL})`,
    `- [Non-doc](${article.replace("/doc/", "/download/")})`,
    `- [Redirect query](${article}?redirect=example.org)`,
  ].join("\n")
  assert.deepEqual(parseHuaweiIndex(section, index), [{
    title: "ArkData（方舟数据管理）-首选项 [ArkTS]", url: article, description: "用户首选项 (ArkTS)", kind: "document",
  }])
  assert.equal(huaweiResourceKind("https://user@developer.huawei.com/config/llms.txt"), undefined)
  assert.equal(huaweiResourceKind("http://developer.huawei.com/config/llms.txt"), undefined)
})

test("Huawei article requests share conditional headers and the caller's abort signal", async () => {
  const signal = new AbortController().signal
  const lastModified = "Wed, 02 Dec 2026 20:00:00 GMT"
  const result = await fetchHuaweiResource(article, {
    signal,
    etag: '"old"',
    lastModified,
    fetch: async (url, request) => {
      assert.equal(url, article)
      assert.equal(request.redirect, "manual")
      assert.equal(request.signal, signal)
      assert.equal(request.headers.get("if-none-match"), '"old"')
      assert.equal(request.headers.get("if-modified-since"), lastModified)
      return new Response(body, { headers: { "content-type": "text/markdown; charset=utf-8", etag: '"new"' } })
    },
  })
  assert.equal(result.status, "ok")
  assert.equal(result.title, "@ohos.data.preferences (用户首选项)")
  assert.equal(result.text, body)
  assert.equal(result.etag, '"new"')

  const unchanged = await fetchHuaweiResource(article, {
    etag: '"new"',
    fetch: async () => new Response(null, { status: 304 }),
  })
  assert.equal(unchanged.status, "not_modified")
})

test("Huawei retrieval accepts only approved redirects and bounded Markdown", async () => {
  const alias = article.replace("js-apis-data-preferences", "prefs")
  const accepted = await fetchHuaweiResource(alias, {
    fetch: async url => url === alias
      ? new Response(null, { status: 302, headers: { location: article } })
      : new Response(body, { headers: { "content-type": "text/markdown" } }),
  })
  assert.equal(accepted.url, article)

  let count = 0
  await assert.rejects(fetchHuaweiResource(article, {
    fetch: async () => {
      count++
      return new Response(null, { status: 302, headers: { location: "https://example.org/doc.md" } })
    },
  }), /leaves its allowed paths/)
  assert.equal(count, 1)

  await assert.rejects(fetchHuaweiResource(article, {
    fetch: async () => new Response("<!DOCTYPE html><p>Please sign in</p>", {
      headers: { "content-type": "text/html" },
    }),
  }), /not plain text or Markdown/)
  await assert.rejects(fetchHuaweiResource(index, {
    fetch: async () => new Response("# Plain error message\nTry again later\n"),
  }), /Unexpected Huawei documentation format/)

  await assert.rejects(fetchHuaweiResource(article, {
    fetch: async () => new Response(`# API Reference\n${"a".repeat(2 * 1024 * 1024)}`),
  }), /exceeds its size limit/)
})
