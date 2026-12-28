import type { RankedSkill } from "../router/ranker.js"
import { buildIndex, scoreQuery, normalize, tokenize } from "../router/bm25.js"
import type { SearchDocument } from "../router/document.js"

/**
 * §11.5: typed-chaining algorithm + named composition recipes.
 *
 * Two ways to get a multi-skill bundle for a task:
 *
 *  1. `findLinearChains` — *inferred* chains: linear sequences of skills
 *     (length ≤ 4) where one skill's declared `outputs` cover the next's
 *     declared `inputs` (loose substring overlap, generic words filtered).
 *     Works well when the catalog's I/O fields are clean type names; for
 *     catalogs whose I/O fields are free-form prose (or in a different
 *     language than the query), it finds little.
 *
 *  2. `matchCompositions` — *curated* recipes: hand-vetted "this feature
 *     needs these skills in this order" bundles, each carrying its own
 *     natural-language trigger phrasings. Matched against the task with
 *     the same BM25 (CJK-aware) machinery the skill-level router uses.
 *     This is the reliable multi-skill mechanism for catalogs where
 *     typed-chaining is sparse.
 *
 * Neither is wired into the runtime by default; the CLI / plugin opts in
 * (`route --compose`).
 */

export interface SkillChain {
  /** Ordered list of skill names in the chain. */
  skills: Array<{ name: string; combinedScore: number }>
  /** Mean combinedScore across the chain. */
  totalScore: number
  /** Human-readable reason describing the I/O matches. */
  reason: string
}

export interface ChainOptions {
  /** Maximum chain length. Default 4 per §11.5 MVP scope. */
  maxDepth?: number
  /** Skills with combinedScore below this are excluded from chains. */
  minScore?: number
  /** Cap on returned chains. Default 10. */
  maxChains?: number
}

/**
 * Generic words to drop before checking I/O compatibility. Hand-tuned
 * against the 5-contract corpus to suppress the most common false
 * positives (short generic English words that appear in many I/O
 * descriptions: "time", "rate", "pick", "picks").
 */
const IO_STOPWORDS = new Set([
  "the", "a", "an", "of", "or", "and", "with", "from", "into",
  "object", "value", "field", "name", "type", "data", "file", "path",
  "list", "dict", "array", "set", "string", "text", "number", "format",
  "input", "inputs", "output", "outputs", "optional", "required",
  "time", "rate", "pick", "picks", "size", "step", "task",
  "metadata", "info", "context",
])

const SHORT_IO_TERMS = new Set([
  "uri", "pcm", "yuv", "rgb", "pdf", "rdb", "ble", "nfc", "gps", "hdr", "wav", "mp4", "jpg", "png", "svg", "dom", "url",
])

const CJK_IO_STOPWORDS = new Set([
  "数据", "文件", "对象", "列表", "类型", "参数", "信息", "配置", "结果",
  "内容", "路径", "名称", "状态", "返回", "输入", "输出", "可选", "必须",
  "相关", "用于", "包含", "支持", "应用", "系统", "设备", "接口", "方法",
])

function ioTokens(s: string): string[] {
  const out: string[] = []
  const matches = s.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []
  for (const m of matches) {
    if (IO_STOPWORDS.has(m)) continue
    if (m.length < 4 && !SHORT_IO_TERMS.has(m)) continue
    out.push(m)
  }
  const cjkRuns = s.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2)
      if (!CJK_IO_STOPWORDS.has(bg)) out.push(bg)
    }
  }
  return out
}

/**
 * True if any token of `aOutputs` matches any token of `bInputs`. Token
 * matching is bidirectional word-prefix or word-suffix at length ≥ 4 for
 * Latin tokens, and exact bigram match for CJK tokens and short I/O acronyms.
 */
function ioMatches(aOutputs: string[], bInputs: string[]): string[] {
  const aTokens = aOutputs.flatMap(ioTokens)
  const bTokens = bInputs.flatMap(ioTokens)
  const matched: string[] = []
  for (const at of aTokens) {
    const atLatin = /^[a-z]/.test(at)
    for (const bt of bTokens) {
      if (at === bt) {
        matched.push(at)
        break
      }
      if (!atLatin || !/^[a-z]/.test(bt)) continue
      if (at.length >= 4 && (bt.startsWith(at) || bt.endsWith(at))) {
        matched.push(at)
        break
      }
      if (bt.length >= 4 && (at.startsWith(bt) || at.endsWith(bt))) {
        matched.push(at)
        break
      }
    }
  }
  return Array.from(new Set(matched))
}

/**
 * Find skill chains of length ≥ 2 with I/O compatibility between
 * consecutive skills. Returns chains sorted by mean combinedScore
 * descending, capped at `maxChains`.
 *
 * Worst-case work is bounded two ways: `out.length` is capped at
 * `expansionCap` (so we stop accumulating chains), AND the total number
 * of `extend()` calls is capped at `callBudget`. The second bound matters
 * because chains are only pushed at depth ≥ 2, so on a fully connected I/O
 * graph the DFS can make O(n³)+ recursive calls before `out` fills up — the
 * call budget keeps that linear-ish in the eligible-set size even at the
 * §13 stress-test scale (a 1000-skill corpus).
 */
