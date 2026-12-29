#!/usr/bin/env node
/**
 * `verikit` CLI for Claude Code hooks and local use.
 *
 * Commands:
 *   verikit list-skills [--root <dir>]
 *     Discover and parse SKILL.md files. Emit one JSON line per skill with
 *     {name, description, hasContract, useWhenCount}.
 *
 *   verikit route --task <text> [--root <dir>] [--project] [--top <n>]
 *                 [--compose] [--deep] [--refs <k>] [--kit <slug[,slug...]>]
 *     Rank all skills against the task description. Emit a JSON object with
 *     {task, top: [{name, combinedScore, triggerScore, bm25Score, disqualified}]}.
 *     With --compose, also match curated composition recipes and a typed-
 *     chaining bundle; adds {compositions, chains, bundle, bundle_source,
 *     recommendation, provenance} and the authoritative routing block
 *     {routing: {status, top, recipes, top_in_recipe, directive}}.
 *     `routing.directive` is the authoritative no-silent-pick channel: on
 *     status:"conflict" it instructs the agent to ask the human to choose
 *     among recipe[recommended]/top-k/specify-own rather than auto-picking.
 *     status:"multi_kit" bundles directly matched Kits when no recipe covers
 *     all recognized capabilities.
 *     `recommendation` mirrors `routing.directive` verbatim for back-compat.
 *     With --deep, rank references for the leading Kit and active bundle.
 *     With --kit, rank references only for the specified Kits.
 *     The UserPromptSubmit hook and /verikit:verikit-route command both
 *     invoke route with all three on by default (--top 5 --compose --deep --refs 5).
 *
 *   verikit verify --skill <name> --output <text> [--judge <script>] [--root <dir>]
 *     Run a skill's postconditions over a captured output. Emit
 *     {skill, status, pass, results}. Exits 0 on pass, 1 on failure, or 2
 *     when verification is inconclusive.
 *
 * The catalog root contains skills/ and defaults to the plugin directory.
 */

import { resolve, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import {
  discoverSkillFiles,
  parseSkillFile,
  loadSidecarContracts,
  SkillRanker,
  verifySkill,
  matchCompositions,
  findLinearChains,
  recipeStatus,
  type ParsedSkill,
  type ReferenceDoc,
  type Composition,
} from "@skillcontract/core"
import { classifyConflict, band, topKits } from "./conflict.js"
import { restoreRankingText } from "./skill-description.js"
import { featureKits } from "./feature-intent.js"
import { semanticIntent } from "./semantic-intent.js"
import { recipeCapabilities } from "./recipes/capabilities.js"
import { analyzeTask } from "./routing-policy.js"
import { missingReferenceTopics, rankTaskReferences, referenceTaskForWorkspace } from "./reference-ranking.js"
import { arkUIListChecks, verifyUITrace } from "./arkui-list.js"
import { DocumentationCache } from "./documentation/cache.js"
import { AUTO_ARTICLE_LIMIT, documentationCacheDirectory, documentationMode, officialDocumentation, type DocumentationMode } from "./documentation/runtime.js"
import { adaptDocumentation, discoveryHeadings, discoverySeeds, indexedSeeds, readCachedAdaptiveDocumentation, refreshCachedKit, staleRefreshJobs, targetForSdk, workspaceSdkSummary } from "./documentation/adaptive.js"
import { queueDocumentationRefresh, runDocumentationRefresh } from "./documentation/background.js"
import { discoverWorkspaceSdk, type WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { indexedRanker, type RoutingIndex } from "./routing-index.js"
import { verifyRunCommand } from "./verification-run.js"
import { verifiedOutcome } from "./verification-outcomes.js"
import { verifyChangeCommand } from "./implementation-check.js"
import { coverageInventory } from "./documentation/inventory.js"
import { symbolReferences } from "./documentation/sdk-symbols.js"
import { scopeBundledReferences } from "./documentation/bundled.js"
import { workspaceEvidence } from "./workspace-evidence.js"
import { scanWorkspaceProfile } from "./workspace-profile.js"
import { compileReviewedRecipes, extractRecipes, matchesRecipeRequirements, projectRecipe, type ReviewedRecipe } from "./recipes/pipeline.js"
import { decodeFeedbackTask, feedbackLocation, forgetFeedback, reviewFeedback, recallFeedback, recordFeedback, type FeedbackMatch } from "./feedback.js"
import { localJudge } from "./verification-judge.js"
import { runDoctor } from "./doctor.js"

declare const VERIKIT_LIBRARY: boolean | undefined

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PLUGIN_ROOT = resolve(__dirname, "..")
const CLI_ENTRYPOINT = join(PLUGIN_ROOT, "dist", "verikit-cli.js")

interface CatalogPaths {
  root: string
  contracts: string
  manifests: string
  compositions: string
}

function resolveCatalog(rootArg?: string): CatalogPaths {
  const root = resolve(rootArg ?? process.env.VERIKIT_SKILL_ROOT ?? PLUGIN_ROOT)
  // A catalog carries its own data. Operators can explicitly override paths.
  const flat = ["contracts", "manifests", "compositions"].some((dir) => existsSync(join(root, dir)))
  const data = flat ? root : join(root, "dist")
  return {
    root,
    contracts: process.env.VERIKIT_CONTRACTS_DIR ?? join(data, "contracts"),
    manifests: process.env.VERIKIT_MANIFESTS_DIR ?? join(data, "manifests"),
    compositions: process.env.VERIKIT_COMPOSITIONS_FILE ?? join(data, "compositions", "recipes.json"),
  }
}

interface ReferenceManifest {
  skill: string
  references: ReferenceDoc[]
}

interface CompositionsFile {
  provenance?: Record<string, unknown>
  compositions: Composition[]
}

type SourcedComposition = ReviewedRecipe & {
  source_evidence?: { sdk?: { status?: string; api_version?: string; runtime?: string; source?: string } }
}

async function readCatalogJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf-8")) as T
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      process.stderr.write(`verikit: unable to load catalog file ${path}: ${(err as Error).message}\n`)
    }
  }
}

async function loadReferenceManifest(kit: string, catalog: CatalogPaths): Promise<ReferenceManifest | undefined> {
  const manifest = await readCatalogJson<ReferenceManifest>(join(catalog.manifests, `${kit}.json`))
  if (manifest?.skill === kit && Array.isArray(manifest.references)
    && manifest.references.every((ref) =>
      typeof ref?.path === "string" && typeof ref.title === "string" && typeof ref.snippet === "string")) {
    return manifest
  }
}

async function loadCompositions(catalog: CatalogPaths): Promise<CompositionsFile> {
  const file = await readCatalogJson<CompositionsFile>(catalog.compositions)
  return Array.isArray(file?.compositions) ? file : { compositions: [] }
}

// ---------------------------------------------------------------- args

export interface ParsedArgs {
  command: string
  flags: Map<string, string>
  positional: string[]
}

const VALUE_FLAGS = new Set([
  "task", "root", "top", "top-k", "refs", "kit", "skill", "output", "docs", "judge",
  "workspace", "api-version", "product", "corpus", "min-projects", "reviews", "feedback-scope", "trace", "build-log", "sdk-root", "build", "behavior", "repair", "max-repairs", "module",
])

export function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2)
  const command = args[0] ?? ""
  const flags = new Map<string, string>()
  const positional: string[] = []
  for (let i = 1; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith("--")) {
      positional.push(a)
      continue
    }
    const equals = a.indexOf("=")
    if (equals !== -1) {
      flags.set(a.slice(2, equals), a.slice(equals + 1))
      continue
    }
    const key = a.slice(2)
    if (VALUE_FLAGS.has(key)) {
      const next = args[i + 1]
      if (next === undefined || next.startsWith("--")) fail(`--${key} requires a value`)
      flags.set(key, next)
      i++
    } else {
      flags.set(key, "true")
    }
  }
  return { command, flags, positional }
}

export class CliError extends Error {
  constructor(message: string, readonly code = 1) {
    super(message)
    this.name = "CliError"
  }
}

function fail(msg: string, code = 1): never {
  throw new CliError(msg, code)
}

