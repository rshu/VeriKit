import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { DocumentationCache } from "../src/documentation/cache.ts"
import { HUAWEI_INDEX_URL, HuaweiFetchError } from "../src/documentation/huawei.ts"
import { documentationMode, officialDocumentation } from "../src/documentation/runtime.ts"

const host = "https://developer.huawei.com/consumer/cn"
const guides = host + "/llms/docs-capabilities.txt"
const references = host + "/llms/docs-references.txt"
const newPage = host + "/doc/doccenter-references/api/calendar-resumable-events.md"
const task = "Use Calendar Kit resumable events in a HarmonyOS ArkTS app"
const markdown = "# Resumable Events\n\nAPI 26 example for an already authorized app.\n"
const selected = { refreshArticles: { kit: "calendar-kit", urls: [newPage] } }
const bodies = new Map([
  [HUAWEI_INDEX_URL, `# Root\n- [Guides](${guides})\n- [API Reference](${references})\n`],
  [guides, "# Guide Index\n"],
  [references, `# API Index\n- [References-Calendar Kit-Resumable Events](${newPage}): Resumable Events\n`],
  [newPage, markdown],
])

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "verikit-docs-"))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const cache = new DocumentationCache(temp)
  let current = Date.parse("2026-12-01T00:00:00Z")
  const calls = []
  const fetchResource = async (url, options) => {
    calls.push({ url, etag: options.etag })
    assert.ok(bodies.has(url), `Unexpected request URL: ${url}`)
    if (options.etag) return { status: "not_modified", url, etag: options.etag }
    return { status: "ok", url, text: bodies.get(url), title: "Resumable Events", etag: '"sample-v1"' }
  }
  return {
    cache,
    calls,
    advance(millis) { current += millis },
    lookup(mode, overrides = {}) {
      return officialDocumentation({
        mode, task, refsByKit: { "calendar-kit": [] }, cache, fetchResource,
        now: () => current,
        ...overrides,
      })
    },
  }
}

function pauseFetch(response) {
  let markStarted, finishRequest
  const started = new Promise(resolve => { markStarted = resolve })
  const release = new Promise(resolve => { finishRequest = resolve })
  return {
    started,
    finish: finishRequest,
    async fetchResource(url, options) {
      markStarted(options.etag)
      await release
      return response(url, options)
    },
  }
}

test("a new article can be selected from the official index and read as local Markdown", async t => {
  const f = fixture(t)
  const result = await f.lookup("auto")
  const [doc] = result.official_references["calendar-kit"]
  assert.equal(doc.url, newPage)
  assert.equal(doc.source, "live")
  assert.equal(readFileSync(doc.local_path, "utf8"), markdown)
  assert.deepEqual(result.documentation.bundled_fallback_kits, [])
  assert.equal(f.calls.filter(({ url }) => url === newPage).length, 1)
  const count = f.calls.length
  const cached = await f.lookup("auto")
  assert.equal(cached.official_references["calendar-kit"][0].source, "cache")
  assert.equal(f.calls.length, count)
  assert.ok(f.calls.every(({ url }) => !url.includes("Use%20Calendar")))
})

test("a one-slot scoped worker fetches the indexed List API before an unversioned overview", async t => {
  const f = fixture(t)
  const api = host + "/doc/doccenter-references/api/ts-container-list.md"
  const requests = []
  const result = await f.lookup("auto", {
    task: "创建列表 (List)", refsByKit: { arkui: [] }, sdkScoped: true, background: true, articleLimit: 1,
    async fetchResource(url) {
      if (url.endsWith(".md")) requests.push(url)
      const text = url === references ? "# API Index\n- [References-ArkUI-List](" + api + "): List\n" :
        url === api ? "# List\n该组件从API version 7开始支持。" : bodies.get(url)
      return { status: "ok", url, text }
    },
  })
  assert.deepEqual(requests, [api])
  assert.equal(result.official_references.arkui[0].url, api)
})

