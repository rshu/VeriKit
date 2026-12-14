import { tokenize, type Composition } from "@skillcontract/core"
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
const NEGATION = /(?:\b(?:do not|don't|must not|never|no|not|without|avoid|exclude)\b(?!\s+only\b)|(?:不需要|无需|无须|不要|不应|禁止|避免|别再|别提|不提及|勿提|不使用|不支持|不得|不做|不接入|没有))(?<scope>(?:(?!\b(?:but|instead)\b|但是|但要|而是)(?:@kit\.|\.(?:ets|cpp|cc|cxx|c|hpp)\b|[^.!?;,:\n。！？；，：]))*)/giu
const PUSH_ONLY = /\b(?:push[-\s]+(?:notifications?|alerts?|messages?)|(?:cloud|remote)\s+push)\b|云推送|推送通知/giu
const LOCALIZATION_INTENT = /\b(?:locali[sz](?:e[ds]?|ation(?:kit)?|ing)|internationali[sz]\w*|i18n|l10n|multi[- ]?lingual|multiple languages|(?:system|device) language|translated (?:\w+ )?(?:strings?|arrays?|resources?)|intl\.DateTimeFormat|english and (?:simplified |traditional )?chinese)\b|国际化|本地化|多语言|多语种|翻译/i
const LOCALIZATION_CONTEXT = /\b(?:locale(?:s|config)?|languages?|rtl|right-to-left)\b|语言|多语|中英文|区域设置|用户区域|从右到左/i
const UI_TARGET = /\b(?:arkui|ui|app|pages?|screens?|labels?|strings?|resources?|interface)\b|应用|页面|界面|文案|资源|字符串/i
const USER_RUNS_CHECKS = /\b(?:(?:i|we)(?:['’]ll| will)\s+(?:run|handle|do)|leave)\s+(?:(?:the|builds?|and|automated|device|ui|unit|integration|on-device)\s+){0,8}(?:builds?|tests?|checks?|testing)\b(?:\s+to me\b)?/gi
const GEOLOCATION_CUES = [
  /\b(?:location[- ]?kit|geo[- ]?locat(?:e|ion(?:manager)?)|geo[- ]?cod(?:e|ing)|gnss|gps|latitude|longitude|lat\s*[/,]\s*(?:long|lon|lng))\b|地理(?:位置|坐标|编码)|经纬度|经度|纬度/i,
  /\b(?:current|live|my|(?:user|device)(?:['’]s)?|geographic(?:al)?)\s+location\b(?!\s+of\b)|\blocation\s+(?:permissions?|updates?|tracking|APIs?|of (?:the )?(?:user|device))\b|(?:当前|实时|用户|设备)位置|定位(?:权限|服务|能力|数据|结果|信息|API)/i,
  /\b(?:user|device)(?:['’]s)?\s+(?:(?:current|live)\s+)?position\b|\b(?:current|live)\s+position\s+(?:on|in)\s+(?:(?:a|the)\s+)?map\b|(?:获取|读取|请求|开启|持续|实时|记录|订阅|接入)定位/i,
]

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
  ["local-persistence", task => !/\b(?:relational database|RdbStore|relationalStore)\b/i.test(task)],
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
  if (/\b(?:only (?:edit|change|update|write) (?:that |the )?(?:markdown|readme)|(?:markdown|readme|documentation)[ -]only)\b|(?:仅|只)(?:修改|更新|改)\s*(?:文档|说明文件|README)/i.test(task)) return true
  const writing = /\b(?:write|draft|edit|update)\b[^.?!]{0,40}\b(?:release notes|changelog|marketing copy)\b|(?:写|润色).{0,20}(?:更新说明|发布说明|宣传文案)/i
  const checklist = /\bmanual checklist\b/i.test(task) && /\.md\b/i.test(task)
  if (!checklist && !writing.test(task)) return false
  const clauses = task.split(/[.!?;,\n。！？；，]|\b(?:then|and)\b|然后|同时|并且/i)
  return !clauses.some(clause => !writing.test(clause) && !/\bmanual checklist\b/i.test(clause)
    && /\b(?:implement|add|build|fix|refactor|wire|use|create|integrate|render|persist|install)\b|实现|添加|开发|接入|修复|使用/i.test(clause))
}

export function analyzeTask(task: string, skillNames: Set<string>, project = false, bundled = true) {
  const exclusions: string[] = []
  const positiveTask = task
    .replace(USER_RUNS_CHECKS, " ")
    .replace(/\buse (?:only )?(?:project )?file (?:read and edit )?tools\b(?: and (?:relevant )?local (?:guides|references))?(?: only)?/gi, " ")
    .replace(/\b(?:has|have|with|when there is) no (default network|network connection|connectivity)\b/gi, "missing $1")
    .replace(/\bno (matches|results)\b/gi, "empty $1")
    .replace(/\bexclude ([^.!?;,]{1,48}) from accessibility focus\b/gi, "remove $1 from accessibility focus")
    .replace(/\b(?:never|do not|don't) show ([^.!?;,]{1,48}) if\b/gi, "hide $1 if")
    .replace(SOURCE_FILE, (file, suffix) => {
      // Standalone .js names can identify a framework such as React.js.
      if (/\.js$/i.test(file) && !/[/\\]/.test(file)) return file
      return " " + suffix
    }).replace(NEGATION, (...args) => {
      const scope = (args.at(-1) as { scope: string }).scope
      if (scope.trim()) exclusions.push(scope)
      return " "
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
  const explicitKits = [...positiveKits].filter(kit => (kit !== "arkts" && kit !== "arkui") || explicitCoreKits.has(kit))
  const excludedKits = new Set(exclusions.flatMap(namedKits))
  const genericExclusions = exclusions.map((scope) => scope.replace(PUSH_ONLY, () => {
    excludedKits.add("push-kit")
    return " "
  }))
  const exclusiveCapabilities = CAPABILITIES.filter(({ terms }) => genericExclusions.some((scope) => terms.test(scope)))
  for (const { kits } of exclusiveCapabilities) {
    for (const kit of kits) excludedKits.add(kit)
  }

  if (genericExclusions.some(scope => GEOLOCATION_CUES.some(cue => cue.test(scope)))) excludedKits.add("location-kit")

  const normalized = normalizeFeedbackTask(task)
  const feedbackTask = normalized.replace(NEGATION, " ").trim()
  return {
    positiveTask,
    nonDevelopment: documentationOnly(positiveTask) || planningOnly,
    searchTask: [searchText, ...variantTokens].join(" "),
    feedbackTerms: feedbackTokens(feedbackTask),
    hasNegation: feedbackTask !== normalized,
    namedKits: explicitKits,
    requestedKits: explicitKits.filter(kit => kit !== "harmonyos-sdk-skill"),
    explicitPlatform: platform || positiveKits.size > 0,
    otherPlatform,
    hasEvidence: query.size > 0,
    excludedKits,
    directKits: [
      ...(GEOLOCATION_CUES.some(cue => cue.test(positiveTask)) && /\b(?:get|read|fetch|lookup|locate|track|request|query)\b|获取|查询|读取|定位服务/i.test(positiveTask) ? ["location-kit"] : []),
      ...DIRECT_CAPABILITIES.flatMap(({ kits, cues }) => cues.every((cue) => cue.test(positiveTask)) ? kits : []),
      ...features.kits,
    ],
    matchesAny(clauses: string[], strict: boolean): boolean {
      return clauses.some((clause) => phraseMatches(query, clause, strict))
    },
    allowsRecipe(composition: Composition, required: string[]): boolean {
      // A specific API call already identifies its owner. An overlapping
      // scenario cannot justify expanding that call into unrelated helpers.
      if (required.some(kit => features.calls.has(kit)) && composition.skills.some(kit => !required.includes(kit))) return false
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
