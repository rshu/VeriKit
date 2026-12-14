import { coversReferenceTopics, rankTaskReferences } from "../reference-ranking.js"
import { projectHuaweiArticle } from "./api-compatibility.js"
import { type BackgroundRefreshJob } from "./background.js"
import { DocumentationCache } from "./cache.js"
import { readRebuiltKit, rebuildKit, type KitBuildTarget } from "./kit-build.js"
import { AUTO_ARTICLE_LIMIT, isDocumentationArticleFresh, officialDocumentation } from "./runtime.js"
import { matchesCachedArticle, type RoutedReference } from "./sources.js"
import { normalizeApiVersion, type WorkspaceSdk } from "./workspace-sdk.js"

type OfficialDocumentation = Awaited<ReturnType<typeof officialDocumentation>>
type BuiltKit = NonNullable<Awaited<ReturnType<typeof readRebuiltKit>>>
type BuildDocument = Parameters<typeof rebuildKit>[0]["documents"][number]

interface AdaptiveScope {
  directory: string
  sdk: WorkspaceSdk
  task: string
  kits: string[]
  refs: number
}

interface AdaptiveOptions extends AdaptiveScope {
  cache: DocumentationCache
  fetched: OfficialDocumentation
}

export function workspaceSdkSummary(sdk: WorkspaceSdk) {
  return {
    status: sdk.status,
    api_version: sdk.sdkVersion,
    source: sdk.source,
    compile_api: normalizeApiVersion(sdk.compileSdkVersion),
    target_api: normalizeApiVersion(sdk.targetSdkVersion),
    minimum_api: normalizeApiVersion(sdk.compatibleSdkVersion),
    runtime: sdk.runtimeOS,
    product: sdk.product,
    products: sdk.products,
    profile_path: sdk.profilePath,
    reason: sdk.reason,
  }
}

function forTask(built: BuiltKit, kit: string, task: string, refs: number) {
  const relevant = built.references.filter(reference => matchesCachedArticle(task, kit, reference))
  const byPath = new Map(relevant.map(reference => [reference.path, reference]))
  const ranked = rankTaskReferences(task, relevant.map(r => ({
    path: r.path,
    title: r.title,
    snippet: r.snippet ?? r.title,
  })), refs, kit)
  if (!ranked.length) return
  return {
    api_version: built.api,
    skill_path: built.skillPath,
    manifest_path: built.manifestPath,
    references: ranked.map(({ path, title, score }) => {
      const r = byPath.get(path)!
      return {
        title, score, path, local_path: r.localPath, url: r.url,
        compatibility: r.compatibility,
        minimum_api: r.minimumApi,
        checked_at: r.checkedAt === undefined ? undefined : new Date(r.checkedAt).toISOString(),
      }
    }),
  }
}

type AdaptiveKit = NonNullable<ReturnType<typeof forTask>>

export function targetForSdk(sdk: WorkspaceSdk): KitBuildTarget | undefined {
  if (!sdk.sdkVersion || sdk.status !== "resolved" || sdk.runtimeOS === "OpenHarmony") return
  return {
    api: sdk.sdkVersion,
    minApi: normalizeApiVersion(sdk.compatibleSdkVersion),
    runtime: sdk.runtimeOS,
    product: sdk.product,
    compileApi: normalizeApiVersion(sdk.compileSdkVersion),
    targetApi: normalizeApiVersion(sdk.targetSdkVersion),
  }
}

// Both a full cache hit and a partial projection can serve expired references.
// Use the URLs actually shown to the agent, even if there is no bundled match.
export function staleRefreshJobs(directory: string, target: KitBuildTarget, adaptive: Record<string, AdaptiveKit>) {
  const now = Date.now()
  const jobs: BackgroundRefreshJob[] = []
  for (const [kit, ranked] of Object.entries(adaptive)) {
    const urls = ranked.references.filter(ref => !isDocumentationArticleFresh(Date.parse(ref.checked_at ?? ""), now))
      .slice(0, AUTO_ARTICLE_LIMIT).map(ref => ref.url)
    if (urls.length) jobs.push({ directory, kit, target, urls })
  }
  return jobs
}

export async function readCachedAdaptiveDocumentation({ directory, sdk, task, kits, refs }: AdaptiveScope) {
  const target = targetForSdk(sdk)
  if (!target || !kits.length) return
  const adaptive: Record<string, AdaptiveKit> = Object.create(null)
  const matched: { title: string }[] = []

  for (const kit of kits) {
    const built = await readRebuiltKit({ directory, kit, target })
    if (!built) return
    const ranked = forTask(built, kit, task, refs)
    if (!ranked) return
    matched.push(...ranked.references)
    adaptive[kit] = ranked
  }
  if (!coversReferenceTopics(task, matched, adaptive.arkui?.references)) return
  const jobs = staleRefreshJobs(directory, target, adaptive)

  return {
    jobs,
    result: {
      official_references: {},
      adaptive_kits: adaptive,
      documentation: {
        mode: "auto",
        adaptive_status: "ready",
        cache_status: jobs.length ? "stale-cache" : "fresh-cache",
        unverified_articles: {},
        bundled_fallback_kits: [],
      },
    },
  }
}

