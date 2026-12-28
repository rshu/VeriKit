#!/usr/bin/env node
/**
 * Reference UiTest / hdc behavior adapter for `verikit verify-run --trust-commands`.
 *
 * Runs an ohosTest bundle via `hdc shell aa test` (or reads a pre-captured log
 * file with `--from-log <path>` for offline dry runs) and extracts the single
 * JSON trace object prefixed with `VERIKIT_UI_TRACE:` for `verikit verify-ui`
 * and `verikit verify-run --behavior`.
 *
 * In your UiTest test case, log the observed row IDs after each interaction as:
 *   console.info('VERIKIT_UI_TRACE:' + JSON.stringify({
 *     scenario: 'search',
 *     all: ['a', 'b', 'c'],
 *     matching: ['b'],
 *     observed: { initial: ['a','b','c'], filtered: ['b'], cleared: ['a','b','c'], noMatch: [], restored: ['a','b','c'] },
 *   }))
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const TRACE_PREFIX = "VERIKIT_UI_TRACE:"

export function extractUiTrace(logText) {
  let latest
  for (const line of String(logText ?? "").split(/\r?\n/)) {
    const idx = line.indexOf(TRACE_PREFIX)
    if (idx < 0) continue
    const payload = line.slice(idx + TRACE_PREFIX.length).trim()
    try {
      const parsed = JSON.parse(payload)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) latest = parsed
    } catch {
      // Ignore malformed or truncated log lines.
    }
  }
  return latest
}

function parseFlag(args, name, fallback) {
  const idx = args.indexOf(name)
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith("--")) return args[idx + 1]
  const prefix = args.find(arg => arg.startsWith(name + "="))
  return prefix ? prefix.slice(name.length + 1) : fallback
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node uitest-behavior.mjs --bundle <name> --module <entry> --runner <OpenHarmonyTestRunner> [--class <TestSuite>] | --from-log <file>")
    process.exit(0)
  }

  const fromLog = parseFlag(args, "--from-log", "")
  let rawLog = ""
  if (fromLog) {
    rawLog = readFileSync(fromLog, "utf8")
  } else {
    const bundle = parseFlag(args, "--bundle", process.env.HARMONY_BUNDLE_NAME || "")
    const mod = parseFlag(args, "--module", "entry")
    const runner = parseFlag(args, "--runner", "OpenHarmonyTestRunner")
    const suite = parseFlag(args, "--class", "")
    const hdc = process.env.HDC_PATH || "hdc"
    if (!bundle) {
      console.error("uitest-behavior: --bundle <bundleName> (or --from-log <file>) is required.")
      process.exit(2)
    }
    const hdcArgs = ["shell", "aa", "test", "-b", bundle, "-m", mod, "-s", "unittest", runner, "-w", "60"]
    if (suite) hdcArgs.push("-s", "class", suite)
    try {
      rawLog = execFileSync(hdc, hdcArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024 })
    } catch (error) {
      rawLog = String(error?.stdout ?? "") + "\n" + String(error?.stderr ?? "")
    }
  }

  const trace = extractUiTrace(rawLog)
  if (!trace) {
    console.error(`uitest-behavior: no valid ${TRACE_PREFIX}{...} JSON trace found in test output.`)
    process.exit(2)
  }
  process.stdout.write(JSON.stringify(trace) + "\n")
}
