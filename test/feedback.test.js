import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const repo = fileURLToPath(new URL("../", import.meta.url))
const execute = promisify(execFile)
const task = "Make an HTTP GET request and render a JSON list."
const selection = ["network-kit", "arkui"]

async function project(root, api = 22) {
  await mkdir(join(root, "entry"), { recursive: true })
  await writeFile(join(root, "build-profile.json5"), JSON.stringify({
    app: { products: ["default", "secondary"].map(name => ({
      name, compileSdkVersion: api, compatibleSdkVersion: 12, runtimeOS: "HarmonyOS",
    })) },
    modules: [{ name: "entry", srcPath: "./entry" }],
  }))
}

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), "verikit-feedback-"))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const workspace = join(scratch, "project")
  const feedbackDir = join(scratch, "feedback")
  await project(workspace)
  const env = { ...process.env, VERIKIT_FEEDBACK: "", VERIKIT_FEEDBACK_DIR: feedbackDir,
    VERIKIT_FEEDBACK_SESSION: "", VERIKIT_FEEDBACK_MAX_AGE_DAYS: "",
    VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(scratch, "docs"),
    VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "" }
  for (const key of ["VERIKIT_SKILL_ROOT", "VERIKIT_CONTRACTS_DIR", "VERIKIT_MANIFESTS_DIR", "VERIKIT_COMPOSITIONS_FILE"]) delete env[key]
  const command = (action, text, { cwd = workspace, product = "default", flags = [], entrypoint = cli } = {}) =>
    [entrypoint, action, "--workspace", cwd, "--task", text, "--product", product, ...flags]
  const invoke = (args, override) => {
    const result = spawnSync(process.execPath, args, { env: { ...env, ...override }, encoding: "utf8", timeout: 15_000 })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const choice = (kits, remember) => ["--deep", "--kit", kits.join(","), ...(remember ? ["--remember"] : [])]
  return {
    scratch, workspace, feedbackDir,
    route(text = task, opts) {
      return invoke(command("route", text, { ...opts, flags: ["--compose", "--deep"] }), opts?.env)
    },
    pick(kits, { remember = true, text = task, flags = [], ...opts } = {}) {
      return invoke(command("route", text, { ...opts, flags: [...choice(kits, remember), ...flags] }), opts.env)
    },
    async remember(text, kits) {
      const result = await execute(process.execPath, command("route", text, { flags: choice(kits, true) }), { env, timeout: 15_000 })
      return JSON.parse(result.stdout)
    },
    forget(text = task, opts) {
      return invoke(command("forget-feedback", text, opts), opts?.env)
    },
    review(text = task, opts) {
      return invoke(command("review-feedback", text, opts), opts?.env)
    },
  }
}

function assertRemembered(route, kits, match = "exact") {
  assert.equal(route.routing.status, "remembered")
  assert.equal(route.bundle_source, "feedback")
  assert.deepEqual(route.bundle, kits)
  assert.equal(route.feedback.status, "reused")
  assert.equal(route.feedback.match, match)
  assert.deepEqual(Object.keys(route.deep_references), kits)
}

test("removing path noise from Kit ranking preserves feedback scope and reactive checks", async t => {
  const f = await fixture(t)
  const text = "Use ArkUI to add a search box to the page. Edit entry/src/main/ets/pages/Tasks.ets."
  assert.equal(f.pick(["arkui"], { text }).feedback.status, "recorded")
  const repeated = f.route("Please " + text)
  assertRemembered(repeated, ["arkui"], "similar")
  assert.ok(repeated.ui_checks.search)
  const other = f.route(text.replace("pages/", "components/"))
  assert.equal(other.routing.status, "single_kit")
  assert.deepEqual(other.bundle, ["arkui"])
  assert.equal(other.feedback, undefined)
})