function positiveInteger(flags: Map<string, string>, name: string, defaultValue: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = flags.get(name)
  if (raw === undefined) return defaultValue
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? "a positive integer" : `an integer from 1 to ${max}`
    fail(`--${name} must be ${range}`)
  }
  return value
}

// ---------------------------------------------------------------- skill discovery

async function loadSkills(catalog: CatalogPaths): Promise<ParsedSkill[]> {
  const files = await discoverSkillFiles([catalog.root])
  const skills: ParsedSkill[] = []
  const seenNames = new Set<string>()
  // Read in bounded batches while preserving discovery order. Ties and
  // duplicate names must resolve identically on slow and fast filesystems.
  for (let start = 0; start < files.length; start += 16) {
    const batch = files.slice(start, start + 16)
    const parsed = await Promise.allSettled(batch.map(file => parseSkillFile(file)))
    for (const [i, result] of parsed.entries()) {
      if (result.status === "rejected") {
        process.stderr.write("verikit: failed to parse " + batch[i] + ": " + result.reason + "\n")
        continue
      }
      const skill = restoreRankingText(result.value)
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name) || seenNames.has(skill.name)) {
        process.stderr.write("verikit: invalid or duplicate skill name in " + batch[i] + "\n")
        continue
      }
      skills.push(skill)
      seenNames.add(skill.name)
    }
  }
  if (skills.length === 0) fail(`no skills found under ${join(catalog.root, "skills")}`)
  process.stderr.write(`verikit: discovered ${skills.length} skill(s) under ${catalog.root}\n`)

  try {
    const stats = await loadSidecarContracts(skills, catalog.contracts)
    if (stats.scanned > 0) {
      process.stderr.write(
        `verikit: loaded ${stats.attached}/${stats.scanned} sidecar contract(s) from ${catalog.contracts}` +
          (stats.orphaned.length > 0 ? ` (${stats.orphaned.length} orphaned)` : "") +
          (stats.errors.length > 0 ? ` (${stats.errors.length} rejected: ${stats.errors[0]?.error})` : "") +
          "\n",
      )
    }
  } catch (err) {
    process.stderr.write(`verikit: sidecar load failed for ${catalog.contracts}: ${(err as Error).message}\n`)
  }
  return skills
}

// ---------------------------------------------------------------- commands

async function cmdListSkills(args: ParsedArgs) {
  const skills = await loadSkills(resolveCatalog(args.flags.get("root")))
  for (const s of skills) {
    const out = {
      name: s.name,
      description: s.description.slice(0, 200),
      hasContract: !!s.contract,
      useWhenCount: s.contract?.use_when.length ?? 0,
    }
    process.stdout.write(JSON.stringify(out) + "\n")
  }
}

async function cmdRecipes(args: ParsedArgs, compile: boolean) {
  const corpus = args.flags.get("corpus")
  if (!corpus?.trim()) fail("--corpus is required")
  const reviews = args.flags.get("reviews")
  if (compile && !reviews?.trim()) fail("--reviews is required")
  const catalog = resolveCatalog(args.flags.get("root"))
  const skills = await loadSkills(catalog)
  const knownKits = new Set(skills.map(skill => skill.name))
  const base = compile ? JSON.parse(await readFile(catalog.compositions, "utf8")) : await loadCompositions(catalog)
  const minProjects = compile ? 1 : positiveInteger(args.flags, "min-projects", 1)
  const report = await extractRecipes(corpus, knownKits, Array.isArray(base?.compositions) ? base.compositions : [], minProjects)
  const ranker = new SkillRanker(skills)
  const output = compile ? compileReviewedRecipes(base, JSON.parse(await readFile(reviews!, "utf8")), report.candidates,
    knownKits, (task, compositions) => {
      const intent = analyzeTask(task, knownKits, true, catalog.root === PLUGIN_ROOT, skills)
      const { cls, recipeMatches } = assessIntent(intent, true, knownKits, ranker, { compositions })
      return { listed: recipeMatches.map(match => match.composition.id), selected: cls.status === "agree" ? cls.recipe?.id : undefined }
    }) : report
  process.stdout.write(JSON.stringify(output, null, 2) + "\n")
}

function projectOption(args: ParsedArgs) {
  return args.flags.get("product") ?? (process.env.VERIKIT_SDK_PRODUCT || undefined)
}

async function resolveSdk(args: ParsedArgs, workspace: string, product: string | undefined) {
  const sdk = await discoverWorkspaceSdk(workspace, {
    apiVersion: args.flags.get("api-version") ?? (process.env.VERIKIT_API_VERSION || undefined), product,
  })
  if (sdk.reason === "invalid-override") fail("invalid SDK version: use --api-version with a supported HarmonyOS version format")
  if (product && sdk.reason === "unknown-product") fail(`unknown workspace product: ${product}`)
  return sdk
}

function catalogForFeedback(catalog: CatalogPaths) {
  const scope = catalog.root === PLUGIN_ROOT ? "bundled" : catalog.root
  return process.env.VERIKIT_CONTRACTS_DIR ? JSON.stringify([scope, resolve(catalog.contracts)]) : scope
}

export async function executeDoctor(args: ParsedArgs) {
  const workspace = args.flags.get("workspace") ?? process.cwd()
  const catalog = resolveCatalog(args.flags.get("root"))
  const sdk = await resolveSdk(args, workspace, projectOption(args))
  const { skills } = await routingSkills(catalog)
  const compositions = await loadCompositions(catalog)
  const knownKits = new Set(skills.filter(s => s.contract).map(s => s.name))
  return runDoctor({
    workspace,
    sdk,
    sdkRoot: args.flags.get("sdk-root"),
    catalog: {
      root: catalog.root,
      contractsDir: catalog.contracts,
      manifestsDir: catalog.manifests,
      compositionsFile: catalog.compositions,
      skillsCount: skills.length,
      contractsCount: -1,
      manifestsCount: -1,
      recipesCount: compositions.compositions.length,
      routingIndexPresent: existsSync(join(PLUGIN_ROOT, "dist", "routing-index.json")),
      knownKits,
    },
  })
}

async function cmdFeedback(args: ParsedArgs) {
  const task = args.flags.get("task") ?? ""
  if (!task.trim()) fail("--task is required")
  const workspace = args.flags.get("workspace") ?? process.cwd()
  const catalog = resolveCatalog(args.flags.get("root"))
  const sdk = await resolveSdk(args, workspace, projectOption(args))
  const intent = analyzeTask(task, new Set())
  const location = await feedbackLocation(workspace, sdk, catalogForFeedback(catalog), task, intent.feedbackTerms, intent.hasNegation)
  const result = args.command === "review-feedback" ? await reviewFeedback(location) : { status: await forgetFeedback(location) }
  process.stdout.write(JSON.stringify(result) + "\n")
}

