import { readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import JSON5 from "json5"
import { analyzeRecipeSource } from "./recipes/evidence.js"
import { regularText } from "./recipes/corpus.js"
import { MAX_SOURCE, modulePermissions } from "./implementation-check.js"

export interface WorkspaceProfile {
  kits: Record<string, number>
  permissions: string[]
  extensionAbilities: string[]
  dependencies: string[]
  storageStyle?: "preferences" | "rdb" | "both"
  modules: string[]
  filesScanned: number
}

const CACHE_TTL_MS = 15_000
const profileCache = new Map<string, { at: number; profile: WorkspaceProfile }>()

function parseExtensionAbilities(text: string): string[] {
  const mod = JSON5.parse(text)?.module
  const list = mod?.extensionAbilities
  if (!Array.isArray(list)) return []
  return list
    .map((entry: unknown) => typeof (entry as { type?: unknown })?.type === "string" ? (entry as { type: string }).type.trim() : "")
    .filter(Boolean)
}

function parsePackageDependencies(text: string): string[] {
  const pkg = JSON5.parse(text)
  const deps = new Set<string>()
  for (const field of ["dependencies", "devDependencies", "dynamicDependencies"]) {
    const obj = pkg?.[field]
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      for (const name of Object.keys(obj)) {
        if (typeof name === "string" && name.trim()) deps.add(name.trim())
      }
    }
  }
  return [...deps]
}

// Bounded, read-only scan of production ArkTS imports, oh-package.json5 deps,
// and module.json5 permissions & extensionAbilities. Used for tie-breaking
// ambiguous transport/storage choices and workspace diagnostics.
export async function scanWorkspaceProfile(root: string, knownKits: Set<string>): Promise<WorkspaceProfile> {
  const empty: WorkspaceProfile = {
    kits: {}, permissions: [], extensionAbilities: [], dependencies: [], modules: [], filesScanned: 0,
  }
  const directory = await realpath(root).catch(() => undefined)
  if (!directory) return empty
  const cached = profileCache.get(directory)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.profile

  const kitCounts = new Map<string, number>()
  const permissions = new Set<string>()
  const extensionAbilities = new Set<string>()
  const dependencies = new Set<string>()
  const modules: string[] = []
  let hasPreferences = false
  let hasRdb = false
  const pending = [directory]
  let visited = 0
  let filesScanned = 0

  while (pending.length && visited++ < 80 && filesScanned < 40) {
    const dir = pending.shift()!
    if (await realpath(dir).catch(() => "") !== dir) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300)) {
      if (/^\.|^(?:node_modules|oh_modules|build|dist|test|tests|ohosTest|resources|vendor)$/i.test(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory() && pending.length < 80) {
        pending.push(path)
        continue
      }
      if (!entry.isFile()) continue
      const normalized = path.replaceAll("\\", "/")
      if (entry.name === "oh-package.json5") {
        const text = await regularText(path, 64 * 1024).catch(() => undefined)
        if (text) {
          try {
            for (const dep of parsePackageDependencies(text)) dependencies.add(dep)
          } catch { /* ignore malformed oh-package.json5 */ }
        }
        continue
      }
      if (entry.name === "module.json5" && normalized.includes("/src/main/")) {
        const text = await regularText(path, MAX_SOURCE).catch(() => undefined)
        if (text) {
          modules.push(path)
          try {
            for (const perm of modulePermissions(text)) permissions.add(perm)
          } catch { /* ignore malformed module.json5 */ }
          try {
            for (const ext of parseExtensionAbilities(text)) extensionAbilities.add(ext)
          } catch { /* ignore malformed extensionAbilities */ }
        }
        continue
      }
      if (!normalized.includes("/src/main/") || !/\.(?:ets|ts)$/.test(entry.name)) continue
      const source = await regularText(path, 128 * 1024).catch(() => undefined)
      if (!source) continue
      filesScanned++
      if (/\bpreferences\b|@ohos\.data\.preferences\b/.test(source)) hasPreferences = true
      if (/\brelationalStore\b|@ohos\.data\.relationalStore\b/.test(source)) hasRdb = true
      const seen = new Set<string>()
      for (const use of analyzeRecipeSource(source, knownKits).uses) {
        if (!seen.has(use.kit)) {
          seen.add(use.kit)
          kitCounts.set(use.kit, (kitCounts.get(use.kit) ?? 0) + 1)
        }
      }
      if (filesScanned >= 40) break
    }
  }

  const storageStyle = hasPreferences && hasRdb ? "both" : hasPreferences ? "preferences" : hasRdb ? "rdb" : undefined
  const profile: WorkspaceProfile = {
    kits: Object.fromEntries([...kitCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    permissions: [...permissions].sort(),
    extensionAbilities: [...extensionAbilities].sort(),
    dependencies: [...dependencies].sort(),
    ...(storageStyle ? { storageStyle } : {}),
    modules,
    filesScanned,
  }
  if (profileCache.size > 16) profileCache.delete(profileCache.keys().next().value!)
  profileCache.set(directory, { at: Date.now(), profile })
  return profile
}
