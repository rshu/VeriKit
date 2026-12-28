import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve } from "node:path"
import { audits, auditSupport } from "./recipe-evidence.mjs"

// Keep the vocabulary here so importing a custom catalog does not register
// any new rules in the router. The generated catalog holds only literals.
const domains = {
  arkdata: ["Persist and query application records or preferences.", "arkdata|preferences|database|persist|persistent|persistence|local data|local storage|restart|restarts|保存|持久化|数据库|首选项|存储|重启"],
  arkts: ["Coordinate asynchronous work and data transformations."],
  "ability-kit": ["Coordinate the application lifecycle and launch or return to an ability."],
  arkui: ["Render interactive controls and bind changes to view state.", "arkui|ui|page|pages|screen|screens|render|display|controls|widget|界面|页面|组件|卡片|展示|显示"],
  "notification-kit": ["Publish, update or cancel a local notification.", "notification|notifications|notificationmanager|reminder|reminders|alerts|通知|提醒"],
  "network-kit": ["Transfer data through a network connection.", "http|https|network|networking|remote|online|upload|download|downloading|uploading|网络|远程|上传|下载|在线"],
  "form-kit": ["Supply content to a service widget and update it.", "widget|widgets|service card|service cards|form kit|FormExtensionAbility|桌面卡片|服务卡片|万能卡片"],
  "core-speech-kit": ["Recognize spoken input.", "speech|recognition|dictation|voice input|transcribe|语音|听写"],
  "media-library-kit": ["Pick or manage assets in the media library.", "gallery|media library|medialibrary|album|albums|photoviewpicker|image picker|pick a photo|pick photos|照片|相册|媒体库|选择图片"],
  "image-kit": ["Decode, inspect, transform or encode images.", "image|images|photo|photos|pixelmap|bitmap|exif|thumbnail|thumbnails|jpeg|png|照片|图片|图像|缩略图|相片"],
  "background-tasks-kit": ["Schedule deferred work or manage a continuous background task.", "background task|background tasks|background work|background playback|background music|background service|background execution|continuous task|workscheduler|backgroundtaskmanager|后台任务|后台播放|长时任务|短时任务"],
  "distributed-service-kit": ["Coordinate work and data between devices.", "cross-device|cross device|devices|device-to-device|distributed|跨设备|多设备|分布式"],
  "camera-kit": ["Configure the camera session, preview and capture.", "camera|camerakit|摄像头|相机|拍照"],
  "map-kit": ["Render a map and place overlays.", "map|maps|mapkit|地图"],
  "location-kit": ["Request device position or subscribe to geographic location updates.", "location|position|gps|gnss|latitude|longitude|geolocation|经纬度|经度|纬度|定位|当前位置|地理位置|用户位置|设备位置"],
  "asset-store-kit": ["Protect sensitive credentials in secure storage.", "credentials|credential|secret|secrets|tokens|token|password|passwords|asset store|密码|凭据|令牌|密钥"],
  "share-kit": ["Send content through the system sharing interface.", "share|sharing|分享|共享"],
  "scan-kit": ["Recognize QR codes or barcodes.", "scan|scanning|qr|barcode|scanner|二维码|条码|扫码|扫一扫"],
  "iap-kit": ["Query products, initiate purchases and handle purchase tokens.", "iap|purchase|purchases|buy|subscription|subscriptions|digital goods|内购|购买|订阅"],
  "account-kit": ["Authenticate the account for a sign-in flow."],
  "app-linking-kit": ["Associate a verified app link with an incoming destination.", "app link|app links|app linking|deep link|deep links|deep linking|domain association|uri scheme|应用链接|深度链接|域名关联"],
  "media-kit": ["Control audio or video playback or recording through the media state machine.", "play|player|playback|avplayer|avrecorder|record|recording|audio|video|播放|播放器|录制|录音|音频|视频"],
  "core-file-kit": ["Read and write file contents through sandbox paths or picked URIs.", "file|files|folder|directory|sandbox|documentviewpicker|cache|cached|caching|upload|download|文件|上传|下载|缓存|沙箱"],
  "avsession-kit": ["Expose playback state and transport commands to system media controls.", "avsession|media session|media sessions|lock screen|system media controls|control center|播放会话|媒体会话|锁屏|控制中心"],
  arkweb: ["Embed web content and connect browser events to the application.", "arkweb|webview|web view|web page|web pages|web component|html|网页|Web组件"],
  "basic-services-kit": ["Use system services such as clipboard or managed transfer operations.", "pasteboard|clipboard|paste|reminderagent|transfer agent|request.agent|download manager|upload manager|system download|basic services|剪贴板|粘贴|下载管理|上传管理|基础服务"],
  "test-kit": ["Automate interaction checks and assertions.", "tests|test|testing|uitest|hypium|verify rendering|测试|验证渲染"],
  "localization-kit": ["Select language resources and format values for a locale.", "localized|localised|localize|localise|translate|translated|translations|system language|localization|i18n|multilingual|multiple languages|locale|翻译|本地化|多语言|语言|国际化"],
  "sensor-service-kit": ["Subscribe to sensor data and derive activity measurements.", "steps|pedometer|sensor|sensors|accelerometer|step count|step counting|gyroscope|计步|步数|传感器|加速度|陀螺仪"],
  "ime-kit": ["Implement keyboard and input method integration.", "ime|keyboard|input method|输入法|键盘"],
  "ipc-kit": ["Send commands or data across process boundaries.", "ipc|rpc|inter-process|interprocess|cross-process|cross process|another process|between processes|remote object|跨进程|进程间|另一个进程"],
  "contacts-kit": ["Select contacts and access address book records.", "contact|contacts|address book|联系人|通讯录"],
}

