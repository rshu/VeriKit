import { createHash } from "node:crypto"
import type { Composition } from "@skillcontract/core"
import { workspaceSdkSummary } from "../documentation/adaptive.js"
import { discoverRecipeProjects, listRecipeSources, readRecipeSource } from "./corpus.js"
import { analyzeRecipeSource, type KitEvidence } from "./evidence.js"
import { findArkUiHandlers, type ArkUiHandler } from "./arkui.js"
import { locateEvidence, traceLocalCalls, type AnalyzedSource, type CallLink, type SourceEvidence } from "./links.js"
import { independentProjects } from "./support.mjs"
import { reviewChecks, type RecipeProbe } from "./review.js"
export { matchesRecipeRequirements, projectRecipe, recipeCapabilities, type ReviewedRecipe } from "./review.js"

const scaffoldKits = new Set(["ability-kit", "arkts", "arkui", "performance-analysis-kit"])
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

interface Observation {
  id: string
  project: string
  module: string
  file: string
  source_sha256: string
  sdk: Omit<ReturnType<typeof workspaceSdkSummary>, "profile_path">
  evidence: Array<KitEvidence & Partial<Pick<SourceEvidence, "file" | "kind">>>
  kind?: "same-callable" | "linked-calls" | "arkui-handler"
  anchor_line?: number
  sources?: Array<{ file: string; sha256: string }>
  links?: CallLink[]
  state_binding?: { property: string; value_line: number; write_line: number; render_line: number }
}

