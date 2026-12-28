import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { DocumentationCache, type CachedResource } from "./cache.js"
import { HUAWEI_INDEX_URL, HuaweiFetchError, fetchHuaweiResource, huaweiResourceKind, parseHuaweiIndex } from "./huawei.js"
import { chooseSectionIndexes, documentationLanguage, selectOfficialArticles, type RoutedReference } from "./sources.js"

export type DocumentationMode = "auto" | "offline" | "refresh"

type Freshness = "live" | "cache" | "stale-cache"

interface OfficialReference {
  title: string
  url: string
  local_path?: string
  source: Freshness
  checked_at: string
  last_modified?: string
  bundled_path?: string
}

interface DocumentationOptions {
  mode: DocumentationMode
  task: string
  refsByKit: Readonly<Record<string, readonly RoutedReference[]>>
  cache: DocumentationCache
  sdkScoped?: boolean
  background?: boolean
  articleLimit?: number
  refreshArticles?: { kit: string; urls: readonly string[] }
  fetchResource?: typeof fetchHuaweiResource
  now?: () => number
}

interface LoadedResource {
  resource: CachedResource
  source: Freshness
}

const hour = 60 * 60 * 1_000
const INDEX_TTL = 7 * 24 * hour
const ARTICLE_TTL = 24 * hour
export const AUTO_ARTICLE_LIMIT = 3
const AUTO_BUDGET = 2_500
const REFRESH_BUDGET = 8_000
const MAX_SECTION_INDEXES = 2
const BACKOFF_KEY = "verikit:documentation-network-failure"
const BACKOFF_DURATION = 60_000
const UPSTREAM_UNAVAILABLE = "unavailable"

function isFresh(resource: Pick<CachedResource, "checkedAt">, now: number, lifetime: number) {
  const age = now - resource.checkedAt
  return age >= 0 && age < lifetime
}

export function isDocumentationArticleFresh(checkedAt: number, now = Date.now()) {
  return isFresh({ checkedAt }, now, ARTICLE_TTL)
}

export function documentationMode(value: string | undefined): DocumentationMode {
  if (value === undefined) return "auto"
  if (value === "auto" || value === "offline" || value === "refresh") return value
  throw new Error("--docs must be auto, offline, or refresh")
}

export function documentationCacheDirectory(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VERIKIT_DOCS_CACHE_DIR) return resolve(env.VERIKIT_DOCS_CACHE_DIR)
  if (env.CLAUDE_PLUGIN_DATA) return resolve(env.CLAUDE_PLUGIN_DATA, "docs")
  const cacheHome = env.XDG_CACHE_HOME || (process.platform === "win32" ? env.LOCALAPPDATA : undefined)
  return resolve(cacheHome || join(homedir(), ".cache"), "verikit", "docs")
}

