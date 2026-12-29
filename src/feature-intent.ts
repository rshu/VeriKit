import { legacyModuleKits } from "../integrations/kit-module-aliases.js"

import { actionEvidence, dataTransform, type Evidence } from "./capabilities.js"

declare const VERIKIT_SYMBOLS: Readonly<Record<string, string>>
// Injected from the local catalog at build time. Direct source runs without
// the generated table still support explicit Kits and ordinary capabilities.
const symbols: Readonly<Record<string, string>> = typeof VERIKIT_SYMBOLS === "undefined" ? {} : VERIKIT_SYMBOLS

// A short follow-up often contains an API name or control but too few terms
// to match a catalog sentence. Only use these signals in a platform context.
// Keep each turn independent so switching topics needs no session reset.
const CAPABILITY: ReadonlyArray<[string, RegExp]> = [
  ["arkts", /@Concurrent\b|\b(?:taskpool\.\w+|ThreadWorker|Sendable|ArkTSUtils)\b|线程池/i],
  ["account-kit", /\b(?:huawei id|huawei account|loginWithHuaweiID)\b|华为(?:账号|帐号)(?:登录|一键登录|授权)/i],
  ["asset-store-kit", /\b(?:assetStore|asset store|secure token storage)\b|关键资产存储/i],
  ["weather-service-kit", /\b(?:weather (?:api|data|service|widget|forecast)|(?:rain|hourly|precipitation) forecast|precipitation|rainfall)\b|\b(?:rain|snow)\b[^?]{0,200}\bforecast\b|天气预报|降水预报/i],
  ["map-kit", /\b(?:MapComponent|map marker|map pin)\b|(?:在地图上|地图中).{0,22}(?:选择|长按|标记|选点)/i],
  ["location-kit", /\b(?:geo[- ]?fenc(?:e|ing)|geoLocationManager)\b|地理围栏/i],
  ["arkui", /\b(?:XComponent|TextInput|ForEach|LazyForEach|AppStorage|ListItem|TextPicker|DatePicker|RefreshComponent|NavPathStack|Navigation)\b/],
  ["scan-kit", /\b(?:qr[- ]?codes?|barcode|scanBarcode|scanCore|scanKit)\b|扫码(?!页|界面|按钮|逻辑)|扫描(?:二维|条形)码/i],
  ["media-library-kit", /\b(?:photoViewPicker|photoAccessHelper|photo (?:picker|library)|image picker|(?:choose|pick|select)\b[^.?!]{0,50}\bgallery)\b|系统相册|图片选择器/i],
  ["audio-kit", /\b(?:audioCapturer|audioRenderer|audioManager|microphone input|PCM (?:audio|recording))\b|音频采集|麦克风录音/i],
  ["media-kit", /\b(?:avplayer|avrecorder|media\.createAVPlayer)\b/i],
  ["user-authentication-kit", /\b(?:fingerprint|face|biometric) (?:login|authentication|verification|unlock)\b|\bauthenticate\b[^.!?]{0,50}\b(?:fingerprint|biometrics?)\b|指纹(?:登录|认证|解锁)|人脸认证/i],
  ["connectivity-kit", /\b(?:ble (?:scan|device|advertis\w+|peripheral)|bluetooth (?:scan|pairing|low energy)|gatt)\b|蓝牙(?:扫描|配对)|低功耗蓝牙/i],
  ["core-vision-kit", /\b(?:ocr|textRecognition|faceDetector)\b|文字识别|人脸检测/i],
  ["arkdata", /\b(?:relationalStore|rdbStore|resultSet|RDB|relational database|getPreferences|deletePreferences|(?:clear|truncate|drop) (?:the )?\w+ table|preferences (?:key|value|writes?|store|file)|(?:use|using|with|in|saved|to) preferences)\b|首选项|关系型数据库/i],
  ["basic-services-kit", /\b(?:clipboard|pasteboard|getSystemPasteboard)\b|剪贴板/i],
  ["network-kit", /\b(?:default network|webSocket|createWebSocket|network (?:listener|connection|check|availability|changes?|callbacks?)|check (?:the )?connectivity|getDefaultNet|createNetConnection|netAvailable|netLost)\b|默认网络|监听网络|网络连接变化/i],
  ["accessibility-kit", /\b(?:accessibility (?:extension|service|ability|manager|events?)|screen[- ]reader (?:service|status|enabled)|accessibilityExtensionAbility)\b|无障碍(?:扩展|服务|能力)|读屏服务|屏幕朗读服务/i],
  ["core-file-kit", /\b(?:filesDir|documentViewPicker|(?:missing|truncate) file|file (?:handles?|descriptors?|writes?|operations?)|(?:app(?:'s)?[- ]?)?private files? (?:directory|folder)|(?:truncate|unlink|delete|remove)\w* (?:the |an? |existing )*(?:files?|[\w.-]+\.txt))\b|应用沙箱|文件句柄|写入文件/i],
  ["test-kit", /\b(?:hypium|uitest|(?:unit|ui automation|integration) tests?)\b|单元测试|界面自动化测试/i],
  ["share-kit", /\b(?:share (?:panel|sheet|dialog)|systemShare|ShareController)\b|系统分享面板/i],
  ["sensor-service-kit", /\b(?:vibrator|(?:start|stop)Vibration|vibration(?:s)?)\b|振动反馈|震动反馈/i],
  ["performance-analysis-kit", /\b(?:hiLog|hiTraceMeter|hiAppEvent|hiDumper)\b/i],
  ["notification-kit", /\b(?:notificationManager|NotificationRequest|publishNotification)\b|本地(?:文本)?通知|通知权限/i],
  ["ability-kit", /\b(?:UIAbility|EntryAbility|AbilityStage|onForeground|onBackground)\b/i],
  ["arkweb", /\b(?:ArkWeb|WebviewController|WebviewControllerHandler|javaScriptProxy)\b/i],
  ["calendar-kit", /\b(?:editEvent|calendarManager|calendar (?:draft|event))\b|日历事件|日程编辑/i],
  ["core-speech-kit", /\b(?:textToSpeech|speechRecognizer|speech synthesis|text-to-speech)\b|语音合成|语音识别|语音速记|语音转文字|语音听写/i],
  ["image-kit", /\b(?:imageSource|pixelMap|createImageSource|getImageInfo|imagePacker|(?:compress|resize|crop) (?:an? )?(?:image|photo))\b|(?:图片|照片|图像).{0,14}(?:压缩|裁剪|缩放|解码)/i],
]

const CONTROLS = /\b(?:buttons?|dialogs?|arkui (?:text|row|list|column|switch|toggle)|page (?:appears|disappears)|search (?:results?|matches)|search (?:bar|box|field)|text (?:input|field)|textinput|selector|(?:status|offline|online|count|warning) badge|subtitle|(?:add|insert|show|display) (?:an? )?[^.?!]{0,30}\bswitch|(?:show|display) [^.?!]{0,55}\b(?:message|error|warning|toast|badge)|(?:row|list item) (?:taps?|swipes?)|(?:enabled|disabled) state|aboutToDisappear|aboutToAppear)\b|按钮|搜索框|输入框|提示框|对话框|副标题|(?:做|实现|创建|添加|新增).{0,14}(?:页面|界面)/i
const RENDER = /\b(?:show|display|render)\b[^.?!]{0,85}\b(?:side by side|next to|below|above|under|on screen|in the page|unavailable|failed)\b|\b(?:font size|rounded corners|wrap to (?:\w+ )?lines|centered vertically)\b|在.{0,10}下方显示/i
// "Search" can also be a source lookup or a data operation. Require an
// ArkUI component request or a placement instruction in the same clause.
const SEARCH_COMPONENT = /\b(?:add|insert|use|create|render|implement|place) (?:an? |the )?arkui search(?=[(.,;!?]|$| (?:component|control|to|with|in|on|above|below|under)\b)/i
const SEARCH_PLACEMENT = /\b(?:add|insert|place|position|put|show|display|render) (?:(?!(?:and|then)\b)[\w-]+ ){0,6}search (?:bar |box |field |control )?(?:(?:directly|just|right|immediately) )?(?:above|below|under|at (?:the )?(?:top|bottom) of) (?:[\w-]+ ){0,3}list\b|列表(?:上方|下方|顶部|底部)(?:添加|新增|放置|显示)搜索/i
const CHECKBOX_FILTER = /\bcheck ?box(?:es)? (?:to|that) filters?\b|\bfilter\b[^.?!]{0,45}\b(?:with|using) (?:an? |the )?check ?box(?:es)?\b|复选框(?:筛选|过滤)/i
const DATA_ONLY = /\b(?:save|remember|persist|restore|store)\b[^.!?]{0,65}\b(?:preferences|setting|selection|switch|filter|check ?box)\b|保存.{0,10}设置/i
const COPY_ONLY = /^(?:please\s+)?(?:locali[sz]e|translate|provide translations|(?:update|change|edit) (?:only )?(?:the )?translated)\b|^(?:用.{0,16})?(?:本地化|翻译)/i

export function featureKits(task: string, localized: boolean, bundled: boolean) {
  const kits = new Set<string>()
  const evidence: Evidence[] = []
  const copyOnly = localized && COPY_ONLY.test(task) && !/\b(?:also|then) (?:add|implement|create)\b|同时(?:添加|实现)/i.test(task)
  if (localized) kits.add("localization-kit")
  const calls = new Set<string>()
  if (copyOnly) return { kits: [...kits], calls, evidence }
  if (/\b(?:on|in) (?:the |this )?(?:page|screen)\b/i.test(task) && /\b(?:show|display|render)\b/i.test(task)) kits.add("arkui")
  // Constraints describe existing behavior. They do not request new integrations.
  const action = task
    .replace(/\bread[ -]aloud (?=(?:button|toggle|switch|icon)\b)/gi, " ")
    .replace(/\b(?:turn off|disable|mute) (?:the )?(?:vibration|haptic) feedback when\b/gi, " ")
    .replace(/(?:点击|按下|轻触)(?:已有|该)?按钮(?:后|时)/g, " ")
    .replace(/\b(?:on|after) (?:an? |the )?(?:existing )?button (?:tap|click|press)\b/gi, " ")
  if (bundled) {
    for (const [, name, member] of action.matchAll(/\b([A-Za-z]\w+)\b(\.\w+)?/g)) {
      if (!Object.hasOwn(symbols, name)) continue
      kits.add(symbols[name])
      if (member) calls.add(symbols[name])
    }
    for (const [module] of action.matchAll(/@(?:ohos|system|hms)(?:\.\w+)+/g)) {
      const owner = legacyModuleKits.get(module)
      if (owner) kits.add(owner)
    }
  }
  for (const kit of kits) {
    if (kit !== "localization-kit" || !localized) evidence.push({ kit, source: "api", reason: "SDK symbol or module" })
  }
  for (const [kit, cue] of CAPABILITY) if (cue.test(action)) kits.add(kit)
  for (const fact of actionEvidence(action)) {
    kits.add(fact.kit)
    evidence.push(fact)
  }
  const storeSetting = kits.has("arkdata") && DATA_ONLY.test(action) && !/\b(?:add|create|show|display)\b/i.test(action)
  const searchControl = SEARCH_COMPONENT.test(action) || SEARCH_PLACEMENT.test(action)
  const checkboxFilter = CHECKBOX_FILTER.test(action) && (!storeSetting ||
    /(?:^|[.?!,] |\b(?:and|then) )(?:please )?(?:filter|use|implement)\b/i.test(action))
  if (searchControl || checkboxFilter || (!storeSetting && (CONTROLS.test(action) || RENDER.test(action)))) kits.add("arkui")
  if (!dataTransform(action) && /\b(?:show|hide) (?:every|each|all|matching|filtered) rows?\b/i.test(action)) kits.add("arkui")
  return { kits: [...kits], calls, evidence }
}

// Avoid attaching unrelated helpers just because a recipe title contains
// 'edit', 'local', 'resources', or 'background'.
const RECIPE_DOMAIN: ReadonlyArray<[string, RegExp]> = [
  ["ime-kit", /\b(?:keyboard|input method|ime)\b|输入法|键盘/i],
  ["contacts-kit", /\b(?:contacts?|address book)\b|联系人|通讯录/i],
  ["scan-kit", /\b(?:scanner|qr|barcode|scan(?:ning)?)\b|扫码|扫描|条码|二维码/i],
  ["image-kit", /\b(?:images?|photos?|pictures?|imagekit|imageSource|bitmaps?|pixelMaps?|exif|jpe?g|png|webp|thumbnails?)\b|图片|图像|照片|相片|相册|缩略图/i],
  ["core-file-kit", /\b(?:files?|corefilekit|fileIo|filesDir|documentViewPicker|(?:up|down)load\w*|cache\w*|folders?|directory|sandbox)\b|文件|读写|目录|沙箱|上传|下载|缓存/i],
  ["arkweb", /\b(?:arkweb|webview\w*|web (?:page|component|view)|html)\b|网页|Web组件/i],
  ["arkdata", /\b(?:arkdata|preferences|databases?|relationalStore|rdb|persist\w*|local (?:storage|data)|save\w*|stor(?:e|ing) data|restarts?)\b|持久化|保存|存储|首选项|数据库|重启/i],
  ["network-kit", /\b(?:network(?:ing)?|https?|websockets?|(?:up|down)load\w*|(?:remote|online) (?:files?|content|data|resources?|assets?))\b|网络|上传|下载|在线|远程/i],
  ["media-library-kit", /\b(?:media ?library|gallery|albums?|photos?|pictures?|photoViewPicker|image picker)\b|媒体库|相册|照片|选择图片/i],
  ["notification-kit", /\b(?:notifications?|notificationManager|reminders?|alerts?)\b|通知|提醒/i],
  ["sensor-service-kit", /\b(?:sensors?|accelerometer|gyroscope|vibration|vibrator|pedometer|steps?)\b|传感器|加速度|陀螺仪|振动|计步/i],
  ["form-kit", /\b(?:widgets?|form ?kit|FormExtensionAbility|service cards?)\b|服务卡片|桌面卡片|万能卡片/i],
  ["background-tasks-kit", /\b(?:background (?:tasks?|work|services?|execution|playback|music)|continuous tasks?|workScheduler|backgroundTaskManager)\b|后台任务|后台播放|长时任务|短时任务/i],
]

export function supportsDomains(task: string, kits: string[]): boolean {
  return RECIPE_DOMAIN.every(([kit, cue]) => !kits.includes(kit) || cue.test(task))
}
