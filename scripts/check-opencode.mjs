import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const [pluginRoot = root, workspacePath, expectedApi = "12"] = process.argv.slice(2)
const executable = process.env.VERIKIT_OPENCODE_CLI || "opencode"
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|lang)$/i.test(key),
))
const task = "Use ArkData Preferences for local ToDo items and check API availability of StorageType in a HarmonyOS ArkTS app."
const feedbackTask = "Make an HTTP GET request and render a JSON list."
const feedbackKits = ["network-kit", "arkui"]
const feedbackCommand = `${feedbackKits.join(",")} | ${feedbackTask}`
const unrelated = "Write a Python function that returns the current date."
const toolPrompt = "Call the VeriKit routing tool once for this test."
const attachmentName = "routing-note.txt"
const attachmentText = "VeriKit attachment fixture"
const attachmentLabel = `@${attachmentName}`
const commandTask = `${task} ${attachmentLabel}`
const model = "verikit-fixture/coder"
const reply = "VeriKit loopback response"
const requestedTool = {
  id: "call_verikit_fixture",
  type: "function",
  function: { name: "verikit_route", arguments: JSON.stringify({ task, kits: ["arkdata"] }) },
}

function messageText(message) {
  if (typeof message?.content === "string") return message.content
  return (message?.content ?? []).filter(part => part.type === "text").map(part => part.text).join("\n")
}

function sentPrompt(request, prompt) {
  // 2.2.5 only escapes inner quotes when wrapping a positional argument.
  const wrapped = '"' + prompt.replaceAll('"', '\\"') + '"'
  return request.messages.some(message => message.role === "user"
    && [prompt, wrapped, JSON.stringify(prompt)].includes(messageText(message)))
}

function systemText(request) {
  return request.messages.filter(message => message.role === "system").map(messageText).join("\n")
}

function routing(text) {
  const blocks = [...text.matchAll(/<verikit-routing>\s*([\s\S]+?)\s*<\/verikit-routing>/g)]
  assert.equal(blocks.length, 1, "Expected one VeriKit routing block")
  const result = JSON.parse(blocks[0][1])
  assert.equal(result.workspace_sdk.api_version, expectedApi)
  assert.equal(result.workspace_sdk.runtime, "HarmonyOS")
  if (result.routing?.status !== "conflict") assert.equal(result.documentation.mode, "offline")
  return result
}

function fixtureResponse(response, request, callTool) {
  const common = { id: "chatcmpl-verikit", created: Math.floor(Date.now() / 1000), model: request.model }
  const usage = { prompt_tokens: 50, completion_tokens: 6, total_tokens: 56 }
  const reason = callTool ? "tool_calls" : "stop"
  if (!request.stream) {
    const message = callTool ? { role: "assistant", tool_calls: [requestedTool] } : { role: "assistant", content: reply }
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ ...common, object: "chat.completion", choices: [{ index: 0, message, finish_reason: reason }], usage }))
    return
  }

  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
  const delta = callTool ? { tool_calls: [{ index: 0, ...requestedTool }] } : { content: reply }
  for (const [part, finish_reason] of [[{ role: "assistant" }, null], [delta, null], [{}, reason]]) {
    const chunk = { ...common, object: "chat.completion.chunk", choices: [{ index: 0, delta: part, finish_reason }] }
    if (finish_reason) chunk.usage = usage
    response.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  response.end("data: [DONE]\n\n")
}

const scratch = await realpath(await mkdtemp(join(tmpdir(), "verikit-opencode-")))
const requests = []
const fixture = createServer(async (incoming, response) => {
  if (incoming.method !== "POST" || incoming.url !== "/v1/chat/completions") {
    response.writeHead(404).end()
    return
  }
  try {
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(request)
    const callTool = sentPrompt(request, toolPrompt)
      && !request.messages.some(message => message.role === "tool")
      && request.tools?.some(tool => tool.function?.name === requestedTool.function.name)
    fixtureResponse(response, request, callTool)
  } catch {
    response.writeHead(400).end()
  }
})

function modelRequests(prompt, since) {
  // Title generation uses the same provider, so match the original user message.
  const matches = requests.slice(since).filter(request => sentPrompt(request, prompt))
  assert.ok(matches.length, `OpenCode did not send the prompt to the local provider: ${prompt}`)
  return matches
}

function routedSystem(prompt, since) {
  const system = modelRequests(prompt, since).map(systemText).find(text => text.includes("<verikit-routing>"))
  assert.ok(system, "OpenCode did not include VeriKit routing in the model request")
  return system
}

