import { tokenize, type Composition } from "@skillcontract/core"
import { feedbackTokens, normalizeFeedbackTask } from "./feedback.js"

const PLATFORM = /\b(?:harmonyos|openharmony|arkts|arkui|deveco|ohpm)\b|鸿蒙|@(?:kit|ohos|hms)[./]/i
const OTHER_PLATFORM = /\b(?:android|ios|flutter|react|swiftui|python|django)\b/i
const REACT_IMPERATIVE = /(^|[.!?。！？\n])\s*(?:please\s+)?react(?=\s+to\b)/gi
// Directory and file names describe the edit target, not requested SDK features.
// Keep the suffix for reference language selection. Feedback still uses the full task.
// A path separator delimits a Unicode basename. For a bare filename, keep
// adjoining Chinese prose, which commonly has no whitespace before the name.
const SOURCE_FILE = /(?<![\w.@~+/\\-])(?:(?:[a-z]:)?[\w.@~+/\\-]*[/\\][\p{L}\p{N}_.@~+-]+|[\w.@~+-]+)(\.(?:ets|ts|js|json5?|cpp|cc|cxx|c|hpp|hh|hxx|h))\b/giu
const CORE_KIT_REQUEST = /(?:@kit[./]|\b(?:use|using|choose|select)\s+(?:the\s+)?|(?:使用|选用|采用)\s*)(arkts|arkui)\b(?:\s*(?:and|plus|&|和|与|、)\s*(arkts|arkui)\b)?/gi
const NEGATION = /(?:\b(?:do not|don't|must not|never|no|not|without|avoid|exclude)\b(?!\s+only\b)|(?:不需要|无需|无须|不要|不应|禁止|避免|不使用|不支持|不得|不做|不接入|没有))(?<scope>(?:(?!\b(?:but|instead)\b|但是|但要|而是)(?:@kit\.|\.(?:ets|cpp|cc|cxx|c|hpp)\b|[^.!?;,:\n。！？；，：]))*)/giu
const PUSH_ONLY = /\b(?:push[-\s]+(?:notifications?|alerts?|messages?)|(?:cloud|remote)\s+push)\b|云推送|推送通知/giu
const LOCALIZATION_CUES = /\b(?:locali[sz](?:e[ds]?|ation(?:kit)?|ing)|internationali[sz]\w*|locale(?:s|config)?|i18n|l10n|multi[- ]?lingual|languages?|translat\w*|rtl|right-to-left)\b|国际化|本地化|语言|多语|中英文|翻译|区域设置|用户区域|从右到左/i
const GEOLOCATION_CUES = [
  /\b(?:location[- ]?kit|geo[- ]?locat(?:e|ion(?:manager)?)|geo[- ]?cod(?:e|ing)|gnss|gps|latitude|longitude|lat\s*[/,]\s*(?:long|lon|lng))\b|地理(?:位置|坐标|编码)|经纬度|经度|纬度/i,
  /\b(?:current|live|my|(?:user|device)(?:['’]s)?|geographic(?:al)?)\s+location\b(?!\s+of\b)|\blocation\s+(?:permissions?|updates?|tracking|APIs?|of (?:the )?(?:user|device))\b|(?:当前|实时|用户|设备)位置|定位(?:权限|服务|能力|数据|结果|信息|API)/i,
  /\b(?:user|device)(?:['’]s)?\s+(?:(?:current|live)\s+)?position\b|\b(?:current|live)\s+position\s+(?:on|in)\s+(?:(?:a|the)\s+)?map\b|(?:获取|读取|请求|开启|持续|实时|记录|订阅|接入)定位/i,
]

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

export function analyzeTask(task: string, skillNames: Set<string>, project = false) {
  const exclusions: string[] = []
  const positiveTask = task.replace(SOURCE_FILE, (file, suffix) => {
    // Standalone .js names can identify a framework such as React.js.
    if (/\.js$/i.test(file) && !/[/\\]/.test(file)) return file
    return " " + suffix
  }).replace(NEGATION, (...args) => {
    const scope = (args.at(-1) as { scope: string }).scope
    if (scope.trim()) exclusions.push(scope)
    return " "
  }).trim()
  const query = evidenceTokens(positiveTask)
  const rawTokens = new Set(tokenize(positiveTask))
  const variantTokens = [...query].filter((token) => /^[a-z][a-z]+$/.test(token) && !rawTokens.has(token))
  const platform = PLATFORM.test(positiveTask)
  const otherPlatform = OTHER_PLATFORM.test(positiveTask.replace(REACT_IMPERATIVE, "$1"))
  const sdkKits = new Map([...skillNames].map(kit => [kit.replaceAll("-", ""), kit]))
  const displayNames = [...skillNames].filter(kit => /^[a-z0-9]+(?:-[a-z0-9]+)*-kit$/.test(kit))
    .map(kit => kit.replaceAll("-", String.raw`[^\S\r\n]+`))
  const names = [...displayNames, String.raw`[a-z][a-z0-9-]*`].join("|")
  const kitMentions = new RegExp(String.raw`@kit[./]([a-z][a-z0-9]*)\b|\b(${names})\b`, "gi")
  const namedKits = (text: string) => [...text.matchAll(kitMentions)].flatMap(([, module, label]) => {
    // Phrases such as "test kit" also occur in ordinary requests.
    if (label && /\s/.test(label) && !platform && (otherPlatform || (!project && !/^[A-Z].*\sKit$/.test(label)))) return []
    const kit = module ? sdkKits.get(module.toLowerCase()) : label.toLowerCase().replace(/\s+/g, "-")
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

  const normalized = normalizeFeedbackTask(task)
  const feedbackTask = normalized.replace(NEGATION, " ").trim()
  return {
    positiveTask,
    searchTask: [positiveTask, ...variantTokens].join(" "),
    feedbackTerms: feedbackTokens(feedbackTask),
    hasNegation: feedbackTask !== normalized,
    namedKits: explicitKits,
    requestedKits: explicitKits.filter(kit => kit !== "harmonyos-sdk-skill"),
    explicitPlatform: platform || positiveKits.size > 0,
    otherPlatform,
    hasEvidence: query.size > 0,
    excludedKits,
    directKits: DIRECT_CAPABILITIES.flatMap(({ kits, cues }) =>
      cues.every((cue) => cue.test(positiveTask)) ? kits : [],
    ),
    matchesAny(clauses: string[], strict: boolean): boolean {
      return clauses.some((clause) => phraseMatches(query, clause, strict))
    },
    allowsRecipe(composition: Composition): boolean {
      // Ordinary ArkUI pages, resources and display instructions overlap these
      // recipes. Require a positive cue for the intended capability.
      if (composition.id === "localization" && !LOCALIZATION_CUES.test(positiveTask)) return false
      if (composition.id === "location" && !GEOLOCATION_CUES.some(cue => cue.test(positiveTask))) return false
      return composition.skills.every((kit) => !excludedKits.has(kit))
        && !exclusiveCapabilities.some(({ recipe }) => recipe.test(`${composition.id} ${composition.name}`))
    },
  }
}
