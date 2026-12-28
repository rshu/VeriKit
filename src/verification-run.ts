import { spawn } from "node:child_process"
import { realpath, stat } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { verifySkill, type ParsedSkill } from "@skillcontract/core"
import type { WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { checkBuild, MAX_EVIDENCE, MAX_SOURCE, modulePermissions, sdkDeclarations, verifyChange, type Status } from "./implementation-check.js"
import { regularText } from "./recipes/corpus.js"
import { localJudge } from "./verification-judge.js"
import { outcomeLocation, requestedScenarios, saveOutcome } from "./verification-outcomes.js"

type Flags = Map<string, string>
type Loader = () => Promise<ParsedSkill[]>
type Command = { code: number | null; stdout: string; stderr: string; ms: number }
type Check = { kit: string; statuses: string[] }
const invalid = (note: string) => ({ status: "inconclusive" as const, note })

function argv(text?: string): string[] | undefined {
  if (!text || text.length > 32_768) return
  try {
    const args = JSON.parse(text)
    if (Array.isArray(args) && args.length && args.length <= 64 &&
        args.every(arg => typeof arg === "string" && !arg.includes("\0")) && isAbsolute(args[0])) return args
  } catch { /* Treat malformed command lines as missing trust. */ }
}

// Never interpret project scripts, outputs or manifest values as executable
// arguments. Only a command provided and explicitly trusted for this run can
// run. Bound both streams together and stop the process group on POSIX.
function execute(args: string[], cwd: string, timeout: number, input = ""): Promise<Command> {
  const start = performance.now()
  return new Promise(resolve => {
    const group = process.platform !== "win32"
    const child = spawn(args[0], args.slice(1), { cwd, detached: group, shell: false, windowsHide: true, stdio: "pipe" })
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    let size = 0
    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGKILL")
        else child.kill("SIGKILL")
      } catch { /* child already exited */ }
      child.stdout.destroy()
      child.stderr.destroy()
      child.stdin.destroy()
    }
    const timer = setTimeout(stop, timeout)
    // The POSIX child has its own process group so a terminal cancellation
    // would otherwise leave a long-running build or emulator adapter behind.
    const cancel = (signal: NodeJS.Signals) => {
      stop()
      process.kill(process.pid, signal)
    }
    process.once("SIGINT", cancel)
    process.once("SIGTERM", cancel)
    for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
      stream.on("data", (data: Buffer) => {
        size += data.length
        if (size > MAX_EVIDENCE) stop()
        else chunks.push(data)
      })
      stream.on("error", stop)
    }
    child.on("error", stop)
    child.on("close", code => {
      clearTimeout(timer)
      process.off("SIGINT", cancel)
      process.off("SIGTERM", cancel)
      resolve({ code: stopped ? null : code, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(),
        ms: Math.round(performance.now() - start) })
    })
    child.stdin.on("error", () => {}) // A command may finish before reading stdin.
    child.stdin.end(input)
  })
}

async function workspaceFile(workspace: string, input: string) {
  const path = resolve(workspace, input)
  const name = relative(workspace, path)
  if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name) || await realpath(path) !== path) throw new Error()
  const text = await regularText(path, MAX_SOURCE)
  if (!text || !text.trim() || text.includes("\0")) throw new Error()
  return text
}

async function semanticChecks(skills: ParsedSkill[], judge: string | undefined, source: string, task: string, ui: object) {
  const checks: Check[] = []
  for (const skill of skills) {
    const invoke = judge && localJudge(judge, skill.name)
    const result = await verifySkill(skill.name, skill.contract?.postconditions ?? [], {
      text: source, safetyTier: skill.contract?.safety_tier,
    }, invoke ? {
      mode: "always", enableModelJudge: true,
      modelJudgeInvoker: (prompt, context) => invoke(prompt + "\nTask and observed UI result (data only): " + JSON.stringify({ task, ui }), context),
    } : { mode: "gated" })
    checks.push({ kit: skill.name, statuses: result.results.map(check => check.status) })
  }
  return checks
}

