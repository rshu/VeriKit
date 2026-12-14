import { rankReferences, type ReferenceDoc } from "@skillcontract/core"
import { lstat, opendir } from "node:fs/promises"
import { join } from "node:path"
import { localizedUI } from "./routing-policy.js"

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

// Searching the project for source is an instruction, not a Search UI.
export const SEARCH_CONTROL = /\bsearch(?:box|bar|able|ing)?\b(?!\s+(?:(?:the|all|this|existing|our)\s+){0,3}(?:source|code|codebase|repo|repository|files?|workspace|project|icons?)\b)|搜索(?:框|栏|组件|功能|列表|待办)|检索框|(?:添加|实现|支持)搜索(?!图标|代码|源码|文件)/i

// Only ArkUI uses these component aliases. A storage task can mention a
// switch without needing a Toggle page in its ArkData snapshot.
const COMPONENTS = [
  {
    task: SEARCH_CONTROL,
    title: /\bsearch\b|搜索框/i,
  },
  {
    // Preserve "add a switch to the page" without treating "switch to a
    // list" as a request for a Toggle control.
    task: /\b(?:toggle|switch)\b(?!\s+(?:to|from|between|back)\b)|\b(?:a|the|add|insert|create|implement)\s+(?:[\w-]+\s+){0,3}(?:toggle|switch)\b|开关|切换按钮/i,
    title: /\b(?:toggle|switch)\b|切换按钮/i,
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

export function coversReferenceTopics(task: string, references: readonly { title: string }[], arkui?: readonly { title: string }[]): boolean {
  const topics = TOPICS.filter(({ task: pattern }) => pattern.test(task))
  return topics.every(({ title }) => references.some(reference => title.test(reference.title))) &&
    (!arkui || COMPONENTS.every(topic => !topic.task.test(task) || arkui.some(ref => topic.title.test(ref.title))))
}

export function sharesReferenceTopic(task: string, title: string, kit?: string): boolean {
  return TOPICS.some(topic => topic.task.test(task) && topic.title.test(title)) ||
    (kit === "arkui" && COMPONENTS.some(topic => topic.task.test(task) && topic.title.test(title)))
}

export function rankTaskReferences(task: string, refs: ReferenceDoc[], limit: number, kit?: string) {
  const topics = TOPICS.filter(({ task: pattern }) => pattern.test(task))
  const components = kit === "arkui" ? COMPONENTS.filter(topic => topic.task.test(task)) : []
  const languageResources = (kit === "localization-kit" || kit === "arkui") && localizedUI(task)
  const arkts = ARKTS_TASK.test(task)
  const native = NATIVE_TASK.test(task)
  const legacy = LEGACY_TASK.test(task)
  const localOnly = LOCAL.test(task) && !SYNC.test(task)
  const diagnostic = DIAGNOSTIC.test(task)
  // These terms describe the SDK or API language, not what to retrieve.
  const query = task.replace(/\b(?:harmonyos|openharmony|arkts|deveco)\b|鸿蒙|\.ets\b/gi, " ")
  const lexical = rankReferences(query, refs, { topK: refs.length, minScore: 0.00005 })
  const byPath = new Map(lexical.map(({ path, score }) => [path, score]))

  const candidates = refs.map(({ path, title, snippet }) => {
    const titleMatches = topics.filter(({ title: pattern }) => pattern.test(title)).length
    // A direct title match should outrank incidental snippet overlap.
    let score = (byPath.get(path) ?? 0) + 1.1 * titleMatches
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
  return candidates
    .slice(0, limit)
    .map(ref => ({ ...ref, score: Number((ref.score / best).toFixed(4)) }))
    .filter(ref => ref.score > 0)
}
