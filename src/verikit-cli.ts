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
  type TaskContext,
  type ReferenceDoc,
  type Composition,
} from "@skillcontract/core"
import { classifyConflict, band, topKits } from "./conflict.js"
import { restoreRankingText } from "./skill-description.js"
import { analyzeTask } from "./routing-policy.js"
import { rankTaskReferences, referenceTaskForWorkspace } from "./reference-ranking.js"
import { arkUIListChecks, verifyUITrace } from "./arkui-list.js"
import { DocumentationCache } from "./documentation/cache.js"
import { AUTO_ARTICLE_LIMIT, documentationCacheDirectory, documentationMode, officialDocumentation, type DocumentationMode } from "./documentation/runtime.js"
import { adaptDocumentation, readCachedAdaptiveDocumentation, refreshCachedKit, staleRefreshJobs, targetForSdk, workspaceSdkSummary } from "./documentation/adaptive.js"
import { queueDocumentationRefresh, runDocumentationRefresh } from "./documentation/background.js"
import { discoverWorkspaceSdk, type WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { compileReviewedRecipes, extractRecipes } from "./recipes/pipeline.js"
import { decodeFeedbackTask, feedbackLocation, forgetFeedback, recallFeedback, recordFeedback, type FeedbackMatch } from "./feedback.js"
import { localJudge } from "./verification-judge.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const PLUGIN_ROOT = resolve(__dirname, "..")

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

type SourcedComposition = Composition & {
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

interface ParsedArgs {
  command: string
  flags: Map<string, string>
  positional: string[]
}

const VALUE_FLAGS = new Set([
  "task", "root", "top", "top-k", "refs", "kit", "skill", "output", "docs", "judge",
  "workspace", "api-version", "product", "corpus", "min-projects", "reviews", "feedback-scope", "trace",
])

function parseArgs(argv: string[]): ParsedArgs {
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

function fail(msg: string, code = 1): never {
  process.stderr.write(`verikit: ${msg}\n`)
  process.exit(code)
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
  for (const file of files) {
    try {
      const skill = restoreRankingText(await parseSkillFile(file))
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name) || seenNames.has(skill.name)) {
        process.stderr.write(`verikit: invalid or duplicate skill name in ${file}\n`)
        continue
      }
      skills.push(skill)
      seenNames.add(skill.name)
    } catch (err) {
      process.stderr.write(`verikit: failed to parse ${file}: ${(err as Error).message}\n`)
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
  const knownKits = new Set((await loadSkills(catalog)).map(skill => skill.name))
  const base = compile ? JSON.parse(await readFile(catalog.compositions, "utf8")) : await loadCompositions(catalog)
  const minProjects = compile ? 1 : positiveInteger(args.flags, "min-projects", 1)
  const report = await extractRecipes(corpus, knownKits, Array.isArray(base?.compositions) ? base.compositions : [], minProjects)
  const output = compile ? compileReviewedRecipes(base, JSON.parse(await readFile(reviews!, "utf8")), report.candidates) : report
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
  return catalog.root === PLUGIN_ROOT ? "bundled" : catalog.root
}

async function cmdForgetFeedback(args: ParsedArgs) {
  const task = args.flags.get("task") ?? ""
  if (!task.trim()) fail("--task is required")
  const workspace = args.flags.get("workspace") ?? process.cwd()
  const catalog = resolveCatalog(args.flags.get("root"))
  const sdk = await resolveSdk(args, workspace, projectOption(args))
  const intent = analyzeTask(task, new Set())
  const location = await feedbackLocation(workspace, sdk, catalogForFeedback(catalog), task, intent.feedbackTerms, intent.hasNegation)
  process.stdout.write(JSON.stringify({ status: await forgetFeedback(location) }) + "\n")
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
  const task = await referenceTaskForWorkspace(rawTask, sdk?.workspaceRoot)
  if (selectedKits.includes("arkui")) {
    const checks = arkUIListChecks(task)
    if (checks) out.ui_checks = checks
  }
  const references: Record<string, ReturnType<typeof rankTaskReferences>> = Object.create(null)
  const indices = new Map<string, number[]>()
  const missing: string[] = []
  const unmatched: string[] = []
  for (const kit of new Set(kits)) {
    const manifest = await loadReferenceManifest(kit, catalog)
    if (!manifest) {
      missing.push(kit)
      continue
    }
    const ranked = rankTaskReferences(task, manifest.references, limit, kit)
    references[kit] = ranked
    if (interactive && docsMode === "auto") {
      indices.set(kit, ranked.slice(0, AUTO_ARTICLE_LIMIT)
        .map(ref => manifest.references.findIndex(row => row.path === ref.path)).filter(i => i >= 0))
    }
    if (!ranked.length) unmatched.push(kit)
  }
  out.deep_references = references
  if (missing.length) out.deep_references_no_manifest = missing
  if (unmatched.length) out.deep_references_unmatched = unmatched

  if (!selectedKits.length || catalog.root !== PLUGIN_ROOT || process.env.VERIKIT_MANIFESTS_DIR) return
  const refsByKit = Object.fromEntries(selectedKits.map(kit => [kit, references[kit] ?? []]))
  const directory = documentationCacheDirectory()
  const cache = new DocumentationCache(directory)
  const scoped = sdk && (sdk.status !== "unknown" || sdk.profilePath || sdk.runtimeOS)
  const mayFetch = !scoped || (sdk.status === "resolved" && sdk.runtimeOS !== "OpenHarmony")
  const fallback = { official_references: {}, documentation: { mode: docsMode, bundled_fallback_kits: selectedKits } }
  if (docsMode === "auto" && sdk?.status === "resolved") {
    const cached = await readCachedAdaptiveDocumentation({ directory, sdk, task, kits: selectedKits, refs: limit })
    if (cached) {
      let remaining = AUTO_ARTICLE_LIMIT
      for (const job of cached.jobs) {
        if (!remaining) break
        const urls = job.urls.slice(0, remaining)
        if (await queueDocumentationRefresh(__filename, { ...job, urls })) remaining -= urls.length
      }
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
    const cold = documentation.bundled_fallback_kits.filter(kit => indices.get(kit)?.length && !stale.has(kit))
    const pending = [...stale.keys(), ...cold]
    let remaining = AUTO_ARTICLE_LIMIT
    const queued: string[] = []
    for (const [i, kit] of pending.entries()) {
      if (!remaining) break
      const count = Math.max(1, remaining - (pending.length - i - 1))
      const urls = stale.get(kit)?.slice(0, count) ?? []
      const referenceIndices = urls.length ? undefined : indices.get(kit)?.slice(0, count)
      if (await queueDocumentationRefresh(__filename, { directory, kit, target, urls, referenceIndices })) {
        remaining -= urls.length + (referenceIndices?.length ?? 0)
        queued.push(kit)
      }
    }
    if (queued.length) Object.assign(documentation, { background_refresh: queued })
  }
}

async function cmdRoute(args: ParsedArgs) {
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
  const sdk = deep ? await resolveSdk(args, workspace, product) : undefined

  const catalog = resolveCatalog(args.flags.get("root"))
  const skills = await loadSkills(catalog)
  const skillNames = new Set(skills.map((skill) => skill.name))
  const out: Record<string, unknown> = { task, skill_count: skills.length }
  if (sdk && (sdk.status !== "unknown" || sdk.profilePath || product)) {
    out.workspace_sdk = workspaceSdkSummary(sdk)
  }
  const project = args.flags.get("project") === "true" || !!sdk?.profilePath
  const literalIntent = analyzeTask(task, skillNames, project, catalog.root === PLUGIN_ROOT)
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
      const ctx: TaskContext = { instruction: literalIntent.searchTask, files: [] }
      const compatible = kits.every(kit => !literalIntent.excludedKits.has(kit)) && literalIntent.namedKits.every(kit => kits.includes(kit)) &&
        !new SkillRanker(skills).rank(ctx).some(kit => kit.disqualified && kits.includes(kit.name))
      out.feedback = { status: sameScope && compatible && await recordFeedback(location, kits) ? "recorded" : "unavailable" }
    }
    await addReferences(out, catalog, literalIntent.positiveTask, kits, refsK, docsMode, kits, sdk, args.flags.has("interactive"))
    process.stdout.write(JSON.stringify(out) + "\n")
    return
  }

  const decodedTask = args.flags.get("decode-feedback-task") === "true" ? decodeFeedbackTask(task) : undefined
  const intent = decodedTask ? analyzeTask(decodedTask, skillNames, project, catalog.root === PLUGIN_ROOT) : literalIntent
  const ranker = new SkillRanker(skills)
  const files: CompositionsFile = compose ? await loadCompositions(catalog) : { compositions: [] }
  const assessIntent = (candidate: typeof intent) => {
    const trusted = candidate.explicitPlatform || (project && !candidate.otherPlatform)
    const requestedKits = new Set(candidate.requestedKits)
    const supportedKits = new Set([...requestedKits, ...(trusted ? candidate.directKits : [])])
    const ranked = ranker.rank({ instruction: candidate.searchTask, files: [] }).map((kit) => {
      const supported = supportedKits.has(kit.name) && !kit.disqualified && !candidate.excludedKits.has(kit.name)
      return supported ? { ...kit, combinedScore: Math.min(1, kit.combinedScore + 0.4) } : kit
    }).sort((a, b) => Number(requestedKits.has(b.name)) - Number(requestedKits.has(a.name))
      || Number(supportedKits.has(b.name)) - Number(supportedKits.has(a.name)) || b.combinedScore - a.combinedScore)
    const disallowedKits = new Set(candidate.excludedKits)
    for (const kit of ranked) if (kit.disqualified) disallowedKits.add(kit.name)
    const eligible = ranked.filter((kit) => !disallowedKits.has(kit.name))
    const excluded = ranked.filter((kit) => disallowedKits.has(kit.name))
    const requiredKits = eligible.filter((kit) => supportedKits.has(kit.name)).map((kit) => kit.name)
    const leadingKit = eligible[0]
    const kitEvidence = !!leadingKit && (
      requiredKits.includes(leadingKit.name) || candidate.matchesAny(leadingKit.skill.contract?.use_when ?? [], !trusted)
    )
    // BM25 scores are relative to each query and cannot establish relevance.
    // Require platform context or several terms from a single catalog clause.
    const recipes = files.compositions.filter((recipe) =>
      recipe && recipeStatus(recipe) !== "deprecated"
      && Array.isArray(recipe?.skills) && recipe.skills.length > 0
      && Array.isArray(recipe.when) && recipe.when.every((clause) => typeof clause === "string")
      && typeof recipe.name === "string" && typeof recipe.id === "string"
      && recipe.skills.every((kit) => skillNames.has(kit) && !disallowedKits.has(kit))
      && requiredKits.every((kit) => recipe.skills.includes(kit))
      && candidate.allowsRecipe(recipe, requiredKits)
      && candidate.matchesAny([recipe.name, ...recipe.when], !trusted),
    )
    const requestedEligible = requestedKits.size === 0 || requiredKits.some(kit => requestedKits.has(kit))
    const relevant = !candidate.nonDevelopment && requestedEligible && ((candidate.explicitPlatform && candidate.hasEvidence) || (
      !candidate.otherPlatform && (kitEvidence || recipes.length > 0)
    ))
    const acceptsFeedback = (kits: string[], match: FeedbackMatch) =>
      !candidate.nonDevelopment && kits.every(kit => skillNames.has(kit) && !disallowedKits.has(kit)) && candidate.namedKits.every(kit => kits.includes(kit)) &&
      (match === "exact" || (relevant && requiredKits.every(kit => kits.includes(kit))))
    return { eligible, excluded, disallowedKits, requiredKits, leadingKit, kitEvidence, recipes, relevant, acceptsFeedback }
  }
  const { eligible, excluded, disallowedKits, requiredKits, leadingKit, kitEvidence, recipes, relevant, acceptsFeedback } = assessIntent(intent)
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
  const acceptsLiteralFeedback = (kits: string[], match: FeedbackMatch) => {
    if (!decodedTask) return acceptsFeedback(kits, match)
    literalAssessment ??= assessIntent(literalIntent)
    return literalAssessment.acceptsFeedback(kits, match)
  }
  const lookupAlternate = decodedTask ? async () => {
    const decodedLocation = await locationForIntent(decodedTask, intent)
    if (!decodedLocation) return
    const choice = await recallFeedback(decodedLocation, acceptsFeedback)
    if (choice) referenceTask = intent.positiveTask
    return choice
  } : undefined
  const saved = compose
    ? await (location ? recallFeedback(location, acceptsLiteralFeedback, lookupAlternate) : lookupAlternate?.())
    : undefined
  if (saved) {
    const directive = `Use [${saved.kits.join(", ")}] from the user's saved workspace choice and consult the matching references.`
    out.routing = { status: "remembered", relevant: true, directive }
    out.bundle = saved.kits
    out.bundle_source = "feedback"
    out.feedback = { status: "reused", match: saved.match }
    out.recommendation = directive
    await addReferences(out, catalog, referenceTask, saved.kits, refsK, docsMode, saved.kits, sdk, args.flags.has("interactive"))
    process.stdout.write(JSON.stringify(out) + "\n")
    return
  }

  if (compose) {
    if (files.provenance) out.provenance = files.provenance
    const recipeMatches = relevant
      ? matchCompositions(intent.searchTask, recipes, { minScore: 0.5, maxResults: 3 })
      : []
    out.compositions = recipeMatches.map(({ composition, score }) => ({
      id: composition.id,
      name: composition.name,
      skills: composition.skills,
      notes: composition.notes,
      lifecycle: recipeStatus(composition),
      observed_sdk: (composition as SourcedComposition).source_evidence?.sdk,
      score,
    }))
    const chains = relevant ? findLinearChains(eligible, { minScore: 0.3, maxChains: 5 }) : []
    out.chains = chains.map((chain) => ({
      skills: chain.skills.map((kit) => kit.name),
      score: Number(chain.totalScore.toFixed(4)),
      reason: chain.reason,
    }))

    const supportedKit = relevant && leadingKit
      && ((intent.explicitPlatform && leadingKit.trigger.positiveHits > 0) || kitEvidence || recipeMatches.length > 0)
    const cls = classifyConflict(supportedKit ? eligible : [], recipeMatches, 0.4)
    const maturity = recipeMatches[0] ? recipeStatus(recipeMatches[0].composition) : null
    const kitOpts = relevant ? topKits(eligible, 0.6, topK) : []
    const status = relevant && !cls.recipe && requiredKits.length > 1 ? "multi_kit" : cls.status
    const routing = {
      status,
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
    if (cls.status === "conflict" && cls.recipe) {
      const feedback = decodedTask ? await locationForIntent(decodedTask, intent) : location
      if (feedback) out.feedback_scope = feedback.scope
      const alternative = kitOpts.map((kit) => `${kit.name} (${kit.combinedScore.toFixed(2)})`).join(", ")
      routing.directive =
        "The recipe and top-ranked Kit disagree. Ask the user to choose:\n" +
        `1. Recipe "${cls.recipe.id}" [${cls.recipe.skills.join(", ")}] (${maturity}).\n` +
        (alternative ? `2. One of these high-confidence single Kits: ${alternative}.\n` : "") +
        "3. Their own Kit list."
      bundleSource = "ask-human"
    } else if (cls.status === "agree" && cls.recipe) {
      routing.directive = `Use the "${cls.recipe.id}" recipe [${cls.recipe.skills.join(", ")}] (${maturity}).`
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
    out.bundle = bundle
    out.bundle_source = bundleSource
    out.routing = routing
    out.recommendation = routing.directive
  }

  if (deep) {
    const targets = relevant && leadingKit ? [leadingKit.name] : []
    if (Array.isArray(out.bundle)) targets.push(...out.bundle as string[])
    const selected = Array.isArray(out.bundle) ? out.bundle as string[] : targets
    await addReferences(out, catalog, intent.positiveTask, targets, refsK, docsMode, selected, sdk, args.flags.has("interactive"))
  }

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
                [--docs <auto|offline|refresh>]
                [--workspace <dir>] [--product <name>] [--api-version <version>] [--remember]
  verikit forget-feedback --task <text> [--workspace <dir>] [--root <dir>]
                          [--product <name>] [--api-version <version>]
  verikit verify --skill <name> --output <text>|@file|- [--judge <script>] [--root <dir>]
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
Filter steps are initial, filtered, restored, filteredAgain, afterChange.
For filter, also supply removed, the matching ID changed while filtering.
Recipe extraction scans local source for draft combinations. Compilation checks
reviewed recipes against current source evidence and adds them to the catalog.
Use --kit and --remember together to save a Kit selection for the workspace.

Environment:
  VERIKIT_SKILL_ROOT     Override the catalog root (must contain skills/).
  VERIKIT_CONTRACTS_DIR  Override sidecar-contracts directory.
  VERIKIT_MANIFESTS_DIR  Override reference-manifests directory.
  VERIKIT_COMPOSITIONS_FILE  Override the composition recipes file.
  VERIKIT_DOCS_MODE      Default documentation mode for --deep.
  VERIKIT_DOCS_CACHE_DIR Override the local documentation cache directory.
  VERIKIT_API_VERSION   Override the workspace SDK version.
  VERIKIT_SDK_PRODUCT   Select a workspace build-profile product.
  VERIKIT_FEEDBACK_DIR  Override the local Kit feedback directory.
  VERIKIT_FEEDBACK      Set to off to disable saving and reusing Kit choices.
`)
}

async function main() {
  const args = parseArgs(process.argv)
  switch (args.command) {
    case "__refresh-docs":
      return runDocumentationRefresh(args.positional[0] ?? "", async job => {
        if (!job.referenceIndices) return refreshCachedKit(job)
        if (process.env.VERIKIT_MANIFESTS_DIR) return
        const manifest = await loadReferenceManifest(job.kit, resolveCatalog(PLUGIN_ROOT))
        if (!manifest) return
        const seed = job.referenceIndices.map(i => manifest.references[i]).filter(Boolean)
          .map((ref, i) => ({ path: ref.path, title: ref.title, score: 1 / (1 + i) }))
        await refreshCachedKit(job, seed)
      })
    case "list-skills":
      return cmdListSkills(args)
    case "route":
      return cmdRoute(args)
    case "verify":
      return cmdVerify(args)
    case "verify-ui":
      return cmdVerifyUI(args)
    case "extract-recipes":
      return cmdRecipes(args, false)
    case "compile-recipes":
      return cmdRecipes(args, true)
    case "forget-feedback":
      return cmdForgetFeedback(args)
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

main().catch((err) => {
  process.stderr.write(`verikit: ${(err as Error).message}\n`)
  process.exit(1)
})
