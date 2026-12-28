import { tokenize, type Composition } from "@skillcontract/core"
import { currentWork, dataTransform, dependencies, type Evidence } from "./capabilities.js"
import { recipeCapabilities } from "./recipes/capabilities.js"
import { catalogRoles } from "./operation-roles.js"
import { implementationOptions } from "./implementation-options.js"
import { COPY_TEXT, SHARE_TEXT, expandSharedObjects, INTERNAL_SHARING } from "./action-phrases.js"
import { semanticIntent } from "./semantic-intent.js"
import { featureKits, supportsDomains } from "./feature-intent.js"
import { feedbackTokens, normalizeFeedbackTask } from "./feedback.js"

const PLATFORM = /\b(?:harmonyos|openharmony|arkts|arkui|deveco|ohpm)\b|鸿蒙|@(?:kit|ohos|hms)[./]/i
const OTHER_PLATFORM = /\b(?:android|ios|flutter|react|swift(?:ui)?|kotlin|java|vue(?:\.js)?|next\.js|node\.js|nodejs|python|django)\b/i
const REACT_IMPERATIVE = /(^|[.!?。！？\n])\s*(?:please\s+)?react(?=\s+to\b)/gi
// Directory and file names describe the edit target, not requested SDK features.
// Keep the suffix for reference language selection. Feedback still uses the full task.
// A path separator delimits a Unicode basename. For a bare filename, keep
// adjoining Chinese prose, which commonly has no whitespace before the name.
const SOURCE_FILE = /(?<![\w.@~+/\\-])(?:(?:[a-z]:)?[\w.@~+/\\-]*[/\\][\p{L}\p{N}_.@~+-]+|[\w.@~+-]+)(\.(?:ets|ts|js|json5?|cpp|cc|cxx|c|hpp|hh|hxx|h))\b/giu
const CORE_KIT_REQUEST = /(?:@kit[./]|\b(?:use|using|choose|select)\s+(?:the\s+)?|(?:使用|选用|采用)\s*)(arkts|arkui)\b(?:\s*(?:and|plus|&|和|与|、)\s*(arkts|arkui)\b)?/gi
// Disabling a control is UI work. Only an affirmative instruction to
// disable a Kit or service constitutes a veto, and it ends at a new action.
const DISABLE_SERVICE = /(\b(?:do not|don['’]t|never|must not) |不要|禁止|不能|别)?(?:\bdisable\b(?: the)?|禁用|停用|排除)[ \t]*[\x60"']?(@kit[./]\w+|(?:[a-z0-9-]+[ \t]+){0,4}?[a-z0-9-]*kit\b|ark(?:ui|data|ts|web)\b|(?:fingerprint|face|biometric) authentication\b|clipboard\b|sharing\b|(?:指纹|人脸|身份)(?:认证|验证|识别)|生物识别|剪贴板|系统分享)[\x60"']?/gi
function serviceVeto(match: string, preserve: string, service: string, offset: number, source: string) {
  const tail = source.slice(offset + match.length).trimStart()
  // In "disable the ArkUI read-aloud button", ArkUI qualifies the
  // control. Keep its owner and stop before a separate action.
  if (/^(?:@kit[./])?arkui$/i.test(service) &&
      /^(?:(?:(?!(?:and|then|but)\b)[a-z-]+[ \t]+){0,3}(?:button|control|menu|switch|toggle|input|field)\b|(?:(?!并|再|且|然后|但|添加|新增|使用)\p{Script=Han}){0,10}(?:按钮|菜单|开关|控件|输入框))/iu.test(tail)) {
    return " ArkUI "
  }
  if (preserve || /^(?:(?:button|control|menu|switch)\b|按钮|菜单|开关|控件)/i.test(tail)) return " "
  const nextAction = /^(?:(?:and|then) (?:add|implement|create|open|use)\b|(?:并且?|再|然后)(?:添加|新增|实现|调用|打开|使用))/i.test(tail)
  return "禁止" + service + (nextAction ? ", " : "")
}
const NEGATION = /(?:\b(?:do not|don['’]t|must not|mustn['’]t|shouldn['’]t|(?:can['’]t|cannot)(?= (?:use|implement|add|include))|never|neither|nor|no|not|without|avoid|exclude|instead of)\b(?!\s+only\b)|(?:不需要|无需|无须|不要|不应|禁止|避免|别再|别提|不提及|(?:请|切)?勿|不使用|不支持|不得|不许|不准|别使用|(?:不可(?:以)?|不能)(?=用|使用|实现|添加|接入|调用)|不允许|别用|不做|不接入|没有|不用|不必))(?<scope>(?:(?!\b(?:but|instead)\b|但(?:是|要)?|而是|改用|换成)(?:@kit\.|\.(?:ets|cpp|cc|cxx|c|hpp)\b|[^.!?;,:\n。！？；，：]))*)/giu
const PUSH_ONLY = /\b(?:push[-\s]+(?:notifications?|alerts?|messages?)|(?:cloud|remote)\s+push|notifications? (?:in|from) the cloud)\b|云推送|推送通知/giu
const LOCALIZATION_INTENT = /\b(?:locali[sz](?:e[ds]?|ation(?:kit)?|ing)|internationali[sz]\w*|i18n|l10n|multi[- ]?lingual|multiple languages|(?:system|device) language|translated (?:\w+ )?(?:strings?|arrays?|resources?)|intl\.DateTimeFormat|english and (?:simplified |traditional )?chinese)\b|国际化|本地化|多语言|多语种|翻译/i
const LOCALIZATION_CONTEXT = /\b(?:locale(?:s|config)?|languages?|rtl|right-to-left)\b|语言|多语|中英文|区域设置|用户区域|从右到左/i
const UI_TARGET = /\b(?:arkui|ui|app|pages?|screens?|labels?|strings?|resources?|interface)\b|应用|页面|界面|文案|资源|字符串/i
const USER_RUNS_CHECKS = /\b(?:(?:i|we)(?:['’]ll| will)\s+(?:run|handle|do)|leave)\s+(?:(?:the|builds?|and|automated|device|ui|unit|integration|on-device)\s+){0,8}(?:builds?|tests?|checks?|testing)\b(?:\s+to me\b)?/gi
const GEOLOCATION_CUES = [
  /\b(?:location[- ]?kit|geo[- ]?locat(?:e|ion(?:manager)?)|geo[- ]?cod(?:e|ing)|gnss|gps|latitude|longitude|lat\s*[/,]\s*(?:long|lon|lng))\b|地理(?:位置|坐标|编码)|经纬度|经度|纬度/i,
  /\b(?:current|live|my|(?:user|device)(?:['’]s)?|geographic(?:al)?)\s+location\b(?!\s+of\b)|\blocation\s+(?:permissions?|updates?|tracking|APIs?|of (?:the )?(?:user|device))\b|(?:当前|实时|用户|设备)位置|定位(?:权限|服务|能力|数据|结果|信息|API)/i,
  /\b(?:user|device)(?:['’]s)?\s+(?:(?:current|live)\s+)?position\b|\b(?:current|live)\s+position\s+(?:on|in)\s+(?:(?:a|the)\s+)?map\b|(?:获取|读取|请求|开启|持续|实时|记录|订阅|接入)定位/i,
]

// A feature prohibition can contradict an affirmative action even if the
// developer never names a Kit. Different authentication methods share one
// owner, so a ban on one method must not veto all its siblings.
function prohibitsAuthentication(scope: string, current: string): boolean {
  const subject = scope.trim()
    .replace(/^(?:(?:implement\w*|integrat\w*|add\w*|include|use|require|enable|perform|start|verify|check|do|the|any|need to)\s+){0,5}/i, "")
    .replace(/^(?:实现|添加|接入|使用|进行|做|启用|验证|检查)/, "")
  if (!/^(?:auth(?:enticate|entication)?|(?:user|device) auth(?:entication)?|identity verification|fingerprints?|face|pin|passcode|password|biometrics?)\b|^(?:(?:用户|身份)?认证|指纹|人脸|面容|密码|口令|生物识别)/i.test(subject)
      || /\b(?:buttons?|icons?|labels?|dialogs?|screens?|messages?|prompts?|copy|examples?|enrolled|available)\b|按钮|提示|页面|弹窗|文案|示例|已录入|可用/i.test(subject)) return false
  const methods = [/\bfingerprints?\b|指纹/i, /\bface\b|人脸|面容/i, /\b(?:pin|passcode|password)\b|密码|口令/i]
  const specific = methods.filter(pattern => pattern.test(subject))
  if (specific.length) return specific.some(pattern => pattern.test(current))
  return !/\bbiometrics?\b|生物识别/i.test(subject) || /\b(?:biometrics?|fingerprints?|face)\b|生物识别|人脸|面容|指纹/i.test(current)
}

// A Kit may provide independent operations. For a specific veto match both
// the prohibited operation and the current task. For example, observing the
// default network does not issue an outbound request, and a SQLite database
// need not use the Preferences API.
type OperationLimit = [owner: string, prohibition: RegExp, requested: RegExp, domainWide?: boolean]
const either = (first: RegExp, second: RegExp) => new RegExp(first.source + "|" + second.source, "i")
const REQUEST_DATA = /\b(?:https? (?:get|head|post|put|delete|patch|requests?)|(?:over|via|using|through) https?|(?:fetch|send|upload|download|post|retrieve|request|call)\b.{0,50}\b(?:https?|server|endpoint|remote|api)|network requests?|http\.createHttp)\b|网络请求|(?:请求|发送|访问|下载|上传).{0,16}(?:服务器|https?|接口)|https?\s*(?:请求|获取|提交)/i
const OPERATION_LIMITS: OperationLimit[] = [
  ["core-speech-kit", /^(?:speech synthesis|text[- ]to[- ]speech|tts|synthesi[sz]e speech|read\b.{0,48}\baloud|语音合成|朗读|语音播报)$/i,
    /\b(?:speech synthesis|text[- ]?to[- ]?speech|tts|synthesi[sz]\w*\b.{0,40}\bspeech|read\b.{0,50}\b(?:aloud|out loud)|speak|spoken playback)\b|语音合成|朗读|念出|语音播报/i],
  ["core-speech-kit", /^(?:speech recognition|speech[- ]to[- ]text|dictation|语音识别|语音转文字|听写)$/i,
    /\b(?:speech recognition|speechRecognizer|speech[- ]to[- ]text|dictation|transcribe)\b|语音识别|语音转文字|听写/i],
  ["basic-services-kit", /^(?:(?:system )?(?:clipboard|pasteboard)(?: access)?|(?:系统)?(?:剪贴板|粘贴板))$/i,
    either(COPY_TEXT, /\b(?:clipboard|pasteboard|getSystemPasteboard)\b|剪贴板|粘贴板/i)],
  ["share-kit", /^(?:(?:system )?shar(?:e|ing)(?: (?:sheet|panel|menu|dialog))?|sharing functionality)$|^(?:系统)?分享(?:面板|菜单|功能)?$/i,
    either(SHARE_TEXT, /\b(?:system shar(?:e|ing)|share directly|shar(?:e|ing) (?:sheet|panel|menu|dialog)|shareController|systemShare)\b|系统分享|分享面板|分享菜单|直接分享/i)],
  ["arkdata", /^(?:(?:local |relational |sql )*(?:database|db|sqlite|rdb|relationalStore)s?)$|^(?:本地|关系型?)?数据库$/i,
    /\b(?:sqlite|rdb|rdbStore|relationalStore|(?:local|sql|relational) (?:database|db)|database (?:rows?|records?))\b|数据库|关系库/i],
  ["arkdata", /^(?:preferences|getPreferences|首选项|偏好设置)$/i,
    /\b(?:preferences|getPreferences)\b|首选项|偏好设置/i],
  ["arkdata", /^(?:local (?:storage|persistence)|本地存储|本地持久化)$/i,
    /\b(?:sqlite|rdb|rdbStore|relationalStore|preferences|getPreferences|local (?:database|storage|persistence))\b|数据库|首选项|本地存储|本地持久化/i, true],
  ["network-kit", /^(?:(?:outbound |external |remote |network |https? |api )+(?:calls?|requests?)|https?)$|^(?:对外|外部|远程|网络|https?)\s*(?:请求|调用)$/i,
    REQUEST_DATA],
  ["network-kit", /^(?:network|networking|network access|internet|联网|网络)$/i, REQUEST_DATA, true],
]
function operationLimits(scope: string) {
  const subject = scope.trim()
    .replace(/^(?:(?:use|using|implement\w*|integrat\w*|add\w*|include|enable|start|create|open|invoke|issue|send|make|call|perform|the|any|a|an)\s+){0,5}/i, "")
    .replace(/^(?:实现|添加|接入|使用|执行|开启|发起|调用|发送|调起|打开|创建|进行|做|用)/, "").trim()
  return OPERATION_LIMITS.filter(([, prohibition]) => prohibition.test(subject))
}

// ArkUI also uses translate for movement. Only expand translation requests
// about language or UI copy, not transforms or source-language conversions.
function localizationIntent(task: string): boolean {
  if (LOCALIZATION_INTENT.test(task)) return true
  return task.split(/[.!?;\n]/).some(clause =>
    /\btranslat(?:e[ds]?|ing|ions?)\b(?!\s*\()/i.test(clause)
    && !/\b(?:axis|offset|transforms?|animations?|code|(?:to|into|from)\s+(?:arkts|javascript|typescript))\b|\d\s*(?:vp|px|%)|\b[xy]\s*:/i.test(clause)
    && /\b(?:translations|text|strings?|labels?|titles?|messages?|locales?|languages?|pages?|screens?|resources?|interface)\b/i.test(clause),
  )
}

// These recipes share common words with instructions to read files, edit
// components, report status or leave testing to the user. Require evidence
// for the actual feature in the positive part of the request.
const RECIPE_CUES = new Map<string, (task: string) => boolean>([
  ["core-file-kit-network", task =>
    /\b(?:(?:up|down)load\w*|file transfers?)\b|上传|下载|文件传输/i.test(task) ||
    (/\b(?:remote|servers?|https?|network|online)\b|远端|远程|服务端|服务器|网络/i.test(task)
      && /\b(?:fetch\w*|requests?|responses?|content|files?|resources?|assets?)\b|获取|请求|响应|内容|文件|资源/i.test(task)
      && /\b(?:cach(?:e[ds]?|ing)|sav(?:e[ds]?|ing)|offline)\b|缓存|保存|离线/i.test(task))],
  ["local-persistence", task => !/\b(?:sqlite|relational database|RdbStore|relationalStore)\b|关系型?数据库|本地关系库/i.test(task)],
  ["media-playback", task => !/\bAVPlayer\b/i.test(task) || /\b(?:controls?|player (?:page|screen)|buttons?|progress bar|arkui|ui)\b|控件|进度条|界面|按钮/i.test(task)],
  ["http-fetch-and-render", task => /\b(?:https?|REST(?:ful)?|fetch(?:ing)?|endpoint|remote (?:api|data)|network requests?)\b|网络请求|远程接口|请求数据/i.test(task)],
  ["test", task =>
    /\b(?:(?:unit|ui|automated|automation|integration|end[- ]to[- ]end) test(?:s|ing)?|test (?:cases?|suite|ui|rendering)|uitest|hypium|verify rendering)\b/i.test(task)
    || /\b(?:write|add|create|implement)\s+(?:\w+\s+){0,3}tests?\b/i.test(task)
    || /单元测试|自动化测试|界面测试|组件测试|UI\s*测试|测试\s*(?:UIAbility|ArkUI)|验证.{0,12}(?:渲染|点击|状态变化)/i.test(task)],
  ["localization", task => localizationIntent(task) || LOCALIZATION_CONTEXT.test(task)],
  ["location", task => GEOLOCATION_CUES.some(cue => cue.test(task))],
])

export function localizedUI(task: string): boolean {
  return localizationIntent(task) && UI_TARGET.test(task)
}

// These cues distinguish capabilities whose general vocabulary overlaps
// other Kits, such as display controls versus media controls.
const DIRECT_CAPABILITIES = [
  {
    kits: ["arkui"],
    cues: [/\b(?:screen|layout|page|arkui)\b|界面|布局|页面/i, /\b(?:titles?|headings?|labels?)\b|标题/i, /\bbuttons?\b|按钮/i],
  },
  {
    kits: ["map-kit", "location-kit"],
    cues: [/\b(?:on|in)\s+(?:(?:a|the)\s+)?map\b|在地图上|地图中/i, /\b(?:current|user(?:'s)?|device)\s+(?:geographical\s+)?location\b|当前位置|用户位置|设备位置/i],
  },
  {
    kits: ["media-kit"],
    cues: [/\b(?:mp4|avplayer)\b|本地视频/i, /\b(?:play(?:ing|back)?|seek(?:ing)?|pause)\b|播放|暂停/i],
  },
  {
    kits: ["connectivity-kit"],
    cues: [/\b(?:bluetooth\s+low\s+energy|ble|蓝牙)\b|蓝牙/i, /\bgatt\b|特征值/i],
  },
  {
    kits: ["notification-kit"],
    cues: [/\blocal\s+(?:reminders?|notifications?)\b|本地通知|本地提醒/i],
  },
]

const CAPABILITIES = [
  {
    terms: LOCALIZATION_INTENT,
    kits: ["localization-kit"],
    recipe: /\blocalization\b|国际化|本地化/i,
  },
  {
    terms: /\b(?:networks?|networking|http|websockets?|internet)\b|网络|联网/i,
    kits: ["network-kit", "network-boost-kit", "remote-communication-kit"],
    recipe: /\b(?:network|http|websocket)\b|网络请求/i,
  },
  {
    terms: /\b(?:local\s+(?:storage|persistence|database)|preferences|persist(?:ence)?)\b|本地存储|本地持久化|本地数据持久化|首选项/i,
    kits: ["arkdata", "core-file-kit", "asset-store-kit"],
    recipe: /\blocal[- ]persistence\b|本地(?:数据)?持久化/i,
  },
  {
    terms: /\b(?:sync(?:ing|hroniz\w*|hronis\w*)?|cross[- ]device|distributed)\b|同步|跨设备|分布式/i,
    kits: ["distributed-service-kit", "cloud-foundation-kit"],
    recipe: /\b(?:sync|distributed|cross[- ]device)\b|同步|跨设备|分布式/i,
  },
  {
    terms: /\bnotifications?\b|通知/i,
    kits: ["notification-kit", "push-kit", "live-view-kit"],
    recipe: /\bnotification\b|通知/i,
  },
]

const GENERIC_WORDS = new Set([
  "about", "add", "app", "basic", "build", "can", "could", "current", "does", "function", "how",
  "implement", "just", "make", "need", "page", "pages", "please", "project", "simple", "some", "there",
  "through", "today", "want", "what", "you", "your", "harmonyos", "openharmony", "deveco", "ohpm",
])

function evidenceTokens(text: string): Set<string> {
  const words = tokenize(text.replaceAll(/([a-z])-(?=[a-z])/gi, "$1 "), { dropStructuralCjk: true })
  const acronyms = (text.match(/\b[A-Z]{2}\b/g) ?? []).map((word) => word.toLowerCase())
  return new Set([...words, ...acronyms]
    .filter((word) => !GENERIC_WORDS.has(word))
    .map((word) => word.replace(/^scan(?:ner|ners|ning|ned)$/, "scan").replace(/(?<=[a-z]{3}[^s])s$/, "")))
}

function phraseMatches(query: Set<string>, clause: string, strict: boolean): boolean {
  return clause.split(/\s+\/\s+/).some((translation) => {
    const terms = evidenceTokens(translation)
    const overlap = [...terms].filter((term) => query.has(term)).length
    const cjk = /\p{Script=Han}/u.test(translation)
    if (cjk) return overlap >= (strict ? 4 : 3) && overlap / terms.size >= 0.2
    return overlap >= (strict ? 3 : 2) && overlap / terms.size >= (strict ? 0.4 : 0.5)
  })
}

// A request to write release notes may accompany implementation work.
// Only suppress a writing task if no other clause asks for a code change.
function documentationOnly(task: string): boolean {
  if (/\b(?:browser extension|chrome extension|web browser add-on)\b|浏览器插件/i.test(task) && !PLATFORM.test(task)) return true
  if (/\b(?:release notes?|readme|change ?log|copy deck|marketing (?:text|copy)|bug report|user manual|design document|product brief|pull request description)\b|需求表|周报|营销文案|产品文案|宣传稿|新闻稿|小红书文案|用户手册/i.test(task)
    && /\b(?:edit|revise|reword|summari[sz]e|rewrite|delete|replace|polish|draft|write|correct|change|proofread)\b|润色|改写|修改|只改|调整|写|整理|总结/i.test(task)
    && !/\b(?:implement|integrate|refactor|use|wire|fix the code|add (?:an? |the )?(?:new )?(?:button|feature|control))\b|实现|接入|开发|修复|新增.{0,8}功能/i.test(task)) return true
  if (/\b(?:only (?:change|update|edit) (?:the )?(?:sample|fixture|test) (?:data|json)|(?:fixtures?|sample data) only)\b|(?:只|仅)(?:改|更新|补充|修改).{0,15}(?:样例|示例数据|测试数据)/i.test(task)) return true
  if (/\b(?:only (?:edit|change|update|write) (?:that |the )?(?:markdown|readme)|(?:markdown|readme|documentation)[ -]only)\b|(?:仅|只)(?:修改|更新|改)\s*(?:文档|说明文件|README)/i.test(task)) return true
  const writing = /(?:README|说明文档|项目文档).{0,60}(?:合并|润色|缩写|改写|介绍|描述|段落|文案)/i
  const prose = /\b(?:write|edit|update|draft)\b[^.?!]{0,36}\.md\b|\b(?:write|draft|edit|update)\b[^.?!]{0,40}\b(?:release notes|changelog|marketing copy)\b|(?:写|润色).{0,20}(?:更新说明|发布说明|宣传文案)/i
  const checklist = /\bmanual checklist\b/i.test(task) && /\.md\b/i.test(task)
  if (!checklist && !writing.test(task) && !prose.test(task)) return false
  const clauses = task.split(/[.!?;,\n。！？；，]|\b(?:then|and)\b|然后|同时|并且/i)
  return !clauses.some(clause => !writing.test(clause) && !prose.test(clause) && !/\bmanual checklist\b/i.test(clause)
    && /\b(?:implement|add|build|fix|refactor|wire|use|create|integrate|render|persist|install)\b|实现|添加|开发|接入|修复|使用/i.test(clause))
}

type CatalogWithRules = {
  name: string
  contract?: {
    use_when: string[]
    routing?: {
      prerequisites?: Array<{ kit: string; reason: string; when: string[] }>
      permissions?: string[]
      veto_phrases?: string[]
    }
  }
}

function containsLiteralPhrase(text: string, phrase: string): boolean {
  const clean = phrase.normalize("NFKC").trim().toLowerCase()
  if (!clean) return false
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const left = /^\w/.test(clean) ? "(?<!\\w)" : ""
  const right = /\w$/.test(clean) ? "(?!\\w)" : ""
  return new RegExp(left + escaped + right, "iu").test(text.normalize("NFKC"))
}

export function analyzeTask(task: string, skillNames: Set<string>, project = false, bundled = true,
  catalog: readonly CatalogWithRules[] = []) {
  const exclusions: string[] = []
  const files: string[] = []
  // Treat paths as opaque until after negation. Only positive references
  // may lead to a bounded workspace read.
  const paths: string[] = []
  const positiveTask = currentWork(task.replace(/[\u0001\u0002]/g, ""))
    .replace(USER_RUNS_CHECKS, " ")
    .replace(/\buse (?:only )?(?:project )?file (?:read and edit )?tools\b(?: and (?:relevant )?local (?:guides|references))?(?: only)?/gi, " ")
    .replace(/\b(?:has|have|with|when there is) no (default network|network connection|connectivity)\b/gi, "missing $1")
    .replace(/\bno (matches|results)\b/gi, "empty $1")
    .replace(/\bexclude ([^.!?;,]{1,48}) from accessibility focus\b/gi, "remove $1 from accessibility focus")
    .replace(/\b(?:never|do not|don't) show ([^.!?;,]{1,48}) if\b/gi, "hide $1 if")
    .replace(SOURCE_FILE, (file, suffix) => {
      // Standalone .js names can identify a framework such as React.js.
      if (/\.js$/i.test(file) && !/[/\\]/.test(file)) return file
      return " " + "\u0001" + (paths.push(file) - 1) + "\u0002" + suffix
    }).replace(DISABLE_SERVICE, serviceVeto).replace(NEGATION, (...args) => {
      const scope = (args.at(-1) as { scope: string }).scope
      if (scope.trim()) exclusions.push(scope)
      return " "
    }).replace(/\u0001(\d+)\u0002(\.(?:ets|ts|js|json5?|cpp|cc|cxx|c|hpp|hh|hxx|h))\b/gi, (_, index, suffix) => {
      if (paths[index] && /^\.(?:ets|ts)$/i.test(suffix)) files.push(paths[index])
      return suffix
    }).trim()
  const platform = PLATFORM.test(positiveTask)
  const otherPlatform = OTHER_PLATFORM.test(positiveTask.replace(REACT_IMPERATIVE, "$1"))
  const planningOnly = /(?:拆分|拆成|规划).{0,22}(?:步骤|计划)|\b(?:break down|organize) (?:my|these) (?:tasks|errands)\b/i.test(positiveTask)
    && !platform && !/\b(?:implement|code|app)\b|实现|开发|应用/i.test(positiveTask)
  // Match the bilingual recipe's "multilingual resources" wording without
  // changing the task used for exclusions, user feedback or reference lookup.
  const localize = (platform || (project && !otherPlatform)) && localizationIntent(positiveTask)
  const features = featureKits(positiveTask, localize, bundled)
  const searchText = localize ? positiveTask + " multilingual resources" : positiveTask
  const query = evidenceTokens(searchText)
  const rawTokens = new Set(tokenize(searchText))
  const variantTokens = [...query].filter((token) => /^[a-z][a-z]+$/.test(token) && !rawTokens.has(token))
  const sdkKits = new Map([...skillNames].map(kit => [kit.replaceAll("-", ""), kit]))
  const displayNames = [...skillNames].filter(kit => /^[a-z0-9]+(?:-[a-z0-9]+)*-kit$/.test(kit))
    .map(kit => kit.replaceAll("-", String.raw`[^\S\r\n]+`))
  const names = [...displayNames, String.raw`[a-z][a-z0-9-]*`].join("|")
  const kitMentions = new RegExp(String.raw`@kit[./]([a-z][a-z0-9]*)\b|\b(${names})\b`, "gi")
  const namedKits = (text: string) => [...text.matchAll(kitMentions)].flatMap(([, module, label]) => {
    // Phrases such as "test kit" also occur in ordinary requests.
    if (label && /\s/.test(label) && !platform && (otherPlatform || (!project && !/^[A-Z].*\sKit$/.test(label)))) return []
    const kit = module ? sdkKits.get(module.toLowerCase())
      : (platform || (project && !otherPlatform)) && /[a-z][A-Z]/.test(label) && sdkKits.has(label.toLowerCase()) ? sdkKits.get(label.toLowerCase())
      : label.toLowerCase().replace(/\s+/g, "-")
    return kit && skillNames.has(kit) ? [kit] : []
  })
  const positiveKits = new Set(namedKits(positiveTask))
  const explicitCoreKits = new Set([...positiveTask.matchAll(CORE_KIT_REQUEST)]
    .flatMap(([, first, second]) => [first, second].filter(Boolean).map(kit => kit.toLowerCase())))
  const choiceLanguage = /\b(?:or|versus|vs)\b|或者|还是|或|二选一/i.test(positiveTask)
  const explicitKits = [...positiveKits].filter(kit => (kit !== "arkts" && kit !== "arkui") ||
    explicitCoreKits.has(kit) || (choiceLanguage && positiveKits.size > 1))
  const prohibited = new Set(exclusions.flatMap(namedKits))
  const excludedKits = new Set(prohibited)
  // A Kit name veto is narrower than a whole domain, e.g. "avoid Network
  // Kit" must not also prohibit an explicitly requested Network Boost Kit.
  const genericExclusions = exclusions.map((scope) => scope.replace(kitMentions, mention =>
    namedKits(mention).length ? " " : mention).replace(PUSH_ONLY, () => {
    excludedKits.add("push-kit")
    return " "
  }))
  const limits = genericExclusions.map(scope => ({ scope, operations: operationLimits(scope) }))
  const exclusiveCapabilities = CAPABILITIES.filter(({ terms, kits }) => limits.some(({ scope, operations }) =>
    terms.test(scope) && !operations.some(([owner, , , domainWide]) => !domainWide && kits.includes(owner))))
  for (const { kits } of exclusiveCapabilities) {
    for (const kit of kits) excludedKits.add(kit)
  }

  if (genericExclusions.some(scope => GEOLOCATION_CUES.some(cue => cue.test(scope)))) excludedKits.add("location-kit")

  const directKits = new Set([
    ...(GEOLOCATION_CUES.some(cue => cue.test(positiveTask)) && /\b(?:get|read|fetch|lookup|locate|track|request|query)\b|获取|查询|读取|定位服务/i.test(positiveTask) ? ["location-kit"] : []),
    ...DIRECT_CAPABILITIES.flatMap(({ kits, cues }) => cues.every((cue) => cue.test(positiveTask)) ? kits : []),
    ...features.kits,
  ])
  const trustedCatalog = bundled && !otherPlatform && (platform || project)
  const useSemantic = trustedCatalog && process.env.VERIKIT_SEMANTIC !== "off"
  const semantic = useSemantic ? semanticIntent(positiveTask) : { matches: [], frames: [] }
  let unresolvedChoice = false
  const options = implementationOptions(positiveTask, explicitKits, namedKits, part => {
    if (!trustedCatalog) return []
    const signals = [...featureKits(part, localizationIntent(part), true).kits,
      ...recipeCapabilities(part).map(f => f.kit),
      ...(useSemantic ? catalogRoles(part, catalog).map(f => f.kit) : []),
      ...(useSemantic ? semanticIntent(part).matches.map(f => f.kit) : [])]
    return signals.filter(kit => skillNames.has(kit))
  }, () => { unresolvedChoice = true })
  for (const kit of options.flat()) directKits.add(kit)
  const evidence = new Map<string, Evidence>()
  const recipeFacts = trustedCatalog ? recipeCapabilities(positiveTask) : []
  const catalogFacts = useSemantic ? catalogRoles(positiveTask, catalog) : []
  for (const fact of [...catalogFacts, ...semantic.matches, ...recipeFacts]) {
    if (!skillNames.has(fact.kit) || directKits.has(fact.kit)) continue
    evidence.set(fact.kit, fact)
  }
  for (const kit of directKits) evidence.set(kit, { kit, source: "action", reason: "matched capability" })
  for (const fact of features.evidence) evidence.set(fact.kit, fact)
  for (const kit of evidence.keys()) directKits.add(kit)
  for (const kit of explicitKits) evidence.set(kit, { kit, source: "explicit", reason: "requested Kit" })
  // A literal catalog match for "share text" cannot justify a cross-app
  // dependency when the only recipients are local components.
  if (!evidence.has("share-kit") && INTERNAL_SHARING.test(positiveTask)) excludedKits.add("share-kit")
  for (const fact of dependencies(positiveTask, new Set(evidence.keys()))) {
    directKits.add(fact.kit)
    evidence.set(fact.kit, fact)
    // A permission required by one implementation is not a shared dependency.
    for (const branch of options) {
      if (fact.for && branch.includes(fact.for) && !branch.includes(fact.kit)) branch.push(fact.kit)
    }
  }
  // Evaluate declarative prerequisites & operation veto phrases attached to Kit contracts.
  for (const skill of catalog) {
    const rules = skill.contract?.routing
    if (!rules) continue
    if (evidence.has(skill.name) && rules.prerequisites?.length) {
      for (const req of rules.prerequisites) {
        if (!skillNames.has(req.kit) || evidence.has(req.kit)) continue
        if (req.when.some(phrase => containsLiteralPhrase(positiveTask, phrase))) {
          const fact: Evidence = { kit: req.kit, for: skill.name, reason: req.reason, source: "prerequisite" }
          directKits.add(req.kit)
          evidence.set(req.kit, fact)
          for (const branch of options) {
            if (branch.includes(skill.name) && !branch.includes(req.kit)) branch.push(req.kit)
          }
        }
      }
    }
    if (rules.veto_phrases?.length && exclusions.length) {
      if (exclusions.some(scope => rules.veto_phrases!.some(phrase => containsLiteralPhrase(scope, phrase)))) {
        excludedKits.add(skill.name)
        if (evidence.has(skill.name)) prohibited.add(skill.name)
      }
    }
  }
  // A negated feature can still match a recipe triggered by a neighboring
  // action, e.g. a read-aloud button that must not start speech synthesis.
  const operationTask = limits.length ? expandSharedObjects(positiveTask) : positiveTask
  for (const { scope, operations } of limits) {
    for (const [owner, , requested] of operations) {
      if (!evidence.has(owner) || requested.test(operationTask)) {
        excludedKits.add(owner)
        if (evidence.has(owner)) prohibited.add(owner)
      }
    }
    if (evidence.has("user-authentication-kit") && prohibitsAuthentication(scope, positiveTask)) {
      prohibited.add("user-authentication-kit")
      excludedKits.add("user-authentication-kit")
    }
    for (const kit of featureKits(scope, false, bundled).kits) {
      if (!evidence.has(kit) && kit !== "arkui" && kit !== "arkts") excludedKits.add(kit)
    }
  }
  // A blocked alternative is distinct from a blocked requirement. Remove a
  // prohibited branch as a unit so its other Kits never become common work.
  const allowed = options.filter(group => group.every(kit => !excludedKits.has(kit)))
  if (allowed.length && allowed.length < options.length) {
    const remaining = new Set(allowed.flat())
    for (const kit of options.flat()) {
      if (remaining.has(kit)) continue
      excludedKits.add(kit)
      directKits.delete(kit)
      evidence.delete(kit)
    }
  }
  const optionGroups = allowed.length > 1 ? allowed : []
  const named = explicitKits.filter(kit => evidence.has(kit))
  // Keep a prohibited owner visible for clarification. Broad domain vetoes
  // ("no localization changes") can also match existing UI descriptions and
  // must not manufacture contradictions out of weak catalog overlap.
  const blockedChoices = !allowed.length && options.length ? new Set(options.flat()) : new Set<string>()
  const contradictions = [...evidence.keys()].filter(kit => skillNames.has(kit) &&
    (prohibited.has(kit) || (blockedChoices.has(kit) && excludedKits.has(kit))))
  const normalized = normalizeFeedbackTask(task)
  const feedbackTask = normalized.replace(DISABLE_SERVICE, serviceVeto).replace(NEGATION, " ").trim()
  return {
    positiveTask,
    frames: semantic.frames,
    nonDevelopment: documentationOnly(positiveTask) || planningOnly,
    transformation: dataTransform(positiveTask),
    files,
    evidence,
    searchTask: [searchText, ...variantTokens].join(" "),
    feedbackTerms: feedbackTokens(feedbackTask),
    hasNegation: feedbackTask !== normalized,
    contradictions,
    unresolvedChoice,
    optionGroups,
    alternatives: [...new Set(optionGroups.flat())],
    namedKits: named,
    requestedKits: named.filter(kit => kit !== "harmonyos-sdk-skill"),
    explicitPlatform: platform || positiveKits.size > 0,
    otherPlatform,
    hasEvidence: query.size > 0,
    excludedKits,
    directKits: [...directKits],
    matchesAny(clauses: string[], strict: boolean): boolean {
      return clauses.some((clause) => phraseMatches(query, clause, strict))
    },
    allowsRecipe(composition: Composition, required: string[]): boolean {
      const expands = composition.skills.some(kit => !required.includes(kit))
      // A narrow service, settings edit or multi-action request should not
      // inherit the full sample application just because the title matches.
      if (expands && required.length && (
        (required.length >= 2 && composition.skills.includes("arkui") && !required.includes("arkui")
          && !/\b(?:ui|arkui|page|screen|render\w*|display\w*)\b|(?:页面|界面|显示|展示)/i.test(positiveTask))
        || /\b(?:already (?:implemented|supplied|provided|loaded)|existing (?:callback|template|handler))\b|(?:沿用|交给|返回给|调用)现有|已(?:经)?(?:实现|提供|写好)/i.test(positiveTask)
        || (required.includes("notification-kit") && /\b(?:existing|already|update|permission|id|channel)\b|已有|已经|更新|权限|通知栏/i.test(positiveTask) && !/\b(?:open|navigate|tap|click|progress)\b|跳转|打开|进度条/i.test(positiveTask))
        || /\b(?:callable|repository|helper|function only|backend only|without (?:a |the )?ui)\b|(?:模块|方法|函数)(?:即可|就行)|只做.{0,8}(?:逻辑|模块|函数)/i.test(positiveTask)
        || (required.includes("arkweb") && /\b(?:js|javascript)\s*(?:bridge|桥)/i.test(positiveTask) && !required.includes("arkui"))
        || (required.includes("scan-kit") && !required.includes("arkui") && !/\b(?:app|ui|page|screen|camera)\b|应用|界面|页面|相机/i.test(positiveTask))
        || (required.includes("basic-services-kit") && /\b(?:clipboard|pasteboard)\b|剪贴板/i.test(positiveTask))
        || (required.includes("sensor-service-kit") && /\b(?:haptic|buzz|vibrate)\b|振动|震动/i.test(positiveTask))
        || (required.includes("arkdata") && /\b(?:sqlite|preferences)\b|首选项|偏好设置/i.test(positiveTask) && !/\blocal persistence\b|本地持久化/i.test(positiveTask))
        || (required.includes("network-kit") && /\b(?:wi[- ‑]?fi|cellular)\b/i.test(positiveTask))
      )) return false
      // A specific API call already identifies its owner. An overlapping
      // scenario cannot justify expanding that call into unrelated helpers.
      if (expands && required.some(kit => features.calls.has(kit))) return false
      // The full recipes add lifecycle, storage and page setup. A resource
      // edit, a unit suite, or a connectivity listener needs no such setup.
      if (composition.id === "localization" && (!localizedUI(positiveTask)
        || (/^(?:please )?(?:translate|locali[sz]e)\b/i.test(positiveTask) && !/\b(?:pages?|screens?|app|interface)\b/i.test(positiveTask))
        || /\b(?:translated|format strings?|subtitles?|page title|(?:string|language) resources?|intl\.DateTimeFormat|(?:button|switch) labels?|resource folders?)\b|(?:本地化|翻译).{0,12}(?:按钮|标题)/i.test(positiveTask))) return false
      if (composition.id === "notification-with-action" && /\b(?:notification (?:id|permission)|notificationManager)\b|通知\s*(?:ID|权限)/i.test(positiveTask)
        && !/\b(?:open|navigate|tap|click|progress)\b|跳转|打开|进度条/i.test(positiveTask)) return false
      if (composition.id === "test" && /\b(?:unit tests?|hypium)\b|单元测试/i.test(positiveTask)
        && !/\b(?:arkui|ui|uitest|uiability)\b|界面|组件/i.test(positiveTask)) return false
      if (composition.skills.includes("core-file-kit") && composition.skills.includes("network-kit")
        && !RECIPE_CUES.get("core-file-kit-network")!(positiveTask)) return false
      if (composition.skills.includes("localization-kit") && !localize && !LOCALIZATION_CONTEXT.test(positiveTask)) return false
      if (!supportsDomains(positiveTask, composition.skills)) return false
      if (composition.skills.includes("location-kit") && !GEOLOCATION_CUES.some(cue => cue.test(positiveTask))) return false
      const cue = RECIPE_CUES.get(composition.id)
      if (cue && !cue(positiveTask)) return false
      return composition.skills.every((kit) => !excludedKits.has(kit))
        && !exclusiveCapabilities.some(({ recipe }) => recipe.test(`${composition.id} ${composition.name}`))
    },
  }
}