test("a remembered choice changes the next route without learning from one-time picks", async t => {
  const f = await fixture(t)
  const initial = f.route()
  assert.equal(initial.routing.status, "conflict")
  assert.match(initial.feedback_scope, /^[a-f0-9]{64}$/)
  const mismatch = f.pick(selection, { flags: ["--feedback-scope", initial.feedback_scope, "--api-version", "18"] })
  assert.equal(mismatch.feedback.status, "unavailable")
  const temporary = f.pick(selection, { remember: false })
  assert.deepEqual(temporary.selected_kits, selection)
  assert.equal(f.pick(selection, { remember: false, flags: ["--remember=false"] }).feedback, undefined)
  assert.equal(f.route().routing.status, "conflict")

  const saved = f.pick(selection, { flags: ["--feedback-scope", initial.feedback_scope] })
  assert.equal(saved.feedback.status, "recorded")
  assert.deepEqual(saved.selected_kits, selection)
  assert.deepEqual(Object.keys(saved.deep_references), selection)
  assertRemembered(f.route(), selection)
  assertRemembered(f.route(task, { cwd: join(f.workspace, "entry") }), selection)

  const installed = join(f.scratch, "another installation")
  await mkdir(installed)
  await Promise.all([
    cp(join(repo, "dist"), join(installed, "dist"), { recursive: true }),
    cp(join(repo, "skills"), join(installed, "skills"), { recursive: true, filter: path => !path.endsWith("references") }),
    writeFile(join(installed, "package.json"), '{"type":"module"}'),
  ])
  assertRemembered(f.route(task, { entrypoint: join(installed, "dist", "verikit-cli.js") }), selection)

  const newChoice = ["network-kit", "arkui", "arkts"]
  assert.equal(f.pick(newChoice, { remember: false }).feedback, undefined)
  assertRemembered(f.route(), selection)
  assert.equal(f.pick(newChoice).feedback.status, "recorded")
  assertRemembered(f.route(), newChoice)

  assert.equal(f.forget().status, "forgotten")
  assert.equal(f.forget().status, "not-found")
  assert.equal(f.route().routing.status, "conflict")
})

test("feedback preserves an explicit core Kit in new and previously saved choices", async t => {
  const f = await fixture(t)
  const text = "Use ArkUI to add a search box to the ToDoList page."
  assert.equal(f.pick(["notification-kit"], { text }).feedback.status, "unavailable")
  assert.equal(f.pick(["arkui"], { text }).feedback.status, "recorded")
  assertRemembered(f.route(text), ["arkui"])

  const [record] = await filesBelow(f.feedbackDir)
  await writeFile(record, JSON.stringify({ version: 1, kits: ["notification-kit"] }))
  const routed = f.route(text)
  assert.equal(routed.feedback, undefined)
  assert.deepEqual(routed.bundle, ["arkui"])
})

test("feedback stays with the project, SDK, and product that received the choice", async t => {
  const f = await fixture(t)
  assert.equal(f.pick(selection).feedback.status, "recorded")
  assertRemembered(f.route(), selection)
  const other = join(f.workspace, "..", "other project")
  await project(other)
  assert.equal(f.route(task, { cwd: other }).routing.status, "conflict")
  assert.equal(f.route(task, { product: "secondary" }).routing.status, "conflict")
  assert.equal(f.forget(task, { product: "secondary" }).status, "not-found")
  assertRemembered(f.route(), selection)

  await project(f.workspace, 23)
  assert.equal(f.route().workspace_sdk.api_version, "23")
  assert.equal(f.route().routing.status, "conflict")
  assert.equal(f.pick(["network-kit"]).feedback.status, "recorded")
  assertRemembered(f.route(), ["network-kit"])
  await project(f.workspace)
  assertRemembered(f.route(), selection)

  await project(f.workspace, "26.1.0")
  assert.equal(f.pick(selection).feedback.status, "recorded")
  assertRemembered(f.route(), selection)
  await project(f.workspace, "26.2.0")
  const newMinor = f.route()
  assert.equal(newMinor.workspace_sdk.api_version, "26.2.0")
  assert.equal(newMinor.routing.status, "conflict")
})

test("feedback matches minor rewordings and abstains for changed requirements or disputed bundles", async t => {
  const f = await fixture(t)
  assert.equal(f.pick(selection).feedback.status, "recorded")
  const polite = "Please make an HTTP GET request and render a JSON list."
  assertRemembered(f.route(polite), selection, "similar")
  assertRemembered(f.route("PLEASE, make an HTTP GET request and render a JSON list!"), selection, "similar")
  assertRemembered(f.route(task.toUpperCase().replace(/\.$/, "!")), selection)

  for (const text of ["Make an HTTP POST request and render a JSON list.",
    "Make an HTTP GET request and render a JSON list without network-kit.",
    "Write a Python function that returns the current date."]) {
    const route = f.route(text)
    assert.notEqual(route.routing.status, "remembered", text)
    assert.notEqual(route.bundle_source, "feedback", text)
  }

  const alternate = ["network-kit", "arkui", "arkts"]
  assert.equal(f.pick(alternate, { text: polite }).feedback.status, "recorded")
  assertRemembered(f.route(task), selection)
  assertRemembered(f.route(polite), alternate)
  assert.notEqual(f.route("Make an HTTP GET request and please render a JSON list.").routing.status, "remembered")

  assert.equal(f.forget(polite).status, "forgotten")
  assert.notEqual(f.route(polite).routing.status, "remembered")
  assertRemembered(f.route(), selection)

  const count = "Make an HTTP GET request and render a JSON list with 5 entries."
  assert.equal(f.pick(selection, { text: count }).feedback.status, "recorded")
  assertRemembered(f.route("Please " + count), selection, "similar")
  assert.notEqual(f.route(count.replace("5", "50")).routing.status, "remembered")

  const excluded = "Make an HTTP GET request and render a JSON list without network-kit."
  assert.equal(f.pick(selection, { text: excluded }).feedback.status, "unavailable")
  assert.equal(f.pick(selection, { text: "Write a Python function that returns the current date." }).feedback.status, "unavailable")
})

