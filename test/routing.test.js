import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const notification = "Send me a local notification when a todo is due."
const httpList = "Make an HTTP GET request and render a JSON list."

function invoke(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" })
}

function route(task, ...args) {
  const result = invoke("route", `--task=${task}`, "--compose", "--deep", ...args)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test("weak lexical overlap does not qualify ordinary prompts in either project context", () => {
  for (const task of [
    "Hello, how are you today?",
    "Write a Python function that returns the current date.",
    "Implement a basic settings page in a React web app.",
    "Use React to make an HTTP GET request and render a JSON list.",
    "Write a Python test kit for my API.",
    "Add a preview kit to the React app.",
    "Walk through this project.",
  ]) {
    for (const args of [[], ["--project"]]) {
      const output = route(task, ...args)
      assert.equal(output.routing.relevant, false, task)
      assert.equal(output.routing.status, "uncertain", task)
      assert.deepEqual(output.bundle, [])
      assert.deepEqual(output.deep_references, {})
    }
  }
  assert.deepEqual(route("Build a test kit for my API.").bundle, [])
})

test("strong bilingual feature matches produce bundles and omit zero-score references", () => {
  const notificationRoute = route(notification)
  assert.equal(notificationRoute.routing.status, "agree")
  assert.deepEqual(notificationRoute.bundle, ["notification-kit", "ability-kit", "arkts"])
  assert.ok(notificationRoute.deep_references["notification-kit"].length > 0)
  assert.ok(notificationRoute.deep_references_unmatched.includes("ability-kit"))
  for (const refs of Object.values(notificationRoute.deep_references)) {
    assert.ok(refs.every((ref) => ref.score > 0))
  }

  const persistence = route("帮我做一个待办事项 App，重启后还能读到之前保存的待办项。")
  assert.equal(persistence.routing.status, "agree")
  assert.deepEqual(persistence.bundle, ["arkdata", "arkts"])
})

test("negated capabilities do not score as needed features", () => {
  const persistence = route("Only persist local settings using ArkData Preferences. Never sync across devices.")
  assert.equal(persistence.bundle[0], "arkdata")
  assert.ok(!persistence.compositions.some(({ skills }) => skills.includes("distributed-service-kit")))

  const staticUi = route("Use ArkUI for a static screen with text and two buttons. There is no network or local storage.")
  assert.deepEqual(staticUi.bundle, ["arkui"])
  assert.ok(!staticUi.compositions.some(({ skills }) => skills.includes("network-kit") || skills.includes("arkdata")))
})

test("explicitly requested Kits outrank unrelated matches and are composed together", () => {
  const search = route("Use ArkUI to add a search box to the ToDoList page.", "--project")
  assert.equal(search.routing.status, "single_kit")
  assert.deepEqual(search.bundle, ["arkui"])
  assert.ok(search.deep_references.arkui.length > 0)

  const combined = route("Use notification-kit and network-kit to show response results.", "--project")
  assert.equal(combined.routing.status, "multi_kit")
  assert.deepEqual(new Set(combined.bundle), new Set(["notification-kit", "network-kit"]))
  assert.deepEqual(new Set(Object.keys(combined.deep_references)), new Set(combined.bundle))

  for (const names of ["ArkUI and Network Kit", "@kit.ArkUI and @kit.NetworkKit", "ArkUI and network kit"]) {
    const aliases = route(`Use ${names} to show success.`, "--project")
    assert.equal(aliases.routing.status, "multi_kit")
    assert.deepEqual(new Set(aliases.bundle), new Set(["arkui", "network-kit"]))
  }

  const excluded = route("Use ArkUI to add a search box to the ToDoList page. Do not use core-speech-kit.", "--project")
  assert.deepEqual(excluded.bundle, ["arkui"])
  assert.ok(excluded.compositions.every(({ skills }) => !skills.includes("core-speech-kit")))

  for (const name of ["Network Kit", "@kit.NetworkKit"]) {
    const withoutNetwork = route(`Use ArkUI to show success without ${name}.`, "--project")
    assert.deepEqual(withoutNetwork.bundle, ["arkui"])
    assert.ok(!withoutNetwork.compositions.some(({ skills }) => skills.includes("network-kit")))
  }
})

test("an action beginning with React to is routed in a HarmonyOS project", () => {
  const output = route("React to Bluetooth Low Energy GATT characteristic changes.", "--project")
  assert.deepEqual(output.bundle, ["connectivity-kit"])
})

test("source paths and ordinary ArkUI pages are not localization requests", () => {
  const search = "Use ArkUI to add a search box to the ToDoList page."
  for (const task of [
    search + " Update only entry/src/main/ets/pages/ToDoListPage.ets.",
    search + " Edit only " + String.raw`C:\android\network-kit\pages\ArkData.ets`,
    "Use ArkUI to add a search box to the ToDoList pages.",
    "Use ArkUI to add a search box to the page using local resources. No localization.",
  ]) {
    const result = route(task, "--project", "--docs", "offline")
    assert.equal(result.task, task)
    assert.equal(result.routing.status, "single_kit", task)
    assert.deepEqual(result.bundle, ["arkui"], task)
    assert.ok(!result.compositions.some(recipe => recipe.id === "localization"), task)
  }
  for (const task of [
    "Need to use multilingual resources in ArkUI pages. Edit pages/Index.ets.",
    "在 ArkUI 页面中接入多语言资源。",
  ]) {
    const result = route(task, "--project", "--docs", "offline")
    assert.equal(result.routing.recipes[0]?.id, "localization", task)
  }
})

test("a bare filename keeps adjacent Chinese intent and does not supply a UI feature", () => {
  const button = route("使用ArkUI修改Search.ets中的按钮", "--project", "--docs", "offline")
  assert.deepEqual(button.bundle, ["arkui"])
  assert.equal(button.ui_checks, undefined)
  const search = route("用ArkUI给待办列表添加搜索框并编辑Index.ets。", "--project", "--docs", "offline")
  assert.deepEqual(search.bundle, ["arkui"])
  assert.ok(search.ui_checks.search)
  const data = route("在页面使用ArkData读写首选项并编辑Main.ets。", "--project", "--docs", "offline")
  assert.deepEqual(data.bundle, ["arkdata"])
})

test("reading source or Preferences on a page does not trigger the ebook exclusion", () => {
  const setting = "Use ArkData Preferences to remember the Show Completed toggle on the ToDoList page."
  for (const task of [
    setting + " Read existing source first.",
    setting + " Read no source files.",
    "Read and write ArkData Preferences from the settings page.",
  ]) {
    const result = route(task, "--project", "--docs", "offline")
    assert.equal(result.routing.status, "single_kit", task)
    assert.deepEqual(result.bundle, ["arkdata"], task)
    assert.equal(result.top[0].disqualified, false, task)
  }
  for (const task of [
    "Use ArkData to parse EPUB ebooks with page turning and bookmarks.",
    "Use ArkData to read ebooks with page turning controls.",
    "使用 ArkData 解析电子书，提供翻页和书签功能。",
  ]) {
    const result = route(task, "--project", "--docs", "offline", "--top", "101")
    assert.equal(result.top.find(kit => kit.name === "arkdata")?.disqualified, true, task)
    assert.ok(!result.bundle.includes("arkdata"), task)
  }
})

test("recipe conflicts keep choices pending and support exact selected references", () => {
  const output = route(httpList)
  assert.equal(output.routing.status, "conflict")
  assert.equal(output.bundle_source, "ask-human")
  assert.deepEqual(output.bundle, [])
  assert.equal(output.routing.recipes[0].id, "http-fetch-and-render")
  assert.ok(output.routing.top_k.length > 1)
  const limited = route(httpList, "--top", "1")
  assert.equal(limited.top.length, 1)
  assert.deepEqual(limited.routing, output.routing)

  const exact = route(httpList, "--kit", output.routing.recipes[0].skills.join(","))
  assert.equal(exact.routing, undefined)
  assert.deepEqual(exact.selected_kits, output.routing.recipes[0].skills)
  assert.deepEqual(Object.keys(exact.deep_references), exact.selected_kits)

  const unknown = invoke("route", "--deep", "--kit", "made-up-kit", `--task=${httpList}`)
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /unknown Kit: made-up-kit/)
})

