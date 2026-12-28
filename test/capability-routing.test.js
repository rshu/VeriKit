import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { analyzeTask } from "../src/routing-policy.ts"
import { automaticContext } from "../integrations/routing.js"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
const hook = fileURLToPath(new URL("../integrations/claude-code/hooks/run-hook.js", import.meta.url))
function fixture(t) {
  const workspace = mkdtempSync(join(tmpdir(), "verikit-roles-"))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const profile = { app: { products: [{ name: "default", targetSdkVersion: 22, compatibleSdkVersion: 12 }] } }
  writeFileSync(join(workspace, "build-profile.json5"), JSON.stringify(profile))
  const env = { ...process.env, VERIKIT_DOCS_MODE: "offline", VERIKIT_FEEDBACK: "session",
    VERIKIT_DOCS_CACHE_DIR: join(workspace, "cache"), VERIKIT_FEEDBACK_DIR: join(workspace, "choices"),
    CLAUDE_PLUGIN_DATA: workspace }
  function invoke(file, args, input, override) {
    return JSON.parse(execFileSync(process.execPath, [file, ...args], {
      cwd: workspace, input, env: { ...env, ...override }, stdio: ["pipe", "pipe", "pipe"],
    }))
  }
  return {
    workspace,
    route: (task, options) => invoke(cli, ["route", "--compose", "--deep", "--project", "--task=" + task], undefined, options),
    event(prompt, session = "one", reply = false) {
      const result = invoke(hook, [], JSON.stringify({ cwd: workspace, session_id: session,
        hook_event_name: reply ? "Stop" : "UserPromptSubmit", prompt, last_assistant_message: reply ? prompt : undefined }))
      const data = result.hookSpecificOutput?.additionalContext
      return data ? JSON.parse(data.split("\n")[1]) : undefined
    },
  }
}

test("ground the whole action set, including prerequisites, across languages", t => {
  const { route } = fixture(t)
  for (const [task, expected] of [
    ["在应用内嵌入订单网页，用 JS 桥传递结果。", ["arkweb"]],
    ["在现有模板中更新桌面服务卡片。沿用现有数据接口。", ["form-kit"]],
    ["Store the Huawei ID token in a secure credential vault. The existing button calls the service.", ["account-kit", "asset-store-kit"]],
    ["Add pinch-to-zoom to the current component.", ["arkui"]],
    ["读取手机当前位置并规划步行路线。", ["location-kit", "map-kit"]],
    ["从系统相册选择照片，裁成圆形并编码为 JPEG。", ["media-library-kit", "image-kit"]],
    ["Choose a photo from the gallery, run OCR and read the result aloud.", ["media-library-kit", "core-vision-kit", "core-speech-kit"]],
    ["Add a button to open the share sheet only after a fingerprint check.", ["arkui", "share-kit", "user-authentication-kit"]],
    ["从手机通讯录选择联系人，打开拨号盘。", ["contacts-kit", "telephony-kit"]],
    ["在页面下方显示小地图，读取手机当前位置，处理拒绝定位的情况。", ["arkui", "map-kit", "location-kit", "ability-kit"]],
    ["Add a check-in button and write a new event to the default calendar.", ["arkui", "calendar-kit", "ability-kit"]],
    ["Let the user choose a file and send its bytes via HTTPS.", ["core-file-kit", "network-kit"]],
    ["在列表行显示一键复制按钮，把标题写入剪贴板。", ["basic-services-kit", "arkui"]],
    ["Read the current SSID of the connected Wi-Fi network.", ["connectivity-kit"]],
    ["Give each row a screen reader hint about its next action.", ["arkui"]],
    ["Read the existing source and add an Open system calendar button.", ["arkui", "calendar-kit"]],
    ["Use SQLite for a local repository. I'll add the button later.", ["arkdata"]],
    ["点击按钮后检查通知权限，不要在启动时申请。", ["notification-kit"]],
    ["编辑元数据时停止朗读。界面后面再接。", ["core-speech-kit"]],
  ]) {
    const output = route(task)
    assert.deepEqual(new Set(output.bundle), new Set(expected), task)
    assert.deepEqual(output.evidence.map(item => item.kit), output.bundle)
    assert.deepEqual(output.coverage.missing, [])
    if (expected.includes("ability-kit")) {
      assert.equal(output.evidence.find(e => e.kit === "ability-kit").source, "prerequisite")
    }
  }
})

