import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import plugin from "@verikit/claude-code-plugin/server"
import { DocumentationCache } from "../src/documentation/cache.ts"

const preferencesUrl = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"
const task = "Use HarmonyOS ArkData Preferences to persist a dark mode setting."
const originalSystem = { type: "text", text: "OpenCode instructions" }

async function fixture(t, options, version) {
  const temp = await mkdtemp(join(tmpdir(), "verikit opencode "))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const directory = join(temp, "docs-cache")
  const environment = {
    VERIKIT_DOCS_CACHE_DIR: directory, VERIKIT_DOCS_MODE: "offline", VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "",
    XDG_DATA_HOME: join(temp, "data"), VERIKIT_FEEDBACK_DIR: join(temp, "feedback"), VERIKIT_FEEDBACK: "",
  }
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  Object.assign(process.env, environment)
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  async function workspace(version) {
    const root = join(temp, `API ${version}`)
    const nested = join(root, "entry", "src", "main")
    await mkdir(nested, { recursive: true })
    await writeFile(join(root, "build-profile.json5"), JSON.stringify({
      app: { products: [{ name: "default", compileSdkVersion: version, compatibleSdkVersion: 12, runtimeOS: "HarmonyOS" }] },
    }))
    await writeFile(join(root, "entry", "build-profile.json5"), "{ apiType: 'stageMode', targets: [] }")
    return nested
  }

  const directory12 = await workspace(12)
  const directory22 = await workspace(22)
  const cache = new DocumentationCache(directory)
  const hooks = new Map()
  const tools = new Map()
  const commands = new Map()
  const admissions = []
  assert.equal(plugin.id, "verikit")
  await plugin.setup({
    app: { version },
    options,
    location: { directory: directory12 },
    session: {
      async hook(name, callback) { hooks.set(name, callback) },
      async get({ sessionID }) { return sessionID === "newer-session" ? { location: { directory: directory22 } } : {} },
      async prompt(prompt) { admissions.push(prompt) },
    },
    command: { async transform(callback) { callback({ add: definition => commands.set(definition.name, definition) }) } },
    tool: { async transform(callback) { callback({ add: definition => tools.set(definition.name, definition) }) } },
  })

  return {
    tools, commands, admissions, temp, directory12,
    async admit(message, sessionID = "default-session") {
      const prompt = hooks.get("prompt")
      assert.equal(typeof prompt, "function")
      const event = { sessionID, messageID: message.id, delivery: "steer",
        prompt: { text: message.content[0].text, files: message.files ?? [] }, metadata: message.metadata }
      await prompt(event)
      return { ...message, metadata: event.metadata }
    },
    async seedPreferences(description, checkedAt) {
      await cache.write({
        url: preferencesUrl, title: "User Preferences", checkedAt,
        content: [
          "# User Preferences", "The initial APIs of this module are supported since API version 9.", "",
          "## getPreferences", description, "", "## StorageType^18+^", "Choose the storage format.",
        ].join("\n"),
      })
    },
    async modelRequest(messages, sessionID = "default-session") {
      const context = hooks.get("context")
      assert.equal(typeof context, "function")
      const system = [{ ...originalSystem }]
      await context({ sessionID, messages, system, tools: {}, options: {} })
      assert.deepEqual(system[0], originalSystem)
      return system.slice(1)
    },
  }
}

function userMessage(id, text) {
  return { id, role: "user", content: [{ type: "text", text }] }
}

function routeData(content) {
  const [open, data, close] = content.split("\n")
  assert.equal(open, "<verikit-routing>")
  assert.equal(close, "</verikit-routing>")
  return JSON.parse(data)
}

function checkFileAccess(content) {
  const guidance = content.split("</verikit-routing>")[1]
  assert.match(guidance, /Do not call (?:the )?`skill` tool/)
  assert.match(guidance, /`read` tool/)
  assert.match(guidance, /local_path/)
  assert.match(guidance, /deep_references.*relative to.*bundled_skills/)
}

test("OpenCode includes active-filter checks for reactive ArkUI lists", async t => {
  const f = await fixture(t)
  const [context] = await f.modelRequest([userMessage("filter", "Use ArkUI to add a Show completed switch to the ToDoList page.")])
  const route = routeData(context.text)
  assert.deepEqual(route.bundle, ["arkui"])
  assert.match(route.ui_checks.implementation, /notify the parent/)
  assert.match(route.ui_checks.filter, /disappears immediately/)
  assert.equal(route.ui_checks.search, undefined)
  assert.match(context.text, /follow ui_checks/)
})