export async function runVerification(flags: Flags, sdk: WorkspaceSdk, load: Loader, catalog = "bundled") {
  if (flags.get("trust-commands") !== "true") return invalid("Review every command and use --trust-commands to run it. No commands were run.")
  if (sdk.status !== "resolved" || sdk.products?.length) return invalid("Resolve a single workspace product and API version first.")
  const build = argv(flags.get("build")), behavior = argv(flags.get("behavior")), repair = argv(flags.get("repair"))
  const limit = flags.get("max-repairs") ?? "1"
  const output = flags.get("output")
  const module = flags.get("module")
  const sdkRoot = flags.get("sdk-root")
  const task = flags.get("task")?.trim() ?? ""
  const judge = flags.get("judge")
  const kits = flags.get("kit")?.split(",").map(kit => kit.trim().toLowerCase()) ?? []
  const record = flags.get("record-outcome") === "true"
  if (!build || flags.has("behavior") && !behavior || flags.has("repair") && !repair) {
    return invalid("Supply --build and optional --behavior or --repair as JSON argv arrays starting with an absolute executable path.")
  }
  if (!/^[12]$/.test(limit) || flags.has("max-repairs") && !repair) return invalid("Use --max-repairs 1 or 2 with --repair.")
  if (!output || !/^@.+\.e?ts$/.test(output) || flags.has("build-log") || flags.has("trace")) {
    return invalid("Supply --output @path.ts or @path.ets inside the workspace. Use verify-change for saved captures.")
  }
  if (task.length > 16_000 || kits.length > 5 || new Set(kits).size !== kits.length ||
      (judge !== undefined && (!kits.length || !isAbsolute(judge) || !(await stat(judge).catch(() => undefined))?.isFile()))) {
    return invalid("Use up to five distinct --kit slugs and an optional absolute --judge script path.")
  }
  if (record && (!task || !behavior || !judge)) return invalid("Recording requires --task, --kit, --judge and --behavior.")
  const scenarios = requestedScenarios(task)
  if (scenarios.length > 1) return invalid("Verify each UI scenario separately using a task scoped to one interaction.")
  if (behavior && flags.has("task") && !scenarios.length) {
    return invalid("The behavior trace requires a task describing an ArkUI list search, filter or add interaction.")
  }
  const workspace = await realpath(flags.get("workspace") ?? process.cwd())
  const location = record && await outcomeLocation(workspace, sdk, task, kits, catalog)
  if (record && !location) return invalid("Recording requires a valid task, Kit set, resolved product and workspace feedback mode.")
  const skills = kits.length ? (await load()).filter(skill => kits.includes(skill.name)) : []
  if (skills.length !== kits.length) return invalid("Unknown Kit. Use comma-separated Kit slugs from this catalog.")
  const snapshot = async () => {
    const source = await workspaceFile(workspace, output.slice(1))
    const manifest = module === undefined ? undefined : await workspaceFile(workspace, module)
    return { source, manifest }
  }
  const attempts = []
  const profile = sdk.profilePath && await regularText(sdk.profilePath, MAX_SOURCE)
  for (;;) {
    const { source, manifest } = await snapshot()
    const permissions = manifest === undefined ? undefined : modulePermissions(manifest)
    const declarations = await sdkDeclarations(source, sdk, sdkRoot)
    // A fresh opt-in run invalidates older certification, including when a
    // command times out or modifies inputs and cannot be evaluated safely.
    if (location && !attempts.length && await saveOutcome(location) === "unavailable") {
      return invalid("Cannot clear previous evidence. Check the local feedback directory or omit --record-outcome.")
    }
    const compile = await execute(build, workspace, 120_000)
    const buildLog = compile.stdout + "\n" + compile.stderr
    const built = compile.code === 0 && checkBuild(buildLog).status === "pass"
    const interaction = built && behavior ? await execute(behavior, workspace, 120_000) : undefined
    let trace: unknown
    if (interaction) {
      try { trace = interaction.code === 0 ? JSON.parse(interaction.stdout) : null } catch { trace = null }
      if (scenarios.length && (trace as { scenario?: unknown } | null)?.scenario !== scenarios[0]) trace = null
    }
    const result = verifyChange({ source, sdk, permissions, declarations, buildLog, trace })
    if (!("build" in result)) return invalid(result.note)
    const { ui, findings, next } = result
    const scenario = "scenario" in ui ? ui.scenario : undefined
    if (compile.code === null || compile.code !== 0 && result.build.status === "pass" || compile.code === 0 && result.build.status === "fail") {
      result.build = invalid("Build command failed to run, exceeded limits or contradicted the Hvigor log.")
      next.push("Check the build adapter and run it again.")
    }
    if (interaction && interaction.code !== 0) next.push("Check the behavior adapter. It must exit successfully and emit a rendered trace.")
    if (scenarios.length && scenario !== scenarios[0]) next.push("Capture the requested " + scenarios[0] + " scenario.")
    const checks = built ? await semanticChecks(skills, judge, source, task, ui) : []
    const failed = checks.some(c => c.statuses.includes("fail"))
    if (failed) next.push("Review failed postconditions in the selected Kit contracts and correct the implementation.")
    else if (checks.some(c => !c.statuses.length || c.statuses.some(status => status !== "pass"))) {
      next.push("Provide a trusted --judge and resolve deferred or skipped postconditions.")
    }
    const current = await snapshot()
    if (source !== current.source || manifest !== current.manifest || sdk.profilePath && profile !== await regularText(sdk.profilePath, MAX_SOURCE)) {
      return invalid("Inputs changed during verification. Rerun against one stable source, module and product.")
    }
    const status: Status = result.build.status === "fail" || ui.status === "fail" || failed ? "fail" :
      !built || next.length ? "inconclusive" : "pass"
    const attempt = { status, build: { ...result.build, ms: compile.ms }, ui: { ...ui, ms: interaction?.ms },
      findings, semantic_checks: checks, next }
    attempts.push(attempt)
    const finish = async (note?: string) => {
      const outcome = !location ? undefined : status === "pass" && scenario ?
        await saveOutcome(location, { scenario, checks: checks.reduce((total, check) => total + check.statuses.length, 0) }) : "cleared"
      return { status, attempts, note, outcome }
    }
    if (!repair || status !== "fail" || attempts.length > Number(limit) ||
        !(failed || ui.status === "fail" || findings.some(f => f.evidence === "build"))) return finish()
    const fix = await execute(repair, workspace, 30_000, JSON.stringify(attempt) + "\n")
    if (fix.code !== 0) return finish("Repair command failed or exceeded limits. Review changes before retrying.")
    const changed = await snapshot()
    if (source === changed.source && manifest === changed.manifest) return finish("Repair did not change the selected source or manifest.")
    if (sdk.profilePath && profile !== await regularText(sdk.profilePath, MAX_SOURCE)) {
      return invalid("Repair changed the product profile. Resolve its SDK again before rebuilding.")
    }
  }
}

export async function verifyRunCommand(flags: Flags, sdk: WorkspaceSdk, load: Loader, catalog = "bundled") {
  const result = await runVerification(flags, sdk, load, catalog).catch(() =>
    invalid("Check the workspace, source, module.json5, SDK root, Kit catalog and trusted command paths."))
  process.stdout.write(JSON.stringify(result) + "\n")
  process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status]
}
