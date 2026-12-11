import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const args = process.argv.slice(2)
const desktop = args.includes("--desktop")
const [packagePath = root, workspacePath, expectedApi = "12"] = args.filter(arg => arg !== "--desktop")
const executable = process.env.VERIKIT_CODEX_CLI || "codex"
const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|lang)$/i.test(key),
))
const pluginId = "verikit@verikit-codex"
const task = "Use ArkData Preferences for local ToDo items in a HarmonyOS ArkTS app."
const feedbackTask = "Make an HTTP GET request and render a JSON list."
const feedbackKits = ["network-kit", "arkui"]
const feedbackCommand = `verikit remember ${feedbackKits.join(",")} | ${feedbackTask}`
const unrelated = "Write a Python function that returns the current date."
const reply = "VeriKit Codex loopback response"
const preferencesUrl = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"
const referenceText = "Read a cached Preferences document in the Codex test."

function fixtureResponse(response, model) {
  const item = { id: "msg_verikit", type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: reply, annotations: [] }] }
  const completed = { id: "resp_verikit", object: "response", created_at: Math.floor(Date.now() / 1000),
    model, status: "completed", output: [item], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }
  const events = [
    { type: "response.created", response: { ...completed, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.content_part.added", item_id: item.id, output_index: 0, content_index: 0,
      part: { type: "output_text", text: "", annotations: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: reply },
    { type: "response.output_text.done", item_id: item.id, output_index: 0, content_index: 0, text: reply },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: completed },
  ]
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
  for (const [sequence_number, event] of events.entries()) {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`)
  }
  response.end()
}

const requests = []
const fixture = createServer(async (incoming, response) => {
  if (incoming.method !== "POST" || incoming.url !== "/v1/responses") {
    response.writeHead(404).end()
    return
  }
  try {
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    requests.push({ input: request.input, authorization: incoming.headers.authorization })
    fixtureResponse(response, request.model)
  } catch {
    response.writeHead(400).end()
  }
})

async function run(args, cwd, env) {
  const child = spawn(executable, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
  let stdout = ""
  let stderr = ""
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  const deadline = setTimeout(() => child.kill("SIGKILL"), 30_000)
  try {
    assert.equal((await once(child, "close"))[0], 0, stderr || stdout)
    return stdout
  } finally {
    clearTimeout(deadline)
  }
}

function textFrom(input, role) {
  return input.filter(item => item.role === role).flatMap(item => item.content ?? [])
    .map(part => part.text ?? "").join("\n")
}

function routingBlocks(text) {
  return [...text.matchAll(/^<verikit-routing>\r?\n([^\r\n]+)\r?\n<\/verikit-routing>$/gm)]
}

function modelConfig() {
  return ['model="gpt-5.4"', 'model_provider="verikit-fixture"', 'web_search="disabled"',
    'check_for_update_on_startup=false', 'model_providers.verikit-fixture.name="VeriKit local fixture"',
    `model_providers.verikit-fixture.base_url="http://127.0.0.1:${fixture.address().port}/v1"`,
    'model_providers.verikit-fixture.wire_api="responses"',
    "model_providers.verikit-fixture.requires_openai_auth=false",
    "model_providers.verikit-fixture.supports_websockets=false",
    "model_providers.verikit-fixture.request_max_retries=0",
    "model_providers.verikit-fixture.stream_max_retries=0"].flatMap(value => ["-c", value])
}

function routingContext(since, prompt) {
  const [request, ...extra] = requests.slice(since)
  assert.ok(request, "Codex did not call the local Responses provider")
  assert.equal(extra.length, 0, "Expected one model request")
  assert.equal(request.authorization, undefined)
  assert.ok(request.input.some(item => item.role === "user" && textFrom([item], "user") === prompt))
  return textFrom(request.input, "developer")
}

async function cliTurn(prompt, cwd, env, trustHook = false) {
  const args = ["--no-daemon", "-a", "never", "exec", "--ephemeral", "--json", "--skip-git-repo-check",
    "--sandbox", "read-only", ...modelConfig()]
  if (trustHook) args.push("--dangerously-bypass-hook-trust")
  const since = requests.length
  const stdout = await run([...args, prompt], cwd, env)
  const events = stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
  assert.ok(events.some(event => event.type === "item.completed" && event.item?.text === reply))
  return routingContext(since, prompt)
}

function appServer(cwd, env) {
  const child = spawn(executable, ["app-server", "--stdio", ...modelConfig()], {
    cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  })
  let stderr = ""
  const closed = once(child, "close").catch(error => { stderr += `${error.message}\n` })
  child.stdin.on("error", error => { stderr += `${error.message}\n` })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const deadline = setTimeout(() => child.kill("SIGKILL"), 60_000)
  let nextId = 0

  function send(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  async function receive(matches) {
    while (true) {
      const { value, done } = await lines.next()
      assert.ok(!done, stderr || "Codex app-server exited before sending the expected message")
      const message = JSON.parse(value)
      if (matches(message)) return message
    }
  }

  async function call(method, params) {
    const id = ++nextId
    send({ id, method, params })
    const response = await receive(message => message.id === id)
    assert.equal(response.error, undefined, `${method}: ${JSON.stringify(response.error)}`)
    return response.result
  }

  async function turn(prompt, skill) {
    const { thread } = await call("thread/start", { cwd, ephemeral: true, sandbox: "read-only", approvalPolicy: "never" })
    const since = requests.length
    const input = [{ type: "text", text: prompt, text_elements: [] }]
    if (skill) input.push({ type: "skill", name: skill.name, path: skill.path })
    await call("turn/start", { threadId: thread.id, input })
    const completed = await receive(message =>
      message.method === "turn/completed" && message.params.threadId === thread.id)
    assert.equal(completed.params.turn.status, "completed", JSON.stringify(completed.params.turn.error))
    return routingContext(since, prompt)
  }

  async function close() {
    child.stdin.end()
    await closed
    clearTimeout(deadline)
  }

  return { call, send, turn, close }
}

async function seedPreferences(directory) {
  await mkdir(directory)
  const key = createHash("sha256").update(preferencesUrl).digest("hex")
  const content = ["# User Preferences", "The initial APIs of this module are supported since API version 9.", "",
    "## getPreferences", referenceText, "", "## StorageType^18+^", "Choose the storage format."].join("\n")
  await writeFile(join(directory, `doc-v1-${key}.json`), JSON.stringify({
    version: 1, url: preferencesUrl, title: "User Preferences", content, checkedAt: Date.now(),
  }))
}

async function installCli(cwd, env) {
  const marketplace = JSON.parse(await run(["plugin", "marketplace", "add", resolve(packagePath), "--json"], cwd, env))
  assert.equal(marketplace.marketplaceName, "verikit-codex")
  const install = JSON.parse(await run(["plugin", "add", pluginId, "--json"], cwd, env))
  assert.equal(install.pluginId, pluginId)
  const installed = JSON.parse(await run(["plugin", "list", "--marketplace", "verikit-codex", "--json"], cwd, env))
  assert.ok(installed.installed.some(plugin => plugin.pluginId === pluginId && plugin.enabled))
  assert.match(await readFile(join(install.installedPath, "integrations", "codex", "skills", "verikit-route", "SKILL.md"), "utf8"), /^name: verikit-route$/m)
}

async function installDesktop(server, cwd) {
  await server.call("initialize", { clientInfo: { name: "verikit_validation", version: "1.0.0" },
    capabilities: { experimentalApi: true } })
  server.send({ method: "initialized" })
  const source = await realpath(packagePath)
  const listing = { cwds: [source], marketplaceKinds: ["local"] }
  const { marketplaces } = await server.call("plugin/list", listing)
  const marketplace = marketplaces.find(entry => entry.name === "verikit-codex")
  assert.ok(marketplace, "The desktop app-server did not discover the VeriKit repo marketplace")
  assert.equal(marketplace.path, join(source, ".agents", "plugins", "marketplace.json"))
  const candidate = marketplace.plugins.find(plugin => plugin.id === pluginId)
  assert.equal(candidate?.installed, false, "VeriKit should be available in the fresh desktop profile")
  await server.call("plugin/install", { marketplacePath: marketplace.path, pluginName: candidate.name })
  const fresh = await server.call("plugin/list", listing)
  assert.ok(fresh.marketplaces.find(entry => entry.path === marketplace.path)?.plugins
    .some(plugin => plugin.id === pluginId && plugin.installed && plugin.enabled))

  const skills = await server.call("skills/list", { cwds: [cwd], forceReload: true })
  const skill = skills.data.flatMap(entry => entry.skills).find(entry =>
    entry.pluginId === pluginId && entry.name === "verikit:verikit-route" && entry.enabled)
  assert.ok(skill, "The installed routing skill is missing from the project’s skill picker")
  const getHook = async () => {
    const hooks = await server.call("hooks/list", { cwds: [cwd] })
    return hooks.data.flatMap(entry => entry.hooks).find(hook =>
      hook.pluginId === pluginId && hook.eventName === "userPromptSubmit")
  }
  const hook = await getHook()
  assert.equal(hook?.trustStatus, "untrusted")
  async function trust() {
    await server.call("config/batchWrite", { edits: [{ keyPath: "hooks.state", mergeStrategy: "upsert",
      value: { [hook.key]: { trusted_hash: hook.currentHash } } }], reloadUserConfig: true })
    assert.equal((await getHook())?.trustStatus, "trusted")
  }
  return { skill, trust }
}

const scratch = await realpath(await mkdtemp(join(tmpdir(), "verikit codex ")))
let server
try {
  const codexHome = join(scratch, "codex-home")
  const home = join(scratch, "home")
  const tmp = join(scratch, "tmp")
  const docs = join(scratch, "docs")
  const project = join(scratch, "project")
  const cwd = workspacePath ? resolve(workspacePath) : join(project, "entry", "src", "main", "ets")
  await Promise.all([mkdir(codexHome), mkdir(home), mkdir(tmp), seedPreferences(docs)])
  if (!workspacePath) {
    await mkdir(cwd, { recursive: true })
    await writeFile(join(project, "build-profile.json5"), JSON.stringify({ app: { products: [{
      name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: "5.0.0(12)", compatibleSdkVersion: "5.0.0(12)",
    }] } }))
    await writeFile(join(project, "entry", "build-profile.json5"), "{}")
  }
  const env = { ...inherited, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, XDG_CONFIG_HOME: join(scratch, "config"),
    XDG_DATA_HOME: join(scratch, "data"), XDG_CACHE_HOME: join(scratch, "cache"), XDG_STATE_HOME: join(scratch, "state"),
    TMPDIR: tmp, TEMP: tmp, TMP: tmp, NO_PROXY: "*", VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: docs,
    VERIKIT_FEEDBACK_DIR: join(scratch, "feedback") }

  fixture.listen(0, "127.0.0.1")
  await once(fixture, "listening")
  let installedDesktop
  if (desktop) {
    server = appServer(cwd, env)
    installedDesktop = await installDesktop(server, cwd)
  } else {
    await installCli(cwd, env)
  }
  let trusted = false
  const turn = server?.turn ?? (prompt => cliTurn(prompt, cwd, env, trusted))
  const untrusted = await turn(task)
  assert.equal(routingBlocks(untrusted).length, 0, "An untrusted hook added a routing block")
  const untrustedFeedback = await turn(feedbackCommand)
  assert.equal(routingBlocks(untrustedFeedback).length, 0, "An untrusted hook handled feedback")
  await assert.rejects(access(env.VERIKIT_FEEDBACK_DIR), { code: "ENOENT" })
  await assert.rejects(access(join(docs, "kit-builds")), { code: "ENOENT" })
  assert.ok(untrusted.includes("- verikit:verikit-route:"), "Codex did not list the installed VeriKit skill")

  await installedDesktop?.trust()
  trusted = true
  const automatic = await turn(task)
  const routed = routingBlocks(automatic)
  assert.equal(routed.length, 1, "Expected one VeriKit routing block from the trusted hook")
  const route = JSON.parse(routed[0][1])
  assert.equal(route.routing.status, "single_kit")
  assert.deepEqual(route.bundle, ["arkdata"])
  assert.equal(route.workspace_sdk.api_version, expectedApi)
  assert.equal(route.workspace_sdk.runtime, "HarmonyOS")
  assert.equal(route.documentation.mode, "offline")
  assert.equal(route.documentation.adaptive_status, "ready")
  assert.ok(!Object.hasOwn(route, "task"))
  assert.ok(!routed[0][1].includes(task))
  const kit = route.adaptive_kits.arkdata
  assert.equal(kit.api_version, expectedApi)
  assert.ok((await readFile(kit.skill_path, "utf8")).includes("arkdata"))
  const reference = kit.references.find(candidate => candidate.url === preferencesUrl)
  assert.ok(reference)
  const markdown = await readFile(reference.local_path, "utf8")
  assert.ok(markdown.includes(referenceText))
  assert.equal(/\bStorageType\b/.test(markdown), Number.parseInt(expectedApi, 10) >= 18)

  const noRoute = await turn(unrelated)
  assert.equal(routingBlocks(noRoute).length, 0, "VeriKit routed an unrelated prompt")
  const skill = installedDesktop?.skill
  const manual = skill
    ? await turn(`[$${skill.name}](<${skill.path}>) ${task}`, skill)
    : await turn(`$verikit:verikit-route ${task}`)
  assert.equal(routingBlocks(manual).length, 0, "The explicit skill invocation also triggered automatic routing")

  async function feedbackTurn(prompt) {
    const blocks = routingBlocks(await turn(prompt))
    assert.equal(blocks.length, 1, "Expected one routing block for the feedback check")
    return JSON.parse(blocks[0][1])
  }

  assert.equal((await feedbackTurn(feedbackTask)).routing.status, "conflict")
  const saved = await feedbackTurn(feedbackCommand)
  assert.equal(saved.feedback?.status, "recorded")
  assert.deepEqual(saved.selected_kits, feedbackKits)
  const reused = await feedbackTurn(feedbackTask)
  assert.equal(reused.routing.status, "remembered")
  assert.deepEqual(reused.feedback, { status: "reused", match: "exact" })
  assert.deepEqual(reused.bundle, feedbackKits)

  console.log(`Codex ${desktop ? "desktop app-server" : "CLI"} verified installation, hook trust, cached API ${expectedApi} routing, skill selection, and feedback reuse across fresh threads.`)
} finally {
  await server?.close()
  fixture.closeAllConnections()
  await new Promise(done => fixture.close(done))
  // A marketplace subprocess can still be writing after the app-server exits.
  await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
}