test("OpenCode directs the model to readable TodoList guides without native Kit lookups", async t => {
  const f = await fixture(t)
  const pages = join(f.directory12, "ets", "pages")
  await mkdir(pages, { recursive: true })
  await writeFile(join(pages, "ToDoListPage.ets"), "@Entry @Component struct ToDoListPage {}")
  for (const [kit, request, guide] of [
    ["arkui", "Use ArkUI to add a Show completed switch to the ToDoList page.", /Toggle/],
    ["arkdata", "Use ArkData Preferences to remember the toggle on the ToDoList page. Read existing source first.", /首选项.*ArkTS/],
  ]) {
    const [context] = await f.modelRequest([userMessage(kit, request)])
    checkFileAccess(context.text)
    const route = routeData(context.text)
    assert.deepEqual(route.bundle, [kit])
    const first = route.deep_references[kit][0]
    assert.match(first.title, guide)
    const path = first.local_path ?? join(dirname(route.bundled_skills[kit]), first.path)
    const guideText = await readFile(path, "utf8")
    assert.ok(guideText.length)
    if (kit === "arkdata") {
      assert.equal(first.compatibility, "filtered-bundle")
      assert.doesNotMatch(guideText, /GSKV|storageType/i)
    }
  }
})

async function preferencesText(route) {
  const reference = route.adaptive_kits.arkdata.references.find(entry => entry.url === preferencesUrl)
  assert.ok(reference, "the matched Kit includes the projected Preferences API")
  return readFile(reference.local_path, "utf8")
}

test("OpenCode adds transient routing for a HarmonyOS user turn and reuses it on tool continuations", async t => {
  const f = await fixture(t)
  await f.seedPreferences("Read the original preferences reference.", Date.now() - 1_000)
  const message = userMessage("first-message", task)
  const initial = await f.modelRequest([message])
  assert.equal(initial.length, 1)
  assert.equal(initial[0].type, "text")
  const first = routeData(initial[0].text)
  checkFileAccess(initial[0].text)
  assert.equal(first.routing.relevant, true)
  assert.deepEqual(first.bundle, ["arkdata"])
  assert.equal(first.workspace_sdk.api_version, "12")
  assert.equal(first.adaptive_kits.arkdata.api_version, "12")
  assert.match(await preferencesText(first), /Read the original preferences reference\./)
  assert.doesNotMatch(await preferencesText(first), /StorageType/)
  assert.match(await readFile(first.bundled_skills.arkdata, "utf8"), /name: arkdata/)
  assert.equal(Object.hasOwn(first, "task"), false)
  assert.ok(!initial[0].text.includes(task))
  assert.deepEqual(message, userMessage("first-message", task))

  await f.seedPreferences("Read the updated preferences reference.", Date.now())
  const continuation = await f.modelRequest([message, { role: "tool", content: [{ type: "tool-result" }] }])
  assert.deepEqual(continuation, initial)
  const renewed = await f.modelRequest([message, userMessage("next-message", task)])
  const next = routeData(renewed[0].text)
  assert.notEqual(next.adaptive_kits.arkdata.skill_path, first.adaptive_kits.arkdata.skill_path)
  assert.match(await preferencesText(next), /Read the updated preferences reference\./)
})

test("OpenCode routes with a configured Node executable when the server PATH lacks Node", async t => {
  const f = await fixture(t, { nodePath: process.execPath })
  const originalPath = process.env.PATH
  process.env.PATH = f.temp
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
  })

  const [context] = await f.modelRequest([userMessage("desktop-message", task)])
  assert.deepEqual(routeData(context.text).bundle, ["arkdata"])

  const tool = f.tools.get("verikit_route")
  const result = await tool.execute({ task, kits: ["arkdata"] }, { sessionID: "newer-session" })
  const route = routeData(result.content)
  assert.deepEqual(route.selected_kits, ["arkdata"])
  assert.equal(route.workspace_sdk.api_version, "22")
})