interface Candidate {
  id: string
  skills: string[]
  independent_projects: number
  existing_recipe_ids: string[]
  observations: Observation[]
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function featureEvidence(evidence: Observation["evidence"][number]): boolean {
  if (evidence.kind === "arkui-handler") return true
  if (evidence.kit === "ability-kit") {
    // App lifecycle and context are common scaffolding. An explicit WantAgent
    // is meaningful evidence for features such as actionable notifications.
    return /(?:^|\.)wantagent$/i.test(evidence.module) || /^wantagent$/i.test(evidence.symbol ?? "")
  }
  return !scaffoldKits.has(evidence.kit)
}

function featureKits(evidence: Observation["evidence"]): string[] {
  return [...new Set(evidence.filter(featureEvidence).map(item => item.kit))].sort()
}

function insideHandler(handler: ArkUiHandler, offset: number | undefined): boolean {
  return offset !== undefined && offset >= handler.startOffset && offset < handler.endOffset
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

export async function extractRecipes(corpus: string, knownKits: ReadonlySet<string>, existing: Composition[], minProjects = 1) {
  const projects = await discoverRecipeProjects(corpus)
  const groups = new Map<string, Candidate>()
  const stats = { projects: projects.length, source_files: 0, unreadable_or_oversize_files: 0, files_with_kit_evidence: 0,
    files_with_candidate_evidence: 0, files_over_kit_limit: 0, same_callable_observations: 0, linked_observations: 0,
    arkui_handler_observations: 0 }

  function recordObservation(project: string, file: AnalyzedSource, data: Pick<Observation, "evidence" | "kind" | "anchor_line" | "links" | "sources" | "state_binding">) {
    const skills = featureKits(data.evidence)
    if (skills.length < 2 || skills.length > 5) return false
    const id = skills.join("+")
    let candidate = groups.get(id)
    if (!candidate) {
      candidate = { id, skills, independent_projects: 0, observations: [],
        existing_recipe_ids: existing.filter(recipe => Array.isArray(recipe?.skills) &&
          skills.every(kit => recipe.skills.includes(kit))).map(recipe => recipe.id).filter(id => typeof id === "string").sort() }
      groups.set(id, candidate)
    }
    const { profile_path: _path, ...sdk } = workspaceSdkSummary(file.source.sdk)
    const fingerprint: unknown[] = [project, file.source.path, file.sha256, sdk, data.evidence]
    if (data.kind) fingerprint.push(data.kind, data.anchor_line, data.sources, data.links, data.state_binding)
    const observationId = digest(JSON.stringify(fingerprint))
    if (candidate.observations.some(item => item.id === observationId)) return false
    candidate.observations.push({
      id: observationId, project, module: file.source.scope, file: file.source.path,
      source_sha256: file.sha256, sdk, ...data,
    })
    return true
  }

  for (const project of projects) {
    type ProjectSource = AnalyzedSource & { handlers: ReturnType<typeof findArkUiHandlers> }
    const files = new Map<string, ProjectSource>()
    for (const file of await listRecipeSources(project)) {
      stats.source_files++
      const source = await readRecipeSource(file)
      if (source === undefined) {
        stats.unreadable_or_oversize_files++
        continue
      }
      const analysis = analyzeRecipeSource(source, knownKits)
      const handlers = knownKits.has("arkui") && file.path.endsWith(".ets") ? findArkUiHandlers(source, analysis.callables) : []
      files.set(file.path, { source: file, sha256: digest(source.replace(/\r\n/g, "\n")), analysis, handlers })
    }

    for (const [path, file] of files) {
      const { analysis } = file
      const evidence = analysis.evidence
      const fileSkills = featureKits(evidence)
      if (evidence.length) stats.files_with_kit_evidence++
      if (fileSkills.length > 5) stats.files_over_kit_limit++
      if (recordObservation(project.id, file, { evidence })) stats.files_with_candidate_evidence++

      // A UI callback or state source supplies its own feature boundary. Keep
      // its calls separate from unrelated work in build or page lifecycle code.
      const outsideHandlers = (offset: number | undefined) => !file.handlers.some(handler => insideHandler(handler, offset))
      for (const callable of [analysis.topLevel, ...analysis.callables]) {
        const ownEvidence = locateEvidence(path, callable.evidence.filter(item => outsideHandlers(item.useOffset)))
        const ownSkills = featureKits(ownEvidence)
        if (ownSkills.join("+") !== fileSkills.join("+") && recordObservation(project.id, file, {
          kind: "same-callable", anchor_line: callable.line, evidence: ownEvidence,
        })) stats.same_callable_observations++
        const linked = traceLocalCalls(file, callable.localCalls.filter(call => outsideHandlers(call.offset)), files, featureEvidence)
        if (linked && featureKits(linked.evidence).some(kit => !ownSkills.includes(kit)) &&
          recordObservation(project.id, file, { ...linked, kind: "linked-calls", anchor_line: callable.line,
            evidence: [...ownEvidence, ...linked.evidence] })) stats.linked_observations++
      }

      for (const handler of file.handlers) {
        const uiUses = analysis.uses.filter(item => insideHandler(handler, item.useOffset))
        const calls = analysis.localCalls.filter(call => insideHandler(handler, call.offset))
        for (const method of handler.methodCalls) {
          const members = analysis.callables.filter(callable => callable.owner === handler.owner && callable.name === method.name)
          if (members.length !== 1) continue
          uiUses.push(...members[0].evidence)
          calls.push(...members[0].localCalls)
        }
        const linked = traceLocalCalls(file, calls, files, featureEvidence)
        const handlerEvidence: SourceEvidence = { file: path, kit: "arkui", kind: "arkui-handler", module: "ArkUI",
          line: handler.line, useLine: handler.line, symbol: handler.component, member: handler.event }
        const observed = [...locateEvidence(path, uiUses), ...(linked?.evidence ?? [])]
        const evidence = [handlerEvidence, ...new Map(observed.map(item => [JSON.stringify(item), item])).values()]
        const binding = handler.stateBinding
        if (recordObservation(project.id, file, { kind: "arkui-handler", anchor_line: handler.line, evidence,
          links: linked?.links, sources: linked?.sources, state_binding: binding && { property: binding.path, value_line: binding.valueLine,
            write_line: binding.writeLine, render_line: binding.renderLine } })) stats.arkui_handler_observations++
      }
    }
  }

  const candidates = [...groups.values()].map(candidate => ({
    ...candidate, independent_projects: independentProjects(candidate.observations),
  })).filter(candidate => candidate.independent_projects >= minProjects)
    .sort((a, b) => b.independent_projects - a.independent_projects || compareText(a.id, b.id))
  return { format: "verikit-recipe-candidates/v1", min_projects: minProjects, stats, candidates }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function reviewedDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

export function compileReviewedRecipes(base: unknown, review: unknown, candidates: Candidate[],
  knownKits: ReadonlySet<string>, probe: RecipeProbe) {
  if (!record(base) || !Array.isArray(base.compositions)) throw new Error("base catalog must contain a compositions array")
  if (!record(review) || (review.format !== "verikit-recipe-reviews/v1" && review.format !== "verikit-recipe-reviews/v2") ||
    !Array.isArray(review.recipes) || !review.recipes.length) {
    throw new Error("review file must use verikit-recipe-reviews/v1 or verikit-recipe-reviews/v2 and contain at least one recipe")
  }
  const observations = new Map(candidates.flatMap(candidate => candidate.observations.map(observation =>
    [observation.id, { observation, candidate }] as const)))
  const ids = new Set(base.compositions.map(recipe => recipe?.id))
  const checks: Array<(catalog: Composition[]) => void> = []
  const approved = review.recipes.map((item, index) => {
    const label = `review recipe ${index + 1}`
    if (!record(item)) throw new Error(`${label} must be an object`)
    const { id, name, when, skills, notes, evidence_id, reviewed_by, reviewed_at } = item
    if (typeof id !== "string" || !slug.test(id) || ids.has(id)) throw new Error(`${label} must have a unique kebab-case id`)
    ids.add(id)
    if (!nonempty(name) || !nonempty(notes) || !nonempty(reviewed_by) || !reviewedDate(reviewed_at) ||
      !Array.isArray(when) || !when.length || !when.every(nonempty)) {
      throw new Error(`${label} requires a name, trigger phrases, guidance notes, reviewer, and ISO date`)
    }
    const match = typeof evidence_id === "string" ? observations.get(evidence_id) : undefined
    if (!match) throw new Error(`${label} points to missing or changed source evidence. Extract candidates again and review the current source.`)
    const { observation, candidate } = match
    const supported = new Set(observation.evidence.map(item => item.kit))
    if (!Array.isArray(skills) || skills.length > 5 || new Set(skills).size !== skills.length ||
      !skills.every(kit => typeof kit === "string" && supported.has(kit) && knownKits.has(kit)) ||
      skills.filter(kit => candidate.skills.includes(kit)).length < 2) {
      throw new Error(`${label} requires two or more feature Kits supported by the selected evidence and may include other observed Kits`)
    }
    const strict = review.format === "verikit-recipe-reviews/v2"
    if (!strict && ["roles", "tests", "requirements", "feedback_choice", "optional_kits", "required_kits", "permissions", "prerequisites"].some(field => Object.hasOwn(item, field))) {
      throw new Error(`${label} requires verikit-recipe-reviews/v2 for routing tests, roles or feedback`)
    }
    const tests = strict ? reviewChecks(item, skills, when, label) : undefined
    if (tests && (tests.fields.required_kits.filter(kit => candidate.skills.includes(kit)).length < 2 ||
      (item.required_kits !== undefined && JSON.stringify(item.required_kits) !== JSON.stringify(tests.fields.required_kits)))) {
      throw new Error(`${label} requires an ordered core with at least two supported feature Kits`)
    }
    if (tests) checks.push(catalog => tests.check(id, catalog, probe))
    const supporting = candidate.observations.filter(other => skills.every(kit => other.evidence.some(item => item.kit === kit)))
    const apiVersions = new Set(supporting.flatMap(other => other.sdk.api_version ? [other.sdk.api_version] : []))
    return {
      id, name: name.trim(), when: [...new Set(when.map(phrase => phrase.trim()))], skills, notes: notes.trim(),
      ...tests?.fields,
      support: { observations: supporting.length, independent_projects: independentProjects(supporting),
        api_versions: [...apiVersions].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
        feedback_choice: item.feedback_choice !== undefined },
      lifecycle: { status: "reviewed" as const, reviewed: { by: reviewed_by.trim(), at: reviewed_at } },
      source_evidence: { ...observation, evidence: observation.evidence.filter(item => skills.includes(item.kit)) },
    }
  })
  const compositions = [...base.compositions, ...approved]
  // Include every proposed recipe so two successful isolated reviews cannot
  // silently collide. Store only counts, never the reviewer's test prompts.
  for (const check of checks) check(compositions)
  return { ...base, format: "skill-compositions/v1", compositions }
}
