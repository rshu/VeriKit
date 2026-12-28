import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))

function references(task, ...kits) {
  const result = spawnSync(process.execPath, [
    cli, "route", `--task=${task}`, "--deep", "--kit", kits.join(","),
  ], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  return Object.fromEntries(Object.entries(JSON.parse(result.stdout).deep_references)
    .map(([kit, refs]) => [kit, refs.map(ref => ref.title)]))
}

test("English HTTPS feed surfaces HTTP and list guides from the Chinese catalog", () => {
  const refs = references(
    "Build a HarmonyOS ArkTS page that fetches a paginated JSON news feed over HTTPS, renders the stories, and supports pull-to-refresh.",
    "network-kit", "arkui",
  )
  assert.equal(refs["network-kit"][0], "使用HTTP访问网络")
  assert.ok(refs.arkui.slice(0, 2).some(title => /list|列表/i.test(title)))
})

test("English TodoList actions retrieve the distinct offline speech and haptic guides", () => {
  const refs = references(
    "In ArkTS, read an overdue task aloud and add a brief haptic pulse on completion.",
    "core-speech-kit", "sensor-service-kit",
  )
  assert.equal(refs["core-speech-kit"][0], "文本转语音")
  assert.match(refs["sensor-service-kit"][0], /振动.*ArkTS/)
})

test("framework and table operations have offline guidance even without a literal title match", () => {
  assert.equal(references("Extend the Hypium suite for two independent IDs", "test-kit")["test-kit"][0], "Test Kit简介")
  for (const request of ["Clear the pending_items table", "Close the ResultSet", "清空数据表中的条目"]) {
    const [guide] = references(request + " (ArkTS)", "arkdata").arkdata
    assert.equal(guide, "通过关系型数据库实现数据持久化 (ArkTS)")
  }
  const refs = references("Persist the visibility toggle, then refresh the online list.", "arkdata", "network-kit")
  assert.equal(refs.arkdata[0], "应用数据持久化概述")
  assert.equal(refs["network-kit"][0], "使用HTTP访问网络")
})

test("offline relational storage prefers its implementation guide over sync", () => {
  const task = "用鸿蒙 ArkTS 做一个购物清单页面，使用关系型数据库离线保存商品和数量，支持新增、修改和删除。"
  const local = references(task, "arkdata").arkdata
  assert.equal(local[0], "通过关系型数据库实现数据持久化 (ArkTS)")

  const sync = references(
    "Use a relational database that syncs data between a HarmonyOS app and the cloud.",
    "arkdata",
  ).arkdata
  assert.ok(sync.some(title => /端云数据同步/.test(title)))
})

test("photo selection and JPEG compression surface their separate SDK guides", () => {
  const refs = references(
    "在鸿蒙 ArkTS 中让用户从系统相册选择一张照片，压缩并保存为 JPEG。",
    "media-library-kit", "image-kit",
  )
  assert.match(refs["media-library-kit"][0], /PhotoPicker组件访问|Picker选择媒体库资源/)
  assert.equal(refs["image-kit"][0], "使用ImagePacker完成图片编码")
})

test("the Preferences implementation guide follows the requested API language", () => {
  for (const language of ["ArkTS", "C++"]) {
    const task = `Implement local persistence with user Preferences in a HarmonyOS ${language} project.`
    const [first] = references(task, "arkdata").arkdata
    assert.equal(first, `通过用户首选项实现数据持久化 (${language === "C++" ? "C/C++" : language})`)
  }
})
