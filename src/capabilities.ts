// A capability can require several independent actions. Keep the evidence
// attached to its owner so a recipe cannot silently drop a requested action.
export type Evidence = {
  kit: string
  source: "action" | "semantic" | "api" | "explicit" | "workspace" | "prerequisite" | "recipe" | "catalog" | "feedback"
  reason: string
  for?: string
}

type Action = [kit: string, role: string, ...conditions: RegExp[]]
const ACTIONS: Action[] = [
  ["arkui", "reorder or swipe a list item", /\b(?:drag(?:ging)?|long[- ]press(?:ing)?|swip(?:e|ing))\b.{0,42}\b(?:row|item|cell|list|card)\b|拖动排序|上下拖拽|长按拖动/i],
  ["arkui", "present an interactive view", /\b(?:new arkui (?:view|page|screen)|add (?:an? |the )?(?:\w+ )?badge|arkui (?:view|layout|component))\b|(?:顶部|底部|页面|最后一行|列表).{0,14}(?:新增|显示|加一|展示).{0,18}(?:动画|标签|按钮|文字|进度|图标|状态)/i],
  ["arkts", "move computation to a task pool", /\btaskpool\b|任务池|线程池/i],
  ["core-file-kit", "select or write a document", /文档选择器|系统文件选取|应用私有目录|沙箱目录|(?:读写|写入|导入|导出).{0,8}文件/i],
  ["core-vision-kit", "extract printed text from an image", /\b(?:recogniz\w*|extract|read|detect)\b.{0,55}\b(?:print(?:ed)?|text|words|letters|caption|characters)\b|文字识别|识别文字/i, /\b(?:image|bitmap|photo|picture|camera|printed|scan|pixelmap)\b|图片|图像|照片|印刷体|相机/i],
  ["core-vision-kit", "recognize text", /文字识别|识别文字/i],
  ["core-speech-kit", "speak the supplied text", /\bspeak\b.{0,48}\b(?:text|title|contents?|message|description|tasks?|result)\b|\b(?:text|title|message) (?:spoken|voiced)\b/i],
  ["push-kit", "register for remote messages", /\b(?:push token|cloud push|remote push|push notification service|device push token)\b|推送令牌|远程推送|推送服务/i],
  ["background-tasks-kit", "continue processing in the background", /后台(?:持续|连续|长时)任务|后台持续运行|后台继续播放/i],
  ["arkweb", "embed a browser component", /\b(?:using|in|via|embed|with) (?:an? |the )?(?:ark)?web component\b|(?:嵌入|使用)网页组件/i],
  ["localization-kit", "format data according to the device locale", /(?:当前|系统|本机)(?:语言|地区|区域).{0,18}(?:时间|货币|日期|数字)/],
  ["sensor-service-kit", "give tactile feedback", /\b(?:short vibration|(?:trigger|start|play) haptics|vibrating|vibrates)\b|短震|震一下|震两次|轻震|振一下|振两次/i],
  ["basic-services-kit", "read or write the system clipboard", /\b(?:clipboard|pasteboard)\b|剪贴板|粘贴板/i],
  ["arkdata", "read local preferences", /\b(?:from|via|use|using|through|to|into|in) (?:the )?(?:arkdata )?preferences\b/i],
  ["user-authentication-kit", "verify the device owner", /\b(?:device|lock screen|system) (?:pin|passcode|password)\b|\bpin (?:check|verification|auth(?:entication)?)\b|锁屏密码|设备密码/i],
  ["arkweb", "embed web content", /\b(?:javascript bridge|js bridge|(?:embed(?:ded)?|open|load|create|add) (?:an? |the )?web ?(?:page|view))\b|(?:内嵌|嵌入|加载|打开).{0,20}网页|(?:JS|JavaScript)\s*桥/i],
  ["asset-store-kit", "store or retrieve credentials", /\b(?:secure (?:credential|token|secret) (?:storage|store|vault)|credential vault)\b|安全(?:凭据|令牌|密钥)存储|关键资产/i],
  ["form-kit", "update a home screen widget", /\b(?:home[- ]screen widget|FormExtensionAbility|formProvider)\b|(?:桌面|服务|万能)卡片/i],
  ["connectivity-kit", "discover wireless devices", /\b(?:bluetooth|ble)\b|蓝牙/i, /\b(?:discover\w*|scan\w*|advertis\w*|uuid|pair\w*)\b|查找|发现|搜索|广播|扫描|配对/i],
  ["map-kit", "plan a route on a map", /\b(?:walking|driving|cycling|transit) (?:directions?|route)\b|(?:步行|驾车|公交|骑行)(?:路线|路径|导航)|路线规划/i],
  ["arkui", "handle gestures", /\b(?:pinch[- ]to[- ]zoom|(?:swipe|drag|pan|zoom|tap|long[- ]press) gestures?|gesture detector)\b|(?:拖拽|缩放|滑动|长按)手势|双指缩放/i],
  ["scan-kit", "process a code", /\b(?:qr(?:s)?|barcode|code scanner|scan a code)\b|二维码|条形码|扫码(?!页|界面|按钮|逻辑)/i],
  ["arkdata", "persist structured data", /\b(?:sqlite|rdb|relational database|relationalStore|rdbStore)\b|关系型?数据库/i],
  ["arkdata", "persist a setting", /\b(?:getPreferences|preferences (?:key|store|file)|(?:using|in|with) (?:arkdata )?preferences)\b|首选项|偏好设置/i],
  ["notification-kit", "post or update a system notification", /\b(?:notificationManager|local notifications?|notification (?:permission|bar))\b|通知栏|发布通知|进度通知|通知权限/i],
  ["connectivity-kit", "manage Wi-Fi", /\b(?:wi[- ‑]?fi|ssid|wlan)\b/i, /\b(?:ssid|switch|radio|scan|enabled|enable|turn on|turn off)\b|开关|开启|扫描|热点/i],
  ["network-kit", "use network reachability or transport", /\b(?:wi[- ‑]?fi|cellular (?:data|network)|netconnection|default network)\b|移动数据|蜂窝网络|无线局域网/i, /\b(?:https?|online|download|upload|reachability|connection|request|fetch)\b|联网|上网|下载|上传|网络连接|请求/i],
  ["network-kit", "transfer data over HTTP", /\bhttps? (?:responses?|errors?|failures?|headers?)\b|\b(?:fetch\w*|download\w*|upload\w*|post|send|load\w*|call|retrieve)\b[^.?!]{0,65}\bhttps?\b|\bhttps?\b.{0,32}(?:请求|下载|上传|获取|取回)|(?:下载|上传|获取|请求).{0,32}\bhttps?\b/i],
  ["pdf-kit", "open a PDF document", /\bpdf\b/i, /\b(?:preview|open|render|display|view)\b|预览|打开|阅读|展示/i],
  ["core-speech-kit", "synthesize speech", /\b(?:read\b[^.?!]{0,55}\baloud|speak (?:the|each|this)|spoken playback|text to speech|tts)\b|念出|语音播报|(?<!屏幕)朗读(?!屏幕|按钮|开关|图标|控件)/i],
  ["sensor-service-kit", "provide haptic feedback", /\b(?:buzz(?:es)?|vibrate|haptic (?:pulse|feedback)|vibrate briefly)\b|(?:振动|震动)(?:一下|一次|提醒)|触觉反馈/i],
  ["user-authentication-kit", "verify the user", /\b(?:face|fingerprint|biometric)\s+(?:check|scan|verification|auth(?:entication)?|unlock)\b|\bverify\b.{0,36}\bfingerprint\b|指纹(?:验证|校验|识别)|人脸验证/i],
  ["contacts-kit", "select or read contacts", /\b(?:phone contacts|contact picker|address book|(?:read|pick|choose|select|search)\b[^.?!]{0,38}\bcontacts?)\b|通讯录|联系人选择|选择联系人/i],
  ["telephony-kit", "open the dialer", /\b(?:dialer|dialler|dial (?:the|a|this)|place a call)\b|拨号(?:盘|界面|器)|拨打电话/i],
  ["core-file-kit", "pick a file or directory", /\b(?:document picker|file picker|folder picker|directory picker|(?:choose|pick|select)\b(?:[^.?!;\n]|\.(?=\w)){0,46}\b(?:files?|folder|directory)|export\b[^.?!]{0,45}\b(?:file|folder|directory)|(?:folder|directory|file) (?:I |you )?(?:choose|pick|select))\b|文件选择器|选择.{0,8}(?:文件|目录)|另存为/i],
  ["media-library-kit", "pick a photo", /\b(?:pick|select|choose)\b[^.!?]{0,32}\b(?:photos?|pictures?)\b|(?:选择|选取|挑选).{0,10}(?:照片|相片)/i],
  ["image-kit", "process an image", /\b(?:crop|resize|compress|resample|encode|decode)\b|裁剪|裁切|裁成|压缩|缩放|解码|编码为/i, /\b(?:photos?|images?|pictures?|jpe?g|png|webp|thumbnail|pixelmap)\b|图片|图像|照片|缩略图/i],
  ["localization-kit", "read a packaged resource", /\b(?:bundled|packaged|resourceManager)\b|内置资源|资源管理器/i, /\b(?:getMediaContent|imageSource|createImageSource|getRawFileContent)\b/i],
  ["localization-kit", "format regional values", /\b(?:locale|system language|regional)\b|系统语言|区域设置|本地语言/i, /\b(?:format\w*|currency|date|time)\b|格式化|货币|日期|时间/i],
  ["localization-kit", "adapt app copy to the system language", /(?:手机|系统|设备|语言).{0,16}(?:中文|英语|英文|日语|日文|韩语|法语|德语|西班牙语)/, /应用名|标题|文案|字符串|界面|标签/],
  ["calendar-kit", "read or change the system calendar", /\b(?:system|default|phone(?:'s)?) calendar\b|(?:系统|手机|默认)日历|写入日历/i],
  ["map-kit", "render a map", /\b(?:map (?:pin|marker|view)|(?:show|render|display|embed) (?:an? |the )?(?:interactive |small |mini )?map)\b|小地图|地图(?:标记|组件|视图)|显示.{0,12}地图/i],
  ["location-kit", "get device coordinates", /(?:手机|设备|用户|获取|读取|定位)当前位置|当前定位|实时定位/i],
  ["arkui", "configure component accessibility", /\b(?:screen[- ]readers?(?! (?:service|status|enabled|extension))|accessibility(?:Text|Group|Description|Level| (?:focus|labels?|hints?)))\b|读屏(?!服务|扩展)|屏幕朗读(?!服务)|无障碍(?:焦点|描述|文本)/i],
  ["arkui", "handle the page lifecycle", /\b(?:page|screen|view) (?:is (?:closed|destroyed)|closes|disappears|unmounts)\b|页面(?:关闭|销毁|消失)/i],
  ["arkui", "lay out interactive content", /\b(?:ellipsis|line clamp|maxLines|textOverflow|(?:render|display|show) (?:a |an |the )?(?:\w+ ){0,4}(?:rows?|cards?|sidebar|list items?)|(?:rows?|items?|cards?) (?:tappable|clickable)|(?:each|every) \w+ (?:a|an) [^.?!]{0,32}\baction)\b|折叠|侧栏|分组标题|(?:任务行|列表行|旁边|上方|下方|下面).{0,12}(?:加|显示|展示|放|新增)|(?:颜色|数字|文字).{0,6}(?:改成|变成|变为).{0,3}色/i],
]

// Only direct access needs these runtime permission flows. A user-confirmed
// calendar draft or rendering caller-provided coordinates is a different action.
const REQUIREMENTS: [owner: string, kit: string, reason: string, condition: RegExp][] = [
  ["calendar-kit", "ability-kit", "authorize direct calendar access", /\b(?:insert|write|delete|update|read|query|save)\b(?:(?!\band\b)[^,.;!?]){0,45}\b(?:calendar|events?)\b|(?:写入|写到|读写|删除|删掉|直接(?:添加|创建)|查询)[^，。；]{0,16}(?:日历|日程)/i],
  ["location-kit", "ability-kit", "handle runtime location permission", /\b(?:ask|request|grant|deni(?:ed|al)|refus\w*)\b[^.?!]{0,35}\b(?:permission|access|location)\b|\bpermission\b[^.?!]{0,30}\bdenied\b|拒绝定位|定位授权|申请.{0,6}定位|定位权限/i],
]

export function actionEvidence(task: string): Evidence[] {
  const facts: Evidence[] = []
  for (const [kit, reason, ...conditions] of ACTIONS) {
    if (kit === "map-kit" && /\b(?:track|log|record) (?:my |a |the )?(?:walking|cycling|running) route\b/i.test(task)
        && !/\b(?:map|plan|directions?|navigate)\b/i.test(task)) continue
    if (kit === "arkui" && dataTransform(task) && /\bshow (?:every|all|each) rows?\b/i.test(task)) continue
    if (kit === "core-speech-kit" && /\bscreen[- ]readers?\b|读屏/i.test(task) && !/\b(?:tts|textToSpeech)\b|语音合成/i.test(task)) continue
    if (conditions.every(cue => cue.test(task))) facts.push({ kit, reason, source: "action" })
  }
  return facts
}

export function dependencies(task: string, kits: Set<string>): Evidence[] {
  const facts: Evidence[] = []
  for (const [owner, kit, reason, condition] of REQUIREMENTS) {
    if (kits.has(owner) && !kits.has(kit) && condition.test(task)) {
      if (owner === "calendar-kit" && /\b(?:editEvent|draft|editor)\b|草稿|日程编辑/i.test(task)) continue
      // A prior request, expiry or revocation is not a grant. In Chinese,
      // 权限已 introduces all of these states, so require a positive verb.
      const granted = owner === "calendar-kit"
        ? /\b(?:calendar (?:permissions?|access) (?:is |are )?(?:already )?granted|already have (?:the )?(?:required )?calendar (?:permissions?|access))\b|日历权限已(?:经)?(?:被)?(?:授予|授权|开启|允许|获批)|已(?:经)?(?:获得|获取|拿到)了?日历权限/i
        : /\b(?:location (?:permissions?|access) (?:is |are )?(?:already )?granted|already have location permission)\b|定位权限已(?:经)?(?:被)?(?:授予|授权|开启|允许|获批)|已(?:经)?(?:获得|获取|拿到)了?定位权限/i
      if (granted.test(task) && !/\b(?:denied|denial|revoked|refused|expired|withdrawn)\b|拒绝|撤销|收回|过期|失效/i.test(task)) continue
      facts.push({ kit, for: owner, reason, source: "prerequisite" })
    }
  }
  return facts
}

// Remove statements about the project timeline before *any* matcher sees them.
// Keep clauses intact so "next quarter" on a calendar event and "later" in a
// runtime sequence do not defer an actual implementation request.
const FUTURE = /\b(?:in (?:the )?(?:near )?future|(?:in|for) (?:a|the) (?:future|later|next) (?:version|release|update|iteration)|next (?:quarter|year|week|month|sprint|release|version|iteration)|eventually|later (?:on|we|i))\b|下(?:个|一)?(?:季度|版本|阶段|迭代|周|个月)|以后再|后续再|未来版本|将来再|稍后再/i
const PLANNED_CHANGE = /\b(?:add|implement|integrate|wire|connect|build|introduce|support|enable|develop|include|ship|handle|work on|consider|use)\b|添加|新增|实现|接入|加入|开发|支持|考虑|集成|再做|再加|再接|使用/i
const COMPLETED = /\b(?:already (?:works|exists|runs)|(?:is|are|was|were|has been|have been|has already been|have already been) (?:already )?(?:implemented|wired|integrated|built|in place|working|supported|already (?:complete|done)))(?: (?:in|by|on|using) .{1,50})?$|(?:已(?:经)?|早就)(?:实现|集成|接入|做好|写好|完成|上线|支持)(?:了)?$|做好了$/i
const CHANGE_EXISTING = /\b(?:fix|debug|revise|change|modify|replace|refactor|test|verify|update|extend|remove|repair|review|ensure|confirm|whether|if|when|until)\b|^(?:please )?(?:check|show|display|use|add|enable|disable|hide)\b|修复|修改|更新|重构|检查|测试|确保|是否|如果/i
const ALREADY_HAVE = /^(?:we|i)(?:['’]ve| have)? (?:already (?:implemented|integrated|built|wired|added|support|use|have)|(?:have|use) .{1,70} already)\b|^(?:我们|我|项目|应用)?已(?:经)?(?:实现|接入|集成|添加|做好)(?:了)?[^的]{1,32}$/i
const SCHEDULED_EVENT = /\b(?:schedule|remind|deadline|calendar event|due date|notify|appointments?|meetings?)\b|日程|预约|到期|提醒/i
const UI_ONLY = /\b(?:only (?:add|show|render)|ui[- ]only|(?:do not|don['’]t|without|no(?: need to)?) (?:implement\w* |use |start )?(?:fingerprint|biometric|authenticat\w*|user authentication kit))\b|只(?:添加|展示|显示|做)|(?:不要|无需|不需要|不做|不实现)(?:实现|接入|调用)?(?:指纹|认证|人脸)/i

function scopeWork(text: string): string {
  const clause = text.trim()
  if (!clause) return text
  if (PLANNED_CHANGE.test(clause) && (FUTURE.test(clause)
      || /\b(?:we|i) (?:might|may|could|will) .{0,90}\blater\b|(?:以后|将来|后续|未来).{0,16}(?:再|可能|计划|考虑|会)/i.test(clause))
      && !SCHEDULED_EVENT.test(clause)) return " "
  if (!CHANGE_EXISTING.test(clause)) {
    // Existing authorization is positive evidence for skipping a permission
    // dependency, even though no new permission flow needs implementation.
    if ((COMPLETED.test(clause) || ALREADY_HAVE.test(clause)) &&
      !/\b(?:permissions?|access)\b|权限|授权/i.test(clause)) return " "
    // Postposed negation belongs to its subject, not to a later operation.
    const negative = clause.match(/^(.{1,72}?)\s+(?:(?:is|are) (?:not|never)|(?:is|are)n['’]t) (?:needed|required|necessary|allowed)(?: (?:now|yet|for now))?$/i)
      ?? clause.match(/^(.{1,32}?)(?:暂时|现在)?(?:不需要|不必|不用|无需)(?:实现|添加|接入|做|了)?$/)
    if (negative) return " no " + negative[1] + " "
  }
  return text
}

export function currentWork(task: string): string {
  const uiOnly = UI_ONLY.test(task)
  return task
    // A comma after a leading time phrase belongs to that phrase. Retain all
    // other punctuation, including dots in Kit names and source filenames.
    .replace(/(^|[.;!?。；！？\n])([^，,.;!?。；！？\n]{1,40})[,，](?=\s*(?:(?:we|i)\b|我们|我会|计划|可能|再))/gi,
      (match, start, lead) => FUTURE.test(lead) ? start + lead + " " : match)
    .split(/([,;!?\n，。；！？]|\.(?=\s|$)|\b(?:but|whereas|for now|right now|and now|and(?= (?:we|i) (?:may|might|could|will)))\b|但是|不过|目前只|现在只)/i)
    .map((part, index) => index % 2 ? part : scopeWork(part)).join("")
    // A label on a control can describe a service whose implementation is
    // explicitly out of scope. Keep the control and any following operation.
    .replace(/\b(button|switch|toggle|icon) (?:labelled|labeled|named|titled|called) (?:["“'][^"”'\n]{1,72}["”']|(?:face|fingerprint|biometric) (?:authentication|verification|login)\b)/gi, "$1")
    .replace(/(?:名为|写着|叫)[“"'「][^”"'」\n]{1,32}[”"'」](?:的)?(?=按钮|图标|开关)/g, "")
    .replace(/\b(?:fingerprint|face|biometric) (?:authentication|verification|login) (?=button|switch|toggle|icon)|(?:指纹|人脸)(?:验证|认证|登录)(?=按钮|开关|图标)/gi, label => uiOnly ? "" : label)
    // Inputs already delivered by a host are not dependencies of the new
    // implementation. Keep the operation following an existing control.
    .replace(/\b(?:use|using|from|when|on|after|by|upon)\s+(?:(?:tapp?|click|press)(?:ing|ed)?\s+)?(?:my |the |an? )?(?:existing|already wired) (?:[\w-]+\s+){0,2}(?:button|control|menu item|icon)\b/gi, " via callback ")
    .replace(/(?:点击|按下|点一下|点)(?:现有|原有|已有|当前)(?:的)?[^，。；]{0,9}(?:按钮|图标|菜单项)/g, "操作")
    .replace(/(?:沿用|复用|通过)(?:原来|现有|原有|已有)(?:的)?[^，。；]{0,8}(?:按钮|图标|菜单项)/g, "回调")
    .replace(/(?:现有|已有|原有)[^，。；]{0,24}(?:保持原样|无需改动|保持不变|都没问题|已经完成)/g, " ")
    .replace(/\b(?:we |i )?already (?:receive|provide|supply|handle) (?:the |a |an )?(?:(?!\b(?:but|and|now|so)\b)[^,;.!?]){1,65}(?=[,;.!?]|\b(?:but|and|now|so)\b|$)/gi, " ")
    // Integration points already wired by the caller are context, not
    // new control or lifecycle work. Keep explicit requests to change them.
    .replace(/\b(?:existing|current)\s+(?:[\w-]+\s+){0,3}button\s+(?:already\s+)?(?:calls|invokes|handles|triggers|passes)\b/gi, "caller ")
    .replace(/\b(?:existing )?(?:screen|page|view) closes\b/gi, phrase =>
      /\b(?:supplies|provides|passes|already handles)\b[^.!?]{0,40}\b(?:cancellation|teardown|callback)\b/i.test(task)
        ? "caller cancels" : phrase)
    .replace(/\b(?:ignore|skip|leave out) (?:the )?(?:file |source )?[\w./-]+\.(?:ets|ts)\b|(?:忽略|跳过)[\w./-]+\.(?:ets|ts)\b/gi, " ")
    .replace(/\b(?:I|we)(?:['’]ll| will)\s+(?:wire|hook|implement|connect|add|handle|do|build)\b[^.!?;\n]{0,80}\b(?:later|separately|myself|ourselves)\b/gi, " ")
    .replace(/\bleave\b[^.!?;\n]{0,65}\b(?:for later|to me|unchanged|alone|intact|as (?:it is|they were))\b/gi, " ")
    .replace(/\bkeep\b[^.!?;\n]{0,65}\b(?:unchanged|intact|as (?:it is|they were))\b/gi, " ")
    .replace(/(?:界面|页面|按钮|控件|网络|存储|分享|通知)(?:部分)?(?:以后|稍后|后面|之后|下次|后续)再[^。！？；，\n]*/g, " ")
    .replace(/\b(?:I |we )?(?:could|can|will) (?:share|send|export|upload) later\b/gi, " ")
}

// Pure transformations on caller-provided data need no SDK. This abstention
// only applies in the absence of explicit API, feature or workspace signals.
export function dataTransform(task: string): boolean {
  return /纯计算函数|纯字符串处理|纯数组运算|\b(?:return|returns|returning) (?:just |only )?(?:the |a |an |empty |formatted )*(?:string|text|array|number|count)\b|(?:返回|只算).{0,8}(?:数字|字符串|总数|条数|分钟数)/i.test(task)
    || (/\b(?:trim\w*|leading and trailing|case[- ]insensitive\w*)\b/i.test(task)
      && /\b(?:query|matches?|matching|filter\w*)\b/i.test(task))
}