async function updateKit({ directory, kit, target, cache }: {
  directory: string
  kit: string
  target: KitBuildTarget
  cache: DocumentationCache
}, references: OfficialDocumentation["official_references"][string], missing?: ReadonlyMap<string, string>) {
  const documents: BuildDocument[] = []
  const removeUrls: string[] = []
  let unverified = 0
  for (const reference of references ?? []) {
    const source = await cache.read(reference.url)
    if (!source) continue
    const projection = projectHuaweiArticle(source.content, target.api)
    if (projection.status === "projected" && projection.content) {
      documents.push({
        title: reference.title,
        url: reference.url,
        markdown: projection.content,
        compatibility: "projected",
        minimumApi: projection.minimumApi,
        checkedAt: source.checkedAt,
      })
    } else {
      unverified++
      if (projection.status === "incompatible" && reference.source === "live") removeUrls.push(reference.url)
    }
  }
  if (missing) {
    for (const [url, title] of missing) {
      // Retire a removed URL only after its same-title successor projects
      // successfully for this workspace's SDK.
      if (documents.some(doc => !missing.has(doc.url) && doc.title === title)) removeUrls.push(url)
    }
  }
  const built = documents.length || removeUrls.length
    ? await rebuildKit({ directory, kit, target, documents, removeUrls })
    : await readRebuiltKit({ directory, kit, target })
  return { built, unverified }
}

export async function refreshCachedKit({ directory, kit, target, urls }: BackgroundRefreshJob,
  seed: RoutedReference[] = []): Promise<void> {
  const cache = new DocumentationCache(directory)
  const published = await readRebuiltKit({ directory, kit, target })
  const titles = new Map(published?.references.map(ref => [ref.url, ref.title]))
  // Recover moved pages using public source titles, including when only the
  // generated Kit still has a copy of the old reference.
  const task = urls.length ? urls.map(url => titles.get(url) ?? new URL(url).pathname.split("/").at(-1)).join(" ")
    : seed.map(ref => ref.title).join(" ")
  if (!task) return
  const fetched = await officialDocumentation({
    mode: "auto", background: true, task, refsByKit: { [kit]: seed }, cache, sdkScoped: true,
    ...(urls.length ? { refreshArticles: { kit, urls } } : { articleLimit: seed.length }),
  })
  const references = fetched.official_references[kit]
  if (references?.length) {
    const missing = new Map<string, string>()
    for (const url of fetched.missing_articles ?? []) {
      const title = titles.get(url) ?? references.find(ref => ref.url === url)?.title
      if (title) missing.set(url, title)
    }
    await updateKit({ directory, kit, target, cache }, references, missing)
  }
}

export async function adaptDocumentation({ directory, cache, sdk, task, kits, refs, fetched }: AdaptiveOptions) {
  const documentation = fetched.documentation
  const adaptive: Record<string, AdaptiveKit> = Object.create(null)
  const unverified: Record<string, number> = Object.create(null)

  const target = targetForSdk(sdk)
  if (!target) {
    return {
      official_references: {},
      adaptive_kits: adaptive,
      documentation: {
        ...documentation,
        adaptive_status: sdk.runtimeOS === "OpenHarmony" ? "unsupported-runtime" : sdk.status,
        bundled_fallback_kits: kits,
      },
    }
  }

  for (const kit of kits) {
    const refreshed = await updateKit({ directory, kit, target, cache }, fetched.official_references[kit])
    const { built } = refreshed
    if (refreshed.unverified) unverified[kit] = refreshed.unverified
    const ranked = built && forTask(built, kit, task, refs)
    if (ranked) adaptive[kit] = ranked
  }
  const matched = Object.values(adaptive).flatMap(kit => kit.references)
  const coversTopics = coversReferenceTopics(task, matched, adaptive.arkui?.references)
  const fallback = kits.filter(kit => !adaptive[kit] || !coversTopics)
  return {
    // For a known SDK, only projected snapshots are suitable as implementation
    // references. The raw fetched pages and the bundled fallbacks keep their
    // own provenance and stay outside the adaptive Kit.
    official_references: {},
    adaptive_kits: adaptive,
    documentation: {
      ...documentation,
      adaptive_status: matched.length ? (fallback.length ? "partial" : "ready") : "bundled-fallback",
      unverified_articles: unverified,
      bundled_fallback_kits: fallback,
    },
  }
}
