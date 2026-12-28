import { join } from "node:path"
import { readdir, realpath } from "node:fs/promises"
import { analyzeRecipeSource } from "../recipes/evidence.js"
import { regularText } from "../recipes/corpus.js"
import { targetForSdk } from "./adaptive.js"
import { readRebuiltKit } from "./kit-build.js"
import { isDocumentationArticleFresh, documentationCacheDirectory, AUTO_ARTICLE_LIMIT } from "./runtime.js"
import { queueDocumentationRefresh } from "./background.js"
import type { WorkspaceSdk } from "./workspace-sdk.js"

// Explicit prefetch only. A bounded scan of production ArkTS determines
// candidate Kits. Neither source text nor workspace identifiers enter URLs.
async function usedKits(root: string, kits: Set<string>) {
  const directory = await realpath(root)
  const pending = [directory]
  const counts = new Map<string, { files: number; symbols: Set<string> }>()
  let visited = 0, sources = 0
  while (pending.length && visited++ < 100 && sources < 60) {
    const dir = pending.shift()!
    if (await realpath(dir).catch(() => "") !== dir) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name)).slice(0, 500)) {
      if (/^\.|^(?:node_modules|oh_modules|build|dist|test|tests|ohosTest|resources|vendor)$/i.test(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory() && pending.length < 100) pending.push(path)
      if (!entry.isFile() || !path.replaceAll("\\", "/").includes("/src/main/") || !/\.ets$/.test(entry.name)) continue
      const source = await regularText(path, 128 * 1024).catch(() => undefined)
      if (!source) continue
      const seen = new Set<string>()
      for (const use of analyzeRecipeSource(source, kits).uses) {
        if (use.useOffset === undefined) continue
        const value = counts.get(use.kit) ?? { files: 0, symbols: new Set<string>() }
        if (!seen.has(use.kit)) value.files++
        seen.add(use.kit)
        if (use.member && value.symbols.size < 10) value.symbols.add(use.member)
        counts.set(use.kit, value)
      }
      if (++sources >= 60) break
    }
  }
  return counts
}

export async function coverageInventory(sdk: WorkspaceSdk, kits: Set<string>, entrypoint: string,
  prefetch: boolean, seed: (kit: string, symbols: string[]) => Promise<number | undefined>) {
  const target = targetForSdk(sdk)
  if (!target) throw Error("Resolve a HarmonyOS SDK before checking documentation coverage")
  const directory = documentationCacheDirectory()
  const dependencies = prefetch && sdk.workspaceRoot ? await usedKits(sdk.workspaceRoot, kits) : new Map()
  const rows = []
  const now = Date.now()
  const queued: string[] = []
  for (const kit of [...kits].sort((a,b) => (dependencies.get(b)?.files ?? 0) - (dependencies.get(a)?.files ?? 0))) {
    const built = await readRebuiltKit({ kit, directory, target })
    const refs = built?.references ?? []
    const expired = refs.filter(ref => !isDocumentationArticleFresh(ref.checkedAt, now))
    const dependency = dependencies.get(kit)
    rows.push({ kit, projected: refs.length, stale: expired.length, used_in_files: dependency?.files,
      freshness: !refs.length ? "missing" : expired.length ? "stale" : "fresh" })
    if (!dependency || queued.length >= AUTO_ARTICLE_LIMIT || (refs.length && !expired.length)) continue
    const index = expired.length ? undefined : await seed(kit, [...dependency.symbols])
    if (!expired.length && index === undefined) continue
    const ready = await queueDocumentationRefresh(entrypoint, { directory, target, kit,
      urls: expired.slice(0, 1).map(ref => ref.url), referenceIndices: index === undefined ? undefined : [index] })
    if (ready) queued.push(kit)
  }
  return { target, queued, kits: rows }
}
