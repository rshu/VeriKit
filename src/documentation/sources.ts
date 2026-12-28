import { tokenize } from "@skillcontract/core"
import { ARKTS_TASK, LEGACY_TASK, NATIVE_TASK, prioritizeReferenceTopics, rankTaskReferences, sharesReferenceTopic } from "../reference-ranking.js"
import { huaweiResourceKind, type HuaweiIndexEntry } from "./huawei.js"

export interface RoutedReference {
  path: string
  title: string
  score: number
}

export interface OfficialArticle {
  kit: string
  title: string
  url: string
  bundledPath?: string
  score: number
}

const HUAWEI_ORIGIN = "https://developer.huawei.com/consumer/"
const HUAWEI = HUAWEI_ORIGIN + "cn/"

export type DocumentationLanguage = "cn" | "en"

export function documentationLanguage(task?: string, env: NodeJS.ProcessEnv = process.env): DocumentationLanguage {
  const raw = env.VERIKIT_DOCS_LANG?.trim().toLowerCase()
  if (raw === "en") return "en"
  if (raw === "auto") return task && !/\p{Script=Han}/u.test(task) ? "en" : "cn"
  return "cn"
}

function sectionUrl(lang: DocumentationLanguage, slug: string) {
  return `${HUAWEI_ORIGIN}${lang}/llms/docs-${slug}.txt`
}

const SECTION_TITLES = [
  /^(?:Guides?|指南)$/i,
  /^(?:API\s+References?|API\s*参考)$/i,
]

export function chooseSectionIndexes(
  kits: readonly string[],
  rootEntries: readonly HuaweiIndexEntry[],
  lang: DocumentationLanguage = "cn",
): HuaweiIndexEntry[] {
  if (!kits.length) return []
  const allowed = rootEntries.filter(entry => entry.kind === "index" && huaweiResourceKind(entry.url) === "index")
  const preferred = allowed.filter(entry => entry.url.includes(`/consumer/${lang}/`))
  const pool = preferred.length ? preferred : allowed
  const fallbacks: HuaweiIndexEntry[] = [
    { title: "Guides", url: sectionUrl(lang, "capabilities"), description: "", kind: "index" },
    { title: "API Reference", url: sectionUrl(lang, "references"), description: "", kind: "index" },
  ]
  const sections = fallbacks.map((fallback, index) =>
    pool.find(entry => entry.url === fallback.url)
    ?? pool.find(entry => SECTION_TITLES[index].test(entry.title.trim()))
    ?? allowed.find(entry => SECTION_TITLES[index].test(entry.title.trim()))
    ?? fallback,
  )
  if (kits.includes("test-kit")) {
    const testingUrl = sectionUrl(lang, "testing")
    const testing = pool.find(entry => entry.url === testingUrl || /^(?:Testing|测试)$/i.test(entry.title.trim()))
      ?? allowed.find(entry => /^(?:Testing|测试)$/i.test(entry.title.trim()))
    // Cold automatic lookups start in parallel with the root download.
    // Testing has a separate index, outside the default capability guides.
    sections[0] = testing ?? { title: "Testing", url: testingUrl, description: "", kind: "index" }
  }
  return [...new Map(sections.map(section => [section.url, section])).values()]
}

// A small set of verified Markdown URLs from the public indexes provides a head
// start on a cold cache. The current provider index takes precedence for these
// or other articles, including when a page moves.
const SEEDS: ReadonlyArray<readonly [heading: string, title: string, path: string]> = [
  ["ArkData", "通过用户首选项实现数据持久化 (ArkTS)", "doccenter-capabilities/data-persistence-by-preferences.md"],
  ["ArkData", "通过关系型数据库实现数据持久化 (ArkTS)", "doccenter-capabilities/data-persistence-by-rdb-store.md"],
  ["ArkData", "@ohos.data.preferences (用户首选项)", "doccenter-references/api/js-apis-data-preferences.md"],
  ["ArkData", "@ohos.data.relationalStore (关系型数据库)", "doccenter-references/api/js-apis-data-relationalstore.md"],
  ["Network Kit", "使用HTTP访问网络", "doccenter-capabilities/http-request.md"],
  ["Network Kit", "@ohos.net.http (数据请求)", "doccenter-references/api/js-apis-http.md"],
  ["Notification Kit", "为通知添加行为意图", "doccenter-capabilities/notification-with-wantagent.md"],
  ["Notification Kit", "@ohos.notificationManager (NotificationManager模块)", "doccenter-references/api/js-apis-notificationmanager.md"],
  ["Ability Kit", "UIAbility组件概述", "doccenter-capabilities/uiability-overview.md"],
  ["ArkUI", "列表与网格概述", "doccenter-capabilities/arkts-list-grid-development-overview.md"],
]

