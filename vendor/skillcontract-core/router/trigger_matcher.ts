import type { Contract } from "../contracts/types.js"
import { CJK_STOPWORD_BIGRAMS } from "./bm25.js"

/**
 * Task context used by the deterministic trigger matcher. The matcher only
 * looks at file paths and the user instruction text — no embeddings, no LLM
 * calls. Phase 2's retrieval and reranking layers run on top of this for
 * cases the deterministic matcher cannot disambiguate.
 */
export interface TaskContext {
  /** Relative or absolute file paths visible in the project. */
  files: string[]
  /** The user's task description / instruction text. */
  instruction?: string
}

/**
 * Match result for a single skill. The score is in [0, 1] when not
 * disqualified; 0 when any negative trigger fires.
 */
export interface TriggerMatch {
  skillName: string
  score: number
  positiveHits: number
  totalPositive: number
  matchedClauses: string[]
  negativeHits: string[]
  disqualified: boolean
}

// Stopwords dropped before matching. Two categories:
//   1. Common English connective/auxiliary words.
//   2. Generic technical nouns that appear in nearly every clause and
//      carry no discriminative signal ("data", "file", "task", etc.).
// The list is intentionally not exhaustive — we only need to suppress
// the overwhelmingly-frequent words. Tokens like "PhaseNet", "USGS",
// "obspy" remain because they are distinctive.
const STOPWORDS = new Set([
  // English connectives / auxiliaries / common verbs
  "the", "and", "or", "for", "from", "with", "into", "this", "that",
  "these", "those", "may", "must", "should", "will", "would", "have",
  "has", "had", "are", "was", "were", "been", "being", "any", "some",
  "all", "more", "most", "other", "another", "between", "above", "below",
  "before", "after", "during", "be", "is", "of", "to", "in", "on", "at",
  "by", "as", "use", "uses", "using", "used", "include", "includes",
  "including", "etc", "via", "such", "case", "cases", "already",
  "available", "applies", "applied", "explicitly", "needs", "rather",
  "either", "both", "without", "within",
  // Action verbs that don't disambiguate which skill to use
  "involves", "requires", "mentions", "references", "documented",
  "covers", "describes", "supports", "handle", "handles",
  "perform", "performs", "performed", "perform",
  "produces", "produced", "creates", "creating", "create", "created",
  // Generic technical nouns that appear in nearly every clause
  "user", "task", "tasks", "when", "data", "file", "files", "code",
  "skill", "skills", "tool", "tools", "agent", "agents", "input",
  "inputs", "output", "outputs", "value", "values", "result", "results",
  "object", "objects", "item", "items", "type", "types", "name", "names",
  "format", "formats", "context", "contexts", "operation", "operations",
  "field", "fields", "specific", "general", "different", "various",
  "raw", "common", "standard", "valid", "appropriate", "relevant",
])

// Token shapes worth matching against. In order of priority:
//   1. File extensions like ".pptx", ".tsx", ".json"
//   2. All-caps acronyms of length 2+ (USGS, NWIS, MPI, SAC)
//   3. Identifier-like tokens of length 4+ (dataretrieval, streamflow, slides)
const TOKEN_RE = /\.[a-zA-Z]{2,5}\b|\b[A-Z]{2,}\b|\b[A-Za-z][A-Za-z0-9_-]{3,}\b/g

// Maximal runs of CJK ideographs (Chinese): Ext-A (U+3400-U+4DBF), main
// block (U+4E00-U+9FFF), Compatibility Ideographs (U+F900-U+FAFF). The
// catalog is Chinese; Hiragana/Katakana/Hangul are intentionally excluded.
const CJK_RUN_RE = /[㐀-鿿豈-﫿]+/g
const CJK_TOKEN_RE = /^[㐀-鿿豈-﫿]+$/

// CJK_STOPWORD_BIGRAMS lives in bm25.ts (single source of truth) — both the
// BM25 retriever and this deterministic matcher must agree on which Chinese
// bigrams are ubiquitous structural noise vs. discriminative content.

