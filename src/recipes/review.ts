import { tokenize, type Composition } from "@skillcontract/core"
import { feedbackTokens, normalizeFeedbackTask } from "../feedback.js"
import { validAuditSupport } from "./support.mjs"
export { recipeCapabilities } from "./capabilities.js"

export type ReviewedRecipe = Composition & {
  requirements?: string[][]
  roles?: Record<string, string>
  required_kits?: string[]
  optional_kits?: string[]
  omitted_kits?: string[]
  prerequisites?: string[]
  permissions?: string[]
  evidence_level?: "draft" | "historical-example" | "source-audited" | "source-reviewed"
  support?: {
    observations: number
    independent_projects: number
    api_versions: string[]
    feedback_choice: boolean
    source_audit?: { interaction: string; required_kits: string[] }
  }
  routing_tests?: { positive: number; negative: number }
}

export type RecipeProbe = (task: string, catalog: Composition[]) => { listed: string[]; selected?: string }

// A project may use these helpers without needing their references on this
// turn. A positively identified capability or dependency takes precedence.
const helperCues = new Map<string, RegExp>([
  ["arkui", /\b(?:arkui|native ui|app screens?|buttons?|dialogs?|preview|progress bar|layout|input field|checkbox)\b|应用界面|原生页面|按钮|预览|控件|输入框/i],
  ["arkts", /\b(?:arkts|taskpool|worker|async\/await)\b|异步编程|并发编程/i],
  ["ability-kit", /\b(?:uiability|ability kit|lifecycle|wantagent|startability)\b|生命周期|启动应用|拉起应用/i],
  ["media-library-kit", /\b(?:album|gallery|photoaccesshelper|media library)\b|相册|媒体库/i],
  ["account-kit", /\b(?:login|sign[ -]?in|account)\b|账号|帐号|登录/i],
])

function requestsHelper(kit: string, task: string, recipe: ReviewedRecipe) {
  if (helperCues.get(kit)?.test(task)) return true
  if (kit === "ability-kit" && recipe.skills.includes("notification-kit")) {
    return /\b(?:tapp?able|tap action|when (?:tapped|clicked)|on (?:tap|click)|(?:tap|click) (?:the )?notification)\b|点击.{0,15}(?:打开|查看|跳转|通知)|通知.{0,12}(?:点击|跳转)/i.test(task)
  }
  return false
}

function partitioned(recipe: ReviewedRecipe, skills: string[]) {
  const { required_kits, optional_kits } = recipe
  if (!Array.isArray(required_kits) || !required_kits.length || !Array.isArray(optional_kits)) return false
  const all = new Set([...required_kits, ...optional_kits])
  return all.size === required_kits.length + optional_kits.length && all.size === skills.length &&
    new Set(skills).size === skills.length && skills.every(kit => typeof kit === "string" && all.has(kit))
}

export function projectRecipe(recipe: Composition, task: string, required: readonly string[],
  disallowed: ReadonlySet<string>): ReviewedRecipe {
  const entry = recipe as ReviewedRecipe
  if (!entry || !Array.isArray(entry.skills) || entry.omitted_kits !== undefined ||
    !entry.optional_kits?.length || !partitioned(entry, entry.skills)) return entry
  const omitted_kits = entry.optional_kits.filter(kit => disallowed.has(kit) ||
    (!required.includes(kit) && !requestsHelper(kit, task, entry)))
  if (!omitted_kits.length) return entry
  const skills = entry.skills.filter(kit => !omitted_kits.includes(kit))
  const roles = entry.roles && Object.fromEntries(skills.map(kit => [kit, entry.roles![kit]]))
  return { ...entry, skills, roles, omitted_kits }
}

function phrase(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ")
}

function phrases(value: unknown, limit: number, maxItems = 16): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maxItems &&
    value.every(item => typeof item === "string" && item.length <= limit && /[\p{L}\p{N}]/u.test(item))
}

function validRequirements(value: unknown): value is string[][] {
  return Array.isArray(value) && value.length > 0 && value.length <= 8 && value.every(group => phrases(group, 120, 24))
}

// Literal phrase alternatives, never reviewer-supplied regex. Boundaries
// distinguish file from profile while still allowing unspaced Han phrases.
const literals = new Map<string, RegExp>()
function contains(task: string, requirement: string) {
  const cached = literals.get(requirement)
  if (cached) return cached.test(task)
  const literal = phrase(requirement).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const left = /^\w/.test(literal) ? "(?<!\\w)" : ""
  const right = /\w$/.test(literal) ? "(?!\\w)" : ""
  const matcher = new RegExp(left + literal + right, "u")
  if (literals.size < 1024) literals.set(requirement, matcher)
  return matcher.test(task)
}

