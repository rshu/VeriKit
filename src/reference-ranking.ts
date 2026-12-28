import { rankReferences, type ReferenceDoc } from "@skillcontract/core"
import { lstat, opendir } from "node:fs/promises"
import { join } from "node:path"
import { localizedUI } from "./routing-policy.js"

// A topic in the task can match either language in an SDK document's title.
// The body snippets still contribute lexical evidence for unlisted topics.
const TOPICS = [
  // Worker requests carry public catalog headings. Keep the same topic
  // bridges in foreground discovery, background lookup and cached ranking.
  // Translating supplied prose alone does not require resource access.
  {
    kit: "localization-kit", name: "ResourceManager",
    task: /\b(?:resourceManager|getStringArray|getStringSync|getMediaContent|getRawFileContent|(?:string|language|multilingual|localized|chinese|english|translated) resources?|resource folders?|localized format string|translated (?:seed )?arrays?|locali[sz]e\b.{0,60}\b(?:titles?|labels?|buttons?|captions?|strings?))\b|多语言(?:资源|适配)|资源管理器|字符串资源|本地化资源/i,
    title: /^(?:@ohos\.)?resourceManager\b|多语言适配/i,
  },
  {
    kit: "localization-kit", name: "Intl",
    task: /\b(?:intl\.(?:DateTimeFormat|NumberFormat|Collator)|DateTimeFormat|NumberFormat)\b|时间日期国际化|数字与度量衡国际化/i,
    title: /^(?:@ohos\.)?intl\b|时间日期国际化|数字与度量衡国际化/i,
  },
  {
    kit: "localization-kit", name: "System locale",
    task: /\b(?:getSystemLanguage|getSystemRegion|getSystemLocale|system language|system locale)\b|系统语言与区域|读取系统语言/i,
    title: /^(?:@ohos\.)?i18n\b|系统语言与区域/i,
  },
  {
    kit: "network-kit", name: "HTTP",
    task: /\b(?:https?|rest(?:ful)?|(?:fetch|refresh|load|download)\b[^.?!]{0,30}\bonline)\b|网络请求|访问网络|(?:刷新|加载)在线/i,
    title: /\bhttps?\b|网络请求/i,
  },
  {
    kit: "test-kit", name: "UnitTest",
    task: /\b(?:hypium|unit[ -]?tests?)\b|单元测试/i,
    title: /\b(?:hypium|unittest)\b|单元测试框架/i,
  },
  {
    kit: "test-kit", name: "UiTest",
    task: /\b(?:uitest|ui automation tests?)\b|界面自动化测试|UI测试框架/i,
    title: /\buitest\b|UI测试框架/i,
  },
  {
    kit: "arkui", name: "List",
    task: /\b(?:feed|lists?|scrolling|paginated|pagination|pull[- ]to[- ]refresh)\b|列表|清单|滚动|下拉刷新/i,
    title: /\b(?:list|scroll|refresh)\b|列表|网格|下拉刷新/i,
  },
  {
    kit: "arkdata", name: "RelationalStore",
    task: /\b(?:relational\s*(?:store|database)|sqlite|(?:get)?rdb(?:store)?(?:sync)?|resultset|rdbpredicates|(?:clear|truncate|drop)\s+(?:the\s+)?[a-z_]\w*\s+table|(?:delete from|truncate table|drop table)\s+[a-z_]\w*)\b|关系型数据库|(?:清空|删除)数据表/i,
    title: /\b(?:relational\s*(?:store|database)|sqlite|rdb(?:store)?)\b|关系型数据库/i,
  },
  {
    kit: "arkdata", name: "Preferences",
    task: /\b(?:(?:get|delete)?preferences(?:sync)?|GSKV)\b|用户首选项/i,
    title: /\bpreferences\b|用户首选项/i,
  },
  {
    kit: "media-library-kit", name: "PhotoPicker",
    task: /\b(?:photopicker|photo picker)\b|\b(?:pick|choose|select)(?:\s+\w+){0,3}\s+(?:photos?|images?)\b|相册.{0,12}选择|选择.{0,8}(?:照片|图片)/i,
    title: /\b(?:PhotoPicker|photo picker)\b(?!推荐)|\bPicker\b.{0,8}选择/i,
  },
  {
    kit: "image-kit", name: "JPEG",
    task: /\b(?:jpe?g|image (?:encoding|compression))\b|(?:图片|照片|图像)(?:编码|压缩)/i,
    title: /\b(?:jpe?g|ImagePacker)\b|图片编码|图像编码/i,
  },
  {
    kit: "network-kit", name: "Connectivity",
    task: /\b(?:reachability|netConnection|default network|network (?:connection|availability|listener|status|check|changes?)|wi[- ]?fi|cellular data)\b|网络连接|网络状态/i,
    title: /\b(?:netConnection|net\.connection|network connection)\b|管理网络连接/i,
  },
  {
    kit: "core-speech-kit", name: "TextToSpeech",
    task: /\b(?:read\b[^.?!]{0,55}\baloud|speak|text[ -]?to[ -]?speech|tts)\b|朗读|语音播报|文本转语音/i,
    title: /\b(?:text[ -]?to[ -]?speech|tts)\b|文本转语音|语音合成/i,
  },
  {
    kit: "sensor-service-kit", name: "Vibration",
    task: /\b(?:buzz|haptic\w*|vibrat\w*|startVibration)\b|[振震]动|触觉反馈/i,
    title: /\bvibrat\w*\b|振动/i,
  },
  {
    kit: "telephony-kit", name: "Dialer",
    task: /\b(?:dial(?:l?er)?|place a call|makeCall)\b|拨号|拨打电话/i,
    title: /\b(?:telephony\.call|dial(?:l?er)?|makeCall)\b|拨打电话/i,
  },
  {
    kit: "contacts-kit", name: "Contacts",
    task: /\b(?:contacts?|address book|selectContacts)\b|联系人|通讯录/i,
    title: /\b(?:contact|contacts picker)\b|管理联系人|联系人选择/i,
  },
  {
    kit: "calendar-kit", name: "Calendar events",
    task: /\b(?:calendar|calendarManager|addEvent|editEvent)\b|日程|日历/i,
    title: /\b(?:calendarManager|calendar events?)\b|^日程管理$/i,
  },
  {
    kit: "basic-services-kit", name: "Pasteboard",
    task: /\b(?:clipboard|pasteboard)\b|剪贴板|复制粘贴/i,
    title: /\b(?:clipboard|pasteboard)\b|剪贴板进行复制粘贴/i,
  },
  {
    kit: "core-file-kit", name: "FilePicker",
    task: /\b(?:(?:document|file|folder|directory) ?(?:view)?picker|(?:choose|pick|select) (?:an? |the )?(?:file|folder|directory))\b|选择用户文件|文件选择器/i,
    title: /\b(?:file ?picker|DocumentViewPicker|file\.picker)\b|选择用户文件/i,
  },
  {
    kit: "user-authentication-kit", name: "UserAuth",
    task: /\b(?:userAuth|fingerprint|biometric\w*|face (?:check|scan|unlock))\b|指纹|人脸|发起认证/i,
    title: /\buserAuth\b|发起认证/i,
  },
  {
    kit: "location-kit", name: "Device location",
    task: /\b(?:(?:current|device|gps) location|geoLocationManager|getCurrentLocation)\b|当前位置|获取设备的位置信息/i,
    title: /\b(?:geoLocationManager|getCurrentLocation)\b|获取设备的位置信息/i,
  },
  // Keep guide names alongside module or class names. Background discovery
  // sees the guide heading, while a subsequent offline request sees the API.
  {
    kit: "core-file-kit", name: "File I/O",
    task: /\b(?:(?:read|write|open|close|delete|truncate|append|export|import|save)\b.{0,60}\b(?:files?|folders?|\.txt|\.csv|\.json|\.md)|file (?:access|handle|descriptor|I\/O)|filesDir|fileIo|file\.fs|fs\.(?:open|close|write|read|unlink|mkdir)(?:Sync)?)\b|应用文件访问|读写文件|(?:写入|读取|关闭|删除|打开|追加).{0,12}文件/i,
    title: /^(?:@ohos\.file\.fs\b|应用文件访问)/i,
  },
  {
    kit: "performance-analysis-kit", name: "HiLog",
    task: /\bhilog\b|打印日志/i,
    title: /^(?:@ohos\.hilog\b|使用HiLog打印日志)/i,
  },
  {
    kit: "performance-analysis-kit", name: "HiTraceMeter",
    task: /\b(?:hiTraceMeter|startAsyncTrace|finishAsyncTrace)\b|跟踪性能/i,
    title: /^(?:@ohos\.hiTraceMeter\b|使用HiTraceMeter跟踪性能)/i,
  },
  {
    kit: "notification-kit", name: "NotificationManager",
    task: /\b(?:notificationManager|(?:local|text|publish|cancel|update|send|post)(?:\s+(?:a|an|the|local|system|text|pending|sent|scheduled|existing)){0,4}\s+notifications?|notification (?:permissions?|authorization))\b|(?:发布|取消|更新|请求|本地).{0,8}通知/i,
    title: /^(?:@ohos\.notificationManager\b|发布(?:文本|进度条)类型通知|取消通知|更新通知|请求通知授权)/i,
  },
  {
    kit: "share-kit", name: "SystemShare",
    task: /\b(?:systemShare|(?:system )?share (?:panel|sheet|dialog)|sharing (?:panel|sheet|dialog))\b|分享面板|系统分享/i,
    title: /^(?:systemShare\b|通过分享面板发起分享)/i,
  },
  {
    kit: "image-kit", name: "ImageSource",
    task: /\b(?:imageSource|getImageInfo|decode\b.{0,40}\b(?:icon|pixelmap|image|photo|png|jpe?g)s?)\b|(?:图片|图像)解码|解码.{0,10}(?:图片|图像)/i,
    title: /^(?:Interface\s*\(ImageSource\)|使用ImageSource完成(?:图片|多图对象)解码)/i,
  },
  {
    kit: "arkweb", name: "WebviewController",
    task: /\b(?:webviewController|loadUrl|loadData|onControllerAttached)\b|使用Web组件加载页面/i,
    title: /^(?:Class\s*\(WebviewController\)|@ohos\.web\.webview\b|使用Web组件加载页面)/i,
  },
  {
    kit: "ability-kit", name: "UIAbility",
    task: /\b(?:UIAbility|EntryAbility|onForeground|onBackground|onWindowStageCreate)\b/i,
    title: /^(?:@ohos\.app\.ability\.UIAbility\b|UIAbility组件(?:基本用法|概述|生命周期))/i,
  },
  {
    kit: "arkui", name: "Text",
    task: /\b(?:subtitles?|text (?:component|line|wrapping|overflow|label)|arkui text|textOverflow|ellipsis|maxLines|titles? wrap)\b|文本显示|文本组件|文字截断|文本溢出/i,
    title: /^(?:Text|文本显示\s*\(Text\/Span\))$/i,
  },
  {
    kit: "arkui", name: "Image",
    task: /\b(?:image (?:component|view)|arkui image|display (?:an? |the )?image)\b|显示图片|图片组件/i,
    title: /^(?:Image|显示图片\s*\(Image\))$/i,
  },
]

