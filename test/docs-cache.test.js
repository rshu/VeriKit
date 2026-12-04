import assert from "node:assert/strict"
import { lstat, mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { DocumentationCache, documentationCacheLimits } from "../src/documentation/cache.ts"

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "verikit-docs-cache-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { cache: new DocumentationCache(directory), directory }
}

function resource(number, content = "# 使用首选项\n\nRead and write preferences.") {
  return { url: `https://docs.example.invalid/article-${number}.md`, content, checkedAt: number }
}

async function metadataFiles(directory) {
  return (await readdir(directory)).filter(name => name.endsWith(".json"))
}

test("official snapshots and HTTP validators survive reopening the disk cache", async t => {
  const { cache, directory } = await fixture(t)
  const article = {
    ...resource(5),
    title: "ArkData Preferences",
    etag: '"docs-v3"',
    lastModified: "Wed, 02 Dec 2026 09:30:00 GMT",
  }
  assert.equal(await cache.read(article.url), undefined)
  assert.equal(await cache.exposeMarkdown(article), undefined)
  await cache.write(article)
  const reopened = new DocumentationCache(directory)
  assert.deepEqual(await reopened.read(article.url), article)
  const path = await reopened.exposeMarkdown(article)
  assert.equal(dirname(path), directory)
  assert.match(path, /\.md$/)
  assert.equal(await readFile(path, "utf8"), article.content)
  assert.equal(await cache.exposeMarkdown(article), path)
  assert.equal((await readdir(directory)).length, 2)
})

test("new content gets its own Markdown path and old versions are bounded", async t => {
  const { cache, directory } = await fixture(t)
  const first = resource(1, "# First version")
  const second = { ...first, content: "# Second version", checkedAt: 2 }
  const third = { ...first, content: "# Third version", checkedAt: 3 }
  await cache.write(first)
  const firstPath = await cache.exposeMarkdown(first)
  await cache.write(second)
  const secondPath = await cache.exposeMarkdown(second)
  assert.notEqual(secondPath, firstPath)
  assert.equal(await readFile(firstPath, "utf8"), first.content)
  await cache.write(third)
  const thirdPath = await cache.exposeMarkdown(third)
  assert.equal(await readFile(thirdPath, "utf8"), third.content)
  assert.equal((await readdir(directory)).filter(name => name.endsWith(".md")).length, 2)
  await cache.write(first)
  assert.deepEqual(await cache.read(first.url), third)
  assert.equal(await cache.exposeMarkdown(first), undefined)
})

test("corrupt, oversized, and inaccessible cache files behave as cache misses", async t => {
  const { cache, directory } = await fixture(t)
  const article = resource(1)
  await cache.write(article)
  const [filename] = await metadataFiles(directory)
  const path = join(directory, filename)
  await writeFile(path, "broken JSON")
  assert.equal(await cache.read(article.url), undefined)
  await writeFile(path, JSON.stringify({ ...article, version: 1, url: resource(2).url }))
  assert.equal(await cache.read(article.url), undefined)
  await writeFile(path, JSON.stringify({ ...article, version: 1, checkedAt: Number.MAX_SAFE_INTEGER }))
  assert.equal(await cache.read(article.url), undefined)
  await truncate(path, documentationCacheLimits.resourceBytes + 1)
  assert.equal(await cache.read(article.url), undefined)
  await cache.write({ ...article, content: "x".repeat(documentationCacheLimits.resourceBytes) })
  assert.equal(await cache.read(article.url), undefined)
  const unavailable = new DocumentationCache(path)
  await unavailable.write(article)
  assert.equal(await unavailable.read(article.url), undefined)
})

test("eviction caps the entry count and removes a Kit's derived Markdown with its metadata", async t => {
  const { cache, directory } = await fixture(t)
  const article = resource(0)
  await cache.write(article)
  const markdown = await cache.exposeMarkdown(article)
  const [filename] = await metadataFiles(directory)
  await utimes(join(directory, filename), new Date(1000), new Date(1000))
  await writeFile(join(directory, "unrelated.md"), "Keep user files intact")

  for (let index = 1; index <= documentationCacheLimits.entries; index++) {
    await cache.write(resource(index))
  }
  assert.equal((await metadataFiles(directory)).length, documentationCacheLimits.entries)
  assert.equal(await cache.read(article.url), undefined)
  await assert.rejects(lstat(markdown), { code: "ENOENT" })
  assert.equal(await readFile(join(directory, "unrelated.md"), "utf8"), "Keep user files intact")
})

test("eviction also caps total disk bytes independently of the entry count", async t => {
  const { cache, directory } = await fixture(t)
  const count = Math.ceil(documentationCacheLimits.totalBytes / documentationCacheLimits.resourceBytes)
  for (let index = 1; index <= count; index++) await cache.write(resource(index))
  for (const filename of await metadataFiles(directory)) {
    await truncate(join(directory, filename), documentationCacheLimits.resourceBytes)
  }
  const latest = resource(count + 1)
  await cache.write(latest)
  const sizes = await Promise.all((await readdir(directory)).map(name => lstat(join(directory, name))))
  assert.ok(sizes.reduce((total, file) => total + file.size, 0) <= documentationCacheLimits.totalBytes)
  assert.deepEqual(await cache.read(latest.url), latest)
})
