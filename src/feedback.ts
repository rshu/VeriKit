import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { unwrapPositional } from "../integrations/opencode/positional.js"
import { normalizeApiVersion, type WorkspaceSdk } from "./documentation/workspace-sdk.js"

const RECORD_NAME = /^[a-f0-9]{64}\.json$/
const KIT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_BYTES = 2048
const MAX_SIMILAR_RECORDS = 64
const MAX_HISTORY = 3
const DAY = 86_400_000
const MTIME_SKEW_MS = 2_000
const HAN = /\p{Script=Han}/u

export type FeedbackMatch = "exact" | "similar"
interface FeedbackChoice { kits: string[]; match: FeedbackMatch }
interface FeedbackLocation {
  path: string
  previousPaths: string[]
  legacyPath?: string
  scope: string
  mode: "workspace" | "session"
  maxAge: number
  similar: boolean
  request: string
}
interface Selection { kits: string[]; savedAt: number; expiresAt: number }
interface FeedbackRecord extends Selection { request?: string; history: Selection[] }

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function normalizeFeedbackTask(task: string): string {
  const raw = task.normalize("NFKC").trim().replace(/[.!?。！？]+$/u, "").trimEnd()
  // Case changes in literals, paths, API calls or measurement units can
  // change their meaning. Keep those spans verbatim even on exact lookup.
  return raw.split(/(["“][^"”\n]+["”]|['‘][^'’\n]+['’]|\x60[^\x60\n]+\x60|(?:\d+(?:\.\d+)?\s*)[A-Za-z]+(?=\b)|[\w.@~-]+(?:[./\\][\w.@~-]+)+)/gu)
    .map((part, i) => i % 2 ? part : part.toLowerCase().replace(/\s+/gu, " ")).join("")
}

export function decodeFeedbackTask(task: string, encoding?: string): string | undefined {
  if (encoding === "opencode-2.2.5") return unwrapPositional(task)?.trim() || undefined
  if (encoding !== "true") return
  try {
    const decoded = JSON.parse(task)
    if (typeof decoded === "string" && JSON.stringify(decoded) === task) return decoded.trim() || undefined
  } catch {
    // Ordinary quoted prose and incomplete strings have no alternate spelling.
  }
}

// Strip only request wrappers. Keep the verb, direction, units, punctuation,
// source paths and literal strings. In particular 请求 means "request".
function requestBody(task: string): string {
  return task.replace(/^(?:(?:could|can|would) you (?:please,? )?|please,? )(?:help me (?:to )?)?/u, "")
    .replace(/^(?:请(?!求|假|示|教|勿|问)|麻烦(?:你)?|能否|可否)(?:帮我|帮忙)?[ ,]*/u, "")
    .replace(/,\s*(?:please|thank you|thanks|谢谢)$/u, "")
}

// An ordered vocabulary improves recall without treating the presence of
// the same Kit as equivalent intent. Preserve arguments, roles, units,
// paths, proper nouns, endpoint methods and any unrecognized text.
const equivalents: [string, RegExp][] = [
  ["persist", /\b(?:persist|save|store|remember)\b|持久化|保存|存储|记住/gu],
  ["display", /\b(?:show|display|render)\b|显示|展示|呈现/gu],
  ["read", /\b(?:read|retrieve|load)\b|读取|读出/gu],
  ["insert", /\b(?:add|insert|create)\b|添加|新增|增加|创建/gu],
  ["choose", /\b(?:choose|pick|select)\b|选取|选择|挑选/gu],
  ["update", /\b(?:update|refresh)\b|更新|刷新/gu],
  ["export", /\bexport\b|导出/gu],
  ["import", /\bimport\b|导入/gu],
  ["button", /\bbutton\b|按钮/gu],
  ["setting", /\bsetting\b|设置项/gu],
  ["toggle", /\b(?:switch|toggle)\b|开关/gu],
  ["notification", /\bnotification\b|通知/gu],
  ["clipboard", /\b(?:pasteboard|clipboard)\b|粘贴板|剪贴板/gu],
  ["preferences", /\bpreferences\b|首选项/gu],
  ["search", /\b(?:search (?:box|field|bar))\b|搜索框|搜索栏/gu],
  ["text-file", /\b(?:plain[ -])?text file\b|纯文本文件|文本文件/gu],
  ["photo", /\b(?:picture|photo)\b|照片|相片/gu],
  ["list", /\blist\b|列表/gu],
  ["task", /\btasks\b|任务/gu],
]

function canonicalRequest(body: string) {
  // Quoted labels, compound identifiers, negatives and paths require
  // literal matches. No reordering or deletion of unmatched content.
  if (/['"‘’“”/\x60_.:\\-]|\b(?:before|after|instead|unless|without|only|except)\b|之前|之后|仅|只|除外/u.test(body)) return body
  if (/\b(?:labels?|titled|caption|named|called|buttons?|menus?|icons?)\b|标题|标签|文案|按钮|名称/u.test(body)) return body
  let text = body
  for (const [key, variants] of equivalents) {
    text = text.replace(variants, " {" + key + "} ")
  }
  if (!text.includes("{") || /[{}]/.test(body)) return body
  return text.trim().replace(/\s+/g, " ")
}

const buttonActions = new Map([
  ["dismisses", "dismiss"], ["opens", "open"], ["saves", "save"], ["deletes", "delete"],
  ["clears", "clear"], ["cancels", "cancel"], ["sends", "send"], ["shares", "share"],
  ["exports", "export"], ["copies", "copy"],
])
const buttonVerbs = new Set(buttonActions.values())

// Canonicalize a small number of grammatical variations before consulting
// the ordered vocabulary. Keep every unrecognized noun, modifier, argument,
// and direction. This is intentionally stricter than the Kit classifier.
function requestSyntax(body: string): string {
  if (body.length > 512 || /['"‘’“”/\x60_.:\\{};!?-]|\b(?:instead|unless|without|only|except|labels?|titled|caption|named|called|menus?|icons?)\b|仅|只|除外|标题|标签|文案|名称/u.test(body)) return body
  // A button's *action* may be a relative clause. Do not treat a button's
  // text ("Show the Save button") as a verb or rewrite its label.
  if (/\bbuttons?\b|按钮/u.test(body)) {
    const action = body.match(/^(?:add|insert|create) a button (?:to ([a-z]+)|that ([a-z]+)) (.+)$/u)
    if (action) {
      const verb = action[1] ?? buttonActions.get(action[2])
      if (verb && buttonVerbs.has(verb)) return "add a button to " + verb + " " + action[3]
    }
    return body.replace(/^(?:添加|创建|增加|新增)(一个)?(?:用于)?(?=(?:取消|打开|保存|清除|删除|发送|分享|复制|导出).+的按钮$)/u, "添加$1")
  }
  // Preserve the event and which action it governs. Moving an introductory
  // when-clause is safe only for a single action with a single condition.
  let text = body
  if (!/\b(?:and|or|then|before|after|if|while|until)\b/u.test(text)) {
    const clause = text.match(/^when ([^,]+), ([^,]+)$/u)
    if (clause && !/\bwhen\b/u.test(clause[1] + " " + clause[2])) text = clause[2] + " when " + clause[1]
  }
  text = text.replace(/^(?:send|make|perform|issue) an? http (?=(?:get|post|put|delete|head|options|patch) request\b)/u, "make an http ")
    .replace(/^(?:发起|发送|通过)\s*(?=http\s+(?:get|post|put|delete|head|options|patch)\s*请求)/u, "通过 ")
    .replace(/(?<=\p{Script=Han})\s+(?=\d)|(?<=\d)\s+(?=\p{Script=Han})/gu, "")
    .replace(/^(export|import) (?:the )?(?=(?:current|selected|active) )/u, "$1 ")
    .replace(/^(export .+?) into (.+ file)$/u, "$1 to $2")
    .replace(/^(?:把|将)(.+)导出(?:到|为)(.+文件)$/u, "将$1导出到$2")
    .replace(/^从(首选项|本地存储|数据库)中?(?:读取|加载|读出)/u, "从$1读取")
    .replace(/^(?:再次|重新)(打开|进入|启动)([^,]+时(?:恢复|加载|显示))(?:上次|之前)(?=选中|缓存|保存)/u, "重新$1$2之前")
    .replace(/之前(?=显示|展示|呈现)/gu, "前")
    .replace(/之后(?=显示|展示|呈现)/gu, "后")
    .replace(/^(?:show|display|render) (?=.+\b(?:before|after)\b)/u, "show ")
  // An ordered read and subsequent UI refresh can be expressed with
  // "and", "then", or a comma. Do not collapse arbitrary compound tasks.
  if (/^(?:read|load|retrieve) /u.test(text)) {
    text = text.replace(/,? (?:and )?then (?=(?:update|refresh|display|show|render) )/u, " and ")
  }
  return text.replace(/,?并(?=显示|展示|呈现)/gu, "并")
    .replace(/(显示|展示|呈现)一个\s*(?=[a-z0-9\p{Script=Han}])/gu, "$1")
    .replace(/^(从[^,]+读取[^,]+),?然后(?=更新|刷新|显示|展示|呈现)/u, "$1并")
}

function words(task: string): string[] {
  return task.match(/[\p{L}\p{M}\p{N}]+|[^\s]/gu) ?? []
}

export function feedbackTokens(task: string): string[] {
  return words(requestBody(task)).flatMap(word => HAN.test(word) ? word.split(/(?=\p{Script=Han})|(?<=\p{Script=Han})/u) : word)
}

export async function feedbackLocation(workspace: string, sdk: WorkspaceSdk, catalog: string, task: string,
  terms: readonly string[], hasNegation: boolean): Promise<FeedbackLocation | undefined> {
  const mode = process.env.VERIKIT_FEEDBACK || "workspace"
  const session = process.env.VERIKIT_FEEDBACK_SESSION?.trim()
  const days = Number(process.env.VERIKIT_FEEDBACK_MAX_AGE_DAYS || 90)
  if ((mode !== "workspace" && mode !== "session") || (mode === "session" && !session) ||
    !Number.isInteger(days) || days < 1 || days > 3650 || sdk.status === "ambiguous" || task.length > 16_000) return
  // Require four lexical words, eight Han characters or their equivalent.
  const units = terms.reduce((count, term) => count + (HAN.test(term) ? 1 : /[\p{L}\p{N}]/u.test(term) ? 2 : 0), 0)
  if (!units) return
  const directory = await realpath(sdk.workspaceRoot ?? resolve(workspace)).catch(() => undefined)
  if (!directory) return
  const fingerprint = digest(JSON.stringify([directory, catalog, sdk.status, sdk.sdkVersion, sdk.runtimeOS,
    normalizeApiVersion(sdk.compileSdkVersion), normalizeApiVersion(sdk.targetSdkVersion), normalizeApiVersion(sdk.compatibleSdkVersion),
    sdk.product, sdk.products?.slice().sort(), ...(mode === "session" ? ["session", session] : [])]))
  const normalized = normalizeFeedbackTask(task)
  const exact = digest(normalized)
  const similar = units >= 8 && !hasNegation
  const body = requestBody(normalized)
  const normalizedBody = similar ? requestSyntax(body) : body
  const canonical = canonicalRequest(normalizedBody)
  const previousGroup = similar ? digest(JSON.stringify(terms)) : exact
  const oldCanonical = normalizedBody === body ? canonical : canonicalRequest(body)
  const oldIntent = similar && oldCanonical !== body ? digest("intent-v1 " + oldCanonical) : previousGroup
  const group = similar && canonical !== normalizedBody ? digest("intent-v1 " + canonical)
    : normalizedBody !== body ? digest(JSON.stringify(feedbackTokens(normalizedBody))) : previousGroup
  const storage = process.env.VERIKIT_FEEDBACK_DIR || join(homedir(), ".verikit", "feedback")
  const pathFor = (key: string) => resolve(storage, "v1", fingerprint, key, `${exact}.json`)
  // Existing choices predate Han segmentation and request wrappers. Only
  // consult their old bucket for an exact match, never a guessed neighbor.
  const oldTerms = words(normalized.replace(/(?:^|\s)please,?(?=\s|$)/gu, " "))
  const oldGroup = !hasNegation && oldTerms.filter(word => /[\p{L}\p{N}]/u.test(word)).length >= 4
    ? digest(JSON.stringify(oldTerms)) : exact
  const prior = new Set([oldIntent, previousGroup])
  prior.delete(group)
  return { path: pathFor(group), scope: fingerprint, mode, maxAge: (mode === "session" ? 1 : days) * DAY,
    previousPaths: Array.from(prior, pathFor),
    legacyPath: mode === "workspace" && group !== oldGroup && !prior.has(oldGroup) ? pathFor(oldGroup) : undefined,
    similar, request: digest(canonical) }
}

function validKits(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 5 && new Set(value).size === value.length &&
    value.every(kit => typeof kit === "string" && KIT_NAME.test(kit))
}

function validSelection(value: Selection): boolean {
  return validKits(value?.kits) && Number.isSafeInteger(value.savedAt) && value.savedAt > 0 &&
    Number.isSafeInteger(value.expiresAt) && value.expiresAt > value.savedAt && value.expiresAt <= value.savedAt + 3650 * DAY
}

async function readRecord(path: string, maxAge: number): Promise<FeedbackRecord | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_BYTES) return
      const bytes = Buffer.alloc(MAX_BYTES + 1)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      if (bytesRead > MAX_BYTES) return
      const value = JSON.parse(bytes.toString("utf8", 0, bytesRead))
      const modified = Math.trunc(info.mtimeMs)
      if (!validKits(value?.kits) || modified > Date.now() + 60_000 || modified <= 0) return
      if (value.version === 1) return { kits: value.kits, savedAt: modified, expiresAt: modified + maxAge, history: [] }
      if (value.version !== 2 || !validSelection(value) || value.savedAt > Date.now() + 60_000 ||
        typeof value.request !== "string" || !/^[a-f0-9]{64}$/.test(value.request) ||
        !Array.isArray(value.history) || value.history.length > MAX_HISTORY || !value.history.every(validSelection)) return
      // Some filesystems round modification times down to two-second intervals.
      // Only a materially older file should shorten the saved lifetime.
      const ageStart = modified < value.savedAt - MTIME_SKEW_MS ? modified : value.savedAt
      const expiresAt = Math.min(value.expiresAt, ageStart + maxAge)
      const history = value.history.filter((item: Selection) => item.savedAt <= value.savedAt &&
        Date.now() < Math.min(item.savedAt + maxAge, item.expiresAt))
        .map(({ kits, savedAt, expiresAt }: Selection) => ({ kits, savedAt, expiresAt }))
      return { kits: value.kits, request: value.request, savedAt: value.savedAt, expiresAt, history }
    } finally {
      await file.close()
    }
  } catch {
    // A bad entry is equivalent to unavailable feedback for routing.
  }
}

async function exactRecord(location: FeedbackLocation) {
  const current = await readRecord(location.path, location.maxAge)
  if (current) return current
  for (const path of location.previousPaths) {
    const prior = await readRecord(path, location.maxAge)
    if (prior) return prior
  }
  if (!location.legacyPath) return
  const previous = await readRecord(location.legacyPath, location.maxAge)
  if (!previous?.request) return previous
}

export async function recordFeedback(location: FeedbackLocation | undefined, kits: string[]): Promise<boolean> {
  if (!location || !validKits(kits)) return false
  const previous = await exactRecord(location)
  const now = Date.now()
  const history: Selection[] = []
  if (kits.length && previous?.kits.length && previous.expiresAt > now) {
    if (previous.kits.join(",") !== kits.join(",")) {
      history.push({ kits: previous.kits, savedAt: previous.savedAt, expiresAt: previous.expiresAt })
    }
    history.push(...previous.history.slice(0, MAX_HISTORY - history.length))
  }
  const data = JSON.stringify({ version: 2, kits, request: location.request, savedAt: now, expiresAt: now + location.maxAge, history })
  if (Buffer.byteLength(data) > MAX_BYTES) return false
  const directory = dirname(location.path)
  const staging = join(directory, `.${randomUUID()}.tmp`)
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(staging, data, { flag: "wx", mode: 0o600 })
    await rename(staging, location.path)
    for (const path of [...location.previousPaths, location.legacyPath]) {
      if (path && previous) await rm(path, { force: true }).catch(() => {})
    }
    return true
  } catch {
    return false
  } finally {
    await rm(staging, { force: true }).catch(() => {})
  }
}

export async function reviewFeedback(location: FeedbackLocation | undefined) {
  if (!location) return { status: "unavailable" }
  const scope = location.mode
  const choice = await exactRecord(location)
  if (!choice) return { status: "not-found", scope }
  if (!choice.kits.length) return { status: "forgotten", scope }
  const expires_at = new Date(choice.expiresAt).toISOString()
  if (choice.expiresAt <= Date.now()) return { status: "expired", scope, expires_at }
  return { status: "active", scope, kits: choice.kits, saved_at: new Date(choice.savedAt).toISOString(), expires_at,
    history: choice.history.map(item => ({ kits: item.kits, saved_at: new Date(item.savedAt).toISOString() })),
    feedback_choice: choice.kits.length > 1 ? { kits: choice.kits } : undefined }
}

export async function recallFeedback(location: FeedbackLocation,
  accepts: (kits: string[], match: FeedbackMatch, equivalent?: boolean) => boolean,
  alternate?: () => Promise<FeedbackChoice | undefined>): Promise<FeedbackChoice | undefined> {
  const exact = await exactRecord(location)
  if (exact) return exact.kits.length && exact.expiresAt > Date.now() && accepts(exact.kits, "exact")
    ? { kits: exact.kits, match: "exact" } : undefined
  if (!location.similar) return alternate?.()
  const directory = dirname(location.path)
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files = entries.filter(entry => entry.isFile() && RECORD_NAME.test(entry.name))
  if (files.length > MAX_SIMILAR_RECORDS || files.some(entry => entry.name === basename(location.path))) return
  const candidates = await Promise.all(files.map(entry => readRecord(join(directory, entry.name), location.maxAge)))
  if (candidates.some(item => item === undefined)) return
  const active = candidates.filter((item): item is FeedbackRecord => !!item?.kits.length && item.expiresAt > Date.now())
  const first = active[0]
  if (!first) return alternate?.()
  const equivalent = active.every(item => item.request === location.request)
  if (active.every(item => item.kits.join(",") === first.kits.join(",") && (!item.request || item.request === location.request))
    && accepts(first.kits, "similar", equivalent)) return { kits: first.kits, match: "similar" }
}

export async function forgetFeedback(location: FeedbackLocation | undefined): Promise<"forgotten" | "not-found" | "unavailable"> {
  if (!location) return "unavailable"
  const exact = await exactRecord(location)
  if (!(exact ? exact.kits.length : await recallFeedback(location, () => true))) return "not-found"
  // An empty exact choice suppresses re-matching this task from similar records.
  return await recordFeedback(location, []) ? "forgotten" : "unavailable"
}