function start(args, cwd, env, input) {
  const child = spawn(executable, args, { cwd, env, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true })
  if (input) child.stdin.end(input)
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  child.once("error", error => { stderr += error.message })
  const closed = new Promise(done => child.once("close", done))
  return { child, closed, stdout: () => stdout, stderr: () => stderr }
}

async function run(prompt, cwd, env, { allowTools = false, stdin = false } = {}) {
  const args = ["run", "--standalone", "--model", model, "--format", "json"]
  if (allowTools) args.push("--auto")
  if (!stdin) args.push(prompt)
  const native = start(args, cwd, env, stdin ? prompt : undefined)
  const deadline = setTimeout(() => native.child.kill("SIGKILL"), 30_000)
  try {
    assert.equal(await native.closed, 0, native.stderr() || native.stdout())
    const events = native.stdout().trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    assert.ok(events.some(event => event.type === "text" && event.part?.text === reply), native.stdout())
    return events
  } finally {
    clearTimeout(deadline)
  }
}

async function runCommands(cwd, env) {
  const password = randomUUID()
  const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const native = start(["serve", "--hostname", "127.0.0.1", "--port", "0"], cwd, { ...env, OPENCODE_PASSWORD: password })
  try {
    const deadline = Date.now() + 10_000
    let address
    while (Date.now() < deadline && !address && native.child.exitCode === null) {
      address = `${native.stdout()}\n${native.stderr()}`.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (!address) await sleep(40)
    }
    assert.ok(address, native.stderr() || native.stdout() || "OpenCode did not announce its local API address")

    async function request(method, path, expectedStatus, body) {
      const response = await fetch(address + path, {
        method, headers: { authorization: auth, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      })
      const text = await response.text()
      assert.equal(response.status, expectedStatus, text)
      return text ? JSON.parse(text) : undefined
    }

    const created = await request("POST", "/api/session", 200, { title: "VeriKit command smoke test" })
    const session = `/api/session/${encodeURIComponent(created.data.id)}`
    const mention = { start: task.length + 1, end: commandTask.length, text: attachmentLabel }
    await request("POST", `${session}/command`, 204, { name: "verikit-route", text: commandTask, files: [{
      name: attachmentName, uri: `data:text/plain;base64,${Buffer.from(attachmentText).toString("base64")}`, mention,
    }] })
    await request("POST", session.replace("/api/", "/api/experimental/") + "/wait", 204)
    const { data: messages } = await request("GET", `${session}/message`, 200)
    const admitted = messages.find(message => message.type === "user")
    assert.equal(admitted?.text, commandTask)
    assert.deepEqual(admitted.files[0]?.mention, mention)

    const sinceFeedback = requests.length
    await request("POST", `${session}/command`, 204, { name: "verikit-remember", text: feedbackCommand })
    await request("POST", session.replace("/api/", "/api/experimental/") + "/wait", 204)
    return sinceFeedback
  } finally {
    native.child.kill("SIGKILL")
    await native.closed
  }
}

try {
  fixture.listen(0, "127.0.0.1")
  await once(fixture, "listening")
  const config = join(scratch, "config")
  const temp = join(scratch, "tmp")
  const project = join(scratch, "project")
  const cwd = workspacePath ? resolve(workspacePath) : join(project, "entry", "src", "main", "ets")
  await Promise.all([mkdir(join(config, "opencode"), { recursive: true }), mkdir(temp)])
  if (!workspacePath) {
    await mkdir(cwd, { recursive: true })
    await writeFile(join(project, "build-profile.json5"), JSON.stringify({ app: { products: [{
      name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: "5.0.0(12)", compatibleSdkVersion: "5.0.0(12)",
    }] } }))
    await writeFile(join(project, "entry", "build-profile.json5"), "{}")
  }
  await writeFile(join(config, "opencode", "opencode.jsonc"), JSON.stringify({
    plugins: [resolve(pluginRoot)], model,
    providers: { "verikit-fixture": {
      name: "VeriKit local fixture", package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `http://127.0.0.1:${fixture.address().port}/v1` },
      models: { coder: { modelID: "fixture", capabilities: { tools: true, input: ["text"], output: ["text"] },
        limit: { context: 32768, output: 8192 } } },
    } },
  }))
  const env = {
    ...inherited, HOME: scratch, USERPROFILE: scratch, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: join(scratch, "cache"),
    XDG_DATA_HOME: join(scratch, "data"), XDG_STATE_HOME: join(scratch, "state"),
    TMPDIR: temp, TEMP: temp, TMP: temp, OPENCODE_DB: ":memory:", OPENCODE_DISABLE_FREE_MODELS: "1",
    VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(scratch, "docs"), NO_PROXY: "*",
    VERIKIT_FEEDBACK_DIR: join(scratch, "feedback"),
  }

  let since = requests.length
  await run(task, cwd, env)
  const automaticText = routedSystem(task, since)
  assert.match(automaticText, /Do not call the `skill` tool with VeriKit Kit slugs/)
  assert.match(automaticText, /`read` tool/)
  const automatic = routing(automaticText)
  assert.equal(automatic.routing.status, "single_kit")
  assert.deepEqual(automatic.bundle, ["arkdata"])
  assert.deepEqual(automatic.documentation.bundled_fallback_kits, ["arkdata"])
  assert.equal(await realpath(automatic.bundled_skills.arkdata), join(await realpath(pluginRoot), "skills", "arkdata", "SKILL.md"))
  await access(automatic.bundled_skills.arkdata)
  const first = automatic.deep_references.arkdata[0]
  await access(first.local_path ?? join(dirname(automatic.bundled_skills.arkdata), first.path))

  since = requests.length
  await run(unrelated, cwd, env)
  for (const request of modelRequests(unrelated, since)) assert.doesNotMatch(systemText(request), /<verikit-routing>/)

  const events = await run(toolPrompt, cwd, env, { allowTools: true })
  const called = events.find(event => event.type === "tool_use" && event.part?.tool === requestedTool.function.name)
  assert.equal(called?.part.state.status, "completed", JSON.stringify(events))
  assert.deepEqual(routing(called.part.state.output).selected_kits, ["arkdata"])
  assert.match(called.part.state.output, /Do not call the `skill` tool with VeriKit Kit slugs/)
  await assert.rejects(access(env.VERIKIT_FEEDBACK_DIR), { code: "ENOENT" })

  since = requests.length
  await run(feedbackTask, cwd, env)
  assert.equal(routing(routedSystem(feedbackTask, since)).routing.status, "conflict")

  since = requests.length
  const sinceFeedback = await runCommands(cwd, env)
  const manualRequest = requests.slice(since, sinceFeedback).find(request => systemText(request).includes("<verikit-routing>"))
  assert.ok(manualRequest, "The command did not send VeriKit routing to the local provider")
  assert.ok(manualRequest.messages.some(message => message.role === "user" && messageText(message).includes(attachmentText)))
  const manualText = systemText(manualRequest)
  const manual = routing(manualText)
  assert.equal(manual.routing.status, "single_kit")
  assert.deepEqual(manual.bundle, ["arkdata"])
  assert.match(manualText, /manual VeriKit route/i)

  const saved = routing(routedSystem(feedbackCommand, sinceFeedback))
  assert.equal(saved.feedback?.status, "recorded")
  assert.deepEqual(saved.selected_kits, feedbackKits)

  since = requests.length
  await run(feedbackTask, cwd, env)
  const reused = routing(routedSystem(feedbackTask, since))
  assert.equal(reused.routing.status, "remembered")
  assert.equal(reused.feedback?.status, "reused")
  assert.deepEqual(reused.bundle, feedbackKits)

  // The CLI can encode positional prompts differently from the server's slash command.
  const positionalTask = 'Make an HTTP GET request and render a JSON list of TodoList tasks.\nUse "待办" in entry\\src\\main\\ets\\pages\\ToDoListPage.ets.\tKeep C:\\todo\\new.'
  const positional = `verikit remember ${feedbackKits.join(",")} | ${positionalTask}`
  since = requests.length
  await run(positional, cwd, env)
  assert.equal(routing(routedSystem(positional, since)).feedback?.status, "recorded")
  // A positional-only round trip can hide a corrupted key. Also recall it
  // using the original unwrapped task in a fresh process.
  for (const stdin of [false, true]) {
    since = requests.length
    await run(positionalTask, cwd, env, { stdin })
    const recalled = routing(routedSystem(positionalTask, since))
    assert.equal(recalled.routing.status, "remembered")
    assert.deepEqual(recalled.feedback, { status: "reused", match: "exact" })
    assert.deepEqual(recalled.bundle, feedbackKits)
  }

  console.log(`OpenCode verified automatic and manual routing, the routing tool, and slash and positional feedback reuse across fresh API ${expectedApi} processes.`)
} finally {
  fixture.closeAllConnections()
  await new Promise(done => fixture.close(done))
  await rm(scratch, { recursive: true, force: true })
}