/**
 * "数据管理" -> ["数据","据管","管理"]; a single CJK char -> [that char].
 * Drops ubiquitous structural bigrams (see CJK_STOPWORD_BIGRAMS) — a single
 * "应用"/"用户" overlap should not count as a trigger hit.
 */
function cjkBigrams(run: string): string[] {
  const chars = Array.from(run)
  if (chars.length <= 1) return chars
  const out: string[] = []
  for (let i = 0; i + 1 < chars.length; i++) {
    // slice(i,i+2).join("") avoids the `T | undefined` indexed access that
    // `noUncheckedIndexedAccess` flags in strict-consumer typechecks.
    const bg = chars.slice(i, i + 2).join("")
    if (!CJK_STOPWORD_BIGRAMS.has(bg)) out.push(bg)
  }
  return out
}

/**
 * Extract distinctive tokens from a single clause. Tokens are returned with
 * original casing so that callers can inspect them; matching is
 * case-insensitive.
 *
 * Two scripts:
 *   - Latin: file extensions, acronyms, identifier-like words (>= 4 chars),
 *     minus a stopword list. Bidirectional prefix/suffix matching downstream
 *     gives crude stemming.
 *   - CJK (Chinese ideographs): each maximal ideograph run becomes
 *     overlapping character bigrams. A Chinese task has no whitespace word
 *     boundaries, so bigrams are the matchable unit; downstream they only
 *     ever exact-match (length 2 < the 4-char prefix/suffix threshold),
 *     which is correct — a CJK bigram should not stem.
 */
export function extractDistinctiveTokens(clause: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of clause.match(TOKEN_RE) ?? []) {
    const lower = m.toLowerCase()
    if (STOPWORDS.has(lower)) continue
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(m)
  }
  for (const run of clause.match(CJK_RUN_RE) ?? []) {
    for (const bg of cjkBigrams(run)) {
      const lower = bg.toLowerCase() // no-op for CJK, kept for the dedupe key
      if (seen.has(lower)) continue
      seen.add(lower)
      out.push(bg)
    }
  }
  return out
}

/**
 * Specificity tier of a single distinctive token. Used by the
 * threshold rules below to require stronger evidence before a clause
 * fires (positive) or disqualifies (negative).
 *   - extension / acronym / identifier: Latin tokens (precise → loose)
 *   - cjk: a Chinese character bigram. A single bigram overlap is weak
 *     signal even after stopword filtering, so cjk hits need a higher
 *     count to fire than a Latin identifier does.
 */
type Specificity = "extension" | "acronym" | "identifier" | "cjk"

function classify(rawToken: string): Specificity {
  if (rawToken.startsWith(".")) return "extension"
  if (/^[A-Z]{2,}$/.test(rawToken)) return "acronym"
  if (CJK_TOKEN_RE.test(rawToken)) return "cjk"
  return "identifier"
}

interface TierCounts {
  extension: number
  acronym: number
  identifier: number
  cjk: number
}

const ZERO_COUNTS: TierCounts = { extension: 0, acronym: 0, identifier: 0, cjk: 0 }

/**
 * Match a single clause against the task context. Returns counts of matched
 * clause tokens by specificity tier.
 *
 * Heuristics that keep the keyword matcher reasonably robust:
 *   1. Hyphenated tokens are dropped from both sides. They often contain
 *      negation prefixes ("non-USGS", "no-cache") or compound modifiers
 *      ("push-based", "real-time") that confuse plain keyword matching.
 *   2. Latin matching is bidirectional substring at length ≥ 4 so "slides"
 *      matches "slide" and "creating" matches "create" without true
 *      stemming. CJK bigrams (length 2) only ever exact-match — a bigram
 *      should not stem.
 */
const NEGATED_COMPOUND_RE = /^(?:non|no|anti|un)-/i
const KIT_SLUG_RE = /-kit$/i
const SHORT_ACRONYM_STOPWORDS = new Set([
  "am", "an", "as", "at", "be", "by", "do", "go", "he", "if", "in", "is", "it",
  "me", "my", "no", "of", "ok", "on", "or", "so", "to", "up", "us", "we",
])

