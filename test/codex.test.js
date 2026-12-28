import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { DocumentationCache } from "../src/documentation/cache.ts"

const hook = fileURLToPath(new URL("../integrations/codex/run-hook.js", import.meta.url))
const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const preferencesUrl = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"
const task = "Use HarmonyOS ArkData Preferences to persist a dark mode setting."

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "verikit codex "))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(temp, "Todo app")
  const workspace = join(root, "entry", "src", "main", "ets")
  const xdg = join(temp, "shared cache")
  const cacheRoot = join(xdg, "verikit", "docs")
  const pluginData = join(temp, "Codex plugin data")
  const env = {
    ...process.env, XDG_CACHE_HOME: xdg, PLUGIN_DATA: pluginData, CLAUDE_PLUGIN_DATA: pluginData,
    XDG_DATA_HOME: join(temp, "data"), VERIKIT_FEEDBACK_DIR: join(temp, "feedback"), VERIKIT_FEEDBACK: "",
    VERIKIT_DOCS_MODE: "offline", VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "",
  }
  for (const variable of ["VERIKIT_DOCS_CACHE_DIR", "VERIKIT_SKILL_ROOT", "VERIKIT_MANIFESTS_DIR",
    "VERIKIT_CONTRACTS_DIR", "VERIKIT_COMPOSITIONS_FILE"]) delete env[variable]
  await mkdir(workspace, { recursive: true })
  await writeFile(join(root, "build-profile.json5"), JSON.stringify({
    app: { products: [{ name: "default", runtimeOS: "HarmonyOS", compileSdkVersion: "5.0.0(12)" }] },
  }))
  await writeFile(join(root, "entry", "build-profile.json5"), "{ apiType: 'stageMode', targets: [] }")

  function invoke(fields = {}, input) {
    const result = spawnSync(process.execPath, [hook], {
      encoding: "utf8", env, timeout: 20_000,
      input: input ?? JSON.stringify({
        hook_event_name: "UserPromptSubmit", session_id: "codex-session", turn_id: "turn-1",
        transcript_path: null, cwd: workspace, prompt: task, ...fields,
      }),
    })
    assert.equal(result.status, 0, result.stderr || String(result.error))
    return JSON.parse(result.stdout)
  }

  return { invoke, cacheRoot, env, workspace }
}

function readRoute(output) {
  assert.equal(output.hookSpecificOutput.hookEventName, "UserPromptSubmit")
  const context = output.hookSpecificOutput.additionalContext
  const [open, json, close] = context.split("\n")
  assert.equal(open, "<verikit-routing>")
  assert.equal(close, "</verikit-routing>")
  return { route: JSON.parse(json), context }
}

test("Codex routes a nested workspace with the same offline adaptive cache as the manual CLI", async t => {
  const { invoke, cacheRoot, env, workspace } = await fixture(t)
  const cache = new DocumentationCache(cacheRoot)
  await cache.write({
    url: preferencesUrl, title: "User Preferences", checkedAt: Date.now(),
    content: [
      "# User Preferences", "The initial APIs of this module are supported since API version 9.", "",
      "## getPreferences", "Read the shared Preferences reference.", "", "## StorageType^18+^", "Choose the storage format.",
    ].join("\n"),
  })

  const { route, context } = readRoute(invoke())
  assert.equal(route.routing.status, "single_kit")
  assert.deepEqual(route.bundle, ["arkdata"])
  assert.equal(route.workspace_sdk.api_version, "12")
  assert.equal(route.workspace_sdk.source, "compile")
  assert.equal(route.workspace_sdk.runtime, "HarmonyOS")
  assert.equal(route.documentation.mode, "offline")
  assert.equal(route.documentation.adaptive_status, "ready")
  assert.equal(Object.hasOwn(route, "task"), false)
  assert.ok(!context.includes(task))

  const kit = route.adaptive_kits.arkdata
  assert.equal(kit.api_version, "12")
  const skill = relative(cacheRoot, kit.skill_path)
  assert.ok(!isAbsolute(skill) && !skill.startsWith(`..${sep}`))
  const preferences = kit.references.find(reference => reference.url === preferencesUrl)
  assert.ok(preferences, "the API-scoped Kit includes the cached Preferences reference")
  const markdown = await readFile(preferences.local_path, "utf8")
  assert.match(markdown, /Read the shared Preferences reference\./)
  assert.doesNotMatch(markdown, /StorageType/)

  const manualEnv = { ...env }
  delete manualEnv.CLAUDE_PLUGIN_DATA
  delete manualEnv.PLUGIN_DATA
  const manual = spawnSync(process.execPath, [cli, "route", `--workspace=${workspace}`, `--task=${task}`,
    "--deep", "--kit=arkdata", "--refs=3"], { encoding: "utf8", env: manualEnv, timeout: 20_000 })
  assert.equal(manual.status, 0, manual.stderr || String(manual.error))
  assert.equal(JSON.parse(manual.stdout).adaptive_kits.arkdata.skill_path, kit.skill_path)
})