test("similar feedback preserves entities, units, timing, and direction", async t => {
  const f = await fixture(t)
  const cases = [
    ["Synchronize selected contacts using local storage.",
      "Synchronize selected contact files using local storage.", ["contacts-kit", "distributed-service-kit"]],
    ["Keep 10 MB of downloaded HTTP responses in local storage.",
      "Keep 10 GB of downloaded HTTP responses in local storage.", ["network-kit", "arkdata"]],
    ["Render an HTTP response as a JSON list before saving it locally.",
      "Render an HTTP response as a JSON list after saving it locally.", selection],
    ["Copy selected contacts from the phone to a local database.",
      "Copy selected contacts from a local database to the phone.", ["contacts-kit", "arkdata"]],
  ]
  for (const [original, changed, kits] of cases) {
    const baseline = f.route(changed)
    assert.equal(f.pick(kits, { text: original }).feedback.status, "recorded")
    assertRemembered(f.route(`Please ${original}`), kits, "similar")
    assert.deepEqual(f.route(changed), baseline, changed)
  }
})

test("feedback recognizes bounded request wrappers in English and Chinese without widening intent", async t => {
  const f = await fixture(t)
  const chinese = "保存待办页面上显示已完成任务的开关状态。"
  const english = "Persist the Show Completed toggle on my TodoList page."
  const kits = ["arkui", "arkdata"]
  for (const [request, variants] of [
    [english, ["Please ", "Could you please ", "Can you help me "].map(prefix => prefix + english)],
    [chinese, ["请", "请帮我", "麻烦你", "能否帮忙"].map(prefix => prefix + chinese)],
  ]) {
    assert.equal(f.pick(kits, { text: request }).feedback.status, "recorded")
    assertRemembered(f.route(request), kits)
    for (const variant of variants) assertRemembered(f.route(variant), kits, "similar")
  }
  for (const changed of ["请不要" + chinese, "请" + chinese.replace("保存", "删除"), chinese.replace("已完成", "未完成"),
    "Please do not " + english, english + " Without ArkData.", english.replace("Completed", "Deleted")]) {
    assert.equal(f.route(changed).feedback, undefined, changed)
  }
  // 请求 denotes an API request. Its initial 请 is part of the verb.
  const request = "请求远程接口并显示任务列表。"
  assert.equal(f.pick(selection, { text: request }).feedback.status, "recorded")
  assertRemembered(f.route("请" + request), selection, "similar")
  assert.equal(f.route(request.slice(1)).feedback, undefined)
})

test("old single-token Chinese feedback is read exactly and migrates on the next explicit choice", async t => {
  const f = await fixture(t)
  const text = "从首选项读取已保存的任务排序方式并更新列表。"
  const kits = ["arkdata", "arkui"]
  assert.equal(f.pick(kits, { text }).feedback.status, "recorded")
  const [file] = await filesBelow(f.feedbackDir)
  // Older releases used the exact task key as the bucket for unspaced text.
  const legacyGroup = join(dirname(dirname(file)), basename(file, ".json"))
  await mkdir(legacyGroup)
  const old = join(legacyGroup, basename(file))
  await rename(file, old)
  await writeFile(old, JSON.stringify({ version: 1, kits }))
  assertRemembered(f.route(text), kits)
  assert.equal(f.route("请" + text).feedback, undefined)
  assert.equal(f.pick(kits, { text }).feedback.status, "recorded")
  assertRemembered(f.route("请" + text), kits, "similar")
  assert.deepEqual(await filesBelow(f.feedbackDir), [file])
  assert.equal(f.forget(text).status, "forgotten")
  assert.equal(f.route(text).feedback, undefined)
})

