import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { lstat, mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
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

test("concurrent writers compare freshness inside the lock and leave reads available", async t => {
  const { cache, directory } = await fixture(t)
  const initial = resource(1, "# Initial")
  const older = { ...initial, content: "# Older response", checkedAt: 2 }
  const newer = { ...initial, content: "# Newer response", checkedAt: 3 }
  await cache.write(initial)

  let pause
  let resume
  const captured = new Promise(done => { pause = done })
  const release = new Promise(done => { resume = done })
  class PausedWriter extends DocumentationCache {
    async read(url) {
      const existing = await super.read(url)
      pause()
      await release
      return existing
    }
  }

  let observed
  class ObservingWriter extends DocumentationCache {
    async read(url) {
      observed = await super.read(url)
      return observed
    }
  }

  const first = new PausedWriter(directory).write(older)
  let second
  try {
    await captured
    assert.deepEqual(await Promise.race([cache.read(initial.url), delay(100)]), initial)
    second = new ObservingWriter(directory).write(newer)
    await Promise.race([second, delay(50)])
  } finally {
    resume()
    await Promise.all([first, second])
  }
  assert.deepEqual(observed, older)
  assert.deepEqual(await cache.read(initial.url), newer)
})

test("an expired lock from an exited cache writer can be recovered", async t => {
  const { cache, directory } = await fixture(t)
  const lock = join(directory, ".cache-writer")
  const result = spawnSync(process.execPath, ["-e", [
    'const { mkdirSync, writeFileSync } = require("node:fs")',
    'const { randomUUID } = require("node:crypto")',
    'const { join } = require("node:path")',
    'mkdirSync(process.argv[1])',
    'writeFileSync(join(process.argv[1], process.pid + "-" + randomUUID()), "")',
  ].join("\n"), lock], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  const [owner] = await readdir(lock)
  const expired = new Date(Date.now() - 120_000)
  await utimes(join(lock, owner), expired, expired)

  const article = resource(1)
  await cache.write(article)
  assert.deepEqual(await cache.read(article.url), article)
  await assert.rejects(lstat(lock), { code: "ENOENT" })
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