async function addReferences(
  out: Record<string, unknown>,
  catalog: CatalogPaths,
  rawTask: string,
  kits: string[],
  limit: number,
  docsMode: DocumentationMode,
  selectedKits: string[],
  sdk: WorkspaceSdk | undefined,
  interactive = false,
) {
  if (sdk && selectedKits.length && typeof out.task === "string") {
    out.verified_outcome = await verifiedOutcome(sdk.workspaceRoot ?? process.cwd(), sdk, out.task, selectedKits, catalogForFeedback(catalog))
  }
  const task = await referenceTaskForWorkspace(rawTask, sdk?.workspaceRoot)
  if (selectedKits.includes("arkui")) {
    const checks = arkUIListChecks(task)
    if (checks) out.ui_checks = checks
  }
  let storageHint: string | undefined
  if (sdk?.workspaceRoot && selectedKits.includes("arkdata") &&
      !/\b(?:preferences|getPreferences|rdb|rdbStore|relationalStore|sqlite|kvStore|distributedKVStore|udmf)\b|首选项|偏好|关系型?数据库|键值/i.test(task)) {
    const profile = await scanWorkspaceProfile(sdk.workspaceRoot, new Set(["arkdata"])).catch(() => undefined)
    if (profile?.storageStyle === "preferences") storageHint = "preferences"
    else if (profile?.storageStyle === "rdb") storageHint = "relationalStore"
  }
  const references: Record<string, ReturnType<typeof rankTaskReferences>> = Object.create(null)
  const seeds = new Map<string, { index: number; path: string; title: string; score: number }[]>()
  const missing: string[] = []
  const unmatched: string[] = []
  for (const kit of new Set(kits)) {
    const manifest = await loadReferenceManifest(kit, catalog)
    if (!manifest) {
      missing.push(kit)
      continue
    }
    const kitTask = kit === "arkdata" && storageHint ? `${task} ${storageHint}` : task
    const ranked = rankTaskReferences(kitTask, manifest.references, limit, kit)
    references[kit] = ranked
    if (interactive && docsMode === "auto") {
      seeds.set(kit, indexedSeeds(kitTask, kit, ranked, manifest.references))
    }
    if (!ranked.length) unmatched.push(kit)
  }
  if (interactive) {
    // Most turns need one document. Preserve one slot per requested topic
    // where multiple guides (e.g. Search and List) are needed together.
    const topics = selectedKits.map(kit => [kit, missingReferenceTopics(task, kit, [])] as const)
      .filter(([, names]) => names.length > 1)
    if (topics.length) out.reference_topics = Object.fromEntries(topics)
  }
  out.deep_references = references
  if (missing.length) out.deep_references_no_manifest = missing
  if (unmatched.length) out.deep_references_unmatched = unmatched

  if (!selectedKits.length || catalog.root !== PLUGIN_ROOT || process.env.VERIKIT_MANIFESTS_DIR) return
  const refsByKit = Object.fromEntries(selectedKits.map(kit => [kit, references[kit] ?? []]))
  if (sdk && process.env.VERIKIT_SDK_ROOT) {
    out.sdk_symbols = await symbolReferences(process.env.VERIKIT_SDK_ROOT, sdk, task, selectedKits).catch(() => undefined)
  }
  const directory = documentationCacheDirectory()
  const cache = new DocumentationCache(directory)
  if (sdk && targetForSdk(sdk)) out.deep_references = await scopeBundledReferences({ cache, root: catalog.root, sdk, references })
  const scoped = sdk && (sdk.status !== "unknown" || sdk.profilePath || sdk.runtimeOS)
  const mayFetch = !scoped || (sdk.status === "resolved" && sdk.runtimeOS !== "OpenHarmony")
  const fallback = { official_references: {}, documentation: { mode: docsMode, bundled_fallback_kits: selectedKits } }
  if (docsMode === "auto" && sdk?.status === "resolved") {
    const cached = await readCachedAdaptiveDocumentation({ directory, sdk, task, kits: selectedKits, refs: limit })
    if (cached) {
      let remaining = AUTO_ARTICLE_LIMIT
      const queued: string[] = []
      for (const job of cached.jobs) {
        if (!remaining) break
        const urls = job.urls.slice(0, remaining)
        if (await queueDocumentationRefresh(CLI_ENTRYPOINT, { ...job, urls })) {
          remaining -= urls.length
          queued.push(job.kit)
        }
      }
      if (queued.length) Object.assign(cached.result.documentation, { background_refresh: queued })
      Object.assign(out, cached.result)
      return
    }
  }
  // Automatic hooks must not hold an editor turn open for a network miss.
  // First serve the local projection (including partial matches), then warm
  // missing Kits under the same bounded, SDK-specific lease as stale refresh.
  const target = interactive && docsMode === "auto" && sdk ? targetForSdk(sdk) : undefined
  let fetched: Awaited<ReturnType<typeof officialDocumentation>> = fallback
  if (mayFetch) {
    try {
      fetched = await officialDocumentation({ mode: target ? "offline" : docsMode, task, refsByKit, cache, sdkScoped: !!scoped })
      fetched.documentation.mode = docsMode
    } catch {
      // Local fallback and the last completed Kit still work when upstream fails.
    }
  }
  const stale = new Map<string, string[]>()
  try {
    if (scoped) {
      const projection = await adaptDocumentation({ directory, cache, sdk, task, kits: selectedKits, refs: limit, fetched })
      Object.assign(out, projection)
      if (target) {
        // A partial hit must not spend a worker slot (or the cooldown
        // identity) on the already cached leading topic.
        for (const [kit, cached] of Object.entries(projection.adaptive_kits)) {
          const prior = seeds.get(kit)
          if (prior?.length) seeds.set(kit, discoverySeeds(task, kit, prior, cached.references))
        }
        for (const job of staleRefreshJobs(directory, target, projection.adaptive_kits)) stale.set(job.kit, job.urls)
      }
    } else {
      Object.assign(out, fetched)
    }
  } catch {
    Object.assign(out, fallback)
  }
  if (target) {
    const documentation = out.documentation as typeof fallback.documentation
    // Each Kit has one lease. Prefer refreshing known stale URLs over
    // discovery when the same Kit also has an uncovered topic.
    const cold = documentation.bundled_fallback_kits.filter(kit => seeds.get(kit)?.length && !stale.has(kit))
    const pending = [...stale.keys(), ...cold]
    let remaining = AUTO_ARTICLE_LIMIT
    const queued: string[] = []
    for (const [i, kit] of pending.entries()) {
      if (!remaining) break
      const count = Math.max(1, remaining - (pending.length - i - 1))
      const urls = stale.get(kit)?.slice(0, count) ?? []
      const referenceIndices = urls.length ? undefined : seeds.get(kit)?.slice(0, count).map(ref => ref.index)
      if (await queueDocumentationRefresh(CLI_ENTRYPOINT, { directory, kit, target, urls, referenceIndices })) {
        remaining -= urls.length + (referenceIndices?.length ?? 0)
        queued.push(kit)
      }
    }
    if (queued.length) Object.assign(documentation, { background_refresh: queued })
  }
}

// Catalog exclusions describe the action a Kit cannot perform. If another
// clause asks for its own distinct action, check just that clause against the
// same exclusions (e.g. recognize text, then read it aloud). Explicit user
// exclusions apply globally.
function rankIntent(candidate: ReturnType<typeof analyzeTask>, ranker: SkillRanker, trusted: boolean) {
  const ranked = ranker.rank({ instruction: candidate.searchTask, files: [] })
  if (!trusted || !ranked.some(item => item.disqualified && candidate.directKits.includes(item.name))) return ranked
  const text = candidate.optionGroups.length
    ? candidate.positiveTask.replace(/\b(?:or|versus|vs)\b|或者|还是|或|、/gi, ";")
    : candidate.positiveTask
  const clauses = text.split(/[,;!?，；。！？\n]|\.\s+|\b(?:and|then|so that|so|after which|to track|to plan)\b|然后|并且|并(?=规划|获取|读取|使用|展示|调用|显示|创建|播放|保存|写入|请求|发送|分享|识别|朗读)/i).filter(item => item.trim())
  if (clauses.length < 2) return ranked
  return ranked.map(item => {
    if (!item.disqualified || !candidate.directKits.includes(item.name) || candidate.excludedKits.has(item.name)) return item
    const clause = clauses.find(part => featureKits(part, false, true).kits.includes(item.name) ||
      recipeCapabilities(part).some(fact => fact.kit === item.name) ||
      (candidate.evidence.get(item.name)?.source === "semantic" && semanticIntent(part).matches.some(fact => fact.kit === item.name)) ||
      (candidate.optionGroups.length && candidate.namedKits.includes(item.name) &&
        part.toLowerCase().replace(/[\s-]/g, "").includes(item.name.replaceAll("-", ""))))
    if (!clause) return item
    const scoped = ranker.rank({ instruction: clause, files: [] }).find(row => row.name === item.name)
    return scoped && !scoped.disqualified ? scoped : item
  })
}