export async function officialDocumentation({
  mode, task, refsByKit, cache, sdkScoped = false, refreshArticles, background = false, articleLimit = AUTO_ARTICLE_LIMIT, fetchResource = fetchHuaweiResource, now = Date.now,
}: DocumentationOptions) {
  const kits = refreshArticles ? [refreshArticles.kit] : Object.keys(refsByKit)
  const maximum = mode === "refresh" ? 6 : Math.min(AUTO_ARTICLE_LIMIT, Math.max(1, articleLimit))
  const official: Record<string, OfficialReference[]> = Object.create(null)
  const controller = new AbortController()
  const timer = mode === "offline" ? undefined : setTimeout(
    () => controller.abort(), mode === "refresh" || refreshArticles || background ? REFRESH_BUDGET : AUTO_BUDGET,
  )
  const requests = new Map<string, Promise<LoadedResource | undefined>>()
  let coolingDown = false
  let previousBackoff: CachedResource | undefined
  let attempted = 0
  let networkFailures = 0
  let successful = 0
  const missingSelectedArticles = new Set<string>()

  function cachedResult(resource: CachedResource, maxAge: number): LoadedResource {
    return { resource, source: isFresh(resource, now(), maxAge) ? "cache" : "stale-cache" }
  }

  async function load(url: string, maxAge: number, force: boolean): Promise<LoadedResource | undefined> {
    const cached = await cache.read(url)
    const fallback = cached ? cachedResult(cached, maxAge) : undefined
    if (mode === "offline" || coolingDown || controller.signal.aborted || (mode === "auto" && !force && fallback?.source === "cache")) {
      return fallback
    }
    attempted++
    try {
      const requestStartedAt = now()
      const response = await fetchResource(url, {
        signal: controller.signal,
        etag: cached?.etag,
        lastModified: cached?.lastModified,
      })
      if (response.status === "not_modified") {
        if (!cached) return undefined
        const revalidated = {
          ...cached,
          checkedAt: now(),
          requestStartedAt: cached.requestStartedAt ?? cached.checkedAt,
          etag: response.etag ?? cached.etag,
          lastModified: response.lastModified ?? cached.lastModified,
        }
        const current = await cache.write(revalidated, cached) ?? await cache.read(url)
        successful++
        if (current === revalidated) return { resource: current, source: "live" }
        if (!current) return fallback
        return cachedResult(current, maxAge)
      }
      const resource = {
        url,
        content: response.text,
        checkedAt: now(),
        requestStartedAt,
        title: response.title,
        etag: response.etag,
        lastModified: response.lastModified,
      }
      const current = await cache.write(resource)
      successful++
      if (current && current !== resource) return cachedResult(current, maxAge)
      return { resource, source: "live" }
    } catch (error) {
      if (refreshArticles?.urls.includes(url) && error instanceof HuaweiFetchError && (error.status === 404 || error.status === 410)) {
        missingSelectedArticles.add(url)
      }
      if (controller.signal.aborted || error instanceof TypeError ||
        (error instanceof HuaweiFetchError && (error.status === 429 || (error.status ?? 0) >= 500))) {
        networkFailures++
      }
      return fallback
    }
  }

  function get(url: string, maxAge: number, force = false) {
    let pending = requests.get(url)
    if (!pending) {
      pending = load(url, maxAge, force)
      requests.set(url, pending)
    }
    return pending
  }

  async function materialize(article: { kit: string; url: string; title: string; bundledPath?: string }) {
    const result = await get(article.url, ARTICLE_TTL)
    if (!result) return
    const path = sdkScoped ? undefined : await cache.exposeMarkdown(result.resource)
    if (!sdkScoped && !path) return
    return {
      kit: article.kit,
      reference: {
        title: result.resource.title || article.title,
        url: article.url,
        local_path: path,
        source: result.source,
        checked_at: new Date(result.resource.checkedAt).toISOString(),
        last_modified: result.resource.lastModified,
        bundled_path: article.bundledPath,
      } satisfies OfficialReference,
    }
  }

  function collect(materialized: Awaited<ReturnType<typeof materialize>>[]) {
    for (const item of materialized) {
      if (item) (official[item.kit] ??= []).push(item.reference)
    }
  }

  async function discover(recheckIndexes = false) {
    // Start one known article alongside discovery to get useful cold-cache
    // results within the same deadline, even if an index is slow.
    const candidate = mode === "auto" && !recheckIndexes
      ? selectOfficialArticles(task, refsByKit, [], 1, sdkScoped)[0] : undefined
    // A speculative overview guide can consume the only available slot
    // before discovery returns the versioned component API. Leave that
    // slot free for SDK-scoped discovery. Offline seeds remain eligible.
    // A one-slot worker also must not reserve the only download for a
    // hard-coded API before discovering a moved URL. Seeds are still part
    // of normal selection when no index is available.
    const seed = sdkScoped && (candidate?.url.includes("/doccenter-capabilities/") ||
      (background && maximum === 1)) ? undefined : candidate
    if (seed) void get(seed.url, ARTICLE_TTL)
    // On an interactive turn, start the known sections immediately from the
    // previous root or verified defaults. Refresh can wait for the new root.
    const rootRefresh = mode === "auto" && !recheckIndexes ? get(HUAWEI_INDEX_URL, INDEX_TTL) : undefined
    const root = mode === "refresh" || recheckIndexes
      ? (await get(HUAWEI_INDEX_URL, INDEX_TTL, recheckIndexes))?.resource
      : await cache.read(HUAWEI_INDEX_URL)
    const rootEntries = root ? parseHuaweiIndex(root.content, HUAWEI_INDEX_URL) : []
    const indexes = chooseSectionIndexes(kits, rootEntries, documentationLanguage(task)).slice(0, MAX_SECTION_INDEXES)
    const sectionEntries = (await Promise.all(indexes.map(async ({ url }) => {
      const index = await get(url, INDEX_TTL, recheckIndexes)
      return index ? parseHuaweiIndex(index.resource.content, url) : []
    }))).flat()
    const lookups = recheckIndexes ? maximum + (refreshArticles?.urls.length ?? 0) : maximum
    const discovered = selectOfficialArticles(task, refsByKit, sectionEntries, lookups, sdkScoped)
    // The current index can replace a seeded URL. Count any speculative
    // request toward the same download cap and prefer the current mapping.
    const reserved = seed && !discovered.some(article => article.url === seed.url) ? 1 : 0
    const articles = discovered.filter(article => !recheckIndexes || !requests.has(article.url)).slice(0, maximum - reserved)

    const materialized = await Promise.all(articles.map(materialize))
    if (reserved && seed && !materialized.some(item => item?.kit === seed.kit)) {
      materialized.push(await materialize(seed))
    }
    collect(materialized)
    await rootRefresh
  }

  try {
    if (kits.length && mode !== "offline") {
      previousBackoff = await cache.read(BACKOFF_KEY)
      coolingDown = mode === "auto" && previousBackoff?.content === UPSTREAM_UNAVAILABLE &&
        isFresh(previousBackoff, now(), BACKOFF_DURATION)
    }
    if (refreshArticles) {
      const articles = [...new Set(refreshArticles.urls)].filter(url => huaweiResourceKind(url) === "document").slice(0, maximum)
      collect(await Promise.all(articles.map(url => materialize({ kit: refreshArticles.kit, url, title: url }))))
      // A removed article can have a successor in Huawei's current index.
      // Keep the previous snapshot usable throughout the same worker budget.
      if (missingSelectedArticles.size && !controller.signal.aborted) await discover(true)
    } else if (kits.length) {
      await discover()
    }
    if (attempted > 0 && attempted === networkFailures) {
      await cache.write({ url: BACKOFF_KEY, content: UPSTREAM_UNAVAILABLE, checkedAt: now() })
    } else if (successful && previousBackoff?.content === UPSTREAM_UNAVAILABLE) {
      await cache.write({ url: BACKOFF_KEY, content: "available", checkedAt: now() })
    }
    return {
      official_references: official,
      documentation: { mode, bundled_fallback_kits: kits.filter(kit => !official[kit]?.length) },
      ...(refreshArticles ? { missing_articles: missingSelectedArticles } : {}),
    }
  } finally {
    clearTimeout(timer)
  }
}