test("explicit roots isolate all catalog assets and fail when discovery finds nothing", (t) => {
  const root = mkdtempSync(join(tmpdir(), "verikit-custom-catalog-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const skill = join(root, "skills", "notification-kit")
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, "SKILL.md"), "---\nname: notification-kit\ndescription: Local fixture only\n---\n")

  const listed = invoke("list-skills", "--root", root)
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(JSON.parse(listed.stdout), {
    name: "notification-kit", description: "Local fixture only", hasContract: false, useWhenCount: 0,
  })
  const custom = route(notification, "--root", root)
  assert.equal(custom.skill_count, 1)
  assert.deepEqual(custom.compositions, [])
  const exact = route(notification, "--root", root, "--kit", "notification-kit")
  assert.deepEqual(exact.deep_references_no_manifest, ["notification-kit"])

  const missing = invoke("list-skills", "--root", join(root, "missing"))
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /no skills found/)
})

test("CLI rejects invalid limits and accepts text beginning with dashes", () => {
  for (const args of [["--top", "0"], ["--refs", "2junk"], ["--top-k", "6"], ["--top"]]) {
    const result = invoke("route", `--task=${notification}`, ...args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /--(?:top(?:-k)?|refs) (?:requires|must)/)
  }
  assert.equal(route("--notes from yesterday").task, "--notes from yesterday")
})