// Use identical eligibility, scoring, and conflict rules when validating
// reviewed recipes and when routing a live request.
function satisfiesChoices(intent: ReturnType<typeof analyzeTask>, kits: string[]) {
  if (intent.contradictions.length || intent.unresolvedChoice) return false
  const alternatives = intent.alternatives
  if (!alternatives.length) {
    // A preference can correct weak inferences. It cannot switch off a
    // requested operation, an identified API owner or its prerequisites.
    return [...intent.evidence.values()].every(fact => kits.includes(fact.kit) ||
      fact.source === "semantic" || fact.source === "catalog" || intent.excludedKits.has(fact.kit))
  }
  // Compare complete sets. With nested alternatives the authenticated
  // option also contains every Kit in the standard option.
  const selected = alternatives.filter(kit => kits.includes(kit))
  return intent.optionGroups.some(group => group.length === selected.length && group.every(kit => selected.includes(kit))) &&
    [...intent.namedKits, ...intent.directKits].every(kit => alternatives.includes(kit) ||
      intent.excludedKits.has(kit) || kits.includes(kit))
}

// Confidence is an ordinal evidence score, not a probability.
// Also cap confidence below "high" when a single-Kit bundle leaves an
// explicit secondary action clause unattributed (guarding against partial
// multi-Kit recalls falsely reporting high confidence).
const SECONDARY_ACTION = /\b(?:and then|then|also|plus|as well as)\s+(?:add|build|call|capture|check|copy|create|decode|display|download|encrypt|export|fetch|import|launch|listen|load|notify|open|persist|pick|play|publish|read|recognize|record|render|request|save|scan|send|share|show|speak|store|sync|take|track|upload|verify|vibrate|write)\b|(?:然后|并且|同时|再)(?:添加|实现|调用|捕获|复制|创建|解码|显示|下载|加密|导出|获取|导入|打开|保存|选择|播放|发布|读取|识别|录制|渲染|请求|扫码|发送|分享|展示|朗读|存储|同步|拍照|上传|验证|振动|写入)/gi

function routeConfidence(status: string, facts: { source: string }[], similar = false, incomplete = false) {
  // Reserve high for verifiable identifiers or an exact saved choice. A
  // plausible verb, a recipe or a catalog match alone cannot establish it.
  const weights: Record<string, number> = { explicit: 1, api: .95, workspace: .92, action: .75,
    prerequisite: .72, semantic: .65, recipe: .45, catalog: .4, feedback: similar ? .67 : .9 }
  let score = status === "conflict" || !facts.length ? 0 : Math.min(...facts.map(item => weights[item.source] ?? .4))
  if (incomplete && score >= .8) score = .78
  return { score, band: score >= .8 ? "high" : score >= .5 ? "medium" : "low" }
}

function assessIntent(candidate: ReturnType<typeof analyzeTask>, project: boolean, skillNames: Set<string>,
  ranker: SkillRanker, files: CompositionsFile) {
  const trusted = candidate.explicitPlatform || (project && !candidate.otherPlatform)
  const requestedKits = new Set(candidate.requestedKits)
  const supportedKits = new Set([...requestedKits, ...(trusted ? candidate.directKits : [])])
  const rawRanking = rankIntent(candidate, ranker, trusted)
  const ranked = rawRanking.map((kit) => {
    const supported = supportedKits.has(kit.name) && !kit.disqualified && !candidate.excludedKits.has(kit.name)
    return supported ? { ...kit, combinedScore: Math.min(1, kit.combinedScore + 0.4) } : kit
  }).sort((a, b) => Number(requestedKits.has(b.name)) - Number(requestedKits.has(a.name))
    || Number(supportedKits.has(b.name)) - Number(supportedKits.has(a.name)) || b.combinedScore - a.combinedScore)
  const disallowedKits = new Set(candidate.excludedKits)
  for (const kit of ranked) if (kit.disqualified) disallowedKits.add(kit.name)
  const eligible = ranked.filter((kit) => !disallowedKits.has(kit.name))
  const excluded = ranked.filter((kit) => disallowedKits.has(kit.name))
  const requiredKits = eligible.filter((kit) => supportedKits.has(kit.name)).map((kit) => kit.name)
  // Preserve affirmative requirements before applying vetoes. Otherwise
  // removing a required Kit can make an incomplete recipe look complete.
  const blocked = [...new Set([...candidate.contradictions, ...excluded
    .filter(kit => supportedKits.has(kit.name) && !candidate.excludedKits.has(kit.name))
    .map(kit => kit.name)])]
  const clarify = trusted && !candidate.nonDevelopment && (blocked.length > 0 || candidate.unresolvedChoice)
  const leadingKit = eligible[0]
  const kitEvidence = !!leadingKit && (
    requiredKits.includes(leadingKit.name) || candidate.matchesAny(leadingKit.skill.contract?.use_when ?? [], !trusted)
  )
  // BM25 scores are relative to each query and cannot establish relevance.
  // Require platform context or several terms from a single catalog clause.
  const recipes = files.compositions.map(recipe => projectRecipe(recipe, candidate.positiveTask, requiredKits, disallowedKits)).filter((recipe) =>
    recipe && recipeStatus(recipe) !== "deprecated"
    && Array.isArray(recipe?.skills) && recipe.skills.length > 0
    && Array.isArray(recipe.when) && recipe.when.every((clause) => typeof clause === "string")
    && typeof recipe.name === "string" && typeof recipe.id === "string"
    && recipe.skills.every((kit) => skillNames.has(kit) && !disallowedKits.has(kit))
    // Legacy source reviews have no held-back routing tests. Keep their
    // guidance available only when all roles have independent support.
    && (!("source_evidence" in recipe) || recipe.routing_tests ||
      recipe.skills.every(kit => requiredKits.includes(kit)))
    && requiredKits.every((kit) => recipe.skills.includes(kit))
    && matchesRecipeRequirements(recipe, candidate.positiveTask)
    && candidate.allowsRecipe(recipe, requiredKits)
    && candidate.matchesAny([recipe.name, ...recipe.when], !trusted),
  )
  const alternatives = candidate.alternatives.every(kit => requiredKits.includes(kit)) ? candidate.alternatives : []
  const requestedEligible = requestedKits.size === 0 || requiredKits.some(kit => requestedKits.has(kit))
  const relevant = clarify || !candidate.nonDevelopment && !(candidate.transformation && !supportedKits.size) && requestedEligible && ((candidate.explicitPlatform && candidate.hasEvidence) || (
    !candidate.otherPlatform && (kitEvidence || recipes.length > 0)
  ))
  const acceptsFeedback = (kits: string[], match: FeedbackMatch, equivalent = false) =>
    !clarify && !candidate.nonDevelopment && kits.every(kit => skillNames.has(kit) && !disallowedKits.has(kit)) && satisfiesChoices(candidate, kits) &&
    (match === "exact" || ((relevant || equivalent) && requiredKits.every(kit => alternatives.includes(kit) || kits.includes(kit))))
  const recipeMatches = relevant && !clarify && !alternatives.length ? matchCompositions(candidate.searchTask, recipes, { minScore: 0.5, maxResults: 3 }) : []
  // A relative ranking win, even inside a known workspace, cannot justify
  // acting on an incidental word. Require a specific contract match when
  // there are no independent capability or scenario signals.
  const supportedKit = relevant && !clarify && leadingKit && (requiredKits.length || recipeMatches.length ||
    candidate.matchesAny(leadingKit.skill.contract?.use_when ?? [], true))
  // A broad semantic inference cannot settle a genuine conflict between
  // the catalog's leading implementation and a recipe. Keep that choice
  // open unless the request supplies more specific evidence.
  const original = rawRanking.find(kit => !disallowedKits.has(kit.name))
  const competing = recipeMatches.length && original && original.combinedScore >= .6
    && !recipeMatches[0].composition.skills.includes(original.name)
    && requiredKits.every(kit => candidate.evidence.get(kit)?.source === "semantic")
  const cls = classifyConflict(supportedKit ? (competing ? [original] : eligible) : [], recipeMatches, 0.4, requiredKits)
  return { cls, recipeMatches, eligible, excluded, disallowedKits, requiredKits, leadingKit, relevant, acceptsFeedback, alternatives, clarify, blocked }
}

let cachedBundledRouting: { skills: ParsedSkill[]; ranker: SkillRanker } | undefined

