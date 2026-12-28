import { operationRoles } from "./operation-roles.js"
import { expandSharedObjects } from "./action-phrases.js"
import type { Evidence } from "./capabilities.js"

// Sparse bilingual concept vectors. The action and the object must both be
// supported within one clause. Independent capabilities can coexist, even
// when none of the catalog's trigger sentences match the wording.
type Concept = [string, RegExp]
const actions: Concept[] = [
  ["import", /\b(?:import(?:ing)?|load|read|ingest|parse|restore)\b|导入|读取|载入|读入/i],
  ["export", /\b(?:export(?:ing)?|write|append|save as|save (?:it|them|this|the result) (?:as|to))\b|导出|写入|追加到|另存/i],
  ["authenticate", /\b(?:confirm\w*|identif\w*|verify|validat\w*|authenticat\w*|require|check|unlock|sign in|prove)\b|确认|核实|校验|验证|解锁|鉴权|认证|登录/i],
  ["persist", /\b(?:persist\w*|remember|retain|keep|restore|survive|save|store|resume|recover)\b|保存|恢复|记住|保留|存储|持久化/i],
  ["speak", /\b(?:say|speak|voice|read out|read\b.{0,50}\bout loud)\b|读出|念给|播报|朗读/i],
  ["choose", /\b(?:pick|select|choose|browse|attach)\b|挑选|选取|选一|选择|从.{0,5}选/i],
  ["share", /\b(?:share|send|forward|hand off)\b|分享|转发|发送到/i],
  ["capture", /\b(?:take|shoot|snap|capture|open|launch|start|preview)\b|拍摄|拍一|拍照|打开|启动|预览/i],
  ["listen", /\b(?:listen|recognize|transcribe|dictate|convert|turn)\b|听写|转写|转成|识别/i],
  ["request", /\b(?:fetch|download|load|send|upload|retrieve|query|call|request|post|pull|refresh)\b|下载|请求|上传|拉取|刷新|访问|获取/i],
  ["render", /\b(?:draw|render|show|display|place|insert|add|build|create|make|put)\b|绘制|显示|展示|添加|加一|新增|放置|实现/i],
  ["notify", /\b(?:publish|post|issue|dismiss|remove|clear|cancel|withdraw|update|send|schedule|replace)\b|发布|发出|清除|更新|取消|撤销|移除|发送/i],
  ["copy", /\b(?:copy|paste|cut|put)\b|复制|粘贴|拷贝/i],
  ["locate", /\b(?:find|obtain|determine|retrieve|get|track|read|locate|use|show|request|detect)\b|获取|显示|读取|跟踪|定位/i],
  ["hash", /\b(?:compute|calculate|generate|verify|compare|derive|create|hash)\b|校验|计算|生成|验证/i],
  ["encrypt", /\b(?:encrypt|decrypt|sign|verify|derive|generate)\b|加密|解密|签名|验签|生成/i],
  ["play", /\b(?:play|pause|stream|seek|resume|stop|loop)\b|播放|暂停|快进|循环播放/i],
]
const objects: Concept[] = [
  ["document", /\b(?:(?:text|csv|json|xml|txt|local|sandbox|log|backup|configuration|user.selected|plain.text|markdown|external|downloaded) files?|files? (?:on disk|in the sandbox)|from (?:a |the )?file|[\w-]+\.(?:txt|csv))\b|(?:文本|本地|备份|沙箱|日志|CSV|JSON|TXT|配置)文件|从文件中/i],
  ["biometric", /\b(?:fingerprints?|face id|biometrics?|facial recognition)\b|指纹|生物识别|人脸/i],
  ["setting", /\b(?:(?:local|persistent|saved|app) settings?|toggle|switch|sort order|selected (?:tab|category|filter)|last (?:choice|selection|view)|user preference|across (?:app )?(?:launches|restarts)|after (?:a |an )?(?:restart|relaunch))\b|开关状态|偏好设置|排序方式|选中的分类|上次选择|重启后|下次打开/i],
  ["speech", /\b(?:aloud|out loud|through (?:the )?speaker|spoken words|voice output|the (?:title|result|text|tasks?|message))\b|读出|念给|播报|朗读/i],
  ["album", /\b(?:an? |the )?(?:image|picture|photo)s?\b.{0,30}\b(?:gallery|album|library)\b|\b(?:photo roll|camera roll|photo album)\b|相册|图库/i],
  ["sheet", /\b(?:other apps?|another app|system shar(?:e|ing)|sharing (?:menu|panel|sheet)|share targets?)\b|其他应用|系统分享|分享菜单/i],
  ["camera", /\b(?:camera preview|(?:the |device |rear |front )camera|a (?:new )?(?:photo|picture|selfie))\b|摄像头|相机|拍照|拍一张/i],
  ["dictation", /\b(?:spoken (?:words|input|commands?)|dictation|speech to text|speech into text|voice (?:notes?|input|commands?))\b|语音输入|语音转|语音命令|听写/i],
  ["endpoint", /\b(?:remote (?:api|endpoint|server|json)|rest(?:ful)? (?:api|endpoint|service)|online (?:task list|feed|data)|https?:\/\/|server via https?)|远程接口|在线数据|服务器接口|在线任务列表/i],
  ["control", /\b(?:checkbox|toggle|slider|dropdown|bottom sheet|carousel|modal|progress bar|spinner|action bar|tab bar|tab strip|toolbar|toolbar item|floating action|empty state|banner|text box|input field|search field|toast|on-screen|new screen|swipe action)s?\b|复选框|进度条|滑块|下拉菜单|提示条|操作栏|标签栏|工具栏|弹窗|搜索栏|轮播图|空状态/i],
  ["notification", /\b(?:task |system |scheduled |pending |ongoing |status bar )notifications?\b|(?:任务|待办|系统|常驻|本地)通知/i],
  ["clipboard", /\b(?:system clipboard|paste buffer|clipboard|pasteboard)\b|粘贴板|剪贴板/i],
  ["coordinates", /\b(?:where (?:i am|the user is|the phone is)|(?:my|current|device|user.?s) (?:gps )?(?:position|coordinates)|gps fix)\b|我的位置|当前位置|所在位置|当前坐标/i],
  ["digest", /\b(?:sha[- ]?(?:1|256|384|512)|md5|hmac)\b/i],
  ["cipher", /\b(?:aes|rsa|aes-gcm|ecdsa|ed25519|pbkdf2)\b/i],
  ["video", /\b(?:video|mp4|movie|media stream)\b|视频|影片/i],
]

