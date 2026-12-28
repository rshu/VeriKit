import { expandSharedObjects } from "./action-phrases.js"

// Identify the scope of an implementation decision. A runtime fallback or a
// choice in the application's UI is not a question for the coding agent.
const REQUEST = /\b(?:ask(?:ing)? (?:me |us )?(?:which|whether|first|before|to choose|to pick)|let (?:me|us) (?:choose|pick|decide|select)|decide between|choose (?:between|one|just one)|pick (?:one|between)|which (?:kit|approach|option)|should (?:i|we)|only one (?:approach|option|implementation))\b|让我.{0,8}(?:决定|选|确定)|之间(?:选|决定)|先(?:征求|问|确认)|由我.{0,4}选|只(?:能|用|做|采用)一种/i
const RUNTIME = /\b(?:(?:the )?(?:user|customer)s? (?:can |to |will )?(?:either|choose|pick|select)|at runtime|fallback|fall back|if (?:unavailable|offline|denied)|otherwise|support both)\b|让用户|用户(?:可|能|自行)|失败时|不支持时|降级|兜底|同时支持/i
const ASK_DEVELOPER = /\bask (?:me|us) (?:which (?:path|option|approach|implementation|kit)|which (?:one )?to (?:implement|build|use)|whether to|to (?:choose|pick))\b|(?:先)?问我(?:是|要|选|实现|采用|用|哪)/i
const BOUNDARY = /[!?;。！？；\n，,]|\.\s+|\b(?:afterwards|in either case|either way|regardless|in both cases)\b|两种方案都|不管哪种|无论哪种|最后都/i
const SEPARATOR = /\s+\b(?:or|versus|vs\.?)\s+|或者|还是|或/i
const COUNTED = /(?:让我)?[二两三四五六七八九十2-9]选一|中选(?:择)?一(?:种|个|项)|\b(?:choose|pick|select) (?:just )?one of\b/i
const LIMIT = 8
const unique = (kits: string[]) => [...new Set(kits)]

// Match identifiers and title-cased display names, not the generic word
// "kit". Check each mention independently: a known base Kit can otherwise
// hide an unknown extension in "Share Kit or Share Kit + Missing Kit".
const KIT_IDENTIFIER = /@kit[./][A-Za-z]\w*\b|\b[A-Za-z][\w-]*-kit\b|\b[A-Z]\w*Kit\b|\b[A-Z][\w-]*[ \t]+Kit\b/g
const GENERIC_KIT = /^(?:VeriKit|(?:a|the|any|which|what|another|other|this|that|each|every|same|own|new|existing|different|development|sdk|recommended|preferred|best|one)\s+Kit)$/i
function unknownKitName(sentence: string, named: (part: string) => string[]) {
  for (const match of sentence.matchAll(KIT_IDENTIFIER)) {
    const span = match[0]
    if (GENERIC_KIT.test(span) || named(span).length) continue
    // A display name can span several words ("Core File Kit"). Verify the
    // full name ends at this mention, not at another Kit earlier in the text.
    if (/\s/.test(span)) {
      const prefix = sentence.slice(Math.max(0, match.index - 80), match.index + span.length)
      const slug = prefix.toLowerCase().replace(/\s+/g, "-")
      if (named(prefix).some(kit => slug.endsWith(kit))) continue
    }
    return true
  }
  return false
}

// A list may end in "and" after "between", or in "or" with an optional
// serial comma. Don't turn a comma before the decision into a third path.
function optionScopes(sentence: string, named: (part: string) => string[]) {
  const parts = sentence.split(SEPARATOR, LIMIT + 1)
  const first = parts.shift()!.replace(COUNTED, ":").replace(/[:：]\s*$/, "").replace(/[，,、]\s*$/, "")
    .replace(/^(?:use|add|create|build)\b.{0,40}\b(?:button|switch|control|menu item)\b\s+(?:to|that)\s+/i, "")
    .split(/\b(?:either|whether|between|versus|decide|one of|(?:and|then|let me|let us) (?:choose|pick))\b|决定(?:是)?|让我(?:在|选用|选择?)|选用|[：:]/i).at(-1)!
    // A control acting as the subject is shared by the alternatives.
    .replace(/^\s*(?:(?:the|this|a|one) )?(?:new )?(?:button|control|menu item) (?:should |will |can |to )?(?=\w)/i, "")
    .replace(/^\s*(?:请?先?问我)?(?:这个|该|此|一个)?(?:新)?(?:按钮|控件|菜单项)(?:是|应该|要|用来)?/, "")
  const list = first.split(/[,，、]/, LIMIT + 1).map(item => item.trim()).filter(Boolean)
  const enumerated = first.includes("、") || /\b(?:between|whether|one of)\b|\b(?:pick|choose|options?)\s*:|(?:决定|选择|选)[:：]/i.test(sentence)
    || COUNTED.test(sentence) || (parts.length > 0 && list.every(item => named(item).length))
  const start = enumerated ? list : [list.at(-1) ?? ""]
  const rest = parts.map(part => {
    if (/\bdirectly\b|直接/i.test(first)) part = part.replace(/[,，]\s*(?=then\b|再|然后)/i, " ")
    return part.split(BOUNDARY)[0].trim()
  })
  return [...start, ...rest]
}

