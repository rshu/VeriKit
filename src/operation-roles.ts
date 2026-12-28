import type { Evidence } from "./capabilities.js"
import { COPY_TEXT, SHARE_TEXT, TEXT_TRANSFER_EXCLUSION } from "./action-phrases.js"

// Natural descriptions rarely name the owning API. Use short operation /
// resource pairs, including the reverse order common in Chinese. Keeping
// each match local prevents a verb in a different sentence from turning
// every resource mentioned in a task into a requirement.
type Role = [owner: string, reason: string, resource: RegExp, operation?: RegExp, except?: RegExp]
const roles: Role[] = [
  ["network-kit", "exchange data with a remote endpoint",
    /\b(?:https? (?:get|head|post|put|delete|patch|client|requests?)|(?:over|via|through|using|with) https?|rest (?:api|endpoint))\b|(?:通过|发起|发送|使用|用)\s*https?\s*(?:请求|接口|获取|提交)/i,
    undefined, /\b(?:app links?|webview|plain url|link text|open .{0,22}browser|locali[sz]e|translate|error (?:text|message)|regular expression|mock response)\b|应用链接|网页组件|修改文案|翻译|本地化/i],
  ["network-kit", "transfer data between the app and a server",
    /\b(?:api endpoint|back[- ]?end|server|remote service|server endpoint|remote host|remote api|remote url|server url)\b|服务器|服务端|后端接口|远端接口/i,
    /\b(?:post|upload|download|fetch|request|query|send|pull|call|retrieve|load|submit|sync|push)(?:s|ed|ing)?\b|请求|拉取|下载|上传|提交|发送|传给|发给|取回|获取/i,
    /\b(?:server side|on the server|mock server|already fetched|server[- ]sent push)\b|服务端代码|模拟服务器/i],
  ["network-kit", "observe changes in network access",
    /\b(?:internet (?:connection|access|availability)|reachability|network (?:loss|restoration|status)|connectivity changes?|(?:goes?|comes? back|is) (?:off|on)line|connection drops?)\b|网络(?:状态|变化|断开|恢复|切换|是否可用)|断网|恢复联网|有无网络/i,
    /\b(?:watch|check|observe|monitor|notify|react|detect|listen|report|handle|subscribe|update)\b|监测|检测|监听|订阅|检查|判断|提示|显示|时|变化/i],
  ["arkdata", "store or retrieve structured local records",
    /\b(?:local (?:relational )?(?:database|db|table|key[- ]value store)|relational (?:table|store)|sql (?:table|database)|on-device database|key[- ]value database|database (?:rows?|records?))\b|(?:本地|关系型?|键值)数据库|本地关系库|键值存储|关系表/i,
    undefined, /\b(?:schema only|mock database|in[- ]memory only|cloud database)\b|模拟数据库|内存模拟/i],
  ["arkdata", "restore a saved choice between launches",
    /\b(?:(?:app )?(?:restarts?|relaunch(?:es)?|reopens?)|next (?:launch|startup|time .{0,14}open)|across sessions|between launches|after closing|on disk)\b|重新打开(?:应用|程序|软件)|重新启动|下次启动|每次启动|退出后|重启|下次进入/i,
    /\b(?:remember|restore|remembered|retain|save|persist|survive|last (?:used|selected)|still (?:there|be|show)|keep (?:my|the|their))\b|记住|保存|保留|上次|恢复|还在|保持|沿用|留住/i,
    /\b(?:cookie|token|credentials?|password|files?|directory|cloud|downloads?)\b|文件|目录|密码|令牌|凭据|云端/i],
  ["core-file-kit", "read or write a sandbox file",
    /\b(?:private (?:folder|directory)|app(?:lication)?(?:'s)? sandbox|sandboxed (?:file|directory)|sandbox|plain file|on-device file|local (?:folder|directory)|documents folder)\b|私有(?:文件夹|空间|路径)|(?:本地|沙箱)(?:文本|文档)|应用目录/i,
    /\b(?:save|persist|open|read|store|write|append|export|import|create|load|delete|copy|backup|back up|move)\w*\b|保存|写到|写进|读取|存入|打开|导入|导出|删除|复制/i],
  ["core-file-kit", "ask the user for a local file",
    /\b(?:(?:document|file|directory|folder) (?:chooser|browser|selector|selection dialog)|user[- ](?:chosen|selected|picked) (?:text )?file)\b|文件选取器|文件管理器|选择文档|文档选取器|下载目录|文档目录/i,
    undefined, /photo|image picker|联系人选取器|照片选取器|相册选取器/i],
  ["media-library-kit", "pick or save a gallery asset",
    /\b(?:gallery|camera roll|photo(?:s)? library|photo album|system photos|media picker)\b|图库|相册|系统照片/i,
    /\b(?:pick|choose|select|browse|retrieve|save|load|insert|write|import|export|add|store|attach|upload)\w*\b|选|挑|保存|写入|存进|存到|导入|导出|读取|浏览/i,
    /\b(?:already (?:chosen|picked|selected)|preselected|provided by)\b|已(?:经)?选好|事先选好/i],
  ["media-library-kit", "pick an existing photo",
    /\b(?:(?:pick|choose|select) (?:an? )?existing (?:image|picture|photo)|take (?:an? )?(?:image|picture|photo) from (?:the |an? )?(?:album|gallery|camera roll|photo library))\b/i],
  ["image-kit", "decode, transform or encode an image",
    /\b(?:bitmap|images?|photos?|thumbnails?|pictures?|jpe?gs?|pngs?|webp|pixel maps?|pixels?)\b|照片|位图|图像|图片|缩略图|头像/i,
    /\b(?:shrink|downscal\w*|resiz\w*|rotat\w*|resampl\w*|transcod\w*|re-?encod\w*|scale .{0,14}down|strip metadata|(?:make|generate|create|produce) (?:an? )?thumbnail)\b|生成缩略|旋转|缩小|缩放到|等比|解码|转码|改尺寸|编码成/i,
    /\b(?:qr|barcode|view animation|gesture)\b|旋转动画|手势缩放/i],
  ["camera-kit", "capture a new frame from a camera",
    /\b(?:camera|viewfinder|selfie|snapshot|new (?:picture|photo))\b|取景(?:器|框|区域|预览)|前置摄像|后置摄像|摄像头|拍照|拍摄(?!时间|日期|地点|参数|信息|设备)/i,
    /\b(?:take|capture|shoot|preview|snap|launch|open|live|stream|flip|switch|turn on)\b|实时|拍|预览|画面|切换|打开|取景/i,
    /\b(?:camera roll|provided camera|camera permission only|mock camera|(?:cache|page|screen|database|state|test) snapshot|snapshot (?:test|of|from))\b|模拟相机/i],
  ["camera-kit", "take a photo",
    /\b(?:take|taking|snap|shoot|capture) (?:a |an )?(?:new |fresh )?(?:pictures?|photos?|selfies?)\b(?! (?:from|out of|in) (?:the |an? )?(?:album|gallery|camera roll|photo library)\b)|拍(?:一张|个)(?:新)?(?:照片|相片|照)/i,
    undefined, /\b(?:screenshots?|mock camera|screenshot tests?)\b|模拟相机|截图/i],
  ["core-vision-kit", "recognize text in an image",
    /\b(?:bitmap|photo|image|picture|scan|receipt|printed|pixelmap)\b|位图|照片|图像|图片|印刷|票据/i,
    /\b(?:extract|recognise|recognize|read|detect|transcribe)\b.{0,48}\b(?:characters|writing|letters|text|words|print)\b|(?:提取|识别|读出|提取出).{0,14}(?:字|印刷|文本)|文字识别/i,
    /\b(?:qr|barcode) (?:image|text)\b|识别二维码/i],
  ["pdf-kit", "inspect or annotate a PDF",
    /\bpdfs?\b/i, /\b(?:annotat\w*|highlight\w*|extract|merge|rotate|watermark|page count|password|search)\b|批注|标注|注释|合并|水印|页数|高亮/i],
  ["core-speech-kit", "turn text into spoken audio",
    /\b(?:narrat\w*|read (?:it |them )?out\b|speak\b|synthesi[sz]e\b.{0,55}\bspeech|speech synthesi[sz]er|spoken audio|spoken version|out loud|text-to-voice)\b|语音读出|用语音念|语音播放|大声读|念出来|读给|念一遍|听到.{0,9}播报/i,
    undefined, /screen[- ]reader|accessibility|read (?:it )?out of|out loud (?:button|label)|读屏|无障碍/i],
  ["sensor-service-kit", "provide a haptic cue",
    /\b(?:haptic(?:s| tap| cue| tick| signal| response)?|vibrat(?:e[sd]?|ing)|buzz(?:es|ed|ing)?|tactile feedback)\b|(?:短促地?|轻轻|轻微|短暂|短|手机|设备)(?:震动|振动|振|震)|(?:震动|振动)(?:两|几|三|一|反馈)|震感/i,
    /\b(?:trigger|provide|give|emit|pulse|play|buzz\w*|vibrat\w*|feel|send|produce|add|feedback)\b|手机|设备|振动|震动|震感|短振|短震/i,
    /\b(?:labeled|named|setting|switch|label|toggle)\b|开关|文字|标题/i],
  ["sensor-service-kit", "read motion or ambient sensors",
    /\b(?:accelerometer|gyroscope|pedometer|light sensor|ambient light|step count(?:er)?|proximity sensor|barometer|magnetometer)\b|加速度计|陀螺仪|计步器|光线传感器|环境光|距离传感器/i,
    /\b(?:read|monitor|watch|sample|subscribe|listen|unsubscribe|track|get|count|measure|detect|sensor|stream)\w*\b|采集|读取|采样|获取|订阅|检测|监听|监测|测量/i],
  ["user-authentication-kit", "verify identity on the device",
    /\b(?:fingerprints?|biometrics?|device owner|screen lock|lock[- ]screen (?:pin|password)|face unlock)\b|指纹|面容|生物认证|锁屏(?:密码|口令|pin)|本机身份/i,
    /\b(?:before|after|confirm|require|gate|verify|approval|protect|guard|authenticate|unlock|authorize|prompt|ask|pass|check|only|secure|using)\b|认证|验证|校验|核验|解锁|确认|身份|锁住|通过|保护|授权/i,
    /\b(?:file|binary|certificate|browser|public key) fingerprints?\b|文件指纹|证书指纹/i],
  ["asset-store-kit", "protect a reusable credential",
    /\b(?:secrets?|tokens?|credentials?|passwords?|api keys?)\b|令牌|凭据|登录密码|口令|密文/i,
    /\b(?:vault|safely|secure(?:ly)? (?:store|save|keep|storage)|securely|secure storage|credential store|protected storage)\b|安全(?:区|地|保存|存取|存储|凭据)|凭据库|保险箱|保密存储|加密保存/i],
  ["location-kit", "observe device position or a geographic boundary",
    /\b(?:geofence|geofencing|current coordinates|current (?:geographic )?position (?:on|in) (?:a |the )?map|gps fix|device location|current gps|phone location|latitude and longitude|geographic(?:al)? (?:fence|boundary))\b|设备定位|手机定位|本机定位|定位坐标|当前位置|实时坐标|地理围栏/i,
    /\b(?:obtain|use|get|fetch|determine|track|watch|detect|pin|locate|monitor|update|read|subscribe|request|acquire|poll)\b|使用|定位|获取|跟踪|读取|拿到|订阅|监测/i,
    /\b(?:supplied|already known|passed in|fixed coordinates|as an argument)\b|已提供|给定|传入/i],
  ["location-kit", "monitor entry into or exit from a region",
    /\b(?:radius|boundary|met(?:er|re)s? (?:from|of|around)|geographic area)\b|公里范围|米范围|围栏区域/i,
    /^(?=.*\b(?:device|phone|user|location|region|zone|area|gps|geofence|building)\b).*\b(?:enter\w*|leave\w*|cross\w*|arriv\w*|exit\w*)\b|进入|离开|跨出/i],
  ["map-kit", "position a marker or adjust the map",
    /\bmap\b|地图/i,
    /\b(?:markers?|pins?|cent(?:er|re)|plot|zoom|polyline|draw|place a pin|display a route)\b|标(?:注|记|出|点|一个点)|图钉|居中|缩放|绘制|打点|画出/i,
    /\b(?:hash map|array\.map|map function|key.value map)\b|映射表/i],
  ["calendar-kit", "manage events on a device calendar",
    /\b(?:device|phone|native|built-in|system|personal|user's) calendar\b|(?:设备|手机|系统|自带|默认).{0,5}日历|添加日程|创建日程/i,
    undefined, /\bcalendar (?:grid|layout|widget|component|view)\b|日历组件|日历布局/i],
  ["notification-kit", "publish or manage a device notification",
    /\bnotifications?\b|本地通知|通知栏|系统通知/i,
    /\b(?:post|publish|raise|issue|send|schedule|cancel|replace|withdraw|dismiss|clear|remove|update|show|fire|display)(?:s|d|ed|ing)?\b|弹出|发出|推送|发送|发一|提醒|展示|更新|撤销|取消/i,
    /\b(?:cloud|remote|push|incoming|server) notifications?\b|推送通知|远程通知/i],
  ["basic-services-kit", "copy text to the clipboard", COPY_TEXT, undefined, TEXT_TRANSFER_EXCLUSION],
  ["share-kit", "share text with another application", SHARE_TEXT, undefined, TEXT_TRANSFER_EXCLUSION],
  ["share-kit", "share directly with another application",
    /\b(?:share directly|directly share)\b(?! (?:with|between|across|via|over)\b)|直接分享(?!给|到|至)/i,
    undefined, TEXT_TRANSFER_EXCLUSION],
  ["share-kit", "open the system sharing surface",
    /\b(?:share[- ]?(?:sheet|panel|menu|dialog)|sharing (?:panel|sheet|dialog|menu)|system shar(?:e|ing)|share (?:it|this|with) (?:to |with )?(?:another|other) apps?)\b|系统(?:分享|共享|转发)|分享(?:窗口|菜单|框)|(?:分享|发|传|转发)(?:到|给)(?:别的|其他|另一个)应用/i],
  ["arkweb", "load HTML or expose a script bridge",
    /\b(?:html|webview|web page|in-app browser|embedded browser|javascript bridge)\b|网页|内置浏览器|网页视图/i,
    /\b(?:show|embed|host|load|open|render|navigate|enable|disable|inject|javascript|inside|bridge|cookies?)\b|加载|内嵌|嵌入|打开|桥接|交互|脚本/i,
    /\b(?:html file|source code|html string|webview supplied)\b.{0,28}\b(?:only|without rendering)\b/i],
  ["localization-kit", "format or translate for a locale",
    /\b(?:locale|regional settings|system language|language settings|region settings|locale-aware)\b|地区设置|区域偏好|系统地区|当前地区|区域格式|设备语言/i,
    /\b(?:format|dates?|currency|amounts?|times?|duration|numbers?|percentages?|prices?|translate|locali[sz]e)\w*\b|格式|日期|货币|时间|数字|金额|价格|语言/i],
  ["accessibility-kit", "query assistive services",
    /\b(?:screen reader|accessibility) (?:status|service|state|enabled|is enabled|is active)\b|屏幕朗读服务|读屏状态|无障碍服务/i],
  ["performance-analysis-kit", "record structured system diagnostics",
    /\b(?:system log|diagnostic log|trace span|performance trace|trace event|custom trace|crash report)\b|系统日志|性能跟踪|性能打点|自定义跟踪/i,
    /\b(?:write|record|log|print|emit|start|finish|report|trace|measure)\w*\b|打印|输出|记录|写入|上报|打点/i],
  ["arkdata", "retain a user preference",
    /\b(?:sort (?:order|direction)|favorite|preference|filter settings|last (?:chosen|used|selected)|selected (?:mode|language)|choice of theme)\b|(?:开关|筛选|排序|主题)(?:状态|选项|方式|顺序)|上次的?(?:选择|设置|模式)|用户偏好/i,
    /\b(?:remember|persist|save|store|restore)\b|记住|保存|存储|恢复|持久化/i,
    /\b(?:in memory|file|session only|temporary|for this session)\b|临时|仅本次|文件|内存/i],
  ["audio-kit", "capture microphone samples",
    /\b(?:microphone|mic input|microphone audio|audio samples|raw audio|sound level|pcm data)\b|麦克风|音频数据|音量大小|音频流/i,
    /\b(?:record|sample|measure|capture|stream|monitor|listen)\w*\b|录制|录音|采集|捕获|测量|监听/i,
    /\b(?:dictate|transcri\w*|recognition|speech to text|permission only)\b|语音识别|语音转|听写/i],
  ["media-kit", "control playback of a local or remote recording",
    /\b(?:music|movie|mp3|audio file|recording|track|sound file|media player|audio clip|podcast|video clip)\b|录音文件|音频文件|视频文件|背景音乐|播放器/i,
    /\b(?:play|pause|resume|listen|seek|loop|stop|replay)\w*\b|播放|暂停|快进|循环/i,
    /\b(?:pcm|microphone|mock|simulated)\b|模拟/i],
  ["ability-kit", "coordinate a permission request or a lifecycle callback",
    /\b(?:runtime permissions?|permission prompt|onnewwant|startability|wantagent|ability lifecycle|app lifecycle)\b|动态权限|运行时权限|应用生命周期|权限弹窗/i,
    /\b(?:handle|check|request|ask|monitor|register|add|launch|manage|listen|implement|start)\b|处理|检查|申请|弹出|监听|接入|管理/i,
    /\b(?:notification|granted|already|existing)\b|通知|已有|已获/i],
  ["arkts", "run computation off the main thread",
    /\b(?:task pool|worker thread|background thread|off the (?:main|ui) thread|web worker)\b|子线程|工作线程|后台线程/i,
    /\b(?:move|dispatch|offload|run|schedule|compute|parse|start|create|execute|process)\w*\b|放到|调度|移动|开启|执行|计算|解析/i],
  ["basic-services-kit", "open the system print dialog",
    /\b(?:print (?:job|service|dialog|preview)|system printer)\b|打印服务|打印任务|打印预览|打印机/i,
    /\b(?:queue|open|send|start|submit|launch|print|cancel|create)\b|打开|发起|调用|取消|打印/i],
  ["share-kit", "send text or an attachment to another application",
    /\b(?:share|send|pass|forward)\b.{0,50}\b(?:another|other|third.party) apps?\b|跨应用分享|拉起分享|分享面板|分享弹窗/i],
  ["contacts-kit", "use the device address book",
    /\b(?:device contacts?|system contacts?|phone book|contact list|contacts app)\b|系统联系人|手机联系人|联系人列表/i,
    /\b(?:choose|pick|select|import|read|find|lookup|query|insert|save|create|update)\w*\b|选|读取|创建|查询|保存|导入|更新/i],
  ["connectivity-kit", "find or pair a nearby device",
    /\b(?:bluetooth|ble|wi-?fi)\b|蓝牙|无线热点/i,
    /\b(?:nearby|discover\w*|scann?\w*|pair\w*|bond\w*|beacon|gatt|advertis\w*)\b|搜索|扫描|配对|发现|附近|广播/i],
  ["arkui", "bind a visible component or gesture to state",
    /\b(?:pull[- ]to[- ]refresh|swipe (?:left|right|to)|long[- ]press (?:menu|gesture)|context menu|menu item|segmented control|floating (?:action|panel)|loading indicator|progress indicator|input box|empty[- ]state (?:view|screen)|list row|retry link|password field|drop-down|loading spinner)\b|下拉刷新|左滑|右滑|滑动操作|长按菜单|手势交互|顶部栏|菜单项|单选框|加载动画|加载指示|底部栏|取景区域|选择框|提示条/i,
    undefined, /\b(?:already|provided|existing|current) (?:\w+ ){0,2}(?:menu|gesture|component|control|row|field)\b|原有|已有|沿用/i],
  ["arkui", "create or update native UI",
    /\b(?:rows?|cards?|grid|screen|list|panel|sheet|form|indicator|controls?|view|overlay|tabs?)\b|列表|网格|标签|角标|开关|图标|进度|滑动|控件|卡片|菜单|提示框|提示文字|文本框|计数器|界面|区域/i,
    /\b(?:display|render|redraw|build a new|add a new|draw|paint|lay out|highlight|animate)\b|新建|做一个|加个|加一|新增|添加|放一个|绘制|渲染|展示|高亮|显示在|显示一个|加上|做成/i,
    /\b(?:share (?:panel|sheet)|sharing (?:panel|sheet)|file (?:list|picker)|(?:database|sql|table|spreadsheet|csv) rows?|rows? (?:to|in|into|from) (?:the |a )?(?:local )?(?:database|table|spreadsheet|csv)|home[- ]screen|widget|in memory|return (?:a |the )?list|already|in-app browser|webview)\b|桌面|服务卡片|系统分享|文件列表|网页|已有|现有|之前已|已经写好|已完成/i],
]

export function operationRoles(clause: string): Evidence[] {
  const result: Evidence[] = []
  for (const [kit, reason, resource, operation, except] of roles) {
    if (resource.test(clause) && (!operation || operation.test(clause)) && !except?.test(clause)) {
      result.push({ kit, source: "semantic", reason })
    }
  }
  return result
}

// Use the installed catalog to recognize a second, less common capability
// even if its BM25 score is small. Index short atomic concepts only. Never
// infer ownership from a shared term, a label, or a generic design theme.
type CatalogEntry = { name: string; contract?: { use_when: string[] } }
type CatalogAnchors = { zh: Map<string, string>; en: Map<string, string> }
const anchors = new WeakMap<readonly CatalogEntry[], CatalogAnchors>()
const general = /^(?:数据管理|数据共享|用户信息|应用模型|事件管理|应用推荐|服务管理|开发工具|屏幕朗读|权限管理|敏感数据|工作空间|用户文件|基础服务|焦点管理|跨设备同步|后台播放|后台提醒|文件加密|状态管理|身份核验|身份认证|用户认证|生物识别|自定义绘制|文件图标|系统服务|安全存储|文件预览|读写文件|通知提醒|文字渲染|视频管理|图片效果|语言设置|文字分享|数字商品|交互设计|运行环境|设备状态|用户状态)$/
const generalEn = /^(?:arkts|arkui|typescript|javascript|harmonyos|openharmony|navigation|preferences|data management|data sharing|user info|app model|event management|app recommendation|service management|dev tools|screen reader|permission management|sensitive data|workspace|user files|basic services|focus management|cross device sync|background playback|file encryption|state management|identity verification|user authentication|biometric authentication|custom drawing|file icon|system service|secure storage|file preview|notification reminder|text rendering|video management|image effects|language settings|text sharing|digital goods|interaction design|runtime environment|device status|user status|local storage|network access|file access|system settings|media playback|audio playback|video playback|error handling|unit testing|ui testing|performance analysis)$/i
const EN_ACTION = /\b(?:add|attach|bind|build|call|check|configure|connect|create|decode|detect|dispatch|display|enable|encode|extract|fetch|generate|handle|implement|init|initiali[sz]e|integrate|invoke|launch|listen|load|manage|monitor|open|parse|perform|play|query|read|recognize|record|register|render|request|run|save|scan|schedule|send|setup|set up|show|sign|start|stop|store|stream|subscribe|support|sync|track|trigger|update|use|verify|write)\b/gi

function extractEnglishConcepts(term: string, ownerName: string): string[] {
  const out: string[] = []
  const normalizedOwner = ownerName.toLowerCase()
  // Match short standalone English terms or bilingual right-hand short labels.
  for (const raw of term.split(/\s+\/\s+/)) {
    const clean = raw.trim().replace(/\s+/g, " ")
    if (!/^[A-Za-z][A-Za-z0-9 +'-]{2,36}$/.test(clean)) continue
    const lower = clean.toLowerCase()
    const words = clean.split(" ")
    if (words.length > 3 || clean.length < 4 || lower === normalizedOwner || generalEn.test(clean)) continue
    // Require either a 2-3 word technical phrase or a distinctive camelCase/acronym/long term.
    if (words.length >= 2 || /^[A-Z][a-z]+[A-Z]\w*$/.test(clean) || /^[A-Z][A-Z0-9]{2,}$/.test(clean) || clean.length >= 8) {
      out.push(lower)
    }
  }
  return out
}

function buildCatalogAnchors(skills: readonly CatalogEntry[]): CatalogAnchors {
  const zh = new Map<string, string>()
  const en = new Map<string, string>()
  for (const { name, contract } of skills) {
    for (const term of contract?.use_when ?? []) {
      if (/^(?=.*\p{Script=Han})[\p{Script=Han}A-Za-z0-9]{4,12}$/u.test(term) && !/^如何/.test(term) && !general.test(term)) {
        const owner = zh.get(term)
        zh.set(term, owner === undefined || owner === name ? name : "")
      }
      for (const concept of extractEnglishConcepts(term, name)) {
        const owner = en.get(concept)
        en.set(concept, owner === undefined || owner === name ? name : "")
      }
    }
  }
  return { zh, en }
}

export function catalogRoles(text: string, skills: readonly CatalogEntry[]): Evidence[] {
  if (!skills.length) return []
  let table = anchors.get(skills)
  if (!table) {
    table = buildCatalogAnchors(skills)
    anchors.set(skills, table)
  }
  const facts = new Map<string, Evidence>()
  const hasHan = /\p{Script=Han}/u.test(text)
  const hasLatin = /[A-Za-z]{4}/.test(text)
  for (const clause of text.split(/[,，。！？;；\n]/).slice(0, 32)) {
    if (hasHan && !/已有|现有|已经|已提供|给定|传入|沿用|保留原|暂时|以后|文案|标签|标题改成|模拟数据/.test(clause)) {
      const actions = clause.matchAll(/接入|实现|启用|添加|开启|申请|监听|调用|获取|使用|集成|创建|注册|订阅|发起|支持|配置|取消|构建|启动|停止|关闭/g)
      for (const match of Array.from(actions).slice(0, 12)) {
        const window = clause.slice(match.index + match[0].length, match.index + 24)
        for (const [concept, kit] of table.zh) {
          if (kit && !facts.has(kit) && window.includes(concept)) {
            facts.set(kit, { kit, source: "catalog", reason: "requested capability · " + concept })
          }
        }
      }
    }
    if (hasLatin && !/\b(?:already|existing|provided|given|mock|sample|fixture|readme|label(?:ed|led)?|titled|named|later|future|ignore|skip)\b/i.test(clause)) {
      const lower = clause.toLowerCase()
      for (const match of Array.from(lower.matchAll(EN_ACTION)).slice(0, 10)) {
        const window = lower.slice(match.index + match[0].length, match.index + match[0].length + 48)
        for (const [concept, kit] of table.en) {
          if (!kit || facts.has(kit)) continue
          const escaped = concept.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          if (new RegExp(`(?<!\\w)${escaped}(?!\\w)`).test(window)) {
            facts.set(kit, { kit, source: "catalog", reason: "requested capability · " + concept })
          }
        }
      }
    }
  }
  return [...facts.values()]
}
