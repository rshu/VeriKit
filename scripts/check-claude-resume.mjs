import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)))
const task = "Make an HTTP GET request and render a JSON list."
const kits = ["network-kit", "arkui", "arkts"]
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|tmpdir|temp|tmp|lang)$/i.test(key),
))

function hookRoute(context) {
  const data = context?.match(/<verikit-routing>\n([^\n]+)/)?.[1]
  if (data) return JSON.parse(data)
}

function sendModelReply(response, body, reply) {
  const usage = { input_tokens: 200, output_tokens: 20 }
  const message = { id: "msg_verikit_fixture", type: "message", role: "assistant", model: body.model,
    content: [{ type: "text", text: reply }], usage, stop_reason: "end_turn", stop_sequence: null }
  if (!body.stream) {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(message))
    return
  }
  response.writeHead(200, { "content-type": "text/event-stream" })
  const event = (type, payload = {}) => response.write(
    `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`,
  )
  event("message_start", { message: { ...message, content: [], stop_reason: null } })
  event("content_block_start", { index: 0, content_block: { type: "text", text: "" } })
  event("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply } })
  event("content_block_stop", { index: 0 })
  event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage })
  event("message_stop")
  response.end()
}

const seenRoutes = []
let fixtureError
const server = createServer(async (request, response) => {
  try {
    if (request.url.includes("/count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":200}')
      return
    }
    assert.match(request.url, /^\/v1\/messages(?:[?]|$)/)
    let raw = ""
    for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)
    const contexts = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    const route = contexts.map(block => hookRoute(block.text)).filter(Boolean).at(-1)
    // Current user text is already present on automatic reuse. Only a menu
    // or a confirmation following a bare selection needs to repeat the task.
    assert.equal(route?.task, route?.routing.status === "remembered" ? undefined : task)
    seenRoutes.push(route.routing.status)
    sendModelReply(response, body, route.routing.status === "conflict" ? route.routing.directive : "I’ll use the confirmed Kits.")
  } catch (error) {
    fixtureError = error
    response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({
      type: "error", error: { type: "invalid_request_error", message: error.message },
    }))
  }
})
const scratch = await mkdtemp(join(tmpdir(), "verikit-resume-"))

async function turn(prompt, resume) {
  const child = spawn("claude", [
    "-p", "--plugin-dir", root, "--verbose", "--setting-sources", "", "--strict-mcp-config",
    "--tools", "", "--input-format", "stream-json", "--output-format", "stream-json",
    "--include-hook-events", "--model", "sonnet", ...(resume ? ["--resume", resume] : []),
  ], {
    cwd: scratch,
    env: {
      ...inherited, HOME: scratch, USERPROFILE: scratch, VERIKIT_DOCS_CACHE_DIR: join(scratch, "docs"),
      CLAUDE_CONFIG_DIR: join(scratch, "config"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
      VERIKIT_DOCS_MODE: "offline",
      VERIKIT_FEEDBACK_DIR: join(scratch, "feedback"),
      ANTHROPIC_API_KEY: "verikit-offline-resume",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, NO_PROXY: "*",
    },
    stdio: ["pipe", "pipe", "pipe"],
  })
  const closed = once(child, "close")
  const timeout = setTimeout(() => child.kill("SIGKILL"), 25_000)
  const lines = createInterface({ input: child.stdout })
  let stderr = ""
  let route
  let result
  child.stdin.on("error", () => {})
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-4_000) })
  try {
    child.stdin.write(JSON.stringify({
      type: "user", message: { role: "user", content: [{ type: "text", text: prompt }] },
      parent_tool_use_id: null, session_id: "",
    }) + "\n")
    for await (const line of lines) {
      if (!line.startsWith("{")) continue
      const event = JSON.parse(line)
      if (event.subtype === "hook_response" && event.hook_event === "UserPromptSubmit") {
        assert.equal(event.outcome, "success", event.stderr)
        route = hookRoute(JSON.parse(event.stdout || event.output).hookSpecificOutput?.additionalContext)
      }
      if (event.type === "result") {
        result = event
        child.stdin.end()
      }
    }
    const [code] = await closed
    if (fixtureError) throw fixtureError
    assert.equal(code, 0, stderr)
    assert.equal(result?.subtype, "success", stderr)
    return { route, session: result.session_id }
  } finally {
    lines.close()
    child.kill("SIGKILL")
    clearTimeout(timeout)
    await closed
  }
}

try {
  await writeFile(join(scratch, "oh-package.json5"), '{"name":"verikit-resume-check","version":"1.0.0"}\n')
  await writeFile(join(scratch, "build-profile.json5"), JSON.stringify({
    app: { products: [{ name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: 22 }] }, modules: [],
  }))
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const first = await turn(task)
  assert.equal(first.route?.routing.status, "conflict")
  const second = await turn("Use network-kit, arkui and arkts.", first.session)
  assert.equal(second.session, first.session)
  assert.equal(second.route?.routing.status, "confirmed")
  assert.equal(second.route.task, task)
  assert.deepEqual(second.route.bundle, kits)
  assert.equal(second.route.feedback?.status, "recorded")
  assert.ok(Object.hasOwn(second.route.deep_references, "network-kit"))
  const next = await turn(task)
  assert.notEqual(next.session, first.session)
  assert.equal(next.route?.routing.status, "remembered")
  assert.equal(next.route.feedback?.match, "exact")
  assert.deepEqual(next.route.bundle, kits)
  assert.ok(Object.hasOwn(next.route.deep_references, "network-kit"))
  assert.deepEqual(seenRoutes, ["conflict", "confirmed", "remembered"])
  console.log("Claude Code recorded a resumed Kit correction and reused it in a fresh session.")
} finally {
  server.closeAllConnections()
  server.close()
  await rm(scratch, { recursive: true, force: true })
}