// Searching the project for source is an instruction, not a Search UI.
export const SEARCH_CONTROL = /\bsearch(?:box|bar|able|ing)?\b(?!\s+(?:(?:the|all|this|existing|our)\s+){0,3}(?:source|code|codebase|repo|repository|files?|workspace|project|icons?)\b)|搜索(?:框|栏|组件|功能|列表|待办)|检索框|(?:添加|实现|支持)搜索(?!图标|代码|源码|文件)/i

// Only ArkUI uses these component aliases. A storage task can mention a
// switch without needing a Toggle page in its ArkData snapshot.
const COMPONENTS = [
  {
    name: "Search",
    task: SEARCH_CONTROL,
    title: /\bsearch\b|搜索框/i,
  },
  {
    name: "Toggle",
    // Preserve "add a switch to the page" without treating "switch to a
    // list" as a request for a Toggle control.
    task: /\b(?:toggle|switch)\b(?!\s+(?:to|from|between|back)\b)|\b(?:a|the|add|insert|create|implement)\s+(?:[\w-]+\s+){0,3}(?:toggle|switch)\b|开关|切换按钮/i,
    title: /\b(?:toggle|switch)\b|切换按钮/i,
  },
  {
    name: "Button",
    task: /\bbuttons?\b|(?<!切换)按钮/i,
    title: /^(?:Button|按钮\s*[（(]Button[）)])$/i,
  },
]
export const ARKTS_TASK = /\barkts\b|\.ets\b/i
// "Native Search control" or "原生组件" alone does not imply a C++ project.
export const NATIVE_TASK = /\bc\+\+|\b(?:ndk|c api|n-api|native[ -]?(?:api|module|code|library|bridge))\b|C语言|原生(?:接口|模块|代码)|\.(?:cpp|cc|cxx|hpp|c)\b/i
export const LEGACY_TASK = /\blegacy[ -]+(?:js|javascript)\b|传统\s*JS|类Web开发范式|\bhml\b/i
const HML = /\bHML\b|类Web开发范式/i
const LOCAL = /\blocal(?:ly)?\b|\boffline\b|本地|离线/i
const SYNC = /\b(?:sync|synchroniz\w*|synchronis\w*|cross[- ]device|cloud)\b|同步|端云|跨设备/i
const DIAGNOSTIC = /\b(?:debug\w*|troubleshoot\w*|faq)\b|调试|常见问题/i