test("Codex skips unrelated prompts, explicit skill invocations, and invalid events", async t => {
  const { invoke } = await fixture(t)
  for (const fields of [
    { prompt: "Write a Python function that returns the current date." },
    { prompt: `$verikit-route ${task}` },
    { prompt: `$verikit:verikit-route ${task}` },
    { prompt: `[$verikit:verikit-route](</plugin path/integrations/codex/skills/verikit-route/SKILL.md>) ${task}` },
    { prompt: `[$verikit-route](/plugin/integrations/codex/skills/verikit-route/SKILL.md) ${task}` },
    { prompt: `/review ${task}` },
    { hook_event_name: "Stop" },
    { cwd: "entry/src/main" },
    { prompt: null },
  ]) {
    assert.deepEqual(invoke(fields), { continue: true })
  }
  assert.deepEqual(invoke({}, "invalid JSON"), { continue: true })
})

test("Codex keeps routing conflicts pending and offers the explicit skill for the follow-up", async t => {
  const { invoke } = await fixture(t)
  const { route, context } = readRoute(invoke({ prompt: "Make an HTTP GET request and render a JSON list." }))
  assert.equal(route.routing.status, "conflict")
  assert.deepEqual(route.bundle, [])
  assert.match(route.routing.directive, /http-fetch-and-render/)
  assert.match(context, /wait for the user to choose/)
  assert.match(context, /\$verikit:verikit-route skill with their original task and chosen Kit slugs/)
  assert.match(context, /verikit remember/)
})

test("Codex presents complete overlapping options and asks for clarification without suggesting a save", async t => {
  const { invoke } = await fixture(t)
  const task = "先让我决定使用 ArkUI + Share Kit + User Authentication Kit 还是 ArkUI + Share Kit。"
  const menu = readRoute(invoke({ prompt: task }))
  assert.equal(menu.route.routing.status, "conflict")
  assert.deepEqual(menu.route.routing.choices.map(option => option.toSorted()),
    [["arkui", "share-kit", "user-authentication-kit"], ["arkui", "share-kit"]])
  assert.match(menu.context, /Keep every numbered Kit list intact/)
  const { route, context } = readRoute(invoke({ prompt: "新增一个按钮，先实现指纹认证再打开系统分享面板。禁止使用 User Authentication Kit。" }))
  assert.equal(route.routing.status, "clarify")
  assert.deepEqual(route.coverage.blocked, ["user-authentication-kit"])
  assert.match(context, /Wait for clarification/)
  assert.doesNotMatch(context, /verikit remember|wait for the user to choose|adaptive_kits skill_path/)
})

test("Codex remembers a direct user command and uses the choice in a later session", async t => {
  const { invoke } = await fixture(t)
  const task = "Make an HTTP GET request and render a JSON list."
  const command = `verikit remember network-kit,arkui | ${task}`
  const initial = readRoute(invoke({ prompt: task })).route
  assert.equal(initial.routing.status, "conflict")

  assert.deepEqual(invoke({ prompt: command, hook_event_name: "Stop" }), { continue: true })
  const malformed = invoke({ prompt: "verikit remember network-kit" })
  assert.match(malformed.hookSpecificOutput.additionalContext, /verikit remember <kit-slug/)
  const unknown = invoke({ prompt: `verikit remember unknown-kit | ${task}` })
  assert.match(unknown.hookSpecificOutput.additionalContext, /could not save/)
  assert.equal(readRoute(invoke({ prompt: task })).route.routing.status, "conflict")

  const saved = readRoute(invoke({ prompt: command })).route
  assert.deepEqual(saved.selected_kits, ["network-kit", "arkui"])
  assert.equal(saved.feedback.status, "recorded")

  const later = readRoute(invoke({ prompt: task, session_id: "different-session" })).route
  assert.equal(later.routing.status, "remembered")
  assert.deepEqual(later.feedback, { status: "reused", match: "exact" })
  assert.deepEqual(later.bundle, ["network-kit", "arkui"])
  assert.deepEqual(invoke({ prompt: "Write a Python greeting." }), { continue: true })
})
