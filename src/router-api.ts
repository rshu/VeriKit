import { isAbsolute, relative, resolve, sep } from "node:path"
import { realpath } from "node:fs/promises"
import { executeDocsCoverage, executeDoctor, executeRoute, parseArgs } from "./verikit-cli.js"
import { verifyUITrace } from "./arkui-list.js"
import { documentationCacheDirectory } from "./documentation/runtime.js"
import { discoverWorkspaceSdk } from "./documentation/workspace-sdk.js"
import { MAX_SOURCE, discoverChangedEtsFiles, findNearestModuleManifest, modulePermissions, sdkDeclarations, verifyChange } from "./implementation-check.js"
import { regularText } from "./recipes/corpus.js"

let queue: Promise<unknown> = Promise.resolve()

function withEnv<T>(env: Record<string, string | undefined> | undefined, run: () => Promise<T>): Promise<T> {
  const task = queue.then(async () => {
    if (!env) return run()
    const snapshot = new Map<string, string | undefined>()
    for (const [key, value] of Object.entries(env)) {
      snapshot.set(key, process.env[key])
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    try {
      return await run()
    } finally {
      for (const [key, original] of snapshot) {
        if (original === undefined) delete process.env[key]
        else process.env[key] = original
      }
    }
  })
  queue = task.catch(() => {})
  return task
}

export async function routeInProcess(
  cliArgs: string[],
  env?: Record<string, string | undefined>,
): Promise<Record<string, unknown> | undefined> {
  return withEnv(env, async () => {
    try {
      const parsed = parseArgs(["node", "verikit", ...cliArgs])
      if (parsed.command !== "route") return undefined
      const sdkRoot = parsed.flags.get("sdk-root") ?? process.env.VERIKIT_SDK_ROOT
      const prevSdkRoot = process.env.VERIKIT_SDK_ROOT
      if (sdkRoot) process.env.VERIKIT_SDK_ROOT = resolve(sdkRoot)
      try {
        return await executeRoute(parsed)
      } finally {
        if (prevSdkRoot === undefined) delete process.env.VERIKIT_SDK_ROOT
        else process.env.VERIKIT_SDK_ROOT = prevSdkRoot
      }
    } catch {
      return undefined
    }
  })
}

async function readContained(workspace: string, file: string): Promise<string | undefined> {
  const root = await realpath(workspace).catch(() => undefined)
  if (!root) return undefined
  const target = resolve(root, file)
  const rel = relative(root, target)
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return undefined
  if (await realpath(target).catch(() => "") !== target) return undefined
  return regularText(target, MAX_SOURCE).catch(() => undefined)
}

export async function checkFileInProcess(options: {
  file: string
  workspace: string
  module?: string
  sdkRoot?: string
  apiVersion?: string
  product?: string
  env?: Record<string, string | undefined>
}) {
  return withEnv(options.env, async () => {
    const sdk = await discoverWorkspaceSdk(options.workspace, {
      apiVersion: options.apiVersion ?? (process.env.VERIKIT_API_VERSION || undefined),
      product: options.product ?? (process.env.VERIKIT_SDK_PRODUCT || undefined),
    })
    const root = sdk.workspaceRoot ?? options.workspace
    const source = await readContained(root, options.file)
    if (!source) {
      return { status: "inconclusive" as const, findings: [], next: ["Supply a readable workspace-relative .ets or .ts file."] }
    }
    let permissions: ReadonlySet<string> | undefined
    if (options.module) {
      const manifest = await readContained(root, options.module)
      if (manifest) {
        try { permissions = modulePermissions(manifest) } catch { /* ignore invalid manifest */ }
      }
    }
    const sdkRoot = options.sdkRoot ?? (process.env.VERIKIT_SDK_ROOT || undefined)
    const declarations = sdkRoot && isAbsolute(sdkRoot)
      ? await sdkDeclarations(source, sdk, sdkRoot).catch(() => undefined)
      : undefined
    return verifyChange({ source, sdk, permissions, declarations })
  })
}

export async function checkChangedFilesInProcess(options: {
  workspace: string
  module?: string
  sdkRoot?: string
  apiVersion?: string
  product?: string
  env?: Record<string, string | undefined>
}) {
  return withEnv(options.env, async () => {
    const sdk = await discoverWorkspaceSdk(options.workspace, {
      apiVersion: options.apiVersion ?? (process.env.VERIKIT_API_VERSION || undefined),
      product: options.product ?? (process.env.VERIKIT_SDK_PRODUCT || undefined),
    })
    const root = sdk.workspaceRoot ?? options.workspace
    const files = await discoverChangedEtsFiles(root)
    if (!files.length) {
      return {
        status: "inconclusive" as const,
        files: 0,
        sdk: { status: sdk.status, api_version: sdk.apiVersion, minimum_api: sdk.compatibleApi },
        findings: [],
        next: ["Modify an .ets file or pass a specific file path."],
      }
    }
    let permissions: ReadonlySet<string> | undefined
    const manifestPath = options.module
      ? resolve(root, options.module)
      : findNearestModuleManifest(files[0], root)
    if (manifestPath) {
      const manifest = await regularText(manifestPath, MAX_SOURCE).catch(() => undefined)
      if (manifest) {
        try { permissions = modulePermissions(manifest) } catch { /* ignore invalid manifest */ }
      }
    }
    const sdkRoot = options.sdkRoot ?? (process.env.VERIKIT_SDK_ROOT || undefined)
    const findings: Array<Record<string, unknown>> = []
    for (const file of files) {
      const source = await regularText(file, MAX_SOURCE).catch(() => undefined)
      if (!source) continue
      const declarations = sdkRoot && isAbsolute(sdkRoot)
        ? await sdkDeclarations(source, sdk, sdkRoot).catch(() => undefined)
        : undefined
      const checked = verifyChange({ source, sdk, permissions, declarations })
      const label = relative(root, file)
      if ("findings" in checked) {
        for (const f of checked.findings) findings.push(f.file ? f : { ...f, file: label })
      }
    }
    return {
      status: "inconclusive" as const,
      files: files.length,
      sdk: { status: sdk.status, api_version: sdk.apiVersion, minimum_api: sdk.compatibleApi },
      findings,
      next: findings.length
        ? ["Review the reported sites, correct confirmed issues and rerun verification."]
        : ["No static ArkTS issues detected in changed files; rebuild and test on a device or emulator."],
    }
  })
}

export async function doctorInProcess(
  cliArgs: string[],
  env?: Record<string, string | undefined>,
) {
  return withEnv(env, async () => {
    const parsed = parseArgs(["node", "verikit", "doctor", ...cliArgs])
    return executeDoctor(parsed)
  })
}

export async function docsCoverageInProcess(
  cliArgs: string[],
  env?: Record<string, string | undefined>,
) {
  return withEnv(env, async () => {
    const parsed = parseArgs(["node", "verikit", "docs-coverage", ...cliArgs])
    return executeDocsCoverage(parsed)
  })
}

export { verifyUITrace, documentationCacheDirectory }
