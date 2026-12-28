import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { routeContext } from "../integrations/routing.js"
import { extractKitEvidence } from "../src/recipes/evidence.ts"
import { matchesRecipeRequirements } from "../src/recipes/review.ts"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const feature = `import { notificationManager as notifications } from '@kit.NotificationKit';
import { wantAgent } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import type { image } from '@kit.ImageKit';
import unused from '@ohos.multimedia.camera';
// import audio from '@kit.AudioKit';
const message = 'local-only test string';
export async function alert() {
  const tap = await wantAgent.getWantAgent(options);
  await notifications.publish({ wantAgent: tap, title: message });
  router.pushUrl(destination);
}
`

async function put(root, path, text) {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
  return file
}

async function project(corpus, name, api, sources) {
  const root = join(corpus, name)
  await put(root, "build-profile.json5", JSON.stringify({
    app: { products: [{ name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: api }] },
    modules: [{ name: "entry", srcPath: "./entry" }],
  }))
  for (const [name, source] of Object.entries(sources)) await put(root, name, source)
  return root
}

function run(args, env = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8", timeout: 15_000,
    env: { ...process.env, VERIKIT_COMPOSITIONS_FILE: "", VERIKIT_DOCS_MODE: "offline", ...env },
  })
  if (result.error) throw result.error
  return result
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test("recipe evidence ignores comments, unused aliases, type imports, and shadowed bindings", () => {
  const kits = new Set(["ability-kit", "notification-kit", "arkui", "image-kit", "camera-kit", "audio-kit", "network-kit"])
  const source = feature + `
import net from '@ohos.net.http';
function example(net: unknown) { net.createHttp(); }
const fake = "audio.play() and unused.createCamera()";
`
  const evidence = extractKitEvidence(source, kits)
  assert.deepEqual(evidence.map(item => item.kit), ["notification-kit", "ability-kit", "arkui"])
  assert.equal(evidence[0].line, 1)
  assert.equal(evidence[0].useLine, 10)
  assert.equal(evidence[0].symbol, "notificationManager")
  assert.equal(evidence[0].member, "publish")
  assert.equal(evidence[1].symbol, "wantAgent")
})

