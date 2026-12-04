import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import JSON5 from "json5"

type SdkSource = "override" | "compile" | "target" | "compatible"
type RuntimeOS = "HarmonyOS" | "OpenHarmony"
type ProfileObject = Record<string, unknown>

export interface WorkspaceSdk {
  status: "resolved" | "ambiguous" | "unknown"
  apiVersion?: number
  sdkVersion?: string
  source?: SdkSource
  compileApi?: number
  targetApi?: number
  compatibleApi?: number
  compileSdkVersion?: string
  targetSdkVersion?: string
  compatibleSdkVersion?: string
  runtimeOS?: RuntimeOS
  product?: string
  products?: string[]
  profilePath?: string
  workspaceRoot?: string
  reason?: "invalid-override" | "invalid-profile" | "missing-profile" | "unknown-product" |
    "conflicting-products" | "no-applicable-products" | "missing-version"
}

export interface WorkspaceSdkOptions {
  apiVersion?: string | number
  product?: string
}

interface ApiVersion {
  level: number
  version: string
  raw: string
}

interface Product {
  name?: string
  runtimeOS?: RuntimeOS
  compile?: ApiVersion
  target?: ApiVersion
  compatible?: ApiVersion
}

interface AppProfile {
  path: string
  root: string
  app?: ProfileObject
  modules?: unknown
}

const MAX_PROFILE_BYTES = 256 * 1024

function isObject(value: unknown): value is ProfileObject {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function version(value: unknown): ApiVersion | undefined {
  if (typeof value !== "string" && typeof value !== "number") return
  const raw = String(value).trim()
  const input = raw.replace(/^api(?:\s+version)?\s+/i, "")
  // Older HarmonyOS releases encode the API level in X.Y.Z(N).
  // Since 26.0.0 the SDK uses semantic versions with meaningful minor releases.
  const legacy = /^\d{1,2}\.\d{1,2}\.\d{1,2}\s*[(（]\s*([1-9]\d?)\s*[)）]$/.exec(input)
  const integer = /^[1-9]\d{0,2}$/.exec(input)
  const semantic = /^([1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(input)
  if (semantic && Number(semantic[1]) >= 26) {
    return { level: Number(semantic[1]), version: input, raw }
  }
  if (!legacy && !integer) return
  const level = Number(legacy?.[1] ?? integer?.[0])
  return { level, version: level >= 26 ? `${level}.0.0` : String(level), raw }
}

export function parseApiVersion(value: unknown): number | undefined {
  return version(value)?.level
}

export function normalizeApiVersion(value: unknown): string | undefined {
  return version(value)?.version
}

async function readProfile(path: string): Promise<ProfileObject | "invalid" | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size < 1 || info.size > MAX_PROFILE_BYTES) return "invalid"
      const data = Buffer.alloc(info.size + 1)
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== info.size) return "invalid"
      const parsed: unknown = JSON5.parse(data.toString("utf8", 0, offset))
      return isObject(parsed) ? parsed : "invalid"
    } finally {
      await file.close()
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return
    return "invalid"
  }
}