// These scenarios explicitly include a presentation layer or lifecycle
// contract. Most mined combinations merely co-observed those Kits.
const presentation = new Set([
  "http-fetch-and-render", "service-widget", "image", "arkweb", "basic-services", "test",
  "localization", "distributed-service", "location", "sensor-service", "media-playback",
])
const helpers = {
  arkui: recipe => !presentation.has(recipe.id),
  // Language support and notification launch handling are conditional
  // responsibilities. Merely storing data or publishing a notice needs neither.
  arkts: () => true,
  "ability-kit": recipe => recipe.id !== "deep-linking",
  "media-library-kit": recipe => recipe.id === "file-pick-and-manage",
  "account-kit": () => true,
}

// Permission identifiers are scoped to these existing examples. A different
// API, feature mode, or target SDK can change what is needed.
const prerequisites = {
  "notification-with-action": "Check notification enablement before publishing. Set a launch target for tap actions.",
  "http-fetch-and-render": "Confirm network access and handle request failures before rendering.",
  "voice-input": "Obtain microphone consent for live voice input.",
  "background-task": "Choose the task mode first. Continuous tasks have different requirements from deferred work.",
  "distributed-sync": "Confirm that the selected data store and participating devices support distribution.",
  "camera-capture": "Obtain camera consent before capture. Audio recording can require additional consent.",
  "map-and-location": "Choose the location accuracy and update mode before requesting access.",
  "scan-code": "Check camera consent for live scanning. Scanning a supplied image has different requirements.",
  "in-app-purchase": "Configure products in AppGallery Connect and verify purchase tokens on the server.",
  "deep-linking": "Register inbound URI filters and verify the domain for HTTPS app links.",
  "audio-video-recording": "Select audio or video sources before requesting microphone or camera access.",
  "background-music-player": "Configure the audio playback background mode for a continuous player.",
  "file-pick-and-manage": "Use the URI returned by the picker and respect its access scope.",
}

// Project history is retained as-is. Mined counts are observations, never
// independent implementations, runtime verification or confidence scores.
export function annotate(recipe) {
  if (recipe.lifecycle?.status === "reviewed") return recipe
  const { id, skills, lifecycle } = recipe
  const historical = lifecycle?.status === "validated" && lifecycle.validated?.against_sdk && lifecycle.validated.exemplar
  const optional_kits = skills.filter(kit => helpers[kit]?.(recipe))
  const required_kits = skills.filter(kit => !optional_kits.includes(kit))
  const roles = Object.fromEntries(skills.map(kit => [kit, domains[kit][0]]))
  const requirements = required_kits.flatMap(kit => domains[kit][1] ? [domains[kit][1].split("|")] : [])
  if (!requirements.length || requirements.some(group => group.length > 24)) throw new Error("Invalid requirements for " + id)
  const notes = recipe.notes.replace(" Declare ohos.permission for notifications in module.json5.", " Check notification enablement before publishing.")
  const permissions = [...new Set(notes.match(/ohos\.permission\.[A-Z][A-Z_]+/g) ?? [])]
  const { support: oldSupport, ...base } = recipe
  const result = {
    ...base, notes, roles, required_kits, optional_kits, requirements,
    prerequisites: prerequisites[id] ? [prerequisites[id]] : [], permissions,
    evidence_level: historical ? "historical-example" : "draft",
    routing_tests: { positive: 1, negative: 1 },
  }
  const rule = Object.hasOwn(audits, id) && audits[id]
  if (rule) {
    result.support = auditSupport(result, rule)
    if (!historical) result.evidence_level = "source-audited"
    result.routing_tests.positive++
  } else if (oldSupport && !oldSupport.source_audit) result.support = oldSupport
  return result
}

export function migrate(catalog) {
  return {
    ...catalog,
    description: "Bilingual HarmonyOS feature recipes. Required Kits describe the core operation. Optional helpers are retained only for matching capabilities or prerequisites.",
    provenance: {
      ...catalog.provenance,
      validation: "Bundled routing test counts describe available regression cases. Run the offline audit for current outcomes. Drafts have low confidence. Source audits describe only the recorded interaction and observed SDKs. They do not verify builds or runtime behavior. Historical examples are limited to their recorded SDK. Empty permission or prerequisite lists indicate missing evidence.",
    },
    compositions: catalog.compositions.map(annotate),
  }
}

export const catalogPath = new URL("../dist/compositions/recipes.json", import.meta.url)
export const readCatalog = () => JSON.parse(readFileSync(catalogPath, "utf8"))

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const expected = JSON.stringify(migrate(readCatalog()), null, 2) + "\n"
  if (process.argv[2] === "--write") writeFileSync(catalogPath, expected)
  else if (readFileSync(catalogPath, "utf8") !== expected) {
    throw new Error("Recipe metadata is stale. Run node scripts/recipe-catalog.mjs --write")
  }
}