test("OpenCode abstains for unrelated turns and other slash commands", async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.modelRequest([userMessage("unrelated", "Write a birthday card for my aunt.")]), [])
  assert.deepEqual(await f.modelRequest([userMessage("other-command", `/review ${task}`)]), [])
  assert.deepEqual(await f.modelRequest([{ role: "assistant", content: [{ type: "text", text: task }] }]), [])
})

test("OpenCode slash command and explicit tool use the session workspace and preserve scoped Kit access", async t => {
  const f = await fixture(t)
  const sessionID = "newer-session"
  const command = f.commands.get("verikit-route")
  assert.ok(command)
  const attachment = "@user-supplied-notes.md"
  const text = `${task} ${attachment}`
  const mention = { start: text.indexOf(attachment), end: text.length, text: attachment }
  const prompt = { text, files: [{ uri: "file:///user-supplied-notes.md", mention }] }
  await command.execute({ sessionID, prompt, delivery: "queue" })
  const admitted = { ...prompt, sessionID, delivery: "queue", metadata: { "verikit.manualRoute": true } }
  assert.deepEqual(f.admissions, [admitted])
  assert.equal(admitted.text.slice(mention.start, mention.end), attachment)
  const commandMessage = { ...userMessage("command-message", admitted.text), metadata: admitted.metadata }
  const commandRoute = await f.modelRequest([commandMessage], sessionID)
  const commandData = routeData(commandRoute[0].text)
  assert.equal(commandData.workspace_sdk.api_version, "22")
  assert.deepEqual(commandData.documentation.bundled_fallback_kits, ["arkdata"])
  assert.match(commandRoute[0].text, /manual VeriKit route/)
  checkFileAccess(commandRoute[0].text)
  const literalCommand = await f.modelRequest([userMessage("literal-command", `/verikit-route ${text}`)], sessionID)
  assert.deepEqual(literalCommand, commandRoute)

  const tool = f.tools.get("verikit_route")
  assert.ok(tool)
  assert.deepEqual(tool.input.required, ["task"])
  const toolContext = { sessionID, signal: new AbortController().signal }
  const automatic = routeData((await tool.execute({ task }, toolContext)).content)
  assert.deepEqual(automatic.bundle, ["arkdata"])

  await f.seedPreferences("Use the supported references from the exact SDK.", Date.now())
  const result = await tool.execute({ task, kits: ["arkdata"] }, toolContext)
  checkFileAccess(result.content)
  const exact = routeData(result.content)
  assert.deepEqual(exact.selected_kits, ["arkdata"])
  assert.equal(exact.workspace_sdk.api_version, "22")
  assert.equal(exact.adaptive_kits.arkdata.api_version, "22")
  assert.match(await preferencesText(exact), /StorageType\^18\+\^/)
})

test("OpenCode presents three complete options and keeps contradictory requirements separate from choices", async t => {
  const f = await fixture(t)
  const task = "新增一个导入按钮。先让我决定是读取文本文件、扫描二维码还是读取系统剪贴板，三选一。"
  const [menu] = await f.modelRequest([userMessage("choose", task)])
  const { routing } = routeData(menu.text)
  assert.equal(routing.status, "conflict")
  assert.deepEqual(routing.choices.map(option => option.toSorted()),
    [["arkui", "core-file-kit"], ["arkui", "scan-kit"], ["arkui", "basic-services-kit"]])
  assert.match(menu.text, /Keep every numbered Kit list intact/)
  const choice = await f.tools.get("verikit_route").execute({ task, kits: routing.choices[2] }, { sessionID: "default-session" })
  assert.deepEqual(routeData(choice.content).selected_kits, routing.choices[2])
  const [question] = await f.modelRequest([userMessage("clarify",
    "Add a button to open the system share sheet after implementing fingerprint authentication. Do not use User Authentication Kit.")])
  const clarification = routeData(question.text)
  assert.equal(clarification.routing.status, "clarify")
  assert.deepEqual(clarification.coverage.blocked, ["user-authentication-kit"])
  assert.match(question.text, /Wait for clarification/)
  assert.doesNotMatch(question.text, /verikit remember|Then call verikit_route|`read` tool/)
})