const STOP = new Set([
  "add", "api", "app", "application", "arkts", "basic", "build", "create", "developer", "example",
  "get", "guide", "harmonyos", "how", "implement", "kit", "method", "reference", "sdk", "system", "use", "using",
])
const TERM_ALIASES: Readonly<Record<string, string>> = {
  clipboard: "pasteboard",
  https: "http",
  notifications: "notification",
}
const GENERIC_ARTICLE_TERMS = new Set(["data", "apis", "file", "local", "settings"])
const DIAGNOSTIC_REQUEST = /\b(?:error ?codes?|troubleshoot\w*|diagnostics?)\b|错误码|排障/i
const ERROR_LIST = /\/errorcode-|错误码/i
const KIT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  arkui: ["方舟UI框架"],
  arkdata: ["方舟数据管理"],
  arkts: ["方舟编程语言"],
  arkweb: ["方舟Web"],
  "test-kit": ["单元测试和UI测试"],
  "wear-engine": ["Wear Engine Kit"],
}

function normalized(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}+]/gu, "")
}

function keywords(value: string): Set<string> {
  // Strip the language marker before splitting camelCase ("Ark TS").
  const text = value.normalize("NFKC").replace(/\bArkTS\b|\.ets\b/gi, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_.]/g, " ")
  return new Set(tokenize(text, { dropStructuralCjk: true })
    .filter(token => !STOP.has(token)).map(token => TERM_ALIASES[token] ?? token))
}

export function matchesCachedArticle(
  task: string,
  kit: string,
  article: { title: string; url: string },
): boolean {
  // An error-code appendix can have the exact topic in its heading. It is
  // not a replacement for the API itself when implementing that feature.
  if (!DIAGNOSTIC_REQUEST.test(task) && ERROR_LIST.test(article.url + " " + article.title)) return false
  const variant = articleVariant(article.title, article.url)
  if ((variant === "legacy-js" && !LEGACY_TASK.test(task))
    || (variant === "native" && ARKTS_TASK.test(task) && !NATIVE_TASK.test(task))
    || (variant === "arkts" && (NATIVE_TASK.test(task) || LEGACY_TASK.test(task)))) return false
  if (sharesReferenceTopic(task, article.title, kit)) return true
  const kitWords = keywords(kit)
  const relevant = [...keywords(task)].filter(word => !kitWords.has(word))
  const slug = new URL(article.url).pathname.split("/").at(-1)?.replace(/\.md$/i, "") ?? ""
  const terms = keywords(article.title + " " + slug)
  return relevant.some(word => terms.has(word) && !GENERIC_ARTICLE_TERMS.has(word))
}

interface Page {
  kit: string
  title: string
  url: string
  variant?: "arkts" | "native" | "legacy-js"
  superseded?: boolean
}

function articleVariant(title: string, url: string): Page["variant"] {
  const path = new URL(url).pathname
  if (/(?:\bC\/C\+\+\b|\bC\+\+|\bC API\b|\bNDK\b)/i.test(title)
    || /\/(?:capi-|native-)/i.test(path)) return "native"
  if (LEGACY_TASK.test(title) || /\/(?:js-(?:lite-)?components-|js-service-widget-|ui-js-|js-framework-)/i.test(path)) return "legacy-js"
  if (/\bArkTS\b/i.test(title) || /\/(?:ts-|arkts-)/i.test(path)) return "arkts"
}