function expandHyphenatedTokens(tokens: string[], splitCompounds: boolean): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (token: string) => {
    const lower = token.toLowerCase()
    if (STOPWORDS.has(lower) || seen.has(lower)) return
    seen.add(lower)
    out.push(token)
  }
  for (const token of tokens) {
    if (!token.includes("-")) {
      if (token.length === 2 && SHORT_ACRONYM_STOPWORDS.has(token.toLowerCase())) continue
      push(token)
      continue
    }
    if (!splitCompounds || NEGATED_COMPOUND_RE.test(token) || KIT_SLUG_RE.test(token)) continue
    // Split ordinary positive compounds ("KV-Store", "text-to-speech", "pull-to-refresh")
    // without splitting negated compounds ("non-USGS", "no-cache") or Kit slugs ("reader-kit").
    for (const part of token.split("-")) {
      if (!part) continue
      if (/^[A-Z]{2,}$/.test(part) && !SHORT_ACRONYM_STOPWORDS.has(part.toLowerCase())) push(part)
      else if (/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(part)) push(part)
    }
  }
  return out
}

function prepareQuery(ctx: TaskContext) {
  const raw = extractDistinctiveTokens([...ctx.files, ctx.instruction ?? ""].join("\n"))
  const positiveTokens = expandHyphenatedTokens(raw, true).map(t => t.toLowerCase())
  const negativeTokens = expandHyphenatedTokens(raw, false).map(t => t.toLowerCase())
  return {
    positive: { haystackTokensLower: positiveTokens, haystackSet: new Set(positiveTokens) },
    negative: { haystackTokensLower: negativeTokens, haystackSet: new Set(negativeTokens) },
  }
}

type TriggerQuery = ReturnType<typeof prepareQuery>

function matchClauseTokens(clause: string, ctx: TriggerQuery, splitCompounds: boolean): TierCounts {
  const clauseTokensRaw = expandHyphenatedTokens(extractDistinctiveTokens(clause), splitCompounds)
  if (clauseTokensRaw.length === 0) return { ...ZERO_COUNTS }

  const { haystackTokensLower, haystackSet } = splitCompounds ? ctx.positive : ctx.negative

  const counts: TierCounts = { ...ZERO_COUNTS }
  for (const ctRaw of clauseTokensRaw) {
    const ct = ctRaw.toLowerCase()
    const spec = classify(ctRaw)
    let matched = false
    if (haystackSet.has(ct)) {
      matched = true
    } else if (spec !== "cjk") {
      // Latin-only loose matching: word-prefix / word-suffix at length ≥ 4.
      // Substring-in-the-middle is a false-positive risk ("train" inside
      // "pretrained" reverses intent), so startsWith/endsWith only.
      for (const ht of haystackTokensLower) {
        if (ct.length >= 4 && (ht.startsWith(ct) || ht.endsWith(ct))) {
          matched = true
          break
        }
        if (ht.length >= 4 && (ct.startsWith(ht) || ct.endsWith(ht))) {
          matched = true
          break
        }
      }
    }
    if (matched) counts[spec]++
  }
  return counts
}

/**
 * Positive trigger: fires on any single Latin token match (the router is
 * permissive at candidate-generation; conflicts get resolved downstream),
 * but requires ≥ 2 CJK bigram matches — a single bigram overlap is too
 * weak even after stopword filtering.
 */
function positiveClauseFires(clause: string, ctx: TriggerQuery): boolean {
  const c = matchClauseTokens(clause, ctx, true)
  return c.extension + c.acronym + c.identifier > 0 || c.cjk >= 2
}

/**
 * Negative trigger: requires strong evidence to disqualify. A file
 * extension or acronym match is precise enough on its own; a generic
 * identifier needs ≥ 2 hits; a CJK bigram likewise needs ≥ 2.
 */
function negativeClauseFires(clause: string, ctx: TriggerQuery): boolean {
  const c = matchClauseTokens(clause, ctx, false)
  return c.extension > 0 || c.acronym > 0 || c.identifier >= 2 || c.cjk >= 2
}