test("a one-slot worker honors a moved Preferences API before spending the article budget", async t => {
  const f = fixture(t)
  const moved = host + "/doc/doccenter-references/api/preferences-current.md"
  const title = "@ohos.data.preferences (用户首选项)"
  const requested = []
  const result = await f.lookup("auto", {
    task: "通过用户首选项实现数据持久化 (ArkTS)", refsByKit: { arkdata: [] }, sdkScoped: true, background: true, articleLimit: 1,
    async fetchResource(url) {
      if (url.endsWith(".md")) requested.push(url)
      const text = url === references ? "# API Index\n- [References-ArkData-" + title + "](" + moved + "): " + title + "\n" :
        url === moved ? "# Preferences\n本模块首批接口从API version 9开始支持。" : bodies.get(url)
      return { status: "ok", url, text }
    },
  })
  assert.deepEqual(requested, [moved])
  assert.equal(result.official_references.arkdata[0].url, moved)
})

test("force refresh uses validators and offline mode can read a stale snapshot", async t => {
  const f = fixture(t)
  await f.lookup("auto")
  f.advance(48 * 60 * 60 * 1_000)
  const count = f.calls.length
  const offline = await f.lookup("offline")
  assert.equal(offline.official_references["calendar-kit"][0].source, "stale-cache")
  assert.equal(f.calls.length, count)
  const refresh = await f.lookup("refresh")
  assert.equal(refresh.official_references["calendar-kit"][0].source, "live")
  assert.equal(refresh.official_references["calendar-kit"][0].checked_at, "2026-12-03T00:00:00.000Z")
  assert.ok(f.calls.slice(count).some(call => call.url === newPage && !!call.etag))
  assert.equal(readFileSync(refresh.official_references["calendar-kit"][0].local_path, "utf8"), markdown)
})

test("a delayed 304 cannot replace a newer official article", async t => {
  const f = fixture(t)
  await f.lookup("refresh", selected)

  const paused = pauseFetch((url, options) => ({ status: "not_modified", url, etag: options.etag }))
  const delayed = f.lookup("refresh", { ...selected, fetchResource: paused.fetchResource })
  const revised = "# Resumable Events\n\nNew upstream article.\n"
  try {
    assert.equal(await Promise.race([paused.started, delayed]), '"sample-v1"')
    f.advance(1_000)
    const newer = await f.lookup("refresh", {
      ...selected,
      fetchResource: async url => ({ status: "ok", url, text: revised, etag: '"sample-v2"' }),
    })
    assert.equal(newer.official_references["calendar-kit"][0].source, "live")
    f.advance(1_000)
  } finally {
    paused.finish()
  }

  const [revalidated] = (await delayed).official_references["calendar-kit"]
  assert.equal(revalidated.source, "cache")
  assert.equal(revalidated.checked_at, "2026-12-01T00:00:01.000Z")
  assert.equal(readFileSync(revalidated.local_path, "utf8"), revised)
  const [offline] = (await f.lookup("offline", selected)).official_references["calendar-kit"]
  assert.equal(readFileSync(offline.local_path, "utf8"), revised)
  await f.lookup("refresh", selected)
  assert.equal(f.calls.at(-1).etag, '"sample-v2"')
})

test("a delayed 200 retains the body from the later-started request", async t => {
  const f = fixture(t)
  await f.lookup("refresh", selected)
  f.advance(1_000)
  const paused = pauseFetch(url => ({ status: "ok", url, text: "Earlier body", etag: '"sample-v2"' }))
  const delayed = f.lookup("refresh", { ...selected, fetchResource: paused.fetchResource })
  try {
    assert.equal(await Promise.race([paused.started, delayed]), '"sample-v1"')
    f.advance(1_000)
    await f.lookup("refresh", {
      ...selected,
      fetchResource: async url => ({ status: "ok", url, text: "Later body", etag: '"sample-v3"' }),
    })
    f.advance(1_000)
  } finally {
    paused.finish()
  }

  const [reference] = (await delayed).official_references["calendar-kit"]
  assert.equal(reference.source, "cache")
  assert.equal(reference.checked_at, "2026-12-01T00:00:02.000Z")
  assert.equal(readFileSync(reference.local_path, "utf8"), "Later body")
  assert.equal((await f.cache.read(newPage)).etag, '"sample-v3"')
})