async function directory(path: string): Promise<boolean> {
  return lstat(path).then(info => info.isDirectory(), () => false)
}

// Inspect directory names only, without reading project source or following
// module symlinks. Ambiguous layouts keep the original task's ranking.
async function arktsWorkspace(root: string): Promise<boolean> {
  const modules = [root]
  try {
    let seen = 0
    for await (const entry of await opendir(root)) {
      if (++seen > 64) return false
      if (!entry.isDirectory() || entry.name.startsWith(".") || /^(?:build|oh_modules|node_modules)$/.test(entry.name)) continue
      modules.push(join(root, entry.name))
    }
  } catch {
    return false
  }
  const layouts = await Promise.all(modules.map(async module => {
    const src = join(module, "src")
    const main = join(src, "main")
    if (!await directory(src) || !await directory(main)) return
    const [ets, cpp, js] = await Promise.all(["ets", "cpp", "js"].map(name => directory(join(main, name))))
    return { ets, cpp, js }
  }))
  return layouts.some(layout => layout?.ets) && !layouts.some(layout => layout?.cpp || layout?.js)
}

export async function referenceTaskForWorkspace(task: string, root?: string): Promise<string> {
  // An explicit implementation language wins over incidental file hints.
  const withoutHints = task.replace(/\.(?:ets|cpp|cc|cxx|c|hpp)\b/gi, " ")
  if (ARKTS_TASK.test(withoutHints) || NATIVE_TASK.test(withoutHints) || LEGACY_TASK.test(withoutHints)) return withoutHints
  // "ArkTS" is ignored by both lexical queries and article keywords. It
  // influences variant selection only, never the task or feedback identity.
  if (!root || ARKTS_TASK.test(task) || NATIVE_TASK.test(task)) return task
  return await arktsWorkspace(root) ? task + " ArkTS" : task
}

