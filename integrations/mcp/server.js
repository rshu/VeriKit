#!/usr/bin/env node
/**
 * Zero-dependency local MCP (Model Context Protocol) server for VeriKit over stdio.
 * Exposes HarmonyOS Kit routing, static ArkTS checking, UI trace verification,
 * diagnostics, and allowlisted read-only reference reading to any MCP-compatible host.
 */
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { checkWorkspaceFile, kitSlug, routeContext, runRoute, taskText } from "../routing.js"

const exec = promisify(execFile)
const pluginRoot = fileURLToPath(new URL("../../", import.meta.url))
const packageVersion = (() => {
  try { return JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8")).version || "0.0.0" } catch { return "0.0.0" }
})()
const cli = join(pluginRoot, "dist", "verikit-cli.js")
const routerModule = new URL("../../dist/verikit-router.js", import.meta.url)
const MAX_REF_BYTES = 256 * 1024

let routerApiPromise
function loadRouterApi() {
  if (!routerApiPromise) routerApiPromise = import(routerModule.href).catch(() => null)
  return routerApiPromise
}

export const MCP_TOOLS = [
  {
    name: "verikit_route",
    description: "Route a HarmonyOS development task to the required SDK Kits, composition recipe, and version-scoped references.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 1, maxLength: 4000, description: "HarmonyOS feature or API task description" },
        workspace: { type: "string", description: "Absolute path to the HarmonyOS workspace (defaults to cwd)" },
        kits: { type: "array", items: { type: "string" }, maxItems: 5, description: "Optional explicit Kit slugs" },
        manual: { type: "boolean", description: "Return expanded references and full routing metadata" },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "verikit_check_file",
    description: "Run fast static ArkTS checks (API version guards, imports, layout modifiers, permissions, resource teardown) on a workspace file or all git-changed .ets files.",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", minLength: 1, maxLength: 512, description: "Workspace-relative path to an .ets or .ts file (omit when changed_files is true)" },
        changed_files: { type: "boolean", description: "Check all modified/untracked .ets files from git status" },
        workspace: { type: "string", description: "Absolute path to the HarmonyOS workspace" },
        module: { type: "string", description: "Optional workspace-relative path to module.json5" },
        sdk_root: { type: "string", description: "Optional absolute path to openharmony/ets declarations" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "verikit_verify_ui",
    description: "Verify an ArkUI reactive list interaction trace (search, filter, or add scenario) against expected fixture row IDs.",
    inputSchema: {
      type: "object",
      properties: {
        trace: { type: "object", description: "UI trace JSON object with scenario, all, matching/added, and observed row IDs" },
      },
      required: ["trace"],
      additionalProperties: false,
    },
  },
  {
    name: "verikit_doctor",
    description: "Diagnose VeriKit setup, workspace SDK detection, cached docs coverage, feedback health, and gate.log edit advisories.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Absolute path to the HarmonyOS workspace" },
        product: { type: "string", description: "Optional build-profile product name" },
        api_version: { type: "string", description: "Optional SDK API version override" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "verikit_docs_coverage",
    description: "Inspect cached SDK-versioned Huawei documentation coverage per Kit for a HarmonyOS workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "Absolute path to the HarmonyOS workspace" },
        product: { type: "string", description: "Optional build-profile product name" },
        api_version: { type: "string", description: "Optional SDK API version override" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "verikit_read_reference",
    description: "Read a VeriKit-supplied reference markdown file (from adaptive docs cache or bundled skills/) without shell commands.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 1024, description: "Absolute path to a VeriKit skill_path, local_path, or bundled reference" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
]

function isContained(parent, child) {
  const rel = relative(parent, child)
  return Boolean(rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
}

async function readAllowlistedReference(requestedPath) {
  if (typeof requestedPath !== "string" || !isAbsolute(requestedPath) || !/\.md$/i.test(requestedPath)) {
    return { isError: true, text: "Provide an absolute path to a VeriKit Markdown (.md) reference." }
  }
  const target = await realpath(requestedPath).catch(() => undefined)
  if (!target) return { isError: true, text: "Reference file not found." }
  const api = await loadRouterApi()
  const allowedRoots = [join(pluginRoot, "skills")]
  if (process.env.VERIKIT_SKILL_ROOT) allowedRoots.push(join(resolve(process.env.VERIKIT_SKILL_ROOT), "skills"))
  if (api?.documentationCacheDirectory) allowedRoots.push(api.documentationCacheDirectory())
  const resolvedRoots = (await Promise.all(allowedRoots.map(dir => realpath(dir).catch(() => undefined)))).filter(Boolean)
  if (!resolvedRoots.some(root => isContained(root, target))) {
    return { isError: true, text: "Path is outside VeriKit's bundled skills and documentation cache." }
  }
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile() || info.size > MAX_REF_BYTES) {
    return { isError: true, text: "Reference file is unreadable or exceeds 256 KiB." }
  }
  return { isError: false, text: await readFile(target, "utf8") }
}

async function callTool(name, args = {}) {
  const workspace = typeof args.workspace === "string" && isAbsolute(args.workspace) ? args.workspace : process.cwd()
  switch (name) {
    case "verikit_route": {
      const task = taskText(args.task)
      if (!task) return { isError: true, text: "task is required." }
      const kits = Array.isArray(args.kits) ? args.kits : []
      if (kits.length > 5 || kits.some(k => typeof k !== "string" || !kitSlug.test(k))) {
        return { isError: true, text: "kits must be up to five valid VeriKit Kit slugs." }
      }
      const route = await runRoute(task, workspace, { manual: args.manual !== false, kits, inProcess: true })
      if (!route) return { isError: true, text: "VeriKit routing failed." }
      return {
        isError: false,
        text: routeContext(route, workspace, {
          manual: args.manual !== false,
          referenceAccess: "Use verikit_read_reference (or your file-read tool) to read supplied skill_path, local_path, and bundled_skills paths.",
        }),
      }
    }
    case "verikit_check_file": {
      const sdkRoot = typeof args.sdk_root === "string" && isAbsolute(args.sdk_root) ? args.sdk_root : undefined
      const modulePath = typeof args.module === "string" ? args.module : undefined
      if (args.changed_files === true && !args.file) {
        const api = await loadRouterApi()
        if (api?.checkChangedFilesInProcess) {
          const result = await api.checkChangedFilesInProcess({ workspace, module: modulePath, sdkRoot })
          return { isError: false, text: JSON.stringify(result, null, 2) }
        }
        const flags = ["verify-change", `--workspace=${workspace}`, "--changed-files"]
        if (modulePath) flags.push(`--module=${modulePath}`)
        if (sdkRoot) flags.push(`--sdk-root=${sdkRoot}`)
        try {
          const { stdout } = await exec(process.execPath, [cli, ...flags], { cwd: workspace, timeout: 10_000 })
          return { isError: false, text: stdout.trim() }
        } catch (error) {
          if (error?.stdout) return { isError: false, text: error.stdout.trim() }
          return { isError: true, text: "Changed-files verification failed." }
        }
      }
      if (typeof args.file !== "string" || !args.file.trim()) return { isError: true, text: "file or changed_files: true is required." }
      const result = await checkWorkspaceFile(args.file, workspace, {
        module: modulePath,
        sdkRoot,
        inProcess: true,
      })
      return { isError: false, text: JSON.stringify(result, null, 2) }
    }
    case "verikit_verify_ui": {
      const api = await loadRouterApi()
      if (!api?.verifyUITrace) return { isError: true, text: "UI verifier unavailable." }
      return { isError: false, text: JSON.stringify(api.verifyUITrace(args.trace), null, 2) }
    }
    case "verikit_doctor": {
      const api = await loadRouterApi()
      const flags = [`--workspace=${workspace}`]
      if (typeof args.product === "string" && args.product) flags.push(`--product=${args.product}`)
      if (typeof args.api_version === "string" && args.api_version) flags.push(`--api-version=${args.api_version}`)
      if (typeof args.sdk_root === "string" && isAbsolute(args.sdk_root)) flags.push(`--sdk-root=${args.sdk_root}`)
      if (api?.doctorInProcess) {
        const report = await api.doctorInProcess(flags)
        return { isError: false, text: JSON.stringify(report, null, 2) }
      }
      const { stdout } = await exec(process.execPath, [cli, "doctor", ...flags], { cwd: workspace, timeout: 10_000 })
      return { isError: false, text: stdout.trim() }
    }
    case "verikit_docs_coverage": {
      const api = await loadRouterApi()
      const flags = [`--workspace=${workspace}`]
      if (typeof args.product === "string" && args.product) flags.push(`--product=${args.product}`)
      if (typeof args.api_version === "string" && args.api_version) flags.push(`--api-version=${args.api_version}`)
      if (api?.docsCoverageInProcess) {
        const inventory = await api.docsCoverageInProcess(flags)
        return { isError: false, text: JSON.stringify(inventory, null, 2) }
      }
      const { stdout } = await exec(process.execPath, [cli, "docs-coverage", ...flags], { cwd: workspace, timeout: 10_000 })
      return { isError: false, text: stdout.trim() }
    }
    case "verikit_read_reference":
      return readAllowlistedReference(args.path)
    default:
      return { isError: true, text: `Unknown tool: ${name}` }
  }
}

export async function handleMcpMessage(message) {
  if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return { jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "Invalid Request" } }
  }
  const { id, method, params } = message
  if (method === "notifications/initialized" || id === undefined) return null
  try {
    switch (method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "verikit", version: packageVersion },
          },
        }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} }
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } }
      case "tools/call": {
        const name = params?.name
        const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {}
        const result = await callTool(name, args)
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: result.text }],
            ...(result.isError ? { isError: true } : {}),
          },
        }
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } }
    }
  } catch (error) {
    return { jsonrpc: "2.0", id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } }
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", async line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed
    try { parsed = JSON.parse(trimmed) } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n")
      return
    }
    const response = await handleMcpMessage(parsed)
    if (response) process.stdout.write(JSON.stringify(response) + "\n")
  })
}
