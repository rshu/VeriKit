import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { collectSymbols } from "../scripts/catalog-symbols.mjs"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))
function route(task, project = true) {
  const args = [cli, "route", "--compose", "--deep", "--docs", "offline", "--task=" + task]
  if (project) args.push("--project")
  const result = JSON.parse(execFileSync(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] }))
  return result
}

test("catalog symbols require an unambiguous owner and never use a sample's local alias", () => {
  const table = new Map()
  const sample = "import { display, MapComponent as LocalMap, MyExample } from '@kit.MapKit'"
  collectSymbols(table, "camera-kit", sample)
  assert.equal(table.size, 0)
  collectSymbols(table, "map-kit", sample)
  assert.deepEqual([...table.keys()], ["MapComponent", "MyExample"])
  collectSymbols(table, "other-kit", "import { MyExample } from '@kit.OtherKit'")
  assert.equal(table.get("MyExample"), null)
})

test("short API-level requests keep all directly relevant capabilities", () => {
  for (const [task, expected] of [
    ["Release the WebviewController when finished.", ["arkweb"]],
    ["Keep only one outstanding workScheduler job.", ["background-tasks-kit"]],
    ["Execute in taskpool.execute() and record duration using HiLog.", ["arkts", "performance-analysis-kit"]],
    ["读出返回的 PixelMap，调用 textRecognition 提取票据中的文字。", ["image-kit", "core-vision-kit"]],
    ["在桌面服务卡片中调用 formProvider.updateForm 更新计数。", ["form-kit"]],
    ["Use pdfService to inspect a document.", ["pdf-kit"]],
    ["Load these flags with getPreferences. I will run builds and tests.", ["arkdata"]],
    ["Clear the sync_marks table when leaving the page.", ["arkdata"]],
    ["Monitor network connection changes and connectivity drops.", ["network-kit"]],
    ["Add a warning badge when the phone has no default network.", ["arkui", "network-kit"]],
    ["Add a search bar above the reports.", ["arkui"]],
    ["Edit the dialog and enable its Save button. Use file tools and local guides.", ["arkui"]],
    ["Write Hypium unit tests for the sorting function.", ["test-kit"]],
    ["将处理结果写入剪贴板。", ["basic-services-kit"]],
    ["Choose a file with picker.DocumentViewPicker.", ["core-file-kit"]],
  ]) {
    const result = route(task)
    assert.deepEqual(new Set(result.bundle), new Set(expected), task)
  }
})

test("scope, negative intent and ordinary work requests suppress false feature matches", () => {
  for (const task of [
    "Only edit README.md to describe the ArkUI buttons.",
    "Write release notes for the new calendar and clipboard features.",
    "For the iOS port create an annotation in MapKit.",
    "Use Python to collect the clipboard contents into a CSV file.",
    "只改 README，把桌面卡片和扫码列入规划。",
    "帮我写一段关于桌面卡片的更新说明，别提技术实现。",
  ]) {
    assert.equal(route(task).routing.status, "uncertain", task)
  }
  assert.deepEqual(route("Use ArkUI for a dialog. Do not use the system share sheet or clipboard.").bundle, ["arkui"])
  assert.deepEqual(route("Add a search field", false).bundle, [])
})

test("search placement and ArkUI Search identify a control without a 'bar' suffix", () => {
  const page = "entry/src/main/ets/pages/ToDoListPage.ets"
  const request = `In ${page} add an ArkUI Search above the List.`
  for (const task of [
    "Add case-insensitive task title search above the list in the ArkUI TodoListPage.ets page.",
    "Add case-insensitive task title search bar above the list in the ArkUI TodoListPage.ets page.",
    request,
    request + " Filter TaskItem.content case-insensitively as I type using @State. Clearing restores the full list. Keep original items, IDs and toggling. Edit only this page. No build, shell, network or commits.",
    "Use an ArkUI Search to filter visible rows by title.",
    "Place search below the product list.",
    "Put task title search directly above the list in ToDoListPage.ets.",
    "Add search at the top of the task list so I can narrow visible rows while typing.",
    "Position search just below the inventory list.",
    "在商品列表上方添加搜索，输入时过滤商品名称。",
  ]) {
    const result = route(task)
    assert.equal(result.routing.status, "single_kit", task)
    assert.deepEqual(result.bundle, ["arkui"], task)
    assert.ok(result.deep_references.arkui.length, task)
  }
  for (const task of [
    "Add search above the list and save the search query using ArkData Preferences.",
    "Place search below the list and save its query in ArkData Preferences.",
    "Insert a search bar above the list and persist the query in Preferences.",
    "Add search at the top of the list. Save the query to ArkData Preferences.",
    "Put search at the bottom of the product list and remember its value in Preferences.",
  ]) assert.deepEqual(new Set(route(task).bundle), new Set(["arkdata", "arkui"]), task)
  assert.deepEqual(route("Save the search filter in Preferences.").bundle, ["arkdata"])
})