async function routingSkills(catalog: CatalogPaths) {
  if (catalog.root === PLUGIN_ROOT && !process.env.VERIKIT_CONTRACTS_DIR && !process.env.VERIKIT_SKILL_ROOT) {
    if (cachedBundledRouting) return cachedBundledRouting
    const index = await readCatalogJson<RoutingIndex>(join(PLUGIN_ROOT, "dist", "routing-index.json"))
    if (index?.skills?.length && index.terms && index.lengths) {
      cachedBundledRouting = { skills: index.skills, ranker: indexedRanker(index) }
      return cachedBundledRouting
    }
  }
  const skills = await loadSkills(catalog)
  return { skills, ranker: new SkillRanker(skills) }
}

async function attachMissingPermissions(
  out: Record<string, unknown>,
  selectedKits: string[],
  skills: readonly ParsedSkill[],
  skillNames: Set<string>,
  sdk: WorkspaceSdk | undefined,
) {
  if (!selectedKits.length || !sdk?.workspaceRoot) return
  const skillsByName = new Map(skills.map(s => [s.name, s]))
  const kitPerms = selectedKits
    .map(kit => [kit, skillsByName.get(kit)?.contract?.routing?.permissions ?? []] as const)
    .filter(([, perms]) => perms.length > 0)
  if (!kitPerms.length) return
  const profile = await scanWorkspaceProfile(sdk.workspaceRoot, skillNames).catch(() => undefined)
  if (!profile || profile.modules.length === 0) return
  const declared = new Set(profile.permissions)
  const missingPerms: Record<string, string[]> = {}
  for (const [kit, perms] of kitPerms) {
    const absent = perms.filter(p => !declared.has(p))
    if (absent.length) missingPerms[kit] = absent
  }
  if (Object.keys(missingPerms).length) out.missing_permissions = missingPerms
}

