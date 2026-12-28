import { existsSync } from "node:fs"
import { lstat, readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { targetForSdk, workspaceSdkSummary } from "./documentation/adaptive.js"
import { readRebuiltKit } from "./documentation/kit-build.js"
import { documentationCacheDirectory, documentationMode, isDocumentationArticleFresh } from "./documentation/runtime.js"
import { documentationLanguage } from "./documentation/sources.js"
import { kitExports } from "./documentation/sdk-symbols.js"
import type { WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { scanWorkspaceProfile } from "./workspace-profile.js"

export interface DoctorCatalogInfo {
  root: string
  contractsDir: string
  manifestsDir: string
  compositionsFile: string
  skillsCount: number
  contractsCount: number
  manifestsCount: number
  recipesCount: number
  routingIndexPresent: boolean
  knownKits: Set<string>
}

async function countJsonFiles(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir)
    return entries.filter(name => name.endsWith(".json")).length
  } catch {
    return 0
  }
}

async function inspectFeedbackStore() {
  const mode = process.env.VERIKIT_FEEDBACK || "workspace"
  const dir = process.env.VERIKIT_FEEDBACK_DIR || join(homedir(), ".verikit", "feedback")
  const out = { mode, dir, records_total: 0, records_active: 0, records_expired: 0 }
  if (mode === "off") return out
  const now = Date.now()
  const stack: Array<{ path: string; depth: number }> = [{ path: dir, depth: 0 }]
  let inspected = 0
  while (stack.length && inspected < 500) {
    const current = stack.pop()!
    const entries = await readdir(current.path, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (inspected >= 500) break
      const child = join(current.path, entry.name)
      if (entry.isDirectory() && current.depth < 4) {
        stack.push({ path: child, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue
      inspected++
      out.records_total++
      try {
        const raw = await readFile(child, "utf8")
        const parsed = JSON.parse(raw) as { expiresAt?: number; kits?: string[] }
        if (Array.isArray(parsed.kits) && parsed.kits.length === 0) {
          out.records_total--
          continue
        }
        if (typeof parsed.expiresAt === "number" && parsed.expiresAt > now) out.records_active++
        else out.records_expired++
      } catch {
        out.records_expired++
      }
    }
  }
  return out
}

async function inspectGateLog() {
  const dir = process.env.VK_LOG_DIR || join(homedir(), ".verikit")
  const logPath = join(dir, "gate.log")
  const byKit: Record<string, number> = Object.create(null)
  let total = 0
  let unverified = 0
  try {
    const info = await lstat(logPath)
    if (info.isFile() && info.size <= 4 * 1024 * 1024) {
      const text = await readFile(logPath, "utf8")
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const entry = JSON.parse(line) as { kits?: string[]; status?: string }
          total++
          if (entry.status === "unverified") unverified++
          for (const kit of entry.kits ?? []) {
            if (typeof kit === "string" && /^[a-z0-9-]+$/.test(kit)) {
              byKit[kit] = (byKit[kit] ?? 0) + 1
            }
          }
        } catch { /* ignore malformed lines */ }
      }
    }
  } catch {
    // No advisories logged yet.
  }
  return { log_path: logPath, total, unverified, by_kit: byKit }
}

export async function runDoctor(options: {
  workspace: string
  sdk: WorkspaceSdk
  catalog: DoctorCatalogInfo
  sdkRoot?: string
}) {
  const { workspace, sdk, catalog, sdkRoot } = options
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10)
  const hints: string[] = []
  if (nodeMajor < 22) hints.push("Upgrade Node.js to 22 or later for VeriKit hooks and CLI.")
  if (!catalog.routingIndexPresent) hints.push("dist/routing-index.json is missing. Run `npm run build` from the VeriKit root.")
  if (sdk.status === "ambiguous") {
    hints.push(`Multiple SDK products found (${(sdk.products ?? []).join(", ")}). Set VERIKIT_SDK_PRODUCT or pass --product.`)
  } else if (sdk.status === "unknown") {
    hints.push("No build-profile.json5 detected. Pass --api-version or open a HarmonyOS project workspace.")
  } else if (sdk.runtimeOS === "OpenHarmony") {
    hints.push("OpenHarmony runtime detected; adaptive Huawei online documentation is disabled and bundled guides are used.")
  }

  const target = targetForSdk(sdk)
  const cacheDir = documentationCacheDirectory()
  const docsMode = documentationMode(process.env.VERIKIT_DOCS_MODE)
  const docsLang = documentationLanguage(undefined)
  let cachedKits = 0
  let freshKits = 0
  let staleKits = 0
  if (target) {
    const now = Date.now()
    for (const kit of catalog.knownKits) {
      const built = await readRebuiltKit({ kit, directory: cacheDir, target })
      if (!built?.references.length) continue
      cachedKits++
      if (built.references.some(ref => !isDocumentationArticleFresh(ref.checkedAt, now))) staleKits++
      else freshKits++
    }
  }

  const profileRoot = sdk.workspaceRoot ?? workspace
  const profile = await scanWorkspaceProfile(profileRoot, catalog.knownKits)

  let sdkRootStatus: { configured: boolean; path_present: boolean; matched: boolean } = {
    configured: false,
    path_present: false,
    matched: false,
  }
  const configuredSdkRoot = sdkRoot ?? (process.env.VERIKIT_SDK_ROOT || undefined)
  if (configuredSdkRoot) {
    const resolvedRoot = resolve(configuredSdkRoot)
    const present = isAbsolute(resolvedRoot) && existsSync(resolvedRoot)
    let matched = false
    if (present && sdk.status === "resolved") {
      // Probe a standard Kit declaration to verify exact API match.
      const exports = await kitExports(resolvedRoot, "@kit.ArkUI", sdk)
        .catch(() => undefined)
        ?? await kitExports(resolvedRoot, "@kit.ArkData", sdk).catch(() => undefined)
      matched = Boolean(exports?.size)
    }
    sdkRootStatus = { configured: true, path_present: present, matched }
    if (!present) hints.push("VERIKIT_SDK_ROOT path does not exist.")
    else if (sdk.status === "resolved" && !matched) {
      hints.push("VERIKIT_SDK_ROOT does not match the resolved workspace SDK API version.")
    }
  }

  const [contractsCount, manifestsCount, feedback, advisories] = await Promise.all([
    catalog.contractsCount >= 0 ? Promise.resolve(catalog.contractsCount) : countJsonFiles(catalog.contractsDir),
    catalog.manifestsCount >= 0 ? Promise.resolve(catalog.manifestsCount) : countJsonFiles(catalog.manifestsDir),
    inspectFeedbackStore(),
    inspectGateLog(),
  ])

  if (advisories.total > 0) {
    hints.push(`${advisories.total} edit advisories logged in gate.log (${advisories.unverified} unverified).`)
  }

  return {
    ok: nodeMajor >= 22 && catalog.skillsCount > 0 && contractsCount > 0,
    node: { version: process.versions.node, supported: nodeMajor >= 22 },
    catalog: {
      root: catalog.root,
      skills: catalog.skillsCount,
      contracts: contractsCount,
      manifests: manifestsCount,
      recipes: catalog.recipesCount,
      routing_index_present: catalog.routingIndexPresent,
    },
    workspace_sdk: workspaceSdkSummary(sdk),
    workspace_profile: {
      files_scanned: profile.filesScanned,
      kits: profile.kits,
      permissions: profile.permissions,
      extension_abilities: profile.extensionAbilities,
      dependencies: profile.dependencies,
      ...(profile.storageStyle ? { storage_style: profile.storageStyle } : {}),
      modules_count: profile.modules.length,
    },
    sdk_root: sdkRootStatus,
    documentation: {
      mode: docsMode,
      lang: docsLang,
      cache_dir: cacheDir,
      cached_kits: cachedKits,
      fresh_kits: freshKits,
      stale_kits: staleKits,
    },
    feedback,
    edit_advisories: advisories,
    hints,
  }
}
