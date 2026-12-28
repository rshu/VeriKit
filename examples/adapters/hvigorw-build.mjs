#!/usr/bin/env node
/**
 * Reference Hvigor build adapter for `verikit verify-run --trust-commands`.
 *
 * Runs a HarmonyOS workspace's local `hvigorw assembleHap` without invoking a
 * shell and writes the combined build log to stdout (which `verify-run` parses
 * with `checkBuild`).
 *
 * Example usage:
 *   verikit verify-run --workspace /path/to/app --output @entry/src/main/ets/pages/Index.ets \
 *     --trust-commands --build '["/usr/bin/env","node","/path/to/examples/adapters/hvigorw-build.mjs","--product","default"]'
 */
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"

function parseFlag(args, name, fallback) {
  const idx = args.indexOf(name)
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith("--")) return args[idx + 1]
  const prefix = args.find(arg => arg.startsWith(name + "="))
  return prefix ? prefix.slice(name.length + 1) : fallback
}

const args = process.argv.slice(2)
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node hvigorw-build.mjs [--workspace <dir>] [--product <name>] [--mode <module|project>]")
  process.exit(0)
}

const workspace = resolve(parseFlag(args, "--workspace", process.cwd()))
const product = parseFlag(args, "--product", process.env.VERIKIT_SDK_PRODUCT || "default")
const mode = parseFlag(args, "--mode", "module")
const hvigorName = process.platform === "win32" ? "hvigorw.bat" : "hvigorw"
const hvigorBin = process.env.HVIGORW_PATH || join(workspace, hvigorName)

if (!existsSync(hvigorBin)) {
  console.error(`hvigorw-build: executable not found at ${hvigorBin}. Set HVIGORW_PATH or run inside a HarmonyOS project root.`)
  process.exit(2)
}

const hvigorArgs = [
  "assembleHap",
  "--mode", mode,
  "-p", `product=${product}`,
  "--no-daemon",
]

try {
  const output = execFileSync(hvigorBin, hvigorArgs, {
    cwd: workspace,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 8 * 1024 * 1024,
  })
  process.stdout.write(output)
} catch (error) {
  if (error?.stdout) process.stdout.write(error.stdout)
  if (error?.stderr) process.stderr.write(error.stderr)
  process.exit(typeof error?.status === "number" ? error.status : 1)
}