// Keep complete branches including intersections. [A] and [A, B] are two
// different implementations, even though the first adds no exclusive Kit.
export function implementationOptions(text: string, explicit: string[], named: (part: string) => string[],
  infer: (part: string) => string[], unresolved?: () => void): string[][] {
  const developer = ASK_DEVELOPER.test(text)
  const request = developer || REQUEST.test(text) || COUNTED.test(text)
  const decision = request || /\b(?:either|versus|vs)\b|还是/i.test(text)
  if (!decision && !explicit.length) return []
  if (/\b(?:build|implement|support|offer|provide|allow|keep) both\b|两种.{0,6}都(?:做|要|实现|保留|提供)|同时支持/i.test(text)) return []
  const normalized = expandSharedObjects(text
    .replace(/\bbetween\s+([^;!?\n]{1,240}?)\s+and\s+/i, "between $1 or ")
    .replace(/在([^，。！？；]{1,120}?)(?:和|与)(?=[^，。！？；]{1,80}之间(?:选|决定))/g, "在$1或"))
  const deciding = normalized.split(/[。！？；;\n]|(?<!\bvs)\.\s+|[?!]\s+/i)
    .filter(sentence => SEPARATOR.test(sentence) || COUNTED.test(sentence))
  if (!deciding.length) {
    if (developer && /\bwhich (?:path|option|approach|implementation|kit|(?:one )?to (?:implement|build|use))\b|哪(?:一)?(?:种|个|条)/i.test(text)) unresolved?.()
    return []
  }
  const active = deciding[0]
  if (RUNTIME.test(active) && !developer) return []
  if (unknownKitName(active, named)) {
    unresolved?.()
    return []
  }
  if (!decision && explicit.length < 2) return []
  const scopes = optionScopes(active, named)
  if (deciding.length > 1 || scopes.length > LIMIT) {
    unresolved?.()
    return []
  }
  if (scopes.length < 2) return COUNTED.test(active) && explicit.length === 2 ? explicit.map(kit => [kit]) : []
  const last = scopes.length - 1
  const tail = scopes[last]
  // An independent final "and add a button" is shared, unless dropping
  // it would collapse an explicit alternative into an earlier branch.
  scopes[last] = tail.split(/\band (?:also |then )?(?:add|build|create|display|show|render|implement)\b|并(?:新增|添加|显示|展示)/i)[0]
  const labels = scopes.map(part => unique(named(part).filter(k => explicit.includes(k))))
  if (!decision && labels.some(kits => !kits.length)) return []
  const groups = scopes.map((part, i) => unique([...labels[i], ...infer(part)]))
  const same = (left: string[], right: string[]) => left.length === right.length && left.every(kit => right.includes(kit))
  if (tail !== scopes[last] && groups.slice(0, last).some(group => same(group, groups[last]))) {
    groups[last] = unique([...named(tail).filter(kit => explicit.includes(kit)), ...infer(tail)])
  }
  // "Open it directly or after authentication" elides the original action.
  // Only carry it forward when the second branch explicitly modifies it.
  for (let i = 1; i < scopes.length; i++) {
    const additive = /^(?:(?:only )?(?:after|with|plus)\b|(?:to )?(?:do|use) the same\b|加上|再加|同样)/i.test(scopes[i])
      || (/直接/.test(scopes[0]) && /^先.+再/.test(scopes[i]))
      || (/\bdirectly\b/i.test(scopes[0]) && /\b(?:before|then) \w+ it\b/i.test(scopes[i]))
    if (additive && groups[i].length) groups[i] = unique([...groups[0], ...groups[i]])
  }
  if (groups.some(group => !group.length)) {
    if (request && groups.some(group => group.length)) unresolved?.()
    return []
  }
  const distinct = groups.filter((group, i) => groups.findIndex(other => same(group, other)) === i)
  return distinct.length > 1 ? distinct : []
}
