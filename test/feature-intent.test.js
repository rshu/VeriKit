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