test("OpenCode remembers an explicit user choice and keeps model tool picks temporary", async t => {
  const f = await fixture(t)
  const task = "Make an HTTP GET request and render a JSON list."
  const kits = ["network-kit", "arkui"]
  const command = `verikit remember ${kits.join(",")} | ${task}`
  const [first] = await f.modelRequest([userMessage("first-route", task)])
  assert.equal(routeData(first.text).routing.status, "conflict")
  assert.doesNotMatch(first.text, /`read` tool/)
  const modelPick = await f.tools.get("verikit_route").execute({ task: command, kits }, { sessionID: "default-session" })
  assert.deepEqual(routeData(modelPick.content).selected_kits, kits)
  assert.deepEqual(await f.modelRequest([{ role: "assistant", content: command }]), [])
  const [stillPending] = await f.modelRequest([userMessage("after-model-pick", task)])
  assert.equal(routeData(stillPending.text).routing.status, "conflict")
  assert.deepEqual(await f.modelRequest([userMessage("synthetic-choice", command)]), [])

  const [malformed] = await f.modelRequest([userMessage("malformed-choice", "verikit remember network-kit")])
  assert.match(malformed.text, /verikit remember <kit-slug/)
  const unknownChoice = await f.admit(userMessage("unknown-choice", `verikit remember unknown-kit | ${task}`))
  const [unknown] = await f.modelRequest([unknownChoice])
  assert.match(unknown.text, /could not save/)

  const userChoice = await f.admit(userMessage("explicit-user-choice", command))
  const saved = await f.modelRequest([userChoice])
  assert.deepEqual(routeData(saved[0].text).selected_kits, kits)
  assert.equal(routeData(saved[0].text).feedback.status, "recorded")
  assert.doesNotMatch(saved[0].text, /`read` tool/)
  assert.deepEqual(await f.modelRequest([userChoice, { role: "tool", content: [{ type: "tool-result" }] }]), saved)

  const [later] = await f.modelRequest([userMessage("another-session", task)], "same-workspace")
  const reused = routeData(later.text)
  checkFileAccess(later.text)
  assert.deepEqual(reused.bundle, kits)
  assert.equal(reused.routing.status, "remembered")
  assert.deepEqual(reused.feedback, { status: "reused", match: "exact" })
  const [elsewhere] = await f.modelRequest([userMessage("different-workspace", task)], "newer-session")
  assert.notDeepEqual(routeData(elsewhere.text).bundle, kits)

  const replacement = ["network-kit", "arkts"]
  const commandTail = `${replacement.join(",")} | ${task}`
  await f.commands.get("verikit-remember").execute({ sessionID: "default-session", prompt: { text: commandTail }, delivery: "queue" })
  const admission = f.admissions.at(-1)
  assert.equal(admission.text, commandTail)
  const commandMessage = await f.admit({ ...userMessage("replacement-choice", admission.text), metadata: admission.metadata })
  const [updated] = await f.modelRequest([commandMessage])
  assert.equal(routeData(updated.text).feedback.status, "recorded")
  await f.modelRequest([userChoice])
  const [afterReplay] = await f.modelRequest([userMessage("after-replay", task)], "same-workspace")
  assert.deepEqual(routeData(afterReplay.text).bundle, replacement)
})

// Observed on the host: positional arguments escape quotes only. In
// particular a real line break and the two characters \n remain distinct.
function positional(text) {
  return '"' + text.replaceAll('"', '\\"') + '"'
}

test("OpenCode 2.2.5 records a positional remember command once and preserves the task spelling", async t => {
  const f = await fixture(t, undefined, "2.2.5")
  const task = 'Make an HTTP GET request and render a JSON list of TodoList tasks.\nUse the label "待办".'
  const kits = ["network-kit", "arkui"]
  const encoded = positional(`verikit remember ${kits.join(",")} | ${task}`)
  const choice = await f.admit(userMessage("positional", encoded))
  const [saved] = await f.modelRequest([choice])
  assert.equal(routeData(saved.text).feedback?.status, "recorded")
  assert.deepEqual(routeData(saved.text).selected_kits, kits)
  assert.equal(choice.content[0].text, encoded)
  for (const text of [task, positional(task)]) {
    const [later] = await f.modelRequest([userMessage("repeat", text)], "same-workspace")
    assert.deepEqual(routeData(later.text).feedback, { status: "reused", match: "exact" })
    assert.deepEqual(routeData(later.text).bundle, kits)
  }

  const replacement = ["network-kit", "arkts"]
  await f.admit(userMessage("updated", `verikit remember ${replacement.join(",")} | ${task}`))
  await f.modelRequest([choice])
  const [afterReplay] = await f.modelRequest([userMessage("after-replay", task)])
  assert.deepEqual(routeData(afterReplay.text).bundle, replacement)
})

