// Match the native language markers in reference-ranking.ts. A request for
// a native UI control alone is still a valid ArkUI task.
const nativeTask = /\bc\+\+|\b(?:ndk|c api|n-api|native[ -]?(?:c|api|module|code|library|bridge))\b|C语言|原生(?:接口|模块|代码)|\.(?:cpp|cc|cxx|c|h|hh|hpp|hxx)\b/i

// Keep these hints specific to the chosen Kits. A compile target alone cannot
// establish whether a newer API is available on every supported device.
export function implementationGuidance({ task, bundle, selected_kits, workspace_sdk, routing }) {
  if (routing?.relevant === false || ["conflict", "clarify", "uncertain"].includes(routing?.status)) return ""
  if (typeof task !== "string" || nativeTask.test(task)) return ""
  const kits = new Set(selected_kits ?? bundle)
  const minimum = Number.parseInt(workspace_sdk?.minimum_api, 10)
  const compile = Number.parseInt(workspace_sdk?.compile_api ?? workspace_sdk?.api_version, 10)
  if (minimum < 12 || compile < 12) return ""
  const supported = Number.isFinite(minimum) ? minimum : 12
  const hints = []

  if (kits.has("network-kit") && /connectivity|network (?:connection|change|listener|status)|default net|netconn|offline|网络连接|网络状态|监听网络|断网|离线/i.test(task)) {
    hints.push("NetConnection.register(callback) and unregister(callback) return void. Handle callback errors and unregister on teardown.")
  }
  if ((kits.has("accessibility-kit") || kits.has("arkui")) && /screen[ -]?reader|accessibility|无障碍|读屏/i.test(task)) {
    hints.push([
      "For a single screen-reader stop, use accessibilityGroup(true), accessibilityText for the label and state, and accessibilityDescription for the action hint.",
      supported >= 13 ? "" : "accessibilitySelected requires API 13.",
      supported >= 23 ? "" : "accessibilityStateDescription requires API 23.",
    ].filter(Boolean).join(" "))
  }
  if (kits.has("notification-kit") && /publish|send|enable|permission|reminder|发布|发送|权限|授权|提醒/i.test(task)) {
    hints.push("In try/catch, await notificationManager.isNotificationEnabled(). If disabled, await notificationManager.requestEnableNotification(uiAbilityContext) on a user action. Publish only after success.")
  }
  if (kits.has("calendar-kit") && /editEvent|draft|editor|草稿|编辑日程/i.test(task)) {
    hints.push("For a user-confirmed draft, await calendarManager.getCalendarManager(context).editEvent(event). A positive ID means saved, a negative ID means canceled. This flow needs no direct calendar read/write permissions.")
  }
  if (kits.has("arkdata") && /relational|\brdb\b|resultset|关系型|结果集/i.test(task)) {
    hints.push("Use named imports { relationalStore } from '@kit.ArkData' and { common } from '@kit.AbilityKit'. Type RdbStore and ResultSet explicitly, catch database errors and close each ResultSet in finally.")
  }
  if (kits.has("arkdata") && /preferences|首选项/i.test(task)) {
    hints.push("Catch synchronous Preferences errors as well as flush failures. Await flush() after writes.")
  }
  if (kits.has("core-file-kit") && /export|file write|accessSync|delete file|导出|写入文件|删除文件/i.test(task)) {
    hints.push("Check the boolean returned by fileIo.accessSync(path) and handle exceptions separately. Close opened files in finally.")
  }
  if ((kits.has("localization-kit") || kits.has("arkweb") || kits.has("core-file-kit")) &&
      /locali[sz]e|resources?|getString|本地化|多语言|资源/i.test(task)) {
    hints.push("For strings outside ArkUI widgets, use resourceManager.getStringSync(resource.id) or await resourceManager.getStringValue(resource.id) in try/catch.")
  }
  if (kits.has("localization-kit") && /DateTimeFormat|time format|时间格式|格式化时间/i.test(task) && supported < 20) {
    hints.push("For the default locale use new Intl.DateTimeFormat(undefined, options). getSystemLocaleInstance requires API 20.")
  }
  if (kits.has("performance-analysis-kit") && /trace|追踪|跟踪/i.test(task) && supported < 19) {
    hints.push("hiTraceMeter.startAsyncTrace requires API 19. On earlier releases pair startTrace(name, id) with finishTrace(name, id) in finally.")
  }
  if (kits.has("core-speech-kit") && /textToSpeech|\btts\b|朗读|语音合成/i.test(task)) {
    hints.push("Catch synchronous speak() errors. Call stop() and shutdown() on engine teardown.")
  }
  if (kits.has("image-kit") && /imagesource|pixelmap|getmediacontent|图片解码/i.test(task)) {
    hints.push("Catch media load and decode failures. Release owned ImageSource and PixelMap instances in finally when no longer needed.")
  }
  if (!hints.length) return ""
  if (kits.has("arkui") && ["arkdata", "notification-kit", "calendar-kit", "core-file-kit", "image-kit"].some(kit => kits.has(kit))) {
    hints.push("In ArkUI components, check this.getUIContext().getHostContext() for undefined.")
  }
  return (minimum >= 12 ? "ArkTS guidance. " : "ArkTS guidance (API 12+). ") + hints.slice(0, 3).join(" ")
}