// Multiple action aliases map to the same responsibility. Retrieve only
// complete two-axis matches. A lone 'file', 'position' or 'read' is weak.
const prototypes: [string, string, string, string][] = [
  ["import", "document", "core-file-kit", "read file contents"],
  ["export", "document", "core-file-kit", "write file contents"],
  ["authenticate", "biometric", "user-authentication-kit", "authenticate with device biometrics"],
  ["persist", "setting", "arkdata", "retain a local preference across launches"],
  ["speak", "speech", "core-speech-kit", "read text using speech synthesis"],
  ["choose", "album", "media-library-kit", "choose media from the photo library"],
  ["share", "sheet", "share-kit", "pass data through the system sharing UI"],
  ["capture", "camera", "camera-kit", "capture or preview camera input"],
  ["listen", "dictation", "core-speech-kit", "convert speech to text"],
  ["request", "endpoint", "network-kit", "request remote data"],
  ["render", "control", "arkui", "render interactive controls"],
  ["notify", "notification", "notification-kit", "manage a device notification"],
  ["copy", "clipboard", "basic-services-kit", "exchange clipboard data"],
  ["locate", "coordinates", "location-kit", "obtain the device position"],
  ["hash", "digest", "crypto-architecture-kit", "compute a cryptographic digest"],
  ["encrypt", "cipher", "crypto-architecture-kit", "use a cryptographic operation"],
  ["play", "video", "media-kit", "control video playback"],
]

