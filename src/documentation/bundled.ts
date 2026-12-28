import { join } from "node:path"
import { filterBundledGuide } from "./api-compatibility.js"
import { type DocumentationCache } from "./cache.js"
import { cleanKitMarkdown, kitBuildLimits, readLimited } from "./kit-build.js"
import { type RoutedReference } from "./sources.js"
import { type WorkspaceSdk } from "./workspace-sdk.js"

interface BundleScope {
  root: string
  sdk: WorkspaceSdk
  cache: DocumentationCache
  references: Record<string, RoutedReference[]>
}

// Preserve the original references for public title-based discovery. The
// copy shown to the agent must never point back to a rejected example, even
// when the cache is read-only or the official service is unavailable.
export async function scopeBundledReferences({ root, sdk, cache, references }: BundleScope) {
  const api = sdk.sdkVersion
  if (!api || sdk.status !== "resolved" || sdk.runtimeOS === "OpenHarmony") return references
  const filter = async (kit: string, ref: RoutedReference) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(kit) || !/^references\/[^/\\\0]+\.md$/.test(ref.path)) return
    const source = await readLimited(join(root, "skills", kit, ref.path), kitBuildLimits.documentBytes)
    if (!source) return
    const markdown = source.replace(/\r\n?/g, "\n")
    const projected = filterBundledGuide(markdown, api, kit, ref.title)
    if (!projected) return
    if (projected === markdown) return ref
    const content = cleanKitMarkdown(projected)
    if (!content) return

    // Distinct namespace from raw Huawei URLs. Share their size limits,
    // immutable Markdown copies and eviction policy.
    const url = `verikit:bundled/${kit}/${api}/${ref.path}`
    const resource = { url, content, checkedAt: Date.now() }
    if ((await cache.read(url))?.content !== content) await cache.write(resource)
    const local_path = await cache.exposeMarkdown(resource)
    if (local_path) return {
      title: ref.title, score: ref.score, local_path, compatibility: "filtered-bundle", api_version: api,
    }
  }
  // A manual --refs request can span the entire catalog. Bound open files
  // while keeping the default five references in one batch.
  const result: Record<string, NonNullable<Awaited<ReturnType<typeof filter>>>[]> = Object.create(null)
  for (const [kit, refs] of Object.entries(references)) {
    result[kit] = []
    for (let i = 0; i < refs.length; i += 8) {
      const scoped = await Promise.all(refs.slice(i, i + 8).map(ref => filter(kit, ref)))
      for (const ref of scoped) if (ref) result[kit].push(ref)
    }
  }
  return result
}
