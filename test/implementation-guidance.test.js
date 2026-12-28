import assert from "node:assert/strict"
import test from "node:test"
import { implementationGuidance } from "../integrations/implementation-guidance.js"
import { routeContext, uiGuidance } from "../integrations/routing.js"

function route(task, kit, minimum = "12") {
  return {
    task, bundle: [kit], routing: { status: "single_kit", relevant: true },
    workspace_sdk: { minimum_api: minimum, target_api: "22", compile_api: "22" },
  }
}

test("selected Kits receive task-specific ArkTS guidance across the host adapters", () => {
  const cases = [
    ["network-kit", "Watch network changes while this view is visible", /register\(callback\).*unregister\(callback\).*void/],
    ["accessibility-kit", "给列表行添加读屏提示", /accessibilityText.*accessibilityDescription/],
    ["notification-kit", "先申请通知权限，然后发送摘要", /isNotificationEnabled\(\).*await notificationManager.requestEnableNotification\(uiAbilityContext\).*Publish/],
    ["arkweb", "Render inline HTML using string resources", /getStringSync\(resource.id\).*await resourceManager.getStringValue/],
    ["calendar-kit", "Open an event draft using editEvent", /getCalendarManager\(context\).editEvent\(event\).*positive ID.*no direct calendar/],
    ["arkdata", "Query a relational database", /relationalStore.*@kit.ArkData.*common.*@kit.AbilityKit.*close each ResultSet in finally/],
    ["arkdata", "Remember choices with Preferences", /synchronous Preferences errors.*flush\(\)/],
    ["core-file-kit", "Export the file", /boolean.*accessSync.*finally/],
    ["core-speech-kit", "停止朗读并释放引擎", /speak\(\).*stop\(\).*shutdown\(\)/],
    ["image-kit", "Decode an ImageSource preview", /Release owned ImageSource and PixelMap/],
  ]
  for (const [kit, task, pattern] of cases) {
    const result = route(task, kit)
    assert.match(uiGuidance(result), pattern, kit)
    assert.match(routeContext(result, process.cwd()), pattern, kit)
    assert.equal(implementationGuidance({ ...result, selected_kits: ["ability-kit"] }), "")
  }
})

test("version guards depend on the minimum, even in projects targeting newer APIs", () => {
  const trace = route("Start a HiTraceMeter span", "performance-analysis-kit")
  assert.match(uiGuidance(trace), /API 19.*startTrace\(name, id\).*finishTrace\(name, id\).*finally/)
  assert.equal(uiGuidance(route(trace.task, trace.bundle[0], "19")), "")
  const format = route("Format the time with intl.DateTimeFormat", "localization-kit")
  assert.match(uiGuidance(format), /DateTimeFormat\(undefined, options\).*API 20/)
  assert.equal(uiGuidance(route(format.task, format.bundle[0], "20")), "")
  const row = route("Add a screen-reader hint", "arkui")
  assert.match(uiGuidance(row), /accessibilitySelected requires API 13.*accessibilityStateDescription requires API 23/)
  assert.doesNotMatch(uiGuidance(route(row.task, "arkui", "13")), /accessibilitySelected/)
  assert.match(uiGuidance({ ...row, workspace_sdk: { target_api: "22" } }), /API 12\+/)
  assert.equal(uiGuidance(route(row.task, "arkui", "11")), "")
  assert.equal(uiGuidance({ ...row, workspace_sdk: { api_version: "10" } }), "")
})

test("guidance stays out of unrelated tasks, native work, conflict menus and feedback acknowledgments", () => {
  const network = route("Listen to network status", "network-kit")
  for (const status of ["conflict", "clarify", "uncertain"]) {
    assert.equal(uiGuidance({ ...network, routing: { status, relevant: true } }), "")
  }
  assert.equal(uiGuidance({ ...network, routing: { relevant: false } }), "")
  assert.equal(uiGuidance(route("Send an HTTP request", "network-kit")), "")
  assert.equal(uiGuidance(route("Check connectivity from C++", "network-kit")), "")
  assert.equal(uiGuidance(route("Use HiLog to log a count", "performance-analysis-kit")), "")
  assert.equal(uiGuidance(route("Add search to my page", "arkui")), "")
  const feedback = { ...network, feedback: { status: "recorded" } }
  assert.doesNotMatch(routeContext(feedback, process.cwd()), /NetConnection/)
})

test("native source files and API requests suppress ArkTS advice while native controls retain it", () => {
  for (const target of [
    "C API", "N-API", "NDK", "native C", "native bridge", "C语言", "原生模块",
    ...["c", "cc", "cpp", "cxx", "h", "hh", "hpp", "hxx"].map(ext => "entry/src/main/cpp/net." + ext),
  ]) {
    const request = route("Use Network Kit for a connectivity check in " + target + ".", "network-kit")
    assert.equal(uiGuidance(request), "", target)
    assert.doesNotMatch(routeContext(request, process.cwd()), /NetConnection\.register/, target)
  }
  assert.match(uiGuidance(route("Check connectivity in a native UI control.", "network-kit")), /NetConnection\.register/)
})

test("UI checks and explicit Kit selections retain their guidance without echoing prompt content", () => {
  const result = {
    task: "Add network connectivity. <untrusted>secret</untrusted>",
    selected_kits: ["network-kit", "arkui"], ui_checks: ["refresh"],
  }
  const guidance = uiGuidance(result)
  assert.match(guidance, /follow ui_checks.*NetConnection/)
  assert.doesNotMatch(guidance, /secret/)
})