test("304 revalidation preserves the request order of a legacy cached body", async t => {
  const f = fixture(t)
  const originalCheck = Date.parse("2026-12-01T00:00:00Z")
  await f.cache.write({ url: newPage, content: markdown, checkedAt: originalCheck, etag: '"sample-v1"' })
  f.advance(1_000)
  const paused = pauseFetch(url => ({ status: "ok", url, text: "Revised body", etag: '"sample-v2"' }))
  const delayed = f.lookup("refresh", { ...selected, fetchResource: paused.fetchResource })
  try {
    assert.equal(await Promise.race([paused.started, delayed]), '"sample-v1"')
    f.advance(1_000)
    await f.lookup("refresh", selected)
    const revalidated = await f.cache.read(newPage)
    assert.equal(revalidated.checkedAt, originalCheck + 2_000)
    assert.equal(revalidated.requestStartedAt, originalCheck)
    f.advance(1_000)
  } finally {
    paused.finish()
  }

  const [reference] = (await delayed).official_references["calendar-kit"]
  assert.equal(reference.source, "live")
  assert.equal(readFileSync(reference.local_path, "utf8"), "Revised body")
  assert.equal((await f.cache.read(newPage)).requestStartedAt, originalCheck + 1_000)
})

test("offline misses preserve bundled references and auto backs off when Huawei is unreachable", async t => {
  const f = fixture(t)
  assert.deepEqual((await f.lookup("offline")).documentation.bundled_fallback_kits, ["calendar-kit"])
  assert.equal(f.calls.length, 0)
  let failed = 0
  const fetchResource = async () => {
    failed++
    throw new TypeError("Network unavailable")
  }
  assert.deepEqual((await f.lookup("auto", { fetchResource })).documentation.bundled_fallback_kits, ["calendar-kit"])
  const failures = failed
  assert.ok(failures > 0)
  await f.lookup("auto", { fetchResource })
  assert.equal(failed, failures)
  assert.equal((await f.lookup("refresh")).official_references["calendar-kit"][0].url, newPage)
})

test("auto reuses stale official Markdown when its refresh fails", async t => {
  const f = fixture(t)
  await f.lookup("auto")
  f.advance(48 * 60 * 60 * 1_000)
  const { official_references, documentation } = await f.lookup("auto", {
    fetchResource: async () => { throw new TypeError("offline") },
  })
  assert.equal(official_references["calendar-kit"][0].source, "stale-cache")
  assert.deepEqual(documentation.bundled_fallback_kits, [])
})

test("background revalidation uses selected article URLs without fetching indexes", async t => {
  const f = fixture(t)
  await f.lookup("auto")
  f.advance(48 * 60 * 60 * 1_000)
  const count = f.calls.length
  const result = await f.lookup("auto", {
    sdkScoped: true,
    refreshArticles: { kit: "calendar-kit", urls: [newPage, newPage, references, "https://example.com/page.md"] },
  })
  assert.deepEqual(f.calls.slice(count), [{ url: newPage, etag: '"sample-v1"' }])
  assert.equal(result.official_references["calendar-kit"][0].source, "live")
  assert.equal(result.official_references["calendar-kit"][0].checked_at, "2026-12-03T00:00:00.000Z")
})

test("a missing cached article refreshes its indexes and finds a replacement", async t => {
  const f = fixture(t)
  await f.lookup("auto")
  f.advance(48 * 60 * 60 * 1_000)
  const moved = host + "/doc/doccenter-references/api/calendar-resumable-events-overview.md"
  const requested = []
  const result = await f.lookup("auto", {
    sdkScoped: true,
    refreshArticles: { kit: "calendar-kit", urls: [newPage] },
    fetchResource: async url => {
      requested.push(url)
      if (url === newPage) throw new HuaweiFetchError("Gone", 410)
      const text = url === references ? bodies.get(references).replace(newPage, moved)
        : url === moved ? markdown : bodies.get(url)
      assert.ok(text, `Unexpected request URL: ${url}`)
      return { status: "ok", url, title: "Resumable Events", text }
    },
  })
  assert.equal(requested.filter(url => url === newPage).length, 1)
  assert.ok(requested.includes(references))
  assert.deepEqual([...result.missing_articles], [newPage])
  assert.deepEqual(result.official_references["calendar-kit"].map(ref => [ref.url, ref.source]), [
    [newPage, "stale-cache"], [moved, "live"],
  ])
})

test("documentation mode validation is explicit", () => {
  assert.equal(documentationMode(undefined), "auto")
  assert.equal(documentationMode("offline"), "offline")
  assert.throws(() => documentationMode("invalid"), /--docs must be/)
})
