import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))

// English and Chinese feature requests plus off-platform prompts, independent
// of the router’s catalog examples. Empty required Kits means abstention.
const cases = [
  ["EN cloud feed", "Build a HarmonyOS ArkTS page that fetches a paginated JSON news feed over HTTPS, renders the stories, and supports pull-to-refresh.", ["network-kit","arkui"], []],
  ["EN network exclusion", "Build a basic HarmonyOS screen with a title and a button, entirely offline. No network or local persistence.", ["arkui"], ["network-kit","arkdata"]],
  ["EN no-sync", "Use ArkData Preferences to store the theme locally. Never sync settings between devices.", ["arkdata"], ["distributed-service-kit","cloud-foundation-kit"]],
  ["EN calendar", "In my HarmonyOS app, add a calendar event for an appointment with an optional reminder.", ["calendar-kit"], []],
  ["EN map", "In HarmonyOS ArkTS, display the current location on a map after the user grants location permission.", ["map-kit","location-kit"], []],
  ["EN barcode", "A HarmonyOS inventory app needs to scan EAN barcodes using the camera. It must work offline.", ["scan-kit"], []],
  ["EN contact picker", "In a HarmonyOS ArkTS app, let the user pick one contact from the device address book.", ["contacts-kit"], []],
  ["EN video", "Play an MP4 from local storage in a HarmonyOS application with pause and seek.", ["media-kit"], []],
  ["EN bluetooth", "Discover Bluetooth Low Energy devices and connect to a GATT peripheral in HarmonyOS ArkTS.", ["connectivity-kit"], []],
  ["EN copy paste", "Add copy and paste of a short text value to the system clipboard in ArkTS.", ["basic-services-kit"], []],
  ["ZH data", "用鸿蒙 ArkTS 做一个购物清单页面，使用关系型数据库离线保存商品和数量，支持新增、修改和删除。", ["arkdata","arkui"], []],
  ["ZH image", "在鸿蒙 ArkTS 中让用户从系统相册选择一张照片，压缩并保存为 JPEG。", ["media-library-kit","image-kit"], []],
  ["ZH auth", "在鸿蒙应用中支持指纹或人脸认证，确认后才能打开设置页面。", ["user-authentication-kit"], []],
  ["ZH share", "在鸿蒙里把一段文本分享给其他应用，弹出系统分享面板。", ["share-kit"], []],
  ["ZH notify exclusion", "在鸿蒙 ArkTS 里每周五下午提醒用户备份，仅发送本地通知，不使用云推送。", ["notification-kit"], ["push-kit"]],
  ["ZH geography", "在鸿蒙应用中读取设备的经纬度，在权限被拒绝时显示提示。", ["location-kit"], []],
  ["ZH uninvolved", "帮我写一封中文邮件，礼貌地改约明天的会议。", [], []],
  ["EN uninvolved", "Add a retry with exponential backoff to my Python API client. ", [], []],
  ["EN Android", "Implement a Jetpack Compose Android page that loads a list from an HTTP API and stores user settings locally.", [], []],
  ["EN React", "This is a Next.js React app. Replace its button styles and keep the existing functionality.", [], []],
  ["EN ambiguous", "Help me make a to-do list that keeps my entries after I quit and restart it.", [], []],
  ["EN explicit notification", "Send a local notification in a HarmonyOS ArkTS app when a timer expires without using push notifications.", ["notification-kit"], ["push-kit"]],
]

test("real-world Kit routing and abstention", async (t) => {
  for (const [label, task, required, excluded] of cases) {
    await t.test(label, () => {
      const result = spawnSync(process.execPath, [cli, "route", `--task=${task}`, "--compose", "--deep"], { encoding: "utf8" })
      assert.equal(result.status, 0, result.stderr)
      const route = JSON.parse(result.stdout)
      if (!required.length) {
        assert.equal(route.routing.relevant, false)
        assert.equal(route.routing.status, "uncertain")
        assert.deepEqual(route.bundle, [])
        return
      }

      assert.equal(route.routing.relevant, true)
      // A conflict offers a recipe without auto-selecting it.
      const kits = route.routing.status === "conflict" ? route.routing.recipes[0].skills : route.bundle
      for (const kit of required) assert.ok(kits.includes(kit), `Expected ${kit} in ${kits}`)
      for (const kit of excluded) assert.ok(!kits.includes(kit), `Excluded ${kit} appeared in ${kits}`)
    })
  }
})

test("direct multi-feature routing preserves every recognized Kit and its references", () => {
  const task = "In my HarmonyOS app, play a local MP4 with pause and seek, and display the current user location on a map."
  const kits = new Set(["media-kit", "map-kit", "location-kit"])
  const result = spawnSync(process.execPath, [cli, "route", `--task=${task}`, "--compose", "--deep"], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  const route = JSON.parse(result.stdout)
  assert.equal(route.routing.status, "multi_kit")
  assert.deepEqual(route.routing.recipes, [])
  assert.equal(route.bundle_source, "direct-kits")
  assert.deepEqual(new Set(route.bundle), kits)
  for (const kit of kits) {
    assert.ok(Object.hasOwn(route.deep_references, kit), `Missing reference results for ${kit}`)
  }
})

test("the location UI recipe requires positive geographic intent", () => {
  function route(task) {
    const result = spawnSync(process.execPath, [cli, "route", `--task=${task}`, "--project", "--compose", "--deep", "--docs", "offline"], { encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  for (const task of [
    "Show the count in an ArkUI toast. Keep the original tasks.",
    "Use a local static collection to display an ArkUI list in HarmonyOS",
  ]) {
    const result = route(task)
    assert.deepEqual(result.bundle, ["arkui"], task)
    assert.ok(result.compositions.every(recipe => recipe.id !== "location"), task)
  }
  for (const task of [
    "Add an ArkUI button that shows the current location of the settings file.",
    "Add an ArkUI button to display the location selected in a local folder picker.",
    "Show the count in an ArkUI toast. Keep the original tasks without getting the user's current location.",
  ]) {
    const result = route(task)
    assert.ok(result.compositions.every(recipe => recipe.id !== "location"), task)
  }
  for (const task of [
    "In a HarmonyOS app, show the user's current location on an ArkUI page and keep it updated.",
    "In a HarmonyOS app, show the user's position on an ArkUI page and keep it updated.",
    "Show the current position on a map and keep it updated in ArkUI.",
    "在鸿蒙 ArkUI 页面获取用户当前位置，并持续刷新经纬度。",
  ]) {
    const result = route(task)
    assert.equal(result.routing.recipes[0]?.id, "location", task)
    assert.ok(result.routing.recipes[0].skills.includes("location-kit"), task)
  }
})
