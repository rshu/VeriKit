import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