export function semanticIntent(text: string) {
  const matches: Evidence[] = []
  const frames = []
  const language = text.replace(/\b\w+\.(?:toggle|switch|remove|copy|read|save|restore|capture|choose)\b/g, " ")
    .replace(/\b(?:tap|click|touch|press) to toggle\b/gi, " ")
  for (const clause of expandSharedObjects(language).split(/[;!?\n。！？；]|\.\s+/).slice(0, 32)) {
    // Keep short sequences together for shared targets ("pick a photo,
    // crop it"). Long clauses are bounded to avoid cross-task matches.
    for (const fragment of clause.split(/[,，]\s*|\b(?:and then|then)\b|然后|再把|之后再/i).slice(0, 24)) {
      matches.push(...operationRoles(fragment))
    }
    // Support an operation referring back to a resource selected earlier
    // in the sentence. This is only safe for a small set of typed objects.
    if (/\bPDF\b/i.test(clause) && /\b(?:annotat\w*|highlight\w*|page count|watermark)\b|批注|注释|页数/i.test(clause)) {
      matches.push({ kit: "pdf-kit", source: "semantic", reason: "annotate or inspect the selected PDF" })
    }
    if (/\b(?:image|photo|snapshot|picture|bitmap|thumbnail)\b|图片|照片|位图/i.test(clause)
        && /\b(?:scale|shrink|resize|crop|rotate|compress|resample|decode) (?:it|them|each)\b|裁剪后|再(?:压缩|解码|裁剪)/i.test(clause)
        && !/\b(?:qr|barcode|archive|screenshot of)\b|二维码|压缩包/i.test(clause)) {
      matches.push({ kit: "image-kit", source: "semantic", reason: "transform the selected image" })
    }
    const verbs = actions.filter(([, pattern]) => pattern.test(clause)).map(([id]) => id)
    const nouns = objects.filter(([, pattern]) => pattern.test(clause)).map(([id]) => id)
    if (!verbs.length || !nouns.length) continue
    const constraints = []
    if (/\b(?:local|offline|on device|sandbox)\b|本地|离线|沙箱/i.test(clause)) constraints.push("local")
    if (/\b(?:after|before|only if|once|when|until)\b|之后|之前|成功后|时才/i.test(clause)) constraints.push("sequence")
    if (/\b(?:existing|provided|supplied)\b|已有|现有|给定/i.test(clause)) constraints.push("existing")
    frames.push({ actions: verbs, objects: nouns, constraints })
    for (const [verb, noun, kit, reason] of prototypes) {
      if (!verbs.includes(verb) || !nouns.includes(noun)) continue
      if (noun === "document" && /\b(?:source code|source files?|project files?|fixtures?|sample data|given (?:a )?string)\b|源码|源文件|测试数据/i.test(clause)) continue
      if (noun === "speech" && /读出(?:返回|变量|文件|数据|缓存|像素|(?:系统|手机)?日历)|屏幕朗读服务|screen[- ]reader|读屏|朗读(?:按钮|开关)|\bread[ -]aloud (?:button|toggle)/i.test(clause)) continue
      if (noun === "control" && /\b(?:persist|remember|store|save|restore) (?:the )?(?:show|display)\b/i.test(clause)) continue
      if (noun === "setting" && /\brestore (?:them|it) when\b|\b(?:only in memory|in-memory|session only|file|keep .{0,16}(?:visible|disabled|enabled))\b|只在内存|文件/i.test(clause)) continue
      if (noun === "coordinates" && /\b(?:scroll|cursor|playback|supplied|provided|passed in)\b|滚动|光标|传入/i.test(clause)) continue
      if (noun === "camera" && /\b(?:screenshot|gallery|album|photo picker|camera roll|mock camera)\b|相册|截图/i.test(clause)) continue
      if (noun === "biometric" && /\b(?:detect faces?|file fingerprint|certificate fingerprint)\b|检测人脸|文件指纹/i.test(clause)) continue
      if (noun === "endpoint" && /\b(?:parse|split|normalize|validate|extract)\b[^.!?]{0,48}\b(?:url|hostname|domain|path)\b|解析网址|提取域名/i.test(clause)) continue
      if (noun === "sheet" && /\b(?:via https?|to (?:the )?server)\b/i.test(clause)) continue
      matches.push({ kit, source: "semantic", reason })
    }
  }
  return { matches, frames }
}