test("session choices are isolated, expire in a day and never fall back to workspace scope", async t => {
  const f = await fixture(t)
  const noId = { VERIKIT_FEEDBACK: "session" }
  const session = { ...noId, VERIKIT_FEEDBACK_SESSION: "private-session-A" }
  const other = { ...noId, VERIKIT_FEEDBACK_SESSION: "private-session-B" }
  assert.equal(f.pick(selection).feedback.status, "recorded")
  assert.equal(f.pick(selection, { env: noId }).feedback.status, "unavailable")
  assert.equal(f.review(task, { env: noId }).status, "unavailable")
  const alternate = ["network-kit", "arkui", "arkts"]
  assert.equal(f.pick(alternate, { env: session }).feedback.status, "recorded")
  assertRemembered(f.route(task, { env: session }), alternate)
  assert.equal(f.route(task, { env: other }).feedback, undefined)
  assertRemembered(f.route(), selection)
  const choice = f.review(task, { env: session })
  assert.equal(choice.scope, "session")
  assert.equal(Date.parse(choice.expires_at) - Date.parse(choice.saved_at), 86_400_000)
  for (const path of await filesBelow(f.feedbackDir)) {
    assert.ok(!(path + await readFile(path, "utf8")).includes(session.VERIKIT_FEEDBACK_SESSION))
  }
  assert.equal(f.forget(task, { env: session }).status, "forgotten")
  assert.equal(f.route(task, { env: session }).feedback, undefined)
  assertRemembered(f.route(), selection)
})

for (const [scope, lagMs, reductionMs] of [
  ["workspace", 1, 0],
  ["session", 1, 0],
  ["workspace", 2_000, 0],
  ["workspace", 2_001, 2_001],
]) {
  test(`${scope} feedback with a ${lagMs} ms file timestamp lag loses ${reductionMs} ms of lifetime`, async t => {
    const f = await fixture(t)
    const env = { VERIKIT_FEEDBACK: scope, VERIKIT_FEEDBACK_SESSION: "expiry-test" }
    assert.equal(f.pick(selection, { env }).feedback.status, "recorded")
    const [file] = await filesBelow(f.feedbackDir)
    const record = JSON.parse(await readFile(file, "utf8"))
    const lifetime = (scope === "session" ? 1 : 90) * 86_400_000
    // Keep mtime on an even second so the requested lag survives filesystem rounding.
    const modified = Math.floor(Date.now() / 2_000) * 2 - 60
    record.savedAt = modified * 1_000 + lagMs
    record.expiresAt = record.savedAt + lifetime
    await writeFile(file, JSON.stringify(record))
    await utimes(file, modified, modified)

    const choice = f.review(task, { env })
    assert.equal(choice.status, "active")
    assert.equal(Date.parse(choice.saved_at), record.savedAt)
    assert.equal(Date.parse(choice.expires_at), record.expiresAt - reductionMs)
  })
}

test("touching a feedback file or raising the age limit cannot extend its deadline", async t => {
  const f = await fixture(t)
  const options = days => ({ env: { VERIKIT_FEEDBACK_MAX_AGE_DAYS: String(days) } })
  assert.equal(f.pick(selection, options(3)).feedback.status, "recorded")
  const [file] = await filesBelow(f.feedbackDir)
  const record = JSON.parse(await readFile(file, "utf8"))
  const later = new Date(record.savedAt + 10_000)
  await utimes(file, later, later)
  assert.equal(Date.parse(f.review(task, options(90)).expires_at), record.expiresAt)
  assert.equal(Date.parse(f.review(task, options(2)).expires_at), record.savedAt + 2 * 86_400_000)
})

