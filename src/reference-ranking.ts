import { rankReferences, type ReferenceDoc } from "@skillcontract/core"

// A topic in the task can match either language in an SDK document's title.
// The body snippets still contribute lexical evidence for unlisted topics.
const TOPICS = [
  {
    task: /\b(?:https?|rest(?:ful)?)\b|网络请求|访问网络/i,
    title: /\bhttps?\b|网络请求/i,
  },
  {
    task: /\b(?:feed|lists?|scrolling|paginated|pagination|pull[- ]to[- ]refresh)\b|列表|清单|滚动|下拉刷新/i,
    title: /\b(?:list|scroll|refresh)\b|列表|网格|下拉刷新/i,
  },
  {
    task: /\b(?:relational\s+(?:store|database)|sqlite|rdb)\b|关系型数据库/i,
    title: /\b(?:relational\s+(?:store|database)|sqlite|rdb)\b|关系型数据库/i,
  },
  {
    task: /\bpreferences\b|用户首选项/i,
    title: /\bpreferences\b|用户首选项/i,
  },
  {
    task: /\b(?:photopicker|photo picker)\b|\b(?:pick|choose|select)(?:\s+\w+){0,3}\s+(?:photos?|images?)\b|相册.{0,12}选择|选择.{0,8}(?:照片|图片)/i,
    title: /\b(?:PhotoPicker|photo picker)\b(?!推荐)|\bPicker\b.{0,8}选择/i,
  },
  {
    task: /\b(?:jpe?g|image (?:encoding|compression))\b|(?:图片|照片|图像)(?:编码|压缩)/i,
    title: /\bjpe?g\b|图片编码|图像编码/i,
  },
]

const ARKTS = /\barkts\b/i
const NATIVE = /c\+\+|\b(?:native|ndk|c api)\b|C语言|NativeModule/i
const LOCAL = /\blocal(?:ly)?\b|\boffline\b|本地|离线/i
const SYNC = /\b(?:sync|synchroniz\w*|synchronis\w*|cross[- ]device|cloud)\b|同步|端云|跨设备/i
const DIAGNOSTIC = /\b(?:debug\w*|troubleshoot\w*|faq)\b|调试|常见问题/i

export function coversReferenceTopics(task: string, references: readonly { title: string }[]): boolean {
  const topics = TOPICS.filter(({ task: pattern }) => pattern.test(task))
  return topics.every(({ title }) => references.some(reference => title.test(reference.title)))
}

export function sharesReferenceTopic(task: string, title: string): boolean {
  return TOPICS.some(topic => topic.task.test(task) && topic.title.test(title))
}

export function rankTaskReferences(task: string, refs: ReferenceDoc[], limit: number) {
  const topics = TOPICS.filter(({ task: pattern }) => pattern.test(task))
  const arkts = ARKTS.test(task)
  const native = NATIVE.test(task)
  const localOnly = LOCAL.test(task) && !SYNC.test(task)
  const diagnostic = DIAGNOSTIC.test(task)
  // These terms describe the SDK or API language, not what to retrieve.
  const query = task.replace(/\b(?:harmonyos|openharmony|arkts|deveco)\b|鸿蒙/gi, " ")
  const lexical = rankReferences(query, refs, { topK: refs.length, minScore: 0.00005 })
  const byPath = new Map(lexical.map(({ path, score }) => [path, score]))

  const candidates = refs.map(({ path, title }) => {
    const titleMatches = topics.filter(({ title: pattern }) => pattern.test(title)).length
    // A direct title match should outrank incidental snippet overlap.
    let score = (byPath.get(path) ?? 0) + 1.1 * titleMatches
    if (arkts !== native && (arkts ? NATIVE.test(title) : ARKTS.test(title))) score *= 0.2
    if (localOnly && SYNC.test(title)) score *= 0.2
    if (titleMatches && !diagnostic && DIAGNOSTIC.test(title)) score *= 0.65
    return { path, title, score }
  }).sort((a, b) => b.score - a.score)

  const best = candidates[0]?.score ?? 0
  if (!best) return []
  return candidates
    .slice(0, limit)
    .map(ref => ({ ...ref, score: Number((ref.score / best).toFixed(4)) }))
    .filter(ref => ref.score > 0)
}