test("extract, review, and route corpus recipes without treating copies as independent evidence", async t => {
  const root = await mkdtemp(join(tmpdir(), "verikit-recipes-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const corpus = join(root, "codelabs")
  const main = "entry/src/main/ets/notify.ets"
  const old = await project(corpus, "old/Alerts", 9, { [main]: feature })
  await project(corpus, "new/Alerts", 10, { [main]: feature + "\nalert();\n" })
  await project(corpus, "Fork", 9, { [main]: feature })
  await project(corpus, "OtherAlerts", 12, { [main]: feature.replace("function alert()", "function sendAlert()") })
  const split = await project(corpus, "Split", 12, {
    "entry/src/main/ets/photo.ets": "import image from '@ohos.multimedia.image';\nimage.createImagePacker();",
    "entry/src/main/ets/files.ets": "import fs from '@ohos.file.fs';\nfs.openSync(path);",
    "entry/src/main/ets/unused.ets": "import camera from '@ohos.multimedia.camera';\nimport image from '@ohos.multimedia.image';\nimage.createImagePacker();",
    "entry/src/main/ets/router.ets": "import router from '@ohos.router';\nimport image from '@ohos.multimedia.image';\nrouter.pushUrl(target); image.createImagePacker();",
    "entry/src/ohosTest/ets/excluded.ets": feature,
    "entry/src/main/ets/generated/excluded.ets": feature,
  })
  const linked = join(split, "entry/src/main/ets/linked.ets")
  try { await symlink(join(old, main), linked) } catch (err) {
    if (err.code !== "EPERM") throw err
  }
  const base = await put(root, "base.json", JSON.stringify({ format: "skill-compositions/v1", compositions: [{
    id: "builtin-example", name: "Play audio", when: ["play an audio stream"], skills: ["audio-kit", "media-kit"],
  }] }))
  const env = { VERIKIT_COMPOSITIONS_FILE: base }
  const extract = ["extract-recipes", "--corpus", corpus]
  const first = run(extract, env)
  const report = ok(first)
  assert.equal(report.format, "verikit-recipe-candidates/v1")
  assert.equal(report.stats.projects, 5)
  assert.equal(report.stats.source_files, 8)
  assert.equal(report.candidates.length, 1)
  assert.ok(!Object.hasOwn(report, "compositions"))
  assert.ok(!first.stdout.includes(root))
  assert.ok(!first.stdout.includes("local-only test string"))
  assert.equal(run(extract, env).stdout, first.stdout, "same inputs should produce identical output")
  const [candidate] = report.candidates
  assert.equal(candidate.id, "ability-kit+notification-kit")
  assert.equal(candidate.independent_projects, 2)
  assert.equal(candidate.observations.length, 4)
  const observed = candidate.observations.find(item => item.project === "old/Alerts")
  assert.equal(observed.file, main)
  assert.equal(observed.sdk.api_version, "9")
  assert.deepEqual(ok(run([...extract, "--min-projects", "3"], env)).candidates, [])

  const phrase = "Publish a tappable calibration notification in HarmonyOS using Notification Kit and Ability Kit"
  const entry = { id: "calibration-notification", name: "Tappable calibration alert", when: [phrase],
    skills: ["notification-kit", "ability-kit"], notes: "Create a WantAgent and attach it to the published notification.",
    evidence_id: observed.id, reviewed_by: "Fixture reviewer", reviewed_at: "2026-12-11" }
  const reviewFile = "review.json"
  const save = recipe => put(root, reviewFile, JSON.stringify({ format: "verikit-recipe-reviews/v1", recipes: [recipe] }))
  const compile = ["compile-recipes", "--corpus", corpus, "--reviews", join(root, reviewFile)]
  await save({ ...entry, skills: [...entry.skills, "image-kit"] })
  assert.match(run(compile, env).stderr, /supported by the selected evidence/)
  await save({ ...entry, id: "builtin-example" })
  assert.match(run(compile, env).stderr, /unique kebab-case id/)
  await save(entry)
  const catalog = ok(run(compile, env))
  assert.deepEqual(catalog.compositions.map(recipe => recipe.id), ["builtin-example", entry.id])
  const recipe = catalog.compositions[1]
  assert.equal(recipe.lifecycle.status, "reviewed")
  assert.deepEqual(recipe.skills, entry.skills)
  assert.equal(recipe.source_evidence.sdk.api_version, "9")
  assert.equal(recipe.source_evidence.evidence.length, 2)
  assert.equal(recipe.lifecycle.validated, undefined)

  const compiledPath = await put(root, "compiled.json", JSON.stringify(catalog))
  const routeEnv = { VERIKIT_COMPOSITIONS_FILE: compiledPath }
  const route = ok(run(["route", "--task", phrase, "--workspace", old, "--compose"], routeEnv))
  assert.deepEqual(route.bundle, entry.skills)
  const context = JSON.parse(routeContext(route, old).split("\n")[1])
  assert.equal(context.recipe.notes, entry.notes)
  assert.equal(context.recipe.observed_sdk.api_version, "9")
  const unrelated = ok(run(["route", "--task", "Write a Python greeting", "--compose"], routeEnv))
  assert.equal(unrelated.routing.relevant, false)

  // A legacy review has no paired negative tests. Even a near-verbatim
  // trigger cannot introduce a launch handler without evidence for it.
  const narrow = "Publish a calibration notification using Notification Kit."
  const broad = { ...recipe, when: [narrow] }
  const legacy = await put(root, "legacy.json", JSON.stringify({ ...catalog, compositions: [broad] }))
  const basic = ok(run(["route", "--task", narrow, "--workspace", old, "--compose"], { VERIKIT_COMPOSITIONS_FILE: legacy }))
  assert.deepEqual(basic.bundle, ["notification-kit"])
  assert.deepEqual(basic.compositions, [])

  await put(old, main, feature + "\nalert();")
  const stale = run(compile, env)
  assert.equal(stale.status, 1)
  assert.equal(stale.stdout, "")
  assert.match(stale.stderr, /missing or changed source evidence/)
})

test("follow exact production calls and ArkUI actions without taking unrelated exports", async t => {
  const root = await mkdtemp(join(tmpdir(), "verikit-linked-recipes-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const main = "entry/src/main/ets"
  const net = `import http from '@ohos.net.http';
export function request() { return http.createHttp(); }`
  const corpus = await project(root, "Connected", 22, {
    [`${main}/Net.ets`]: net,
    [`${main}/Helper.ets`]: `import { request as send } from './Net';
import media from '@ohos.multimedia.media';
import preferences from '@ohos.data.preferences';
export function loadData() { return send(); }
export function unrelated() { return media.createAVPlayer(); }
export function saveSetting() { return preferences.getPreferences(context, settings); }`,
    [`${main}/Caller.ets`]: `import fs from '@ohos.file.fs';
import camera from '@ohos.multimedia.camera';
import { loadData as load, unrelated } from './Helper';
function saveResult() { const result = load(); fs.writeSync(fd, result); }
function unusedCamera() { camera.createCameraInput(device); }
function namedLikeImport(unrelated: () => void) { unrelated(); }`,
    [`${main}/Page.ets`]: `import camera from '@ohos.multimedia.camera';
import { saveSetting } from './Helper';
@Entry
@Component
struct SettingsPage {
  aboutToAppear() { camera.createCameraInput(device); }
  save() { saveSetting(); }
  build() {
    Column() {
      Button('Save setting').onClick(() => this.save());
      Button('Dismiss').onClick(() => {});
    }
  }
}`,
    [`${main}/WebPage.ets`]: `import webview from '@ohos.web.webview';
import { request } from './Net';
class WebPage {
  private controller: webview.WebviewController = new webview.WebviewController();
  openWithNetworkCheck() { request(); this.controller.loadUrl(url); }
}`,
    [`${main}/ListPage.ets`]: `import camera from '@ohos.multimedia.camera';
import { request } from './Net';
@Entry
@Component
struct ListPage {
  @State rows: string[] = [];
  aboutToAppear() {
    camera.createCameraInput(device);
    request().then((data: string[]) => { this.rows = data; });
  }
  build() { List() { ForEach(this.rows, row => { Text(row); }); } }
}`,
  })
  const base = await put(root, "base.json", '{"compositions":[]}')
  const env = { VERIKIT_COMPOSITIONS_FILE: base }
  const report = ok(run(["extract-recipes", "--corpus", corpus], env))
  const linked = report.candidates.find(candidate => candidate.id === "core-file-kit+network-kit")?.observations[0]
  assert.equal(linked?.kind, "linked-calls")
  assert.deepEqual(linked.links.map(link => [link.from, link.to, link.export]), [
    [`${main}/Caller.ets`, `${main}/Helper.ets`, "loadData"],
    [`${main}/Helper.ets`, `${main}/Net.ets`, "request"],
  ])
  assert.deepEqual(new Set(linked.evidence.map(item => item.kit)), new Set(["core-file-kit", "network-kit"]))
  assert.deepEqual(new Set(linked.sources.map(item => item.file)), new Set([`${main}/Caller.ets`, `${main}/Helper.ets`, `${main}/Net.ets`]))
  const ui = report.candidates.find(candidate => candidate.id === "arkdata+arkui")?.observations[0]
  assert.equal(ui?.kind, "arkui-handler")
  assert.equal(ui.evidence.find(item => item.kit === "arkui")?.member, "onClick")
  assert.equal(ui.links[0].export, "saveSetting")
  const web = report.candidates.find(candidate => candidate.id === "arkweb+network-kit")?.observations[0]
  assert.equal(web?.kind, "linked-calls")
  assert.equal(web.evidence.find(item => item.kit === "arkweb")?.member, "loadUrl")
  assert.equal(web.evidence.find(item => item.kit === "arkweb")?.declarationLine, 4)
  const rendered = report.candidates.find(candidate => candidate.id === "arkui+network-kit")?.observations[0]
  assert.equal(rendered?.kind, "arkui-handler")
  assert.deepEqual(rendered.state_binding, { property: "rows", value_line: 9, write_line: 9, render_line: 11 })
  assert.equal(rendered.links[0].export, "request")
  assert.ok(!report.candidates.some(candidate => ["core-file-kit+media-kit", "arkui+camera-kit", "camera-kit+network-kit"].includes(candidate.id)))

  const review = await put(root, "review.json", JSON.stringify({ format: "verikit-recipe-reviews/v1", recipes: [{
    id: "archive-web-response", name: "Archive a web response", when: ["Save a web response to a local file"],
    skills: ["network-kit", "core-file-kit"], notes: "Write the API response into a local file.",
    evidence_id: linked.id, reviewed_by: "Fixture reviewer", reviewed_at: "2026-12-11",
  }] }))
  const compile = ["compile-recipes", "--corpus", corpus, "--reviews", review]
  assert.equal(ok(run(compile, env)).compositions[0].source_evidence.links.length, 2)
  await put(corpus, `${main}/Net.ets`, net + "\n// Edited implementation source")
  const stale = run(compile, env)
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /missing or changed source evidence/)
})

test("reject stale linked recipe reviews when another module changes semantic SDK versions", async t => {
  const root = await mkdtemp(join(tmpdir(), "verikit-recipes-semantic-sdk-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configure = (calleeCompile, calleeTarget = "26.0.0") => put(root, "build-profile.json5", JSON.stringify({
    app: { products: [
      { name: "caller", runtimeOS: "HarmonyOS", compileSdkVersion: "26.0.0", targetSdkVersion: "26.0.0" },
      { name: "callee", runtimeOS: "HarmonyOS", compileSdkVersion: calleeCompile, targetSdkVersion: calleeTarget },
    ] },
    modules: ["caller", "callee"].map(name => ({ name, srcPath: `./${name}`,
      targets: [{ name: "default", applyToProducts: [name] }],
    })),
  }))
  await configure("26.0.0")
  await put(root, "caller/src/main/ets/Caller.ets", `import fs from '@ohos.file.fs';
import { request } from '../../../../callee/src/main/ets/Network';
function save() { const result = request(); fs.writeSync(fd, result); }`)
  await put(root, "callee/src/main/ets/Network.ets", `import http from '@ohos.net.http';
export function request() { return http.createHttp(); }`)
  const base = await put(root, "base.json", '{"compositions":[]}')
  const env = { VERIKIT_COMPOSITIONS_FILE: base }
  const extract = ["extract-recipes", "--corpus", root]
  const report = ok(run(extract, env))
  const observed = report.candidates.find(item => item.id === "core-file-kit+network-kit")?.observations[0]
  assert.equal(observed?.kind, "linked-calls")
  assert.equal(observed.sdk.api_version, "26.0.0")

  const review = await put(root, "review.json", JSON.stringify({ format: "verikit-recipe-reviews/v1", recipes: [{
    id: "archive-network-response", name: "Archive network response", when: ["Save a network response"],
    skills: ["core-file-kit", "network-kit"], notes: "Write the response to a local file.",
    evidence_id: observed.id, reviewed_by: "Fixture reviewer", reviewed_at: "2026-12-11",
  }] }))
  const compile = ["compile-recipes", "--corpus", root, "--reviews", review]
  assert.equal(ok(run(compile, env)).compositions[0].source_evidence.id, observed.id)

  for (const [compileSdk, targetSdk] of [["26.1.0", "26.0.0"], ["26.0.0", "26.1.0"]]) {
    await configure(compileSdk, targetSdk)
    assert.deepEqual(ok(run(extract, env)).candidates, [])
    const stale = run(compile, env)
    assert.equal(stale.status, 1)
    assert.match(stale.stderr, /missing or changed source evidence/)
  }
})

test("recipe requirements use literal phrases and reject incomplete or malformed groups", () => {
  const rule = { requirements: [["file", "文件"], ["fs.read", "读取"]] }
  assert.equal(matchesRecipeRequirements(rule, "Use fs.read to read the file."), true)
  assert.equal(matchesRecipeRequirements(rule, "读取配置文件。"), true)
  assert.equal(matchesRecipeRequirements(rule, "Use fs.read to read the profile."), false)
  assert.equal(matchesRecipeRequirements(rule, "Use fsXread to read the file."), false)
  assert.equal(matchesRecipeRequirements({ requirements: [[]] }, "Read a file."), false)
  assert.equal(matchesRecipeRequirements({ routing_tests: {} }, "Read a file."), false)
})

test("reviewed recipes require held-out adoption and reject neighboring actions before publication", async t => {
  const root = await mkdtemp(join(tmpdir(), "verikit-review-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const corpus = await project(root, "TaskReminders", 12, {
    "entry/src/main/ets/Reminder.ets": `import notifications from '@ohos.notificationManager';
@Entry
@Component
struct Reminder {
  dismiss() { notifications.cancel(101); }
  build() {
    Column() {
      Button('Dismiss').onClick(() => this.dismiss());
    }
  }
}`,
  })
  const env = { VERIKIT_FEEDBACK: "workspace", VERIKIT_FEEDBACK_MAX_AGE_DAYS: "", VERIKIT_FEEDBACK_DIR: join(root, "choices"),
    VERIKIT_COMPOSITIONS_FILE: join(dirname(cli), "compositions", "recipes.json") }
  const report = ok(run(["extract-recipes", "--corpus", corpus], env))
  const source = report.candidates.find(item => item.id === "arkui+notification-kit")
  assert.equal(source.observations.length, 1)
  const skills = ["notification-kit", "arkui"]
  const when = ["Cancel a reminder notification when the user taps an ArkUI button.", "点击 ArkUI 按钮取消提醒通知。"]
  const tests = {
    positive: ["Dismiss a reminder notification by tapping an ArkUI button.", "在 ArkUI 中点按按钮撤销提醒通知。"],
    negative: ["Cancel a reminder edit when the user taps an ArkUI button.", "点击 ArkUI 按钮取消编辑提醒。"],
  }
  const entry = { id: "dismiss-on-tap", name: "Cancel a reminder notification from a button", skills, when,
    evidence_id: source.observations[0].id, notes: "Cancel the published notification from the button handler.",
    reviewed_at: "2026-12-14", reviewed_by: "Fixture reviewer" }
  const reviewFile = join(root, "review.json")
  const compile = (version, recipe) => put(root, "review.json", JSON.stringify({
    format: "verikit-recipe-reviews/" + version, recipes: [recipe],
  })).then(() => run(["compile-recipes", "--corpus", corpus, "--reviews", reviewFile], env))
  const flags = ["--workspace", corpus, "--task", when[0]]
  const route = (text, options = env) => ok(run(["route", "--workspace", corpus, "--task", text, "--compose", "--deep"], options))
  assert.equal(ok(run(["route", ...flags, "--deep", "--kit", skills.join(","), "--remember"], env)).feedback.status, "recorded")
  const { feedback_choice } = ok(run(["review-feedback", ...flags], env))
  assert.deepEqual(feedback_choice, { kits: skills })
  assert.equal(route(when[0]).bundle_source, "feedback")
  assert.ok(!route(tests.positive[0]).compositions.some(recipe => recipe.id === entry.id))
  const reviewed = { ...entry, feedback_choice,
    roles: { "notification-kit": "Cancel a notification by ID", arkui: "Bind the button click" },
    requirements: [["notification", "通知"], ["button", "按钮"]], tests }
  for (const [override, error] of [
    [{ roles: { arkui: "Button" } }, /a role/],
    [{ feedback_choice: { kits: ["arkui"] } }, /feedback choice/],
    [{ requirements: [["button", "按钮"]] }, /failed negative routing test/],
    [{ requirements: [["button"], ["unmatched"]] }, /failed trigger routing test/],
    [{ tests: { ...tests, positive: ["Please " + when[0]] } }, /held out/],
    [{ tests: { ...tests, positive: ["Render a calendar page."] } }, /failed positive routing test/],
    [{ tests: { ...tests, negative: ["Bake a cake."] } }, /near-negative/],
    [{ tests: { ...tests, negative: [] } }, /near-negative/],
    [{ evidence_id: "missing" }, /missing or changed source/],
  ]) {
    const failed = await compile("v2", { ...reviewed, ...override })
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, "")
    assert.match(failed.stderr, error)
  }
  assert.match((await compile("v1", reviewed)).stderr, /requires verikit-recipe-reviews\/v2/)
  const catalog = ok(await compile("v2", reviewed))
  const approved = catalog.compositions.at(-1)
  assert.equal(approved.lifecycle.status, "reviewed")
  assert.deepEqual(approved.support, { observations: 1, independent_projects: 1, api_versions: ["12"], feedback_choice: true })
  assert.deepEqual(approved.routing_tests, { positive: 2, negative: 2 })
  assert.deepEqual(approved.roles, reviewed.roles)
  for (const prompt of [...tests.positive, ...tests.negative]) assert.ok(!JSON.stringify(catalog).includes(prompt))
  assert.equal(ok(run(["forget-feedback", ...flags], env)).status, "forgotten")
  for (const compiled of [catalog, ok(await compile("v1", entry))]) {
    const path = await put(root, "compiled.json", JSON.stringify(compiled))
    const options = { ...env, VERIKIT_COMPOSITIONS_FILE: path }
    for (const prompt of [...when, ...tests.positive]) {
      const picked = route(prompt, options)
      assert.equal(picked.bundle_source, "recipe")
      assert.deepEqual(picked.bundle, skills)
      assert.equal(picked.compositions[0].id, entry.id)
    }
    for (const prompt of tests.negative) {
      const previous = route(prompt)
      const after = route(prompt, options)
      assert.ok(!after.compositions.some(recipe => recipe.id === entry.id))
      assert.deepEqual(after.bundle, previous.bundle)
      assert.equal(after.routing.status, previous.routing.status)
    }
  }
})