export function findLinearChains(
  candidates: RankedSkill[],
  options: ChainOptions = {},
): SkillChain[] {
  const maxDepth = options.maxDepth ?? 4
  const minScore = options.minScore ?? 0.3
  const maxChains = options.maxChains ?? 10

  const eligible = candidates.filter(
    (c) => !c.disqualified && c.combinedScore >= minScore,
  )
  if (eligible.length < 2) return []

  const out: SkillChain[] = []
  // Hard cap on accumulated chains; once reached, extend() returns
  // early. Multiplied so we have headroom to deduplicate before the
  // final maxChains slice.
  const expansionCap = maxChains * 10
  // Hard cap on recursive calls, independent of `out` filling up. Scales
  // with `eligible.length` so a small pool still explores fully, but a huge
  // fully-connected pool can't run away. `budget` is a mutable box so the
  // recursion shares one counter.
  const budget = { calls: Math.max(expansionCap, eligible.length * maxDepth * 4) }

  for (const start of eligible) {
    if (out.length >= expansionCap || budget.calls <= 0) break
    extend([start], out, eligible, maxDepth, expansionCap, budget)
  }

  // Sort by total score descending; deduplicate by name sequence.
  const seen = new Set<string>()
  const unique: SkillChain[] = []
  out.sort((a, b) => b.totalScore - a.totalScore)
  for (const c of out) {
    const key = c.skills.map((s) => s.name).join(">")
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(c)
    if (unique.length >= maxChains) break
  }
  return unique
}

function extend(
  current: RankedSkill[],
  out: SkillChain[],
  pool: RankedSkill[],
  maxDepth: number,
  expansionCap: number,
  budget: { calls: number },
): void {
  if (out.length >= expansionCap || budget.calls-- <= 0) return
  if (current.length >= 2) {
    out.push({
      skills: current.map((c) => ({
        name: c.name,
        combinedScore: c.combinedScore,
      })),
      totalScore:
        current.reduce((s, c) => s + c.combinedScore, 0) / current.length,
      reason: describeChain(current),
    })
  }
  if (current.length >= maxDepth) return

  const last = current[current.length - 1]
  if (!last) return
  const lastOutputs = last.skill.contract?.outputs
  if (!lastOutputs || lastOutputs.length === 0) return

  for (const candidate of pool) {
    if (out.length >= expansionCap || budget.calls <= 0) return
    if (current.some((c) => c.name === candidate.name)) continue
    const inputs = candidate.skill.contract?.inputs
    if (!inputs || inputs.length === 0) continue
    if (ioMatches(lastOutputs, inputs).length > 0) {
      extend([...current, candidate], out, pool, maxDepth, expansionCap, budget)
    }
  }
}

function describeChain(chain: RankedSkill[]): string {
  const parts: string[] = []
  for (let i = 0; i < chain.length - 1; i++) {
    const a = chain[i]
    const b = chain[i + 1]
    if (!a || !b) continue
    const aOut = a.skill.contract?.outputs ?? []
    const bIn = b.skill.contract?.inputs ?? []
    const m = ioMatches(aOut, bIn)
    parts.push(
      `${a.name}.outputs[${m.slice(0, 2).join(",")}] → ${b.name}.inputs`,
    )
  }
  return parts.join("; ")
}

// ---------------------------------------------------------------- curated recipes

/**
 * Recipe maturity. Recipes start as `draft` (LLM-authored, unverified);
 * an engineer review moves them to `reviewed`; proving the bundle against
 * a real build (and recording the SDK version) moves them to `validated`;
 * a superseded or known-broken recipe becomes `deprecated` (kept in the
 * file for reference, but the matcher skips it). See compositions/RECIPES.md.
 */
export type RecipeStatus = "draft" | "reviewed" | "validated" | "deprecated"

export interface RecipeLifecycle {
  status: RecipeStatus
  /** Who/when first authored. */
  authored?: { by: string; at: string }
  /** Engineer review pass (the feedback loop). */
  reviewed?: { by: string; at: string; feedback?: string }
  /**
   * Proven against a real build. `against_sdk` = the SDK/library version it
   * was validated on; `exemplar` = a path to the app it was validated
   * against (e.g. `examples/DownloadNotification`).
   */
  validated?: { by: string; at: string; against_sdk?: string; exemplar?: string }
  /** When/why deprecated, and what replaces it. */
  deprecated?: { at: string; reason: string; superseded_by?: string }
}