test("review and forget keep bounded local history, refuse expired or invalid preferences", async t => {
  const f = await fixture(t)
  assert.equal(f.review().status, "not-found")
  assert.equal(f.pick(selection).feedback.status, "recorded")
  const alternate = ["network-kit", "arkui", "arkts"]
  assert.equal(f.pick(alternate).feedback.status, "recorded")
  const current = f.review()
  assert.equal(current.status, "active")
  assert.equal(current.scope, "workspace")
  assert.deepEqual(current.feedback_choice, { kits: alternate })
  assert.deepEqual(current.history.map(item => item.kits), [selection])
  assert.equal(JSON.stringify(current).includes(f.workspace), false)
  assert.equal(JSON.stringify(current).includes(task), false)
  assert.equal(Date.parse(current.expires_at) - Date.parse(current.saved_at), 90 * 86_400_000)
  const [file] = await filesBelow(f.feedbackDir)
  const old = new Date(Date.now() - 3 * 86_400_000)
  await utimes(file, old, old)
  assertRemembered(f.route(), alternate)
  const env = { VERIKIT_FEEDBACK_MAX_AGE_DAYS: "2" }
  assert.equal(f.route(task, { env }).feedback, undefined)
  assert.equal(f.route("Please " + task, { env }).feedback, undefined)
  assert.equal(f.review(task, { env }).status, "expired")
  assert.equal(f.review(task, { env }).kits, undefined)
  assert.equal(f.review(task, { env: { VERIKIT_FEEDBACK_MAX_AGE_DAYS: "NaN" } }).status, "unavailable")
  assert.equal(f.forget(task, { env }).status, "forgotten")
  assert.equal(f.review().status, "forgotten")
  const forgotten = JSON.parse(await readFile(file, "utf8"))
  assert.deepEqual(forgotten.kits, [])
  assert.deepEqual(forgotten.history, [])
})

async function filesBelow(path) {
  const parts = await readdir(path, { withFileTypes: true })
  return (await Promise.all(parts.map(item => {
    const child = join(path, item.name)
    return item.isDirectory() ? filesBelow(child) : item.isFile() ? [child] : []
  }))).flat()
}

test("concurrent choices persist without raw prompts and invalid data falls back safely", async t => {
  const f = await fixture(t)
  const secondTask = "Make an HTTP GET request and render a JSON list of MarkerQZ720 items."
  const secondChoice = ["network-kit", "arkts"]
  const records = await Promise.all([f.remember(task, selection), f.remember(secondTask, secondChoice)])
  assert.deepEqual(records.map(item => item.feedback.status), ["recorded", "recorded"])
  assertRemembered(f.route(), selection)
  assertRemembered(f.route(secondTask), secondChoice)
  const stored = await filesBelow(f.feedbackDir)
  assert.ok(stored.length > 0)
  for (const file of stored) {
    const body = await readFile(file, "utf8")
    assert.ok(!body.includes(task))
    assert.ok(!body.toLowerCase().includes("markerqz720"))
    assert.ok(!body.includes(f.workspace))
  }

  const off = { VERIKIT_FEEDBACK: "off" }
  assert.equal(f.route(task, { env: off }).routing.status, "conflict")
  assert.equal(f.pick(["network-kit"], { env: off }).feedback.status, "unavailable")
  assertRemembered(f.route(), selection)

  await Promise.all(stored.map(file => writeFile(file, "{corrupt")))
  assert.equal(f.route().routing.status, "conflict")
  assert.equal(f.pick(selection).feedback.status, "recorded")
  assertRemembered(f.route(), selection)
})

test("ordered bilingual synonyms reuse decisions while preserving domain, direction and literals", async t => {
  const f = await fixture(t)
  for (const [original, paraphrase, adjacent, kits] of [
    ["Store the local sort setting in Preferences.", "Save the local sort setting in Preferences.",
      "Save the local filter setting in Preferences.", ["arkdata"]],
    ["Show a new search box above the list.", "Render a new search field above the list.",
      "Render a new search field below the list.", ["arkui"]],
    ["保存待办应用的首选项设置。", "记住待办应用的首选项设置。",
      "删除待办应用的首选项设置。", ["arkdata"]],
    ["在首页添加搜索框并显示列表。", "在首页新增搜索栏并展示列表。",
      "在首页新增搜索栏并展示图片。", ["arkui"]],
    ["Display the task list.", "Show the task list.", "Show the shopping list.", ["arkui"]],
    ["保存任务列表到首选项。", "存储任务列表到首选项。", "从首选项读取任务列表。", ["arkdata"]],
  ]) {
    assert.equal(f.pick(kits, {text: original}).feedback.status, "recorded", original)
    assertRemembered(f.route(paraphrase), kits, "similar")
    assert.equal(f.route(adjacent).feedback, undefined, adjacent)
  }
  const label = 'Set a label to "Save the task list".'
  f.pick(["arkui"], {text: label})
  assert.equal(f.route(label.replace("Save", "Store")).feedback, undefined)
})