function pageFromEntry(entry: HuaweiIndexEntry, headings: ReadonlyMap<string, string>): Page | undefined {
  if (entry.kind !== "document" || huaweiResourceKind(entry.url) !== "document") return
  // Huawei publishes the hierarchy in the link title and the article's short
  // title as its description. Match a distinct ancestor to the routed Kit.
  const label = entry.description.trim()
  const suffix = "-" + label
  const last = label && entry.title.endsWith(suffix) ? entry.title.length - suffix.length : entry.title.lastIndexOf("-")
  if (last < 0) return
  const kit = entry.title.slice(0, last).split("-")
    .map(segment => headings.get(normalized(segment.split(/[（(]/, 1)[0])))
    .find(Boolean)
  if (!kit) return
  const title = entry.title.slice(last + 1).trim()
  if (!title) return
  return { kit, title, url: entry.url, variant: articleVariant(entry.title, entry.url),
    superseded: /已停止维护|不推荐|已废弃|\bdeprecated\b/i.test(entry.title) }
}

export function selectOfficialArticles(
  task: string,
  refsByKit: Readonly<Record<string, readonly RoutedReference[]>>,
  sectionEntries: readonly HuaweiIndexEntry[],
  limit: number,
  preferApi = false,
): OfficialArticle[] {
  if (limit < 1) return []
  const headings = new Map<string, string>()
  const groups = Object.entries(refsByKit)
  const pages = new Map(groups.map(([kit, refs]) => [kit, {
    refs: new Map(refs.map(ref => [normalized(ref.title), ref])),
    entries: new Map<string, Page>(),
    indexedTitles: new Set<string>(),
  }]))
  for (const [kit] of groups) {
    headings.set(normalized(kit), kit)
    if (Object.hasOwn(KIT_ALIASES, kit)) {
      for (const alias of KIT_ALIASES[kit]) headings.set(normalized(alias), kit)
    }
  }
  for (const entry of sectionEntries) {
    const page = pageFromEntry(entry, headings)
    if (!page) continue
    const group = pages.get(page.kit)!
    group.entries.set(page.url, page)
    group.indexedTitles.add(normalized(page.title))
  }
  for (const [heading, title, path] of SEEDS) {
    const kit = headings.get(normalized(heading))
    if (!kit) continue
    const group = pages.get(kit)!
    if (group.indexedTitles.has(normalized(title))) continue
    const url = HUAWEI + "doc/" + path
    group.entries.set(url, { kit, title, url, variant: articleVariant(title, url) })
  }

  const requestTerms = keywords(task)
  const arktsTask = ARKTS_TASK.test(task)
  const nativeTask = NATIVE_TASK.test(task)
  const legacyTask = LEGACY_TASK.test(task)
  const compatibility = (page: Page) => {
    if (page.variant === "legacy-js" && !legacyTask) return 0.5
    if (page.variant === "native" && !nativeTask) return 0.6
    if (page.variant === "arkts" && (nativeTask || legacyTask)) return 0.5
    return 1
  }
  const rankedGroups: OfficialArticle[][] = []
  for (const [kit, group] of pages) {
    const kitWords = keywords(kit)
    const ranked = new Map<string, OfficialArticle>()
    const candidates = rankTaskReferences(task, [...group.entries.values()].map(page => ({
      path: page.url,
      title: page.title,
      snippet: new URL(page.url).pathname.split("/").at(-1)?.replace(/\.md$/i, "") ?? "",
    })), group.entries.size, kit)
    for (const result of candidates) {
      const bundled = group.refs.get(normalized(result.title))
      const documentTerms = keywords(result.title + " " + (new URL(result.path).pathname.split("/").at(-1) ?? ""))
      const shared = [...documentTerms].filter(term => !kitWords.has(term) && requestTerms.has(term))
      if (!bundled && !shared.length && !sharesReferenceTopic(task, result.title, kit)) continue
      const score = result.score + Math.min(shared.length, 3) * 0.55 + (bundled ? bundled.score * 0.35 : 0)
      ranked.set(result.path, {
        kit,
        title: result.title,
        url: result.path,
        bundledPath: bundled?.path,
        score: score * compatibility(group.entries.get(result.path)!),
      })
    }
    // A bundled counterpart remains relevant even when the index title has no
    // query terms. The bundled rank already used its body as evidence.
    for (const page of group.entries.values()) {
      if (ranked.has(page.url)) continue
      const bundled = group.refs.get(normalized(page.title))
      if (bundled) ranked.set(page.url, {
        kit, title: page.title, url: page.url, bundledPath: bundled.path,
        score: bundled.score * 0.35 * compatibility(page),
      })
    }
    const diagnostics = DIAGNOSTIC_REQUEST.test(task)
    const priority = (article: OfficialArticle) => {
      if (!preferApi) return 0
      const page = group.entries.get(article.url)!
      if (!nativeTask && !legacyTask && (page.superseded || /^@system\./i.test(page.title))) return -2
      if (!diagnostics && ERROR_LIST.test(page.url + " " + page.title)) return -1
      // A dedicated API reference beats an incidental match on a shared
      // word. Prefer versioned articles to guides when both cover the topic.
      return 2 * Number(article.url.includes("/doccenter-references/api/")) +
        Number(sharesReferenceTopic(task, page.title, kit))
    }
    const priorities = new Map([...ranked.values()].map(article => [article.url, priority(article)]))
    const rankedArticles = [...ranked.values()].sort((a, b) => {
      // API references carry the per-symbol version annotations used to
      // project a workspace Kit. Guides are still eligible.
      return priorities.get(b.url)! - priorities.get(a.url)! || b.score - a.score
    })
    // Workers get public catalog titles, which often omit the language.
    // Do not spend a narrow SDK budget on HML or C bindings when an ArkTS
    // article is available and the caller did not ask for another variant.
    const compatible = (arktsTask || preferApi) && !nativeTask && !legacyTask ? rankedArticles.filter(article => {
      const variant = group.entries.get(article.url)?.variant
      return variant !== "native" && variant !== "legacy-js"
    }) : []
    const unique = new Set<string>()
    const articles = (compatible.length ? compatible : rankedArticles).filter(article => {
      // Several navigation branches can have the same named bundled article.
      // A single matching copy is enough; newly found API groups stay distinct.
      if (!article.bundledPath) return true
      if (unique.has(article.bundledPath)) return false
      unique.add(article.bundledPath)
      return true
    })
    rankedGroups.push(prioritizeReferenceTopics(task, kit, articles))
  }

  // Share the request budget across Kits before fetching another page in the
  // same Kit, preserving the router's Kit order.
  const selected: OfficialArticle[] = []
  for (let rank = 0; rank < limit && rankedGroups.some(group => group.length > rank); rank++) {
    for (const candidates of rankedGroups) {
      if (candidates[rank]) selected.push(candidates[rank])
      if (selected.length === limit) return selected
    }
  }
  return selected
}
