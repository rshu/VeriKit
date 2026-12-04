import { rankTaskReferences } from "../reference-ranking.js"
import { projectHuaweiArticle } from "./api-compatibility.js"
import { type DocumentationCache } from "./cache.js"
import { readRebuiltKit, rebuildKit } from "./kit-build.js"
import { type officialDocumentation } from "./runtime.js"
import { normalizeApiVersion, type WorkspaceSdk } from "./workspace-sdk.js"

type OfficialDocumentation = Awaited<ReturnType<typeof officialDocumentation>>
type BuiltKit = NonNullable<Awaited<ReturnType<typeof readRebuiltKit>>>
type BuildDocument = Parameters<typeof rebuildKit>[0]["documents"][number]

interface AdaptiveOptions {
  directory: string
  cache: DocumentationCache
  sdk: WorkspaceSdk
  task: string
  kits: string[]
  refs: number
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

function forTask(kit: BuiltKit, task: string, refs: number) {
  const byPath = new Map(kit.references.map(reference => [reference.path, reference]))
  const ranked = rankTaskReferences(task, kit.references.map(r => ({
    path: r.path,
    title: r.title,
    snippet: r.snippet ?? r.title,
  })), refs)
  return {
    api_version: kit.api,
    skill_path: kit.skillPath,
    manifest_path: kit.manifestPath,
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

export async function adaptDocumentation({ directory, cache, sdk, task, kits, refs, fetched }: AdaptiveOptions) {
  const api = sdk.sdkVersion
  const documentation = fetched.documentation
  const adaptive: Record<string, ReturnType<typeof forTask>> = Object.create(null)
  const unverified: Record<string, number> = Object.create(null)

  if (!api || sdk.status !== "resolved" || sdk.runtimeOS === "OpenHarmony") {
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

  const target = {
    api,
    minApi: normalizeApiVersion(sdk.compatibleSdkVersion),
    runtime: sdk.runtimeOS,
    product: sdk.product,
    compileApi: normalizeApiVersion(sdk.compileSdkVersion),
    targetApi: normalizeApiVersion(sdk.targetSdkVersion),
  }

  for (const kit of kits) {
    const documents: BuildDocument[] = []
    const removeUrls: string[] = []
    for (const reference of fetched.official_references[kit] ?? []) {
      const source = await cache.read(reference.url)
      if (!source) continue
      const projection = projectHuaweiArticle(source.content, api)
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
        unverified[kit] = (unverified[kit] ?? 0) + 1
        if (projection.status === "incompatible" && reference.source === "live") removeUrls.push(reference.url)
      }
    }
    const built = documents.length || removeUrls.length
      ? await rebuildKit({ directory, kit, target, documents, removeUrls })
      : await readRebuiltKit({ directory, kit, target })
    if (built) adaptive[kit] = forTask(built, task, refs)
  }
  return {
    // For a known SDK, only projected snapshots are suitable as implementation
    // references. The raw fetched pages and the bundled fallbacks keep their
    // own provenance and stay outside the adaptive Kit.
    official_references: {},
    adaptive_kits: adaptive,
    documentation: {
      ...documentation,
      adaptive_status: Object.keys(adaptive).length ? "ready" : "bundled-fallback",
      unverified_articles: unverified,
      bundled_fallback_kits: kits.filter(kit => !adaptive[kit]),
    },
  }
}