function topicsFor(task: string, kit?: string) {
  return TOPICS.filter(topic => (!kit || topic.kit === kit) && topic.task.test(task))
}

function requiredTopics(task: string, kit?: string) {
  return [...topicsFor(task, kit), ...(kit === "arkui" ? COMPONENTS.filter(t => t.task.test(task)) : [])]
}

// Coverage is per Kit. A missing control in ArkUI must not invalidate a
// complete ArkData projection, nor can another Kit's List guide fill the gap.
export function missingReferenceTopics(task: string, kit: string, references: readonly { title: string }[]) {
  return requiredTopics(task, kit).filter(topic => !references.some(ref => topic.title.test(ref.title))).map(topic => topic.name)
}

// Prefer the top match for each requested topic before spending a small
// retrieval budget on additional pages about the same topic.
export function prioritizeReferenceTopics<T extends { title: string }>(
  task: string, kit: string | undefined, ranked: T[],
) {
  let topics = requiredTopics(task, kit)
  if (topics.length < 2) return ranked
  const first = new Set<T>()
  for (const ref of ranked) {
    const remaining = topics.filter(topic => !topic.title.test(ref.title))
    if (remaining.length < topics.length) first.add(ref)
    topics = remaining
    if (!topics.length) break
  }
  return [...first, ...ranked.filter(ref => !first.has(ref))]
}