export function matchesRecipeRequirements(recipe: Composition, task: string): boolean {
  if (!recipe) return false
  const entry = recipe as ReviewedRecipe
  if (entry.evidence_level === "source-audited" || entry.support?.source_audit !== undefined) {
    if (!validAuditSupport(entry.support, entry.required_kits) || !validRequirements(entry.requirements)) return false
  }
  if (entry.required_kits !== undefined || entry.optional_kits !== undefined) {
    const omitted = entry.omitted_kits ?? []
    if (!Array.isArray(entry.skills) || !Array.isArray(omitted) || !partitioned(entry, [...entry.skills, ...omitted]) ||
      omitted.some(kit => !entry.optional_kits!.includes(kit))) return false
  }
  const { requirements, routing_tests } = recipe as ReviewedRecipe
  if (requirements !== undefined || routing_tests !== undefined) {
    if (!validRequirements(requirements)) return false
    const text = phrase(task)
    return requirements.every(group => group.some(option => contains(text, option)))
  }
  // Legacy reviews may have only broad text triggers. Cancelling an edit
  // to a reminder does not imply cancelling a published notification.
  const source = (recipe as { source_evidence?: { evidence?: { kit?: string; member?: string }[] } }).source_evidence
  if (Array.isArray(source?.evidence) && source.evidence.some(item =>
    item?.kit === "notification-kit" && (item.member === "cancel" || item.member === "cancelAll"))) {
    return /\b(?:notifications?|notificationManager)\b|通知/i.test(task)
  }
  return true
}

function nearExample(task: string, positives: string[]) {
  const tokens = new Set(tokenize(task, { dropStructuralCjk: true }))
  return positives.some(positive => {
    const reference = new Set(tokenize(positive, { dropStructuralCjk: true }))
    const shared = [...reference].filter(token => tokens.has(token)).length
    return shared >= 2 && shared * 3 >= Math.min(tokens.size, reference.size)
  })
}

export function reviewChecks(item: Record<string, unknown>, skills: string[], when: string[], label: string) {
  const { roles, requirements, tests, feedback_choice } = item
  if (typeof roles !== "object" || !roles || Array.isArray(roles) || Object.keys(roles).length !== skills.length ||
    !skills.every(kit => Object.hasOwn(roles, kit) && phrases([(roles as Record<string, unknown>)[kit]], 240))) {
    throw new Error(`${label} requires a role for every selected Kit`)
  }
  if (!validRequirements(requirements)) throw new Error(`${label} requires groups of literal phrase alternatives`)
  const { optional_kits = [], prerequisites = [], permissions = [] } = item
  if (!Array.isArray(optional_kits) || !optional_kits.every(kit => skills.includes(kit)) ||
    new Set(optional_kits).size !== optional_kits.length) throw new Error(`${label} requires distinct optional Kits from the selected Kits`)
  const required_kits = skills.filter(kit => !optional_kits.includes(kit))
  if (!Array.isArray(prerequisites) || (prerequisites.length && !phrases(prerequisites, 240)) ||
    !Array.isArray(permissions) || permissions.length > 16 ||
    !permissions.every(value => typeof value === "string" && /^ohos\.permission\.[A-Z][A-Z0-9_]{1,95}$/.test(value))) {
    throw new Error(`${label} requires brief prerequisites and explicit HarmonyOS permission identifiers`)
  }
  const { positive, negative } = (tests ?? {}) as { positive?: unknown; negative?: unknown }
  if (!phrases(positive, 2000) || !phrases(negative, 2000)) {
    throw new Error(`${label} requires positive and near-negative routing tests`)
  }
  const key = (task: string) => JSON.stringify(feedbackTokens(normalizeFeedbackTask(task)).filter(token => /[\p{L}\p{N}]/u.test(token)))
  const seen = new Set(when.map(key))
  for (const task of [...positive, ...negative]) {
    if (seen.has(key(task))) throw new Error(`${label} tests must be distinct from each other and held out from trigger phrases`)
    seen.add(key(task))
  }
  if (negative.some(task => !nearExample(task, [...when, ...positive]))) {
    throw new Error(`${label} needs near-negative examples that share terms with a positive example`)
  }
  // A user selection can motivate a review, never count as source evidence.
  if (feedback_choice !== undefined &&
    JSON.stringify((feedback_choice as { kits?: unknown })?.kits) !== JSON.stringify(skills)) {
    throw new Error(`${label} feedback choice must match the ordered selected Kits`)
  }
  return {
    fields: { roles: roles as Record<string, string>, requirements,
      required_kits, optional_kits, prerequisites, permissions, evidence_level: "source-reviewed" as const,
      routing_tests: { positive: positive.length, negative: negative.length } },
    check(id: string, catalog: Composition[], probe: RecipeProbe) {
      for (const [kind, tasks] of [["trigger", when], ["positive", positive], ["negative", negative]] as const) {
        tasks.forEach((task, index) => {
          const route = probe(task, catalog)
          if (kind === "negative" ? route.listed.includes(id) : route.selected !== id) {
            throw new Error(`${label} failed ${kind} routing test ${index + 1}`)
          }
        })
      }
    },
  }
}