test("data, source navigation and deferred constraints do not request new SDK work", t => {
  const { route } = fixture(t)
  for (const task of [
    "Normalize the query case-insensitively. An empty query should show every row.",
    "Given current location as an argument, return a formatted string.",
    "Just return a string I could share later.",
    "请把 README 中的天气预报介绍改写成一句话。",
    "只改现有 JSON 样例，补足天气预报测试数据。",
    "Edit TODO.md to mention that the contact picker now works.",
    "逐行处理给定字符串，每行加一个序号，返回字符串。",
  ]) {
    const result = route(task)
    assert.deepEqual(result.bundle, [], task)
    assert.deepEqual(result.coverage.required, [], task)
  }
  assert.deepEqual(route("Put an ArkUI Close button above the web view.").bundle, ["arkui"])
  assert.deepEqual(route("Open the source file EntryAbility.ets and add a button.").bundle, ["arkui"])
  assert.deepEqual(route("Check if the user selected 'Wi-Fi only' in Preferences.").bundle, ["arkdata"])
  assert.deepEqual(route("Use ArkUI to enable a read aloud button. Do not start speech synthesis.").bundle, ["arkui"])
})

test("workspace evidence requires a matching positive call inside the project", t => {
  const { route, workspace } = fixture(t)
  const source = "import { preferences as prefs } from '@kit.ArkData'\nimport { hilog } from '@kit.PerformanceAnalysisKit'\nprefs.save()\nhilog.debug(0, 'x', 'y')"
  writeFileSync(join(workspace, "Index.ets"), source)
  writeFileSync(join(workspace, "Other.ets"), "import { hilog as prefs } from '@kit.PerformanceAnalysisKit'\nprefs.save()")
  symlinkSync(join(workspace, "Index.ets"), join(workspace, "Link.ets"))
  const task = "Fix prefs.save in Index.ets."
  const result = route(task)
  assert.deepEqual(result.bundle, ["arkdata"])
  assert.equal(result.evidence[0].source, "workspace")
  assert.ok(!JSON.stringify(result).includes("hilog"))
  for (const text of ["Do not read Other.ets. " + task, "不要修改Other.ets，只在Index.ets改prefs.save"]) {
    assert.deepEqual(analyzeTask(text, new Set(), true).files, ["Index.ets"])
    assert.deepEqual(route(text).bundle, ["arkdata"])
  }
  for (const variant of [task.replace("Index", "Link"), task.replace("save", "remove"),
    task.replace("Index", "../Index"), task + " Also check Other.ets."]) {
    assert.ok(!route(variant).evidence.some(row => row.source === "workspace"), variant)
  }
  assert.ok(!route(task, { VERIKIT_WORKSPACE_EVIDENCE: "off" }).evidence.some(row => row.source === "workspace"))
})

test("named alternatives wait for a displayed choice and retain common Kits", t => {
  const { event, route } = fixture(t)
  const task = "Use ArkData or Core File Kit for local data and add a button."
  const initial = event(task)
  assert.equal(initial.routing.status, "conflict")
  assert.deepEqual(initial.routing.choices, [["arkdata", "arkui"], ["core-file-kit", "arkui"]])
  assert.deepEqual(initial.bundle, [])
  assert.equal(event("2"), undefined)
  event(task)
  event("1. core-file-kit, arkui\n2. arkdata, arkui", "one", true)
  assert.equal(event("2"), undefined)
  event(task)
  event(initial.routing.directive, "one", true)
  const selected = event("2")
  assert.equal(selected.task, task)
  assert.deepEqual(selected.bundle, ["core-file-kit", "arkui"])
  assert.equal(event(task).routing.status, "conflict")
  assert.equal(event("verikit remember arkdata,arkui | " + task).feedback.status, "recorded")
  assert.equal(event(task).routing.status, "remembered")
  assert.equal(event(task, "two").routing.status, "conflict")
  assert.equal(route(task.replace(" or ", " and ")).routing.status, "multi_kit")
})

test("Claude only accepts a displayed complete implementation and keeps a numbered pick temporary", t => {
  const { event } = fixture(t)
  const nested = "Add a Share button. Ask me whether to open the system share sheet directly or to verify the fingerprint before opening the system share sheet."
  const direct = "1. share-kit + arkui"
  const gated = "2. share-kit + arkui + user-authentication-kit"
  const custom = "3. Their own Kit list."
  for (const invalid of [
    [direct, "2. share-kit + arkui", custom],
    [direct + " + user-authentication-kit", gated, custom],
    [direct, gated + " + arkdata", custom],
    ["1. share-kit + arkui + user-authentication-kit", direct, gated, custom],
  ]) {
    event(nested)
    event(invalid.join("\n"), "one", true)
    assert.equal(event("2"), undefined)
  }
  for (const [reply, expected] of [["1", ["arkui", "share-kit"]], ["选项 ２", ["arkui", "share-kit", "user-authentication-kit"]]]) {
    const { routing } = event(nested)
    event(routing.directive, "one", true)
    const next = event(reply)
    assert.equal(next.task, nested)
    assert.deepEqual(next.bundle.toSorted(), expected)
    assert.equal(next.feedback, undefined)
  }
  event(nested)
  event([direct, gated, custom].join("\n"), "one", true)
  assert.equal(event("Option 2: arkui, share-kit"), undefined)
  event(nested)
  event([direct, gated, custom].join("\n"), "one", true)
  assert.equal(event("arkui, share-kit").feedback, undefined)
  assert.equal(event(nested).routing.status, "conflict")
})