test("label words, units, literal case and path case cannot silently change a correction", async t => {
  const f = await fixture(t)
  for (const [text, changed, kit] of [
    ["Export 10 MB of data to a text file.", "Export 10 Mb of data to a text file.", "core-file-kit"],
    ["Show the Save button.", "Show the Store button.", "arkui"],
    ["Set the button label to 'exact'.", "Set the button label to 'EXACT'.", "arkui"],
    ["Add a search field in pages/Task.ets.", "Add a search field in pages/task.ets.", "arkui"],
  ]) {
    assert.equal(f.pick([kit], { text }).feedback.status, "recorded")
    assertRemembered(f.route("Please " + text), [kit], "similar")
    assert.equal(f.route(changed).feedback, undefined, changed)
  }
})

test("feedback preserves scope when moving event clauses or changing a verb's grammatical form", async t => {
  const f = await fixture(t)
  const cases = [
    ["Refresh the task list when the app resumes.", "When the app resumes, update the task list.",
      ["When the app pauses, update the task list.", "Update the task list when the app resumes and reset all tasks."], ["arkui"]],
    ["Add a button to copy the selected text to the clipboard.", "Insert a button that copies the selected text to the clipboard.",
      ["Insert a button that copies all text to the clipboard.", "Insert a button that copies the selected text to a file."],
      ["basic-services-kit", "arkui"]],
    ["Issue an HTTP GET request and display a list.", "Make an HTTP GET request and show a list.",
      ["Make an HTTP POST request and show a list.", "Make an HTTP GET request and show a list without network-kit."], selection],
    ["新增一个用于取消订单通知的按钮。", "添加一个取消订单通知的按钮。",
      ["添加一个发布订单通知的按钮。", "添加两个取消订单通知的按钮。"], ["notification-kit", "arkui"]],
    ["从首选项读取排序条件并更新列表。", "从首选项中加载排序条件，然后刷新列表。",
      ["从数据库中加载排序条件，然后刷新列表。", "先刷新列表，然后从首选项读取排序条件。"], ["arkdata", "arkui"]],
    ["把订单导出为本地文本文件。", "将订单导出到本地纯文本文件。",
      ["将订单导出到共享纯文本文件。", "将订单导入到本地纯文本文件。"], ["core-file-kit"]],
  ]
  for (const [original, variant, controls, kits] of cases) {
    assert.equal(f.pick(kits, { text: original }).feedback.status, "recorded", original)
    assertRemembered(f.route(variant), kits, "similar")
    for (const other of controls) assert.equal(f.route(other).feedback, undefined, other)
    assert.equal(f.forget(original).status, "forgotten")
    assert.equal(f.route(variant).feedback, undefined, variant)
  }
})

test("similar choices never hide disagreement on Kit order or manual opt-out", async t => {
  const f = await fixture(t)
  const text = "Send an HTTP GET request and render a JSON list."
  const alternate = ["arkui", "network-kit"]
  assert.equal(f.pick(selection).feedback.status, "recorded")
  assertRemembered(f.route(text), selection, "similar")
  assert.equal(f.pick(alternate, { text }).feedback.status, "recorded")
  assert.equal(f.route("Please " + text).feedback, undefined)
  assertRemembered(f.route(text), alternate)
  assertRemembered(f.route(task), selection)
  assert.equal(f.forget(text).status, "forgotten")
  assert.equal(f.route(text).feedback, undefined)
  assertRemembered(f.route(task), selection)
})

test("previous ordered-synonym records migrate on an explicit save and never become guessed neighbors", async t => {
  const f = await fixture(t)
  const text = "Send an HTTP GET request and render a JSON list."
  assert.equal(f.pick(selection, { text }).feedback.status, "recorded")
  const [current] = await filesBelow(f.feedbackDir)
  const hash = value => createHash("sha256").update(value).digest("hex")
  const previousRequest = "send an http get request and {display} a json {list}"
  const previousGroup = join(dirname(dirname(current)), hash("intent-v1 " + previousRequest))
  const oldPath = join(previousGroup, basename(current))
  const choice = JSON.parse(await readFile(current, "utf8"))
  await mkdir(previousGroup)
  await rename(current, oldPath)
  await writeFile(oldPath, JSON.stringify({ ...choice, request: hash(previousRequest) }))
  assertRemembered(f.route(text), selection)
  assert.equal(f.route(task).feedback, undefined)
  assert.equal(f.pick(selection, { text }).feedback.status, "recorded")
  assert.deepEqual(await filesBelow(f.feedbackDir), [current])
  assertRemembered(f.route(task), selection, "similar")
})