test("OpenCode 2.2.5 reuses the same choice across positional and stdin spellings", async t => {
  const f = await fixture(t, undefined, "2.2.5")
  const kits = ["arkui", "arkts"]
  const cases = [
    'Show a search box above the list.\r\nUse the label "任务".',
    'Show a search box above the list. Keep this label "待办": '.padEnd(4_000, "a"),
    "Show a search box above the task list.\tFilter instantly.",
    "Show a search box above the list in entry\\src\\main\\ets\\pages\\ToDoListPage.ets.",
    'Show a search box above the list in C:\\todo\\new for "A\\"B".',
    "Show a search box above the list.\\nKeep the backslash.",
  ]
  for (const [i, text] of cases.entries()) {
    const save = "verikit remember arkui,arkts | " + text
    const choice = await f.admit(userMessage("save-" + i, positional(save)))
    const [saved] = await f.modelRequest([choice])
    assert.equal(saved && routeData(saved.text).feedback?.status, "recorded", text)
    for (const [mode, spelling] of [text, positional(text)].entries()) {
      const message = userMessage("recall-" + i + "-" + mode, spelling)
      const [result] = await f.modelRequest([message], "same-workspace")
      assert.deepEqual(routeData(result.text).feedback, { status: "reused", match: "exact" }, text)
      assert.deepEqual(routeData(result.text).bundle, kits)
      assert.equal(message.content[0].text, spelling)
    }
  }
  const actualLF = cases.at(-1).replace("\\n", "\n")
  const [separate] = await f.modelRequest([userMessage("different", positional(actualLF))])
  assert.equal(routeData(separate.text).feedback, undefined)
})

test("OpenCode 2.2.5 keeps nested wrappers and raw inner quotes read-only", async t => {
  const f = await fixture(t, undefined, "2.2.5")
  const command = "verikit remember arkui | Show a search box above the task list."
  for (const input of [positional(positional(command)), '"' + command + '" and "more"', positional(command).slice(0, -1)]) {
    await f.admit(userMessage("example", input))
  }
  await assert.rejects(access(join(f.temp, "feedback")), { code: "ENOENT" })
})

test("OpenCode leaves quoted examples, noncanonical wrappers and synthetic commands read-only", async t => {
  const f = await fixture(t, undefined, "2.2.5")
  const command = `verikit remember arkdata | ${task}`
  const encoded = JSON.stringify(command)
  await f.modelRequest([userMessage("synthetic", encoded)])
  for (const text of [JSON.stringify(`Explain "${command}"`), JSON.stringify(encoded), `"${command}" and explain`,
    encoded.replace("remember", "remem\\u0062er"), encoded.slice(0, -1)]) {
    await f.admit(userMessage("example", text))
  }
  await f.admit({ ...userMessage("attachment", encoded), files: [{ name: "example.txt" }] })
  const [ordinary] = await f.modelRequest([userMessage("ordinary", task)])
  assert.equal(routeData(ordinary.text).feedback, undefined)
  await assert.rejects(access(join(f.temp, "feedback")), { code: "ENOENT" })
})

test("OpenCode hosts that pass literal prompts do not save a quoted command", async t => {
  const f = await fixture(t, undefined, "2.6.7")
  await f.admit(userMessage("quoted", JSON.stringify(`verikit remember arkdata | ${task}`)))
  const [ordinary] = await f.modelRequest([userMessage("ordinary", task)])
  assert.equal(routeData(ordinary.text).feedback, undefined)
  await assert.rejects(access(join(f.temp, "feedback")), { code: "ENOENT" })
})