/**
 * Score a single contract against a task context.
 * - positiveHits / totalPositive determines the base score.
 * - Any do_not_use_when match disqualifies the skill (score = 0).
 */
export function matchTriggers(
  skillName: string,
  contract: Contract,
  ctx: TaskContext,
): TriggerMatch {
  const query = prepareQuery(ctx)
  const matchedClauses: string[] = []
  for (const clause of contract.use_when) {
    if (positiveClauseFires(clause, query)) matchedClauses.push(clause)
  }

  const negativeHits: string[] = []
  for (const clause of contract.do_not_use_when ?? []) {
    if (negativeClauseFires(clause, query)) negativeHits.push(clause)
  }

  const totalPositive = contract.use_when.length
  const positiveHits = matchedClauses.length
  const disqualified = negativeHits.length > 0
  const score =
    disqualified || totalPositive === 0 ? 0 : positiveHits / totalPositive

  return {
    skillName,
    score,
    positiveHits,
    totalPositive,
    matchedClauses,
    negativeHits,
    disqualified,
  }
}

/**
 * Rank a set of contracts against a task context. Returns matches sorted
 * descending by score, with disqualified skills last (score = 0 but
 * `disqualified: true` so callers can distinguish "not relevant" from
 * "explicitly excluded").
 */
export function rankSkills(
  skills: Array<{ name: string; contract: Contract }>,
  ctx: TaskContext,
): TriggerMatch[] {
  return skills
    .map(({ name, contract }) => matchTriggers(name, contract, ctx))
    .sort((a, b) => {
      // Disqualified always last; among non-disqualified, higher score first;
      // ties broken by more positive hits absolute.
      if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1
      if (b.score !== a.score) return b.score - a.score
      return b.positiveHits - a.positiveHits
    })
}

export interface NegativeTriggerValidation {
  /** Clauses admissible as `do_not_use_when` entries. */
  kept: string[]
  /** Rejected clauses, each with the probe text it wrongly fired on. */
  dropped: Array<{ clause: string; firedOn: string }>
}

/**
 * Authoring validity gate for negative triggers.
 *
 * A `do_not_use_when` clause is only admissible if it does NOT fire on any
 * "must-not-fire" probe — typically the skill's own `use_when` text plus
 * every task known to require the skill. A negative trigger that fires
 * where the skill is the correct choice is self-defeating: under the
 * ranker it disqualifies the skill exactly when it is needed.
 *
 * This reuses the runtime negative-trigger firing semantics
 * (`matchTriggers`), so the gate's notion of "fires" is identical to the
 * ranker's — there is no second, divergent definition of a negative hit.
 * Pure and deterministic; intended to be called by any contract-authoring
 * or enrichment path before a generated negative trigger is committed.
 *
 * Empirically, in a large-scale skill-enrichment ablation, ~50% of naive
 * LLM-authored negatives fail this gate; admitting them ungated regresses
 * multi-skill set-recall (74.7 → 67.1), while gating recovers and exceeds
 * the baseline (→ 77.4).
 */
export function validateNegativeTriggers(
  skillName: string,
  candidates: string[],
  mustNotFireProbes: string[],
): NegativeTriggerValidation {
  const probes = mustNotFireProbes
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  const kept: string[] = []
  const dropped: Array<{ clause: string; firedOn: string }> = []
  for (const clause of candidates) {
    const probeContract = {
      version: "1.0.0",
      use_when: ["__authoring_validity_probe__"],
      do_not_use_when: [clause],
      postconditions: [],
    } as unknown as Contract
    let firedOn: string | undefined
    for (const p of probes) {
      if (
        matchTriggers(skillName, probeContract, { files: [], instruction: p })
          .disqualified
      ) {
        firedOn = p
        break
      }
    }
    if (firedOn === undefined) kept.push(clause)
    else dropped.push({ clause, firedOn: firedOn.slice(0, 160) })
  }
  return { kept, dropped }
}