export async function executeRoute(args: ParsedArgs): Promise<Record<string, unknown>> {
  const task = args.flags.get("task") ?? ""
  if (!task.trim()) fail("--task is required")
  const top = positiveInteger(args.flags, "top", 5)
  const refsK = positiveInteger(args.flags, "refs", 5)
  const topK = positiveInteger(args.flags, "top-k", 3, 5)
  const deep = args.flags.has("deep")
  const compose = args.flags.has("compose")
  const selection = args.flags.get("kit")
  const remember = args.flags.get("remember") === "true"
  const expectedScope = args.flags.get("feedback-scope")
  if (remember && selection === undefined) fail("--remember requires an explicit --kit selection")
  if (expectedScope !== undefined && (!remember || !/^[a-f0-9]{64}$/.test(expectedScope))) {
    fail("--feedback-scope requires --remember and a valid scope fingerprint")
  }
  if (selection !== undefined && !deep) fail("--kit requires --deep")
  if (args.flags.has("docs") && !deep) fail("--docs requires --deep")
  if (!deep && (args.flags.has("api-version") || args.flags.has("product"))) {
    fail("--api-version and --product require --deep")
  }
  const docsMode = deep ? documentationMode(args.flags.get("docs") ?? process.env.VERIKIT_DOCS_MODE) : "offline"
  const product = projectOption(args)
  const workspace = args.flags.get("workspace") ?? process.cwd()
  const sdk = deep || args.flags.has("workspace") ? await resolveSdk(args, workspace, product) : undefined

  const catalog = resolveCatalog(args.flags.get("root"))
  const { skills, ranker } = await routingSkills(catalog)
  const skillNames = new Set(skills.map((skill) => skill.name))
  const out: Record<string, unknown> = { task, skill_count: skills.length }
  if (sdk && (sdk.status !== "unknown" || sdk.profilePath || product)) {
    out.workspace_sdk = workspaceSdkSummary(sdk)
  }
  const project = args.flags.get("project") === "true" || !!sdk?.profilePath
  async function analyze(text: string) {
    const candidate = analyzeTask(text, skillNames, project, catalog.root === PLUGIN_ROOT, skills)
    if (project && !candidate.otherPlatform && !candidate.nonDevelopment && sdk?.profilePath) {
      for (const fact of await workspaceEvidence(sdk.workspaceRoot, candidate.files, candidate.positiveTask, skillNames)) {
        if (candidate.excludedKits.has(fact.kit) && !candidate.contradictions.includes(fact.kit)) {
          candidate.contradictions.push(fact.kit)
        }
        if (candidate.evidence.get(fact.kit)?.source !== "explicit") candidate.evidence.set(fact.kit, fact)
        candidate.directKits.push(fact.kit)
      }
    }
    return candidate
  }
  const literalIntent = await analyze(task)
  const locationForIntent = (key: string, candidate: typeof literalIntent) =>
    sdk && !candidate.otherPlatform && (project || candidate.explicitPlatform)
      ? feedbackLocation(workspace, sdk, catalogForFeedback(catalog), key, candidate.feedbackTerms, candidate.hasNegation)
      : undefined
  const location = remember || compose ? await locationForIntent(task, literalIntent) : undefined

  if (selection !== undefined) {
    const kits = [...new Set(selection.split(",").map((kit) => kit.trim().toLowerCase()))]
    for (const kit of kits) if (!skillNames.has(kit)) fail(`unknown Kit: ${kit || "(empty)"}`)
    out.selected_kits = kits
    if (remember) {
      if (kits.length > 5) fail("--remember accepts up to five Kit slugs")
      const sameScope = expectedScope === undefined || expectedScope === location?.scope
      const named = satisfiesChoices(literalIntent, kits)
      const compatible = !literalIntent.nonDevelopment && named && kits.every(kit => !literalIntent.excludedKits.has(kit)) &&
        !rankIntent(literalIntent, ranker, true).some(kit => kit.disqualified && kits.includes(kit.name))
      out.feedback = { status: sameScope && compatible && await recordFeedback(location, kits) ? "recorded" : "unavailable" }
    }
    await addReferences(out, catalog, literalIntent.positiveTask, kits, refsK, docsMode, kits, sdk, args.flags.has("interactive"))
    await attachMissingPermissions(out, kits, skills, skillNames, sdk)
    return out
  }

  const decodedTask = args.flags.get("decode-feedback-task") === "true" ? decodeFeedbackTask(task) : undefined
  const intent = decodedTask ? await analyze(decodedTask) : literalIntent
  const files: CompositionsFile = compose ? await loadCompositions(catalog) : { compositions: [] }
  const assess = (candidate: typeof intent) => assessIntent(candidate, project, skillNames, ranker, files)
  const { eligible, excluded, disallowedKits, requiredKits, leadingKit, cls, recipeMatches, relevant, acceptsFeedback, alternatives, clarify, blocked } = assess(intent)
  out.top = [...eligible, ...excluded].slice(0, top).map((kit) => ({
    name: kit.name,
    combinedScore: disallowedKits.has(kit.name) ? 0 : Number(kit.combinedScore.toFixed(4)),
    triggerScore: Number(kit.triggerScore.toFixed(4)),
    bm25Score: Number(kit.bm25Score.toFixed(4)),
    disqualified: disallowedKits.has(kit.name),
    positiveHits: kit.trigger.positiveHits,
    totalPositive: kit.trigger.totalPositive,
    negativeHits: kit.trigger.negativeHits,
    matchedClauses: kit.trigger.matchedClauses,
  }))

  // Use the decoded instruction for routing while retaining literal saved choices.
  let referenceTask = literalIntent.positiveTask
  let literalAssessment: ReturnType<typeof assessIntent> | undefined
  const acceptsLiteralFeedback = (kits: string[], match: FeedbackMatch, equivalent = false) => {
    if (!decodedTask) return acceptsFeedback(kits, match, equivalent)
    literalAssessment ??= assess(literalIntent)
    return literalAssessment.acceptsFeedback(kits, match, equivalent)
  }
  const lookupAlternate = decodedTask ? async () => {
    const decodedLocation = await locationForIntent(decodedTask, intent)
    if (!decodedLocation) return
    const choice = await recallFeedback(decodedLocation, acceptsFeedback)
    if (choice) referenceTask = intent.positiveTask
    return choice
  } : undefined
  const saved = compose && !clarify
    ? await (location ? recallFeedback(location, acceptsLiteralFeedback, lookupAlternate) : lookupAlternate?.())
    : undefined
  if (saved) {
    const overridden = requiredKits.filter(kit => !saved.kits.includes(kit) && !alternatives.includes(kit))
    const directive = `Use [${saved.kits.join(", ")}] from the user's saved ${location?.mode ?? "workspace"} choice and consult the matching references.` +
      (overridden.length ? ` Check the inferred roles of [${overridden.join(", ")}] before editing. The saved choice omits them.` : "")
    out.routing = { status: "remembered", relevant: true, directive,
      confidence: routeConfidence("remembered", [{ source: "feedback" }], saved.match === "similar" || !!overridden.length) }
    out.evidence = saved.kits.map(kit => ({ kit, source: "feedback", reason: saved.match + " user choice" }))
    out.bundle = saved.kits
    out.bundle_source = "feedback"
    out.feedback = { status: "reused", match: saved.match }
    out.recommendation = directive
    await addReferences(out, catalog, referenceTask, saved.kits, refsK, docsMode, saved.kits, sdk, args.flags.has("interactive"))
    await attachMissingPermissions(out, saved.kits, skills, skillNames, sdk)
    return out
  }

  if (compose) {
    if (files.provenance) out.provenance = files.provenance
    out.compositions = recipeMatches.map(({ composition, score }) => ({
      id: composition.id,
      name: composition.name,
      skills: composition.skills,
      notes: (composition as ReviewedRecipe).omitted_kits?.length ? undefined : composition.notes,
      required_kits: (composition as ReviewedRecipe).required_kits,
      optional_kits: (composition as ReviewedRecipe).optional_kits,
      omitted_kits: (composition as ReviewedRecipe).omitted_kits,
      prerequisites: (composition as ReviewedRecipe).prerequisites,
      permissions: (composition as ReviewedRecipe).permissions,
      evidence_level: (composition as ReviewedRecipe).evidence_level,
      routing_tests: (composition as ReviewedRecipe).routing_tests,
      lifecycle: recipeStatus(composition),
      roles: (composition as ReviewedRecipe).roles,
      support: (composition as ReviewedRecipe).support,
      observed_sdk: (composition as SourcedComposition).source_evidence?.sdk,
      historical_sdk: composition.lifecycle?.validated?.against_sdk,
      score,
    }))
    const interactive = args.flags.has("interactive")
    const chains = relevant && !clarify && !interactive ? findLinearChains(eligible, { minScore: 0.3, maxChains: 5 }) : []
    out.chains = chains.map((chain) => ({
      skills: chain.skills.map((kit) => kit.name),
      score: Number(chain.totalScore.toFixed(4)),
      reason: chain.reason,
    }))

    const recipe = recipeMatches[0]?.composition
    const maturity = recipe ? recipeStatus(recipe) : null
    const history = maturity === "validated" && recipe?.lifecycle?.validated?.against_sdk
    const basis = history ? "historical example on " + history + ", check the current SDK" : maturity
    const kitOpts = relevant && !clarify ? topKits(eligible, 0.6, topK) : []
    // Both HTTP implementations can perform the transfer. Neither replaces
    // the native UI that renders its result. Keep the recipe's other roles.
    // When the workspace already imports exactly one of the two HTTP Kits in
    // production ArkTS source (and the developer did not ask for a choice),
    // prefer the project's existing HTTP Kit instead of prompting.
    const transportChoice = cls.status === "conflict" && cls.recipe?.skills.includes("network-kit") &&
      cls.top?.name === "remote-communication-kit" && /\bhttps?\b/i.test(intent.positiveTask) &&
      !intent.namedKits.includes("network-kit")
    let workspaceHttpBundle: string[] | undefined
    if (transportChoice && cls.recipe && !alternatives.length && project && sdk?.workspaceRoot &&
      process.env.VERIKIT_WORKSPACE_EVIDENCE !== "off") {
      const profile = await scanWorkspaceProfile(sdk.workspaceRoot, skillNames)
      const usesNetwork = (profile.kits["network-kit"] ?? 0) > 0
      const usesRcp = (profile.kits["remote-communication-kit"] ?? 0) > 0
      if (usesNetwork !== usesRcp) {
        const chosen = usesNetwork ? "network-kit" : "remote-communication-kit"
        workspaceHttpBundle = cls.recipe.skills.map(kit => kit === "network-kit" ? chosen : kit)
        intent.evidence.set(chosen, { kit: chosen, source: "workspace", reason: "existing workspace HTTP Kit" })
      }
    }
    const choices = relevant && !clarify && alternatives.length ? intent.optionGroups.map(group =>
      [...group, ...requiredKits.filter(kit => !alternatives.includes(kit))])
      : transportChoice && cls.recipe && !workspaceHttpBundle ? [cls.recipe.skills, cls.recipe.skills.map(kit =>
        kit === "network-kit" ? "remote-communication-kit" : kit)] : undefined
    const status = clarify ? "clarify" : workspaceHttpBundle ? (workspaceHttpBundle.includes("network-kit") ? "agree" : "multi_kit")
      : choices ? "conflict" : relevant && !cls.recipe && requiredKits.length > 1 ? "multi_kit" : cls.status
    const routing = {
      status,
      choices,
      relevant,
      top: cls.top ? {
        ...cls.top,
        combinedScore: Number(cls.top.combinedScore.toFixed(4)),
        band: band(cls.top.combinedScore),
      } : null,
      top_k: kitOpts.map((kit) => ({
        ...kit,
        combinedScore: Number(kit.combinedScore.toFixed(4)),
        band: band(kit.combinedScore),
      })),
      recipes: cls.recipe ? [{
        ...cls.recipe,
        score: Number(cls.recipe.score.toFixed(4)),
        band: band(cls.recipe.score),
        maturity,
      }] : [],
      top_in_recipe: cls.top_in_recipe,
      directive: "",
    }

    let bundle: string[] = []
    let bundleSource = "none"
    if (status === "conflict") {
      const feedback = decodedTask ? await locationForIntent(decodedTask, intent) : location
      if (feedback) out.feedback_scope = feedback.scope
    }
    if (clarify) {
      routing.directive = blocked.length
        ? "Pause before editing. The requested operations need [" + blocked.join(", ") +
          "] but the task or Kit constraints rule them out. Ask which requirement to change or what existing implementation to reuse."
        : "Pause before editing. Ask the user to clarify the implementation alternatives and which one to use."
      bundleSource = "ask-human"
    } else if (choices) {
      const common = choices[0].filter(kit => choices.every(group => group.includes(kit)))
      const describe = (kits: string[]) => {
        const distinct = kits.filter(kit => !common.includes(kit))
        if (!distinct.length) return "Use the common steps only."
        const roles: Record<string, string> = {
          "user-authentication-kit": "Verify identity before proceeding.",
          "arkdata": "Store structured data or preferences.",
          "core-file-kit": "Use files or a document picker.",
          "network-kit": "Use the network APIs.",
          "remote-communication-kit": "Use the HTTP session APIs.",
          "share-kit": "Open system sharing.",
          "basic-services-kit": "Use the clipboard or other system services.",
          "scan-kit": "Work with QR codes or barcodes.",
        }
        return distinct.map(kit => {
          const reason = intent.evidence.get(kit)?.reason
          if (!reason || ["requested Kit", "matched capability", "SDK symbol or module"].includes(reason)) return roles[kit]
          return reason[0].toUpperCase() + reason.slice(1) + "."
        }).filter(Boolean).join(" ")
      }
      routing.directive = (transportChoice ? 'The "' + cls.recipe?.id + '" recipe and the catalog suggest different HTTP APIs. ' : "") +
        "Ask which implementation to use before editing.\n" +
        choices.map((kits, i) => ((i + 1) + ". Use [" + kits.join(", ") + "]. " + describe(kits)).trim()).join("\n") +
        "\n" + (choices.length + 1) + ". Their own Kit list."
      bundleSource = "ask-human"
    } else if (workspaceHttpBundle) {
      routing.directive = `Use [${workspaceHttpBundle.join(", ")}] matching the workspace's existing HTTP Kit and consult their references.`
      bundle = workspaceHttpBundle
      bundleSource = "workspace"
    } else if (cls.status === "conflict" && cls.recipe) {
      const alternative = kitOpts.map((kit) => `${kit.name} (${kit.combinedScore.toFixed(2)})`).join(", ")
      routing.directive =
        "The recipe and top-ranked Kit disagree. Ask the user to choose:\n" +
        `1. Recipe "${cls.recipe.id}" [${cls.recipe.skills.join(", ")}] (${basis}).\n` +
        (alternative ? `2. One of these high-confidence single Kits: ${alternative}.\n` : "") +
        (alternative ? "3. " : "2. ") + "Their own Kit list."
      bundleSource = "ask-human"
    } else if (cls.status === "agree" && cls.recipe) {
      routing.directive = `Use the "${cls.recipe.id}" recipe [${cls.recipe.skills.join(", ")}] (${basis}).`
      bundle = cls.recipe.skills
      bundleSource = "recipe"
    } else if (status === "multi_kit") {
      routing.directive = `Use [${requiredKits.join(", ")}] for the matched capabilities and consult their references.`
      bundle = requiredKits
      bundleSource = "direct-kits"
    } else if (cls.status === "single_kit" && cls.top) {
      routing.directive = `Use ${cls.top.name} and consult the relevant references.`
      bundle = [cls.top.name]
      bundleSource = "top-kit"
    } else {
      routing.directive = "No supported Kit recommendation. Consult harmonyos-sdk-skill for available Kits if the task targets HarmonyOS."
    }
    const roles = (recipeMatches[0]?.composition as ReviewedRecipe | undefined)?.roles
    const facts = bundle.map(kit => intent.evidence.get(kit) ?? (cls.recipe
      ? { kit, source: "recipe", reason: roles?.[kit] ?? cls.recipe.id }
      : { kit, source: "catalog", reason: "matched catalog trigger" }))
    out.evidence = facts
    out.intent = { frames: intent.frames, prerequisites: facts.filter(fact => fact.source === "prerequisite") }
    const required = !relevant ? [] : choices ? choices[0].filter(kit => choices.every(group => group.includes(kit)))
      : [...requiredKits, ...blocked]
    out.coverage = {
      decision: clarify ? "clarify" : status === "conflict" ? "choose" : !bundle.length ? "abstain"
        : (recipeMatches[0]?.composition as ReviewedRecipe | undefined)?.omitted_kits?.length ? "pruned"
        : status === "multi_kit" ? "composed" : "matched",
      blocked,
      required,
      alternatives: choices,
      missing: required.filter(kit => choices ? !choices.every(group => group.includes(kit)) : !bundle.includes(kit)),
      additional: bundle.filter(kit => !requiredKits.includes(kit)),
      excluded: [...intent.excludedKits].filter(kit => skillNames.has(kit)),
    }
    out.bundle = bundle
    out.bundle_source = bundleSource
    const secondaryMatches = intent.positiveTask.match(SECONDARY_ACTION)?.length ?? 0
    const incomplete = (bundle.length === 1 && secondaryMatches >= 1) ||
      (bundle.length > 1 && secondaryMatches >= bundle.length)
    out.routing = { ...routing, confidence: routeConfidence(status, facts, false, incomplete) }
    out.recommendation = routing.directive
  }

  if (deep) {
    const targets = relevant && !clarify && !alternatives.length && leadingKit &&
      (!compose || (cls.status !== "uncertain" && cls.status !== "conflict")) ? [leadingKit.name] : []
    if (Array.isArray(out.bundle)) targets.push(...out.bundle as string[])
    const selected = Array.isArray(out.bundle) ? out.bundle as string[] : targets
    await addReferences(out, catalog, intent.positiveTask, targets, refsK, docsMode, selected, sdk, args.flags.has("interactive"))
  }

  // Surface missing module.json5 permissions declared in contract.routing.permissions
  // when the workspace contains real module manifests.
  const finalKits = Array.isArray(out.bundle) ? out.bundle as string[] : []
  await attachMissingPermissions(out, finalKits, skills, skillNames, sdk)

  return out
}

