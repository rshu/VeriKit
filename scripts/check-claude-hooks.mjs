import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|tmpdir|temp|tmp|lang)$/i.test(key),
))

async function submit(prompt, cwd = root) {
  const config = await mkdtemp(join(tmpdir(), "verikit-claude-"))
  const child = spawn("claude", [
    "-p", "--verbose", "--plugin-dir", root, "--setting-sources", "",
    "--no-session-persistence", "--strict-mcp-config", "--tools", "",
    "--output-format", "stream-json", "--include-hook-events", "--model", "sonnet", prompt,
  ], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...inherited,
      CLAUDE_CONFIG_DIR: config,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      VERIKIT_DOCS_MODE: "offline",
      ANTHROPIC_API_KEY: "verikit-offline-smoke",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
      NO_PROXY: "*",
    },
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
    try {
      await closed
    } finally {
      await rm(config, { recursive: true, force: true })
    }
  }
}

const unrelated = await submit("Write a Python function that returns the current date.")
assert.deepEqual(unrelated, { continue: true })

const task = "Implement local persistence with user Preferences in a HarmonyOS ArkTS project."
for (const prefix of ["", "/verikit:verikit-route "]) {
  const reply = await submit(prefix + task)
  const context = reply.hookSpecificOutput.additionalContext
  const route = JSON.parse(context.split("\n")[1])
  assert.equal(route.task, task)
  assert.equal(route.routing.status, "agree")
  assert.deepEqual(route.bundle, ["arkdata", "arkts"])
  if (prefix) assert.match(context, /manual route/)
}

const workspace = await mkdtemp(join(tmpdir(), "verikit-claude-sdk-"))
try {
  await writeFile(join(workspace, "build-profile.json5"), `{
    app: { products: [{
      name: "default", compileSdkVersion: "5.0.0(12)", runtimeOS: "HarmonyOS",
    }] },
  }`)
  const reply = await submit(task, workspace)
  const route = JSON.parse(reply.hookSpecificOutput.additionalContext.split("\n")[1])
  assert.equal(route.workspace_sdk.api_version, "12")
  assert.equal(route.documentation.adaptive_status, "bundled-fallback")
  assert.deepEqual(route.official_references, {})
} finally {
  await rm(workspace, { recursive: true, force: true })
}

console.log("Claude Code ran the VeriKit hook for automatic and manual routing, SDK detection, and unrelated input.")