export function sharesReferenceTopic(task: string, title: string, kit?: string): boolean {
  return topicsFor(task, kit).some(topic => topic.title.test(title)) ||
    (kit === "arkui" && COMPONENTS.some(topic => topic.task.test(task) && topic.title.test(title)))
}

export function rankTaskReferences(task: string, refs: ReferenceDoc[], limit: number, kit?: string) {
  const topics = topicsFor(task, kit)
  const components = kit === "arkui" ? COMPONENTS.filter(topic => topic.task.test(task)) : []
  const languageResources = (kit === "localization-kit" || kit === "arkui") && localizedUI(task)
  const arkts = ARKTS_TASK.test(task)
  const native = NATIVE_TASK.test(task)
  const legacy = LEGACY_TASK.test(task)
  const localOnly = (LOCAL.test(task) || topics.some(t => t.name === "RelationalStore")) && !SYNC.test(task)
  const diagnostic = DIAGNOSTIC.test(task)
  // These terms describe the SDK or API language, not what to retrieve.
  const query = task.replace(/\b(?:harmonyos|openharmony|arkts|deveco)\b|鸿蒙|\.ets\b/gi, " ")
  const lexical = rankReferences(query, refs, { topK: refs.length, minScore: 0.00005 })
  const byPath = new Map(lexical.map(({ path, score }) => [path, score]))

  const candidates = refs.map(({ path, title, snippet }) => {
    const titleMatches = topics.filter(({ title: pattern }) => pattern.test(title)).length
    // A direct title match should outrank incidental snippet overlap.
    let score = (byPath.get(path) ?? 0) + 1.1 * titleMatches
    // Overviews can help with general requests. They do not count as
    // covering a specific API when we check for missing reference topics.
    if (kit === "test-kit" && topics.length && title === "Test Kit简介") score += 0.5
    if (kit === "arkdata" && !topics.length && title === "应用数据持久化概述" &&
        /\b(?:persist(?:ence|ed|ing)?|saved (?:data|tasks?|records?|items?|settings?))\b|持久化|已保存/.test(query.toLowerCase())) score += 0.5
    // A specific control takes priority over the surrounding list or screen.
    if (components.some(topic => topic.title.test(title))) score += 2.2
    if (languageResources && /多语言(?:适配|支持)/.test(title)) score += 1.1
    if (arkts !== native) {
      if (arkts ? NATIVE_TASK.test(title) : ARKTS_TASK.test(title)) score *= 0.2
      else if (arkts ? ARKTS_TASK.test(title) : NATIVE_TASK.test(title)) score *= 1.25
    }
    if (kit === "arkui" && HML.test(title + " " + snippet) !== legacy) score *= 0.2
    if (localOnly && SYNC.test(title)) score *= 0.2
    if (titleMatches && !diagnostic && DIAGNOSTIC.test(title)) score *= 0.65
    return { path, title, score }
  }).sort((a, b) => b.score - a.score)

  const best = candidates[0]?.score ?? 0
  if (!best) return []
  return prioritizeReferenceTopics(task, kit, candidates)
    .slice(0, limit)
    .map(ref => ({ ...ref, score: Number((ref.score / best).toFixed(4)) }))
    .filter(ref => ref.score > 0)
}