test("Claude offers the custom correction after the third option and clears pending choices on clarification", t => {
  const { event } = fixture(t)
  const task = "Let me choose between importing a text file, scanning a QR code, and reading the clipboard. Add a button for the selected method."
  const menu = event(task).routing.directive
  assert.match(menu, /\n4\. /)
  event(menu, "one", true)
  const third = event("Option 3")
  assert.deepEqual(third.bundle.toSorted(), ["arkui", "basic-services-kit"])
  assert.equal(third.feedback, undefined)
  event(task)
  event(menu, "one", true)
  assert.equal(event("选项 ４").routing.status, "awaiting_selection")
  const correction = event("Option 4: core-file-kit, arkui, arkts")
  assert.equal(correction.feedback.status, "recorded")
  assert.deepEqual(event(task).bundle, ["core-file-kit", "arkui", "arkts"])
  event(task, "other")
  event(menu, "other", true)
  const clarify = event("Add a button to open the system share sheet after implementing fingerprint authentication. Do not use User Authentication Kit.", "other")
  assert.equal(clarify.routing.status, "clarify")
  assert.equal(clarify.feedback, undefined)
  assert.equal(event("3", "other"), undefined)
})

test("automatic guidance retains version guards and UI checks while trimming redundant paths", () => {
  const adaptive = { api_version: "22", references: [{ local_path: "current.md", runtime_guard: true }, { local_path: "secondary.md" }] }
  const route = { routing: { status: "multi_kit" }, bundle: ["arkui", "arkdata"],
    task: "a long private task", documentation: { bundled_fallback_kits: ["arkdata"] },
    adaptive_kits: { arkui: adaptive }, workspace_sdk: { minimum_api: "12", profile_path: "private" },
    deep_references: { arkui: [{ path: "duplicate" }], arkdata: [{ local_path: "filtered" }, { path: "long" }] },
    ui_checks: { add: "Check both inserts" } }
  const result = automaticContext(route)
  assert.equal(result.task, undefined)
  assert.deepEqual(result.workspace_sdk, { minimum_api: "12" })
  assert.equal(result.ui_checks.add, "Check both inserts")
  assert.deepEqual(result.deep_references, { arkdata: [{ local_path: "filtered" }] })
  assert.deepEqual(result.adaptive_kits.arkui.references, [adaptive.references[0]])
  const multi = automaticContext({ ...route, reference_topics: { arkui: ["Search", "List"] } })
  assert.equal(multi.adaptive_kits.arkui.references.length, 2)
  assert.equal(adaptive.references.length, 2)
})

test("automatic guidance separates historical recipe evidence from the target SDK", () => {
  const support = { independent_projects: 2, api_versions: ["9", "10"],
    source_audit: { interaction: "Update list state from a response." }, private: "not for the agent" }
  const route = { routing: { status: "agree", relevant: true }, workspace_sdk: { api_version: "22" },
    recipe: { id: "fetch", lifecycle: "draft", evidence_level: "source-audited", support } }
  const context = automaticContext(route)
  assert.equal(context.workspace_sdk.api_version, "22")
  assert.equal(context.recipe.evidence_level, "source-audited")
  assert.deepEqual(context.recipe.source_example, {
    interaction: support.source_audit.interaction, api_versions: ["9", "10"], project_families: 2,
  })
  assert.doesNotMatch(JSON.stringify(context), /not for the agent/)
})

test("offline hook regression suite covers bilingual requests from three app domains", t => {
  const { workspace } = fixture(t)
  const script = fileURLToPath(new URL("../scripts/evaluate-routing.mjs", import.meta.url))
  const cases = fileURLToPath(new URL("./fixtures/routing-apps.json", import.meta.url))
  const { evaluation } = JSON.parse(execFileSync(process.execPath, [script, cases, workspace],
    { stdio: ["ignore", "pipe", "pipe"] }))
  assert.equal(evaluation.summary.count, 48)
  assert.equal(evaluation.summary.triggered, 32)
  assert.deepEqual(evaluation.rows.filter(row => !row.passed), [])
})
