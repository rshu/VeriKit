import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const plugin = resolve(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)))
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|tmpdir|temp|tmp|lang)$/i.test(key),
))
const scratch = await mkdtemp(join(tmpdir(), "verikit-claude-"))
const workspace = join(scratch, "workspace")
const env = {
  ...inherited,
  HOME: scratch, USERPROFILE: scratch, VERIKIT_FEEDBACK_DIR: join(scratch, "feedback"),
  VERIKIT_DOCS_CACHE_DIR: join(scratch, "docs"),
  CLAUDE_CONFIG_DIR: join(scratch, "profile"),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
  VERIKIT_DOCS_MODE: "offline",
  ANTHROPIC_API_KEY: "verikit-offline-smoke",
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  NO_PROXY: "*",
}

function pluginCommand(binary, ...args) {
  return execFileSync(binary, ["plugin", ...args], {
    cwd: scratch, env, encoding: "utf8", timeout: 20_000,
  })
}

async function submit(binary, prompt, cwd = scratch) {
  const child = spawn(binary, [
    "-p", "--verbose", "--setting-sources", "user",
    "--no-session-persistence", "--strict-mcp-config", "--tools", "",
    "--output-format", "stream-json", "--include-hook-events", "--model", "sonnet", prompt,
  ], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  })
  const closed = once(child, "close")
  const stdout = createInterface({ input: child.stdout })
  const deadline = setTimeout(() => child.kill("SIGKILL"), 20_000)
  let errors = ""
  child.stderr.setEncoding("utf8").on("data", chunk => {
    errors = (errors + chunk).slice(-4_000)
  })

  try {
    for await (const line of stdout) {
      if (!line.startsWith("{")) continue
      const event = JSON.parse(line)
      if (event.subtype !== "hook_response" || event.hook_event !== "UserPromptSubmit") continue
      assert.equal(event.outcome, "success", event.stderr)
      assert.equal(event.exit_code, 0)
      return JSON.parse(event.stdout || event.output)
    }
    await closed
    throw new Error(`Claude Code did not emit a UserPromptSubmit result. ${errors}`)
  } finally {
    stdout.close()
    child.kill("SIGKILL")
    clearTimeout(deadline)
    await closed
  }
}

async function checkHooks(binary) {
  const installed = JSON.parse(pluginCommand(binary, "list", "--json"))
  const entry = installed.find(entry => entry.id === "verikit@verikit-local")
  assert.equal(entry?.enabled, true)
  assert.equal(entry.scope, "user")

  const unrelated = await submit(binary, "Write a Python function that returns the current date.")
  assert.deepEqual(unrelated, { continue: true })

  const task = "Implement local persistence with user Preferences in a HarmonyOS ArkTS project."
  for (const prefix of ["", "/verikit:verikit-route "]) {
    const reply = await submit(binary, prefix + task)
    const context = reply.hookSpecificOutput.additionalContext
    const route = JSON.parse(context.split("\n")[1])
    assert.equal(route.task, prefix ? task : undefined)
    assert.equal(route.routing.status, "agree")
    assert.deepEqual(route.bundle, ["arkdata", "arkts"])
    if (prefix) assert.match(context, /manual route/)
  }

  const reply = await submit(binary, task, workspace)
  const route = JSON.parse(reply.hookSpecificOutput.additionalContext.split("\n")[1])
  assert.equal(route.workspace_sdk.api_version, "12")
  assert.equal(route.documentation.adaptive_status, "bundled-fallback")
  assert.deepEqual(route.official_references, {})
}

try {
  pluginCommand("claude", "marketplace", "add", plugin)
  pluginCommand("claude", "install", "verikit@verikit-local", "--scope", "user")

  await mkdir(workspace)
  await writeFile(join(workspace, "build-profile.json5"), `{
    app: { products: [{
      name: "default", compileSdkVersion: "5.0.0(12)", runtimeOS: "HarmonyOS",
    }] },
  }`)
  await checkHooks("claude")
  console.log("Claude Code CLI loaded the installed VeriKit plugin and passed the routing checks.")

  const desktop = process.env.VERIKIT_CLAUDE_DESKTOP_BIN
  if (desktop) {
    await checkHooks(resolve(desktop))
    console.log("The Claude Desktop Code runtime loaded VeriKit from the same user profile and passed the routing checks.")
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