async function cmdRoute(args: ParsedArgs) {
  const out = await executeRoute(args)
  process.stdout.write(JSON.stringify(out) + "\n")
}

async function cmdVerifyUI(args: ParsedArgs) {
  const path = args.flags.get("trace")
  if (!path) fail("verify-ui requires --trace <file> or --trace -")
  let trace: unknown
  try {
    trace = JSON.parse(path === "-" ? await readStdin() : await readFile(path, "utf8"))
  } catch {
    // A missing, broken or incomplete capture cannot establish a UI verdict.
    trace = null
  }
  const result = verifyUITrace(trace)
  process.stdout.write(JSON.stringify(result) + "\n")
  process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status]
}

async function cmdVerify(args: ParsedArgs) {
  const skillName = args.flags.get("skill")
  if (!skillName) fail("--skill is required")

  // --output text from flag, OR @-prefix means read from file, OR if "-" read stdin
  let output = args.flags.get("output") ?? ""
  if (output === "-") {
    output = await readStdin()
  } else if (output.startsWith("@")) {
    output = await readFile(output.slice(1), "utf-8")
  }
  if (!output) fail("--output is required (use '-' for stdin or @path for a file)")

  const skills = await loadSkills(resolveCatalog(args.flags.get("root")))
  const skill = skills.find((s) => s.name === skillName)
  if (!skill) fail(`unknown skill: ${skillName}`)

  const judge = args.flags.get("judge")
  if (judge === "") fail("--judge requires a script path")
  const result = await verifySkill(
    skill.name,
    skill.contract?.postconditions ?? [],
    {
      text: output,
      safetyTier: skill.contract?.safety_tier,
    },
    judge
      ? { mode: "always", enableModelJudge: true, modelJudgeInvoker: localJudge(judge, skill.name) }
      : { mode: "gated" },
  )
  let status: "pass" | "fail" | "inconclusive" = "inconclusive"
  if (result.results.some(check => check.status === "fail")) {
    status = "fail"
  } else if (result.results.length > 0 && result.results.every(check => check.status === "pass")) {
    status = "pass"
  }
  const pass = status === "pass"
  const note = result.results.length === 0 ? "no postconditions declared" : undefined
  process.stdout.write(JSON.stringify({ skill: skill.name, ...result, status, pass, satisfied: pass, note }) + "\n")
  process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[status]
}

function readStdin(): Promise<string> {
  return new Promise((resolveP, rejectP) => {
    let buf = ""
    process.stdin.setEncoding("utf-8")
    process.stdin.on("data", (chunk) => (buf += chunk))
    process.stdin.on("end", () => resolveP(buf))
    process.stdin.on("error", rejectP)
  })
}

// ---------------------------------------------------------------- entry