test("OpenCode reuses slash-command feedback for a JSON-encoded CLI prompt without replacing quoted choices", async t => {
  const f = await fixture(t)
  const task = 'Make an HTTP GET request and render a JSON list.\nUse the label "待办".'
  const encoded = JSON.stringify(task)
  const kits = ["network-kit", "arkui"]
  const sessionID = "default-session"
  await f.commands.get("verikit-remember").execute({
    sessionID, prompt: { text: `${kits.join(",")} | ${task}` }, delivery: "queue",
  })
  const admission = f.admissions.at(-1)
  const choice = await f.admit({ ...userMessage("choose", admission.text), metadata: admission.metadata })
  const [recorded] = await f.modelRequest([choice])
  assert.equal(routeData(recorded.text).feedback.status, "recorded")

  const message = userMessage("encoded-task", encoded)
  const [exact] = await f.modelRequest([message], "same-workspace")
  assert.deepEqual(routeData(exact.text).bundle, kits)
  assert.deepEqual(routeData(exact.text).feedback, { status: "reused", match: "exact" })
  assert.deepEqual(message, userMessage("encoded-task", encoded))
  const elsewhere = await f.modelRequest([message], "newer-session")
  assert.notEqual(elsewhere[0] && routeData(elsewhere[0].text).routing.status, "remembered")

  const quotedKits = ["network-kit", "arkts"]
  const quotedChoice = await f.admit(userMessage("choose-quoted", `verikit remember ${quotedKits.join(",")} | ${encoded}`))
  const [quotedSaved] = await f.modelRequest([quotedChoice])
  assert.equal(routeData(quotedSaved.text).feedback.status, "recorded")
  const [raw] = await f.modelRequest([userMessage("encoded-again", encoded)], "same-workspace")
  assert.deepEqual(routeData(raw.text).bundle, quotedKits)

  const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
  const forgotten = execFileSync(process.execPath, [cli, "forget-feedback", "--workspace", f.directory12, "--task", encoded],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  assert.equal(JSON.parse(forgotten).status, "forgotten")
  const afterForget = await f.modelRequest([userMessage("forgotten-quoted", encoded)], "same-workspace")
  assert.notEqual(afterForget[0] && routeData(afterForget[0].text).routing.status, "remembered")
  const [plain] = await f.modelRequest([userMessage("unchanged-plain", task)], "same-workspace")
  assert.deepEqual(routeData(plain.text).bundle, kits)
})

test("OpenCode routes a first-use multiline CLI prompt with the same intent as a plain prompt", async t => {
  const f = await fixture(t)
  const task = "HarmonyOS task. Do not edit styles\nUse network-kit to make an HTTP GET request and render a JSON list."
  const [plain] = await f.modelRequest([userMessage("plain-multiline", task)])
  const encoded = JSON.stringify(task)
  const message = userMessage("encoded-multiline", encoded)
  const [wrapped] = await f.modelRequest([message])
  const output = routeData(wrapped.text)
  const expected = routeData(plain.text)
  assert.deepEqual(message, userMessage("encoded-multiline", encoded))
  assert.ok(output.bundle.includes("network-kit"))
  assert.deepEqual(output.bundle, expected.bundle)
  assert.deepEqual(output.routing, expected.routing)
  assert.deepEqual(output.deep_references, expected.deep_references)
  assert.equal(output.feedback, undefined)
})

test("OpenCode evaluates a recalled multiline choice against the decoded task", async t => {
  const f = await fixture(t)
  const task = "HarmonyOS task. Do not edit styles\nUse network-kit to make an HTTP GET request and render a JSON list."
  const kits = ["network-kit", "arkui"]
  const sessionID = "default-session"
  await f.commands.get("verikit-remember").execute({
    sessionID, prompt: { text: `${kits.join(",")} | ${task}` }, delivery: "queue",
  })
  const admission = f.admissions.at(-1)
  const choice = await f.admit({ ...userMessage("choose-multiline", admission.text), metadata: admission.metadata })
  const [recorded] = await f.modelRequest([choice])
  assert.equal(routeData(recorded.text).feedback.status, "recorded")

  const [plain] = await f.modelRequest([userMessage("plain-multiline", task)], "same-workspace")
  const encoded = JSON.stringify(task)
  const message = userMessage("encoded-multiline", encoded)
  const [wrapped] = await f.modelRequest([message], "same-workspace")
  const route = routeData(wrapped.text)
  assert.deepEqual(message, userMessage("encoded-multiline", encoded))
  assert.deepEqual(route.bundle, kits)
  assert.deepEqual(route.feedback, { status: "reused", match: "exact" })
  assert.deepEqual(route.deep_references, routeData(plain.text).deep_references)
  assert.ok(route.deep_references["network-kit"]?.length > 0)
})