/** One hand-vetted multi-skill composition recipe. */
export interface Composition {
  /** Stable id, e.g. "notification-with-action". */
  id: string
  /** Human name (often bilingual). */
  name: string
  /** Natural-language trigger phrasings (bilingual). Matched against the task. */
  when: string[]
  /** Ordered skill names — first is the headline, the rest supporting. */
  skills: string[]
  /** Free-text guidance on how the skills fit together (and what NOT to use). */
  notes?: string
  /** Maturity + provenance. Optional; absent ≡ treat as `draft`. */
  lifecycle?: RecipeLifecycle
}

export interface MatchedComposition {
  composition: Composition
  /** Normalized BM25 score in [0, 1] (1 = best-matching recipe for this task). */
  score: number
}

export interface MatchCompositionsOptions {
  /** Drop recipes whose normalized score is below this. Default 0.5. */
  minScore?: number
  /**
   * Minimum number of *distinct* query tokens that must appear in a recipe's
   * corpus text for it to count as a match. Default 2. The recipe corpus is
   * tiny, so BM25 (even after `dropStructuralCjk`) can give a high *normalized*
   * score off a single coincidentally-shared bigram (e.g. "做一" from "做一个"
   * = "make a ..."); requiring two independent token overlaps is the same
   * "one weak hit isn't evidence" guard the deterministic trigger matcher uses
   * for CJK bigrams. Set to 1 to disable.
   */
  minTokenOverlap?: number
  /** Cap on returned recipes. Default 3. */
  maxResults?: number
  /** If true (default), `deprecated` recipes are never matched. */
  excludeDeprecated?: boolean
}

/** `draft` if no lifecycle block is present. */
export function recipeStatus(c: Composition): RecipeStatus {
  return c.lifecycle?.status ?? "draft"
}

/**
 * Rank `compositions` against `task` and return those that clear both gates:
 * normalized BM25 score >= `minScore` AND at least `minTokenOverlap` distinct
 * query tokens present in the recipe. The BM25 corpus text for each recipe is
 * `name + "\n" + when.join("\n")` — its trigger phrasings carry the signal.
 * Tokenization is CJK-aware *and* drops ubiquitous structural Chinese bigrams
 * (the recipe corpus is too small for IDF to do that on its own), so Chinese
 * and English prompts both match without an off-topic query slipping through
 * on one coincidental bigram. `deprecated` recipes are skipped unless
 * `excludeDeprecated: false`. Empty in → empty out. Never throws.
 */
export function matchCompositions(
  task: string,
  compositions: Composition[],
  opts: MatchCompositionsOptions = {},
): MatchedComposition[] {
  const excludeDeprecated = opts.excludeDeprecated ?? true
  const pool = excludeDeprecated
    ? compositions.filter((c) => recipeStatus(c) !== "deprecated")
    : compositions
  if (pool.length === 0) return []
  const minScore = opts.minScore ?? 0.5
  const minTokenOverlap = opts.minTokenOverlap ?? 2
  const maxResults = opts.maxResults ?? 3

  const docs: SearchDocument[] = pool.map((c) => ({
    name: c.id,
    text: `${c.name}\n${c.when.join("\n")}`,
  }))
  // dropStructuralCjk: the recipe corpus is ~15 docs — far too small for IDF
  // to damp ubiquitous Chinese bigrams ("应用"/"使用"/...), so an off-topic
  // query that merely shares a structural bigram with the best-matching
  // recipe would otherwise score nonzero, get normalized to ~1.0, and clear
  // the threshold. Filtering those bigrams from BOTH the index and the query
  // (scoreQuery reuses index.tokenizeOptions) means a recipe only matches on
  // genuinely discriminative tokens. A large skill ranker doesn't need this —
  // its corpus is big enough that IDF already crushes structural bigrams.
  const index = buildIndex(docs, { dropStructuralCjk: true })
  // b=0.3: the recipe corpus is tiny (a handful of docs) and what matters
  // is term *presence* across a recipe's trigger phrasings, not term
  // density — a recipe with more phrasings shouldn't be penalized for it.
  // Soft length-normalization keeps "notification" ×3 in a longer recipe
  // ahead of "todo" ×1 in a shorter one.
  const scored = normalize(scoreQuery(task, index, { b: 0.3 }))

  // Distinct query tokens, tokenized the same way the index was. Used for the
  // support check below (BM25 score alone is too jittery on a ~15-doc corpus).
  const queryTokens = new Set(tokenize(task, index.tokenizeOptions))

  const byId = new Map(pool.map((c) => [c.id, c]))
  const out: MatchedComposition[] = []
  for (const s of scored) {
    if (s.score < minScore) continue
    const composition = byId.get(s.name)
    if (!composition) continue
    // Support check: how many *distinct* query tokens does this recipe contain?
    const postings = index.postings.get(s.name)
    let overlap = 0
    if (postings) for (const t of queryTokens) if (postings.has(t)) overlap++
    if (overlap < minTokenOverlap) continue
    out.push({ composition, score: Number(s.score.toFixed(4)) })
    if (out.length >= maxResults) break
  }
  return out
}