function printHelp() {
  process.stdout.write(`verikit — HarmonyOS SDK Kit routing and verification

Commands:
  verikit list-skills [--root <dir>]
  verikit route --task <text> [--root <dir>] [--project] [--top <n>]
                [--compose] [--deep] [--refs <k>] [--kit <slug[,slug...]>]
                [--docs <auto|offline|refresh>] [--sdk-root <dir>]
                [--workspace <dir>] [--product <name>] [--api-version <version>] [--remember]
  verikit docs-coverage [--workspace <dir>] [--api-version <version>] [--prefetch]
  verikit doctor [--workspace <dir>] [--product <name>] [--api-version <version>] [--sdk-root <dir>]
  verikit review-feedback --task <text> [--workspace <dir>] [--root <dir>]
  verikit forget-feedback --task <text> [--workspace <dir>] [--root <dir>]
                          [--product <name>] [--api-version <version>]
  verikit verify --skill <name> --output <text>|@file|- [--judge <script>] [--root <dir>]
  verikit verify-change (--output @file[,file2...]|- | --changed-files) [--module <module.json5>] [--sdk-root <dir>]
                        [--build-log <hvigor.log>] [--trace <file>] [--workspace <dir>] [--product <name>] [--api-version <version>]
  verikit verify-run --workspace <dir> --output @relative-path --trust-commands --build <argv-json>
                     [--behavior <argv-json>] [--repair <argv-json>] [--max-repairs <n>]
                     [--kit <slugs>] [--judge <absolute-path>] [--module <path>] [--sdk-root <dir>]
                     [--task <text>] [--record-outcome]
  verikit verify-ui --trace <file>|-
  verikit extract-recipes --corpus <dir> [--min-projects <n>] [--root <dir>]
  verikit compile-recipes --corpus <dir> --reviews <file> [--root <dir>]

The hook and slash command rank up to five Kits and five references per Kit.
Use --deep --kit to rank references for an explicit Kit selection.
Documentation defaults to auto. A matching cached Kit is returned immediately
and expired references are refreshed in the background. Offline uses cached
and bundled docs with no network. Refresh waits for revalidation.
With --deep, VeriKit detects the workspace SDK and builds compatible local Kit
snapshots. Use --product to select a build-profile product or --api-version
to supply the SDK version explicitly.
Use --project when the task comes from a HarmonyOS workspace.
Verification exits 0 for pass, 1 for failure, and 2 when inconclusive.
Use --judge to explicitly run a trusted local Node.js judge for semantic checks.
Use verify-ui for an ArkUI list trace captured by a UI test. Supply JSON with
scenario ("search" or "filter"), all and matching row IDs, and observed arrays.
Search steps are initial, filtered, cleared, noMatch, restored.
For async search, also record observed.queryBeforeSeed on a separate load.
Type the matching query before loading finishes and capture the first rows shown.
Filter steps are initial, filtered, restored, filteredAgain, afterChange.
For filter, also supply removed, the matching ID changed while filtering.
For add, supply all, two new IDs in added, optional position (start or end),
and observed.initial, afterFirst and afterSecond. Use verify-change to review
up to 512 KiB of ArkTS and 2 MiB per build log or trace. No build is executed.
Recipe extraction scans local source for draft combinations. Compilation checks
reviewed recipes against current source evidence and adds them to the catalog.
Use --kit and --remember together to save a Kit selection for the workspace.

Environment:
  VERIKIT_SKILL_ROOT     Override the catalog root (must contain skills/).
  VERIKIT_CONTRACTS_DIR  Override sidecar-contracts directory.
  VERIKIT_MANIFESTS_DIR  Override reference-manifests directory.
  VERIKIT_COMPOSITIONS_FILE  Override the composition recipes file.
  VERIKIT_DOCS_MODE      Default documentation mode for --deep.
  VERIKIT_DOCS_LANG      Documentation index language: cn (default), en, or auto.
  VERIKIT_DOCS_CACHE_DIR Override the local documentation cache directory.
  VERIKIT_API_VERSION   Override the workspace SDK version.
  VERIKIT_SDK_ROOT      Trusted path to openharmony/ets for exact SDK declarations.
  VERIKIT_SDK_PRODUCT   Select a workspace build-profile product.
  VERIKIT_FEEDBACK_DIR  Override the local Kit feedback directory.
  VERIKIT_FEEDBACK      workspace (default), session or off.
  VERIKIT_FEEDBACK_SESSION    Session ID for CLI session mode. Hooks supply this.
  VERIKIT_FEEDBACK_MAX_AGE_DAYS   1 to 3650, default 90. Sessions expire within a day.
  VERIKIT_WORKSPACE_EVIDENCE     Set to off to skip matching calls in named source.
  VERIKIT_SEMANTIC      Set to off to disable local concept matching.
  VERIKIT_CONTEXT       Set to full for expanded automatic hook references.
  VERIKIT_CONTEXT_BYTES  Soft JSON budget per automatic recommendation (512-65536).
  VERIKIT_CONTEXT_REUSE  Set to off to disable reuse of unchanged guidance.
  VERIKIT_INLINE_EXCERPTS  Set to off to disable budget-aware inline micro-excerpts.
  VERIKIT_POST_EDIT_CHECK  Set to off to disable Claude Code PostToolUse ArkTS static checks.
  VERIKIT_IN_PROCESS     Set to off to force subprocess CLI routing in OpenCode/MCP.
`)
}

export async function executeDocsCoverage(args: ParsedArgs) {
  if (args.positional.length) fail("Unexpected docs-coverage argument. Use --prefetch only to enable online refresh.")
  const sdk = await resolveSdk(args, args.flags.get("workspace") ?? process.cwd(), projectOption(args))
  const catalog = resolveCatalog()
  const prefetch = args.flags.get("prefetch") === "true"
  if (prefetch && (catalog.root !== PLUGIN_ROOT || process.env.VERIKIT_MANIFESTS_DIR ||
    documentationMode(args.flags.get("docs") ?? process.env.VERIKIT_DOCS_MODE) === "offline")) {
    fail("--prefetch requires online documentation with the bundled catalog")
  }
  const { skills } = await routingSkills(catalog)
  const kits = new Set(skills.filter(skill => skill.contract).map(skill => skill.name))
  return coverageInventory(sdk, kits, CLI_ENTRYPOINT, prefetch, async (kit, symbols) => {
    const manifest = await loadReferenceManifest(kit, catalog)
    if (!manifest?.references.length) return
    const top = rankTaskReferences(symbols.join(" "), manifest.references, 1, kit)[0]
    const index = manifest.references.findIndex(row => row.path === top?.path)
    return index >= 0 ? index : undefined
  })
}

async function main() {
  const args = parseArgs(process.argv)
  if (args.flags.has("sdk-root")) process.env.VERIKIT_SDK_ROOT = resolve(args.flags.get("sdk-root")!)
  else if (process.env.VERIKIT_SDK_ROOT) args.flags.set("sdk-root", process.env.VERIKIT_SDK_ROOT)
  switch (args.command) {
    case "__refresh-docs":
      return runDocumentationRefresh(args.positional[0] ?? "", async job => {
        if (!job.referenceIndices) return refreshCachedKit(job)
        if (process.env.VERIKIT_MANIFESTS_DIR) return
        const manifest = await loadReferenceManifest(job.kit, resolveCatalog(PLUGIN_ROOT))
        if (!manifest) return
        const headings = discoveryHeadings(job.kit, manifest.references)
        const seed = job.referenceIndices.map(i => headings[i]).filter(Boolean)
          .map((ref, i) => ({ path: ref.path, title: ref.title, score: 1 / (1 + i) }))
        return refreshCachedKit(job, seed)
      })
    case "docs-coverage": {
      const inventory = await executeDocsCoverage(args)
      process.stdout.write(JSON.stringify(inventory) + "\n")
      return
    }
    case "doctor": {
      const report = await executeDoctor(args)
      process.stdout.write(JSON.stringify(report, null, 2) + "\n")
      return
    }
    case "list-skills":
      return cmdListSkills(args)
    case "route":
      return cmdRoute(args)
    case "verify":
      return cmdVerify(args)
    case "verify-run": {
      if (args.positional.length) fail("Unexpected verify-run argument. Use --trust-commands only for reviewed commands.", 2)
      const catalog = resolveCatalog(args.flags.get("root"))
      const sdk = await resolveSdk(args, args.flags.get("workspace") ?? process.cwd(), projectOption(args))
      return verifyRunCommand(args.flags, sdk, () => loadSkills(catalog), catalogForFeedback(catalog))
    }
    case "verify-change":
      return verifyChangeCommand(args.flags, await resolveSdk(args, args.flags.get("workspace") ?? process.cwd(), projectOption(args)))
    case "verify-ui":
      return cmdVerifyUI(args)
    case "extract-recipes":
      return cmdRecipes(args, false)
    case "compile-recipes":
      return cmdRecipes(args, true)
    case "review-feedback":
    case "forget-feedback":
      return cmdFeedback(args)
    case "":
    case "help":
    case "--help":
    case "-h":
      printHelp()
      return
    default:
      fail(`unknown command: ${args.command}`)
  }
}

if (typeof VERIKIT_LIBRARY === "undefined" || !VERIKIT_LIBRARY) {
  main().catch((err) => {
    const code = err instanceof CliError ? err.code : 1
    process.stderr.write(`verikit: ${(err as Error).message}\n`)
    process.exit(code)
  })
}
