import { constants } from "node:fs"
import { lstat, open, readdir, realpath } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import JSON5 from "json5"
import { discoverWorkspaceSdk, type WorkspaceSdk } from "../documentation/workspace-sdk.js"

export interface RecipeProject {
  root: string
  id: string
  modules: string[]
  layout: "hvigor" | "gradle"
}

export interface RecipeSource {
  path: string
  absolutePath: string
  scope: string
  sdk: WorkspaceSdk
}

const MAX_PROFILE_BYTES = 256 * 1024
const MAX_SOURCE_BYTES = 1024 * 1024
const ignored = new Set([
  "build", "dist", "out", "coverage", "generated", "node_modules", "oh_modules", "vendor", "third_party",
  "third-party", "test", "tests", "ohostest", "testfixtures", "__tests__", "fixture", "fixtures", "__fixtures__",
  "mock", "mocks", "__mocks__", "resources", "resource", "rawfile", "res", "assets",
])

function ignoredName(name: string) {
  return name.startsWith(".") || ignored.has(name.toLowerCase())
}

function projectPath(root: string, path: string) {
  return relative(root, path).split(sep).join("/") || "."
}

function moduleScope(root: string, path: string): string | undefined {
  const name = projectPath(root, path)
  if (name === "." || (!isAbsolute(name) && !name.split("/").some(ignoredName))) return name
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export async function regularText(path: string, maxBytes: number): Promise<string | undefined> {
  let file: Awaited<ReturnType<typeof open>> | undefined
  try {
    const entry = await lstat(path)
    if (!entry.isFile() || entry.size < 1 || entry.size > maxBytes) return
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    const info = await file.stat()
    if (!info.isFile() || info.size !== entry.size || info.ino !== entry.ino || info.dev !== entry.dev) return
    const data = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length === info.size) return data.toString("utf8", 0, length)
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
  } finally {
    await file?.close()
  }
}

async function readConfig(path: string): Promise<unknown> {
  const text = await regularText(path, MAX_PROFILE_BYTES)
  if (!text) return
  try { return JSON5.parse(text) } catch { /* Malformed descriptors provide no evidence. */ }
}

async function realDirectory(path: string): Promise<boolean> {
  try {
    return (await realpath(path)) === path && (await lstat(path)).isDirectory()
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return false
    throw error
  }
}

async function hvigorModules(directory: string): Promise<string[]> {
  const config = await readConfig(join(directory, "build-profile.json5"))
  if (!object(config) || !object(config.app) || !Array.isArray(config.modules)) return []
  const modules = new Set<string>()
  for (const module of config.modules) {
    if (!object(module) || typeof module.srcPath !== "string" || !module.srcPath.trim() || isAbsolute(module.srcPath)) continue
    const path = resolve(directory, module.srcPath)
    const name = moduleScope(directory, path)
    if (name && await realDirectory(path)) modules.add(name)
  }
  return [...modules].sort()
}

async function gradleModules(directory: string): Promise<string[]> {
  // Old codelabs describe the application in entry/src/main/config.json.
  // Read the descriptor without evaluating Gradle settings or build scripts.
  const main = join(directory, "entry", "src", "main")
  if (!(await realDirectory(main))) return []
  const config = await readConfig(join(main, "config.json"))
  return object(config) && object(config.app) && typeof config.app.bundleName === "string" && object(config.module)
    ? ["entry"] : []
}

export async function discoverRecipeProjects(corpusDir: string): Promise<RecipeProject[]> {
  const root = await realpath(corpusDir)
  const projects: RecipeProject[] = []
  async function visit(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true })
    const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name))
    const hasGradle = (files.has("settings.gradle") || files.has("settings.gradle.kts")) &&
      (files.has("build.gradle") || files.has("build.gradle.kts"))
    const hvigor = files.has("build-profile.json5") ? await hvigorModules(directory) : []
    const modules = hvigor.length ? hvigor : hasGradle ? await gradleModules(directory) : []
    if (modules.length) projects.push({ root: directory, id: projectPath(root, directory), modules,
      layout: hvigor.length ? "hvigor" : "gradle" })
    for (const entry of entries) {
      if (entry.isDirectory() && !ignoredName(entry.name) && entry.name !== "src") await visit(join(directory, entry.name))
    }
  }
  await visit(root)
  return projects.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

async function moduleSdk(project: RecipeProject, module: string): Promise<WorkspaceSdk> {
  if (project.layout === "gradle") return { status: "unknown" }
  const root = resolve(project.root)
  for (let directory = module; directory !== root; directory = dirname(directory)) {
    try {
      if (!(await lstat(join(directory, "build-profile.json5"))).isFile()) {
        return { status: "unknown", reason: "invalid-profile" }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
  const sdk = await discoverWorkspaceSdk(module)
  return sdk.workspaceRoot === root ? sdk : { status: "unknown", reason: "invalid-profile" }
}

export async function listRecipeSources(project: RecipeProject): Promise<RecipeSource[]> {
  const sources = new Map<string, RecipeSource>()
  for (const scope of [...project.modules].sort((a, b) => b.split("/").length - a.split("/").length)) {
    const module = resolve(project.root, scope)
    if (moduleScope(project.root, module) !== scope) continue
    const main = join(module, "src", "main")
    if (!(await realDirectory(main))) continue
    const sdk = await moduleSdk(project, module)
    if (sdk.runtimeOS === "OpenHarmony") continue
    async function visit(directory: string) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (ignoredName(entry.name)) continue
        const absolutePath = join(directory, entry.name)
        if (entry.isDirectory()) await visit(absolutePath)
        if (!entry.isFile() || !/\.(?:ets|ts|js)$/i.test(entry.name) || /\.(?:d|spec|test|generated)\.(?:ets|ts|js)$/i.test(entry.name)) continue
        const path = projectPath(project.root, absolutePath)
        if (!sources.has(path)) sources.set(path, { path, absolutePath, scope, sdk })
      }
    }
    await visit(main)
  }
  return [...sources.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

export function readRecipeSource(source: RecipeSource): Promise<string | undefined> {
  return regularText(source.absolutePath, MAX_SOURCE_BYTES)
}