async function findAppProfile(start: string): Promise<AppProfile | undefined> {
  let directory = resolve(start)
  for (;;) {
    const path = join(directory, "build-profile.json5")
    const profile = await readProfile(path)
    if (profile === "invalid") return { path, root: directory }
    // An entry/module profile can use the same filename. The project-level
    // Huawei build profile defines an app object and the product definitions.
    if (profile && Object.hasOwn(profile, "app")) {
      return { path, root: directory, app: isObject(profile.app) ? profile.app : undefined, modules: profile.modules }
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

function within(base: string, target: string) {
  const path = relative(base, target)
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path)
}

function moduleProducts(profile: AppProfile, start: string): Set<string> | undefined {
  if (!Array.isArray(profile.modules)) return
  const module = profile.modules
    .filter(isObject)
    .flatMap(entry => {
      if (typeof entry.srcPath !== "string" || !entry.srcPath) return []
      const path = resolve(profile.root, entry.srcPath)
      if (path === profile.root || !within(profile.root, path) || !within(path, start)) return []
      return [{ path, targets: entry.targets }]
    })
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (!module || !Array.isArray(module.targets) || !module.targets.length) return
  const products = new Set<string>()
  for (const target of module.targets) {
    if (!isObject(target) || !Array.isArray(target.applyToProducts) || !target.applyToProducts.length ||
      !target.applyToProducts.every((value): value is string => typeof value === "string" && !!value)) return
    for (const name of target.applyToProducts) products.add(name)
  }
  return products
}

function readProduct(fields: ProfileObject, app: ProfileObject): Product {
  const data = { ...app, ...fields }
  const os = data.runtimeOS
  return {
    name: typeof fields.name === "string" && fields.name ? fields.name : undefined,
    runtimeOS: os === "HarmonyOS" || os === "OpenHarmony" ? os : undefined,
    compile: version(data.compileSdkVersion),
    target: version(data.targetSdkVersion),
    compatible: version(data.compatibleSdkVersion),
  }
}

function signature(product: Product): string {
  return JSON.stringify([
    product.compile?.version, product.target?.version, product.compatible?.version, product.runtimeOS,
  ])
}

export async function discoverWorkspaceSdk(start: string, options: WorkspaceSdkOptions = {}): Promise<WorkspaceSdk> {
  const override = version(options.apiVersion)
  if (options.apiVersion !== undefined && !override) return { status: "unknown", reason: "invalid-override" }

  const profile = await findAppProfile(start)
  const location = profile ? { profilePath: profile.path, workspaceRoot: profile.root } : {}
  if (!profile?.app) {
    if (options.product !== undefined) return { ...location, status: "unknown", reason: "unknown-product" }
    if (override) return { ...location, status: "resolved", apiVersion: override.level, sdkVersion: override.version, source: "override" }
    return { ...location, status: "unknown", reason: profile ? "invalid-profile" : "missing-profile" }
  }

  const app = profile.app
  const configured = Array.isArray(app.products) ? app.products.filter(isObject) : []
  const choices = (configured.length ? configured : [{}]).map(fields => readProduct(fields, app))
  const allowed = options.product === undefined ? moduleProducts(profile, resolve(start)) : undefined
  const eligible = options.product !== undefined
    ? choices.filter(product => product.name === options.product)
    : allowed ? choices.filter(product => product.name && allowed.has(product.name)) : choices
  if (!eligible.length) {
    const products = choices.flatMap(product => product.name ? [product.name] : [])
    return { ...location, status: "unknown", products, reason: options.product === undefined ? "no-applicable-products" : "unknown-product" }
  }
  const first = eligible[0]
  const agrees = eligible.every(product => signature(product) === signature(first))
  const products = eligible.length > 1 ? eligible.flatMap(product => product.name ? [product.name] : []) : undefined
  if (!agrees) {
    const sameRuntime = eligible.every(product => product.runtimeOS === first.runtimeOS)
    if (!override || options.product !== undefined || !sameRuntime) {
      return { ...location, status: "ambiguous", products, reason: "conflicting-products" }
    }
    return { ...location, status: "resolved", apiVersion: override.level, sdkVersion: override.version,
      source: "override", products, runtimeOS: first.runtimeOS }
  }

  const { compile, target, compatible, runtimeOS } = first
  const info = {
    ...location,
    product: eligible.length === 1 ? first.name : undefined,
    products,
    runtimeOS,
    compileApi: compile?.level,
    targetApi: target?.level,
    compatibleApi: compatible?.level,
    compileSdkVersion: compile?.raw,
    targetSdkVersion: target?.raw,
    compatibleSdkVersion: compatible?.raw,
  }
  const selected = override ?? compile ?? target ?? compatible
  if (!selected) return { ...info, status: "unknown", reason: "missing-version" }
  const source = override ? "override" : compile ? "compile" : target ? "target" : "compatible"
  return { ...info, status: "resolved", apiVersion: selected.level, sdkVersion: selected.version, source }
}