test("checkbox filtering selects ArkUI without asking for a typed search trace", () => {
  for (const task of [
    "Use an ArkUI checkbox to filter completed tasks.",
    "Filter completed rows with a checkbox.",
    "用复选框筛选已完成任务。",
  ]) {
    const result = route(task)
    assert.deepEqual(result.bundle, ["arkui"], task)
    assert.ok(result.ui_checks.filter, task)
    assert.equal(result.ui_checks.search, undefined, task)
  }
  assert.deepEqual(route("Save the checkbox filter setting in ArkData Preferences.").bundle, ["arkdata"])
  assert.deepEqual(route("Save the state of the existing checkbox that filters completed tasks in Preferences.").bundle, ["arkdata"])
  assert.deepEqual(new Set(route("Filter completed tasks with a checkbox and save its state in Preferences.").bundle), new Set(["arkui", "arkdata"]))
})

test("source searches, data operations and negated UI changes are not search controls", () => {
  for (const task of [
    "Search above the list in ToDoListPage.ets for unused imports.",
    "Add a comment and search above the list for errors.",
    "Search directly above the list in ToDoListPage.ets for a missing import.",
    "Add a comment then search at the top of the list for a typo.",
    "Investigate the ArkUI search index for duplicates.",
    "Fix spelling in the ArkUI Search docs.",
    "Only edit entry/src/main/ets/pages/ArkUI_Search.ets to fix the typo.",
    "Add a case-insensitive title search function to the task model.",
    "搜索 entry/src/main/ets/pages/ToDoListPage.ets 里的标题变量。",
    "Update README.md to describe search above the list.",
    "Add search above the list in my React page.",
    "Put search directly above the list in a SwiftUI screen.",
    "Update the README to describe search at the top of the task list.",
  ]) assert.deepEqual(route(task).bundle, [], task)
  assert.deepEqual(route("Add search above the list.", false).bundle, [])
  assert.deepEqual(route("Do not add search above the list. Only persist the filter using ArkData Preferences.").bundle, ["arkdata"])
  assert.deepEqual(route("Save the query in ArkData Preferences. Do not put search at the top of the list.").bundle, ["arkdata"])
})

test("a documentation task does not suppress a separate implementation request", () => {
  for (const [task, kit] of [
    ["Use ArkUI to add a button. Write release notes for the feature.", "arkui"],
    ["Use ArkData Preferences for settings, then edit the changelog.", "arkdata"],
    ["Draft release notes and implement a search field.", "arkui"],
    ["请添加一个搜索框，然后写一份更新说明。", "arkui"],
  ]) assert.deepEqual(route(task).bundle, [kit], task)
})

test("other platforms and everyday questions do not inherit project capabilities", () => {
  for (const task of [
    "Use MapKit to add a location pin in Swift.",
    "Use ImageKit to resize a thumbnail in Node.js.",
    "Fix the button in our Vue.js page.",
    "Use a HashMap in Java for faster lookups.",
    "Make the glossary sidebar button work in a Next.js site.",
    "What is the weather like today?",
  ]) {
    for (const project of [true, false]) assert.equal(route(task, project).routing.status, "uncertain", task)
  }
  assert.deepEqual(route("Use MapKit to add a map marker in ArkTS.").bundle, ["map-kit"])
})
