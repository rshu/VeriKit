import type { SearchDocument } from "./document.js"

/**
 * Lightweight pure-TS BM25 retriever for ranking contract documents
 * against a free-text query. Standard Robertson/Sparck-Jones formulation
 * with tunable k1 and b. No external dependencies; designed to be
 * swappable for an embedding-based retriever in a later phase.
 *
 * Tokenization handles two scripts:
 *   - Latin: lowercase, drop punctuation, drop a small stopword list,
 *     words shorter than 3 chars dropped so "a"/"I"/"to" don't dominate.
 *   - CJK (Chinese ideographs): no whitespace word boundaries exist, so
 *     each maximal ideograph run is indexed as overlapping character
 *     bigrams ("数据管理" -> "数据","据管","管理"). This is the standard
 *     cheap approach to CJK full-text retrieval without a word segmenter:
 *     bigrams give enough locality that "保存数据" and "数据持久化" share
 *     the "数据" token. CJK bigrams bypass the Latin min-length /
 *     stopword filters (the 2-char bigram IS the unit).
 */

const STOPWORDS = new Set([
  "the", "and", "or", "for", "from", "with", "into", "this", "that",
  "these", "those", "may", "must", "should", "will", "would", "have",
  "has", "had", "are", "was", "were", "been", "being", "any", "some",
  "all", "more", "most", "other", "another", "between", "above", "below",
  "before", "after", "during", "be", "is", "of", "to", "in", "on", "at",
  "by", "as", "use", "uses", "using", "used", "include", "includes",
  "etc", "via", "such", "case", "cases", "user", "task", "tasks",
  "when", "data", "file", "files", "code", "skill", "skills", "tool",
  "tools", "agent", "input", "inputs", "output", "outputs", "value",
  "values", "result", "results", "object", "objects", "type", "types",
  "name", "names", "format", "formats",
])

const SHORT_ACRONYM_STOPWORDS = new Set([
  "am", "an", "as", "at", "be", "by", "do", "go", "he", "if", "in", "is", "it",
  "me", "my", "no", "of", "ok", "on", "or", "so", "to", "up", "us", "we",
])

const TOKEN_RE = /[A-Za-z][A-Za-z0-9_-]{2,}|\.[a-zA-Z]{2,5}\b|\b[23]D\b|[A-Z]{2,}/g

/**
 * Maximal runs of CJK ideographs. Covers Chinese: CJK Unified Ideographs
 * Extension A (U+3400-U+4DBF), the main block (U+4E00-U+9FFF), and CJK
 * Compatibility Ideographs (U+F900-U+FAFF). Hiragana/Katakana/Hangul are
 * intentionally excluded - the catalog is Chinese.
 */
const CJK_RUN_RE = /[㐀-鿿豈-﫿]+/g

/**
 * Ubiquitous structural Chinese bigrams that carry no discriminative signal -
 * they appear in nearly every skill's body/keywords ("应用"/"使用"/"如何"/...).
 * Chinese has no clean function/content-word split the way English does, so
 * this list is deliberately CONSERVATIVE - only words that are never a useful
 * discriminator on their own. (Kept off: "数据" data, "管理" manage, "通知"
 * notification, "设备" device - those ARE discriminative in context.)
 *
 * Single source of truth: `trigger_matcher.ts` imports this. Filtering these
 * out of a BM25 corpus only matters when the corpus is SMALL - a large
 * skill corpus has enough documents that IDF already crushes them, but the
 * ~15 composition recipes do not, so `matchCompositions` passes
 * `dropStructuralCjk: true`. Plain `tokenize` keeps them by default.
 */
export const CJK_STOPWORD_BIGRAMS = new Set([
  "应用", "使用", "开发", "支持", "功能", "提供", "实现", "场景", "能力",
  "用户", "可以", "需要", "进行", "通过", "如何", "怎么", "以及", "相关",
  "一个", "一种", "一些", "多个", "当前", "例如", "比如", "包括", "同时",
  "因此", "所以", "但是", "而且", "并且", "或者", "本文", "上述", "以下",
  "此外", "另外", "其中", "对于", "关于", "用于", "基于", "进而", "从而",
  "目前", "通常", "一般", "完成", "处理", "获取",
])

/** "数据管理" -> ["数据","据管","管理"]; a single CJK char -> [that char]. */
function cjkBigrams(run: string): string[] {
  const chars = Array.from(run) // codepoint-safe split
  if (chars.length <= 1) return chars
  const out: string[] = []
  // `slice(i, i+2).join("")` instead of `chars[i] + chars[i+1]`: avoids the
  // `T | undefined` indexed access that `noUncheckedIndexedAccess` flags in
  // strict-consumer typechecks (the loop bound proves safety but tsc can't
  // see through it).
  for (let i = 0; i + 1 < chars.length; i++) out.push(chars.slice(i, i + 2).join(""))
  return out
}

export interface TokenizeOptions {
  /**
   * Drop the ubiquitous structural CJK bigrams (see CJK_STOPWORD_BIGRAMS).
   * Only useful for small corpora (the composition recipes) where IDF can't
   * damp them; a large skill corpus is big enough that IDF already does, so
   * leave this off there. Latin tokenization is unaffected either way.
   */
  dropStructuralCjk?: boolean
}

export function tokenize(text: string, opts: TokenizeOptions = {}): string[] {
  const out: string[] = []
  // Latin / ASCII-symbol tokens. Keep 2-char uppercase acronyms (AR, AI, UI, KV,
  // QR, 2D, 3D) while still dropping ordinary 2-char words and function acronyms.
  for (const m of text.match(TOKEN_RE) ?? []) {
    const lower = m.toLowerCase()
    if (STOPWORDS.has(lower)) continue
    if (lower.length < 3) {
      if (!/^(?:[A-Z]{2}|[23]D)$/.test(m) || SHORT_ACRONYM_STOPWORDS.has(lower)) continue
    }
    out.push(lower)
  }
  // CJK tokens - bigram each ideograph run; not subject to the Latin
  // min-length / stopword filters.
  for (const run of text.match(CJK_RUN_RE) ?? []) {
    for (const bg of cjkBigrams(run)) {
      if (opts.dropStructuralCjk && CJK_STOPWORD_BIGRAMS.has(bg)) continue
      out.push(bg)
    }
  }
  return out
}

export interface Bm25Options {
  k1?: number // term-frequency saturation; default 1.5
  b?: number // length-normalization; default 0.75
}

export interface Bm25Score {
  name: string
  score: number
}

interface Posting {
  termFrequency: number
  documentLength: number
}

interface Bm25Index {
  /** Per-document per-term frequency. */
  postings: Map<string, Map<string, Posting>>
  /** Per-term: number of documents containing the term. */
  documentFrequency: Map<string, number>
  /** Average document length across the corpus. */
  averageDocumentLength: number
  /** Total document count. */
  documentCount: number
  /**
   * The tokenizer options the index was built with. `scoreQuery` reuses them
   * so the query is tokenized the same way as the corpus (otherwise a query's
   * structural bigrams would never match - the index has none - which is fine,
   * but a query's *non*-structural bigrams must still tokenize identically).
   */
  tokenizeOptions: TokenizeOptions
}

/**
 * Build a BM25 index over a set of `SearchDocument`s. Cheap; intended
 * to be rebuilt at plugin init or when the contract store changes.
 *
 * `tokenizeOptions` is recorded on the index and reused by `scoreQuery`, so
 * callers only specify the tokenization policy once (here).
 */
export function buildIndex(
  documents: SearchDocument[],
  tokenizeOptions: TokenizeOptions = {},
): Bm25Index {
  const postings = new Map<string, Map<string, Posting>>()
  const documentFrequency = new Map<string, number>()
  let totalLength = 0

  for (const doc of documents) {
    const tokens = tokenize(doc.text, tokenizeOptions)
    const tf = new Map<string, Posting>()
    for (const t of tokens) {
      const existing = tf.get(t)
      if (existing) {
        existing.termFrequency++
      } else {
        tf.set(t, { termFrequency: 1, documentLength: tokens.length })
      }
    }
    // Set documentLength on every entry now that we know the total.
    for (const [, posting] of tf) posting.documentLength = tokens.length
    postings.set(doc.name, tf)
    totalLength += tokens.length
    // Document frequency: each unique term in this doc bumps DF by 1.
    for (const term of tf.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1)
    }
  }

  return {
    postings,
    documentFrequency,
    averageDocumentLength: documents.length > 0 ? totalLength / documents.length : 0,
    documentCount: documents.length,
    tokenizeOptions,
  }
}

/**
 * Score every document in the corpus against the query. Returns the full
 * list sorted by score descending. Documents with score 0 are included so
 * downstream code can decide whether to filter them.
 */
export function scoreQuery(
  query: string,
  index: Bm25Index,
  opts: Bm25Options = {},
): Bm25Score[] {
  const k1 = opts.k1 ?? 1.5
  const b = opts.b ?? 0.75
  const queryTokens = Array.from(new Set(tokenize(query, index.tokenizeOptions)))

  const results: Bm25Score[] = []
  for (const [docName, docPostings] of index.postings) {
    let score = 0
    for (const qt of queryTokens) {
      const posting = docPostings.get(qt)
      if (!posting) continue
      const df = index.documentFrequency.get(qt) ?? 0
      // Robertson/Sparck-Jones IDF, with the +0.5 smoothing variant.
      const idf = Math.log(
        1 + (index.documentCount - df + 0.5) / (df + 0.5),
      )
      const tf = posting.termFrequency
      const lenNorm =
        index.averageDocumentLength > 0
          ? posting.documentLength / index.averageDocumentLength
          : 1
      const numerator = tf * (k1 + 1)
      const denominator = tf + k1 * (1 - b + b * lenNorm)
      score += idf * (numerator / denominator)
    }
    results.push({ name: docName, score })
  }
  results.sort((a, b2) => b2.score - a.score)
  return results
}

/**
 * Convenience: build the index and score in one call. Useful for ad-hoc
 * scoring; production code should reuse a built index across queries.
 */
export function scoreBM25(
  query: string,
  documents: SearchDocument[],
  opts: Bm25Options & TokenizeOptions = {},
): Bm25Score[] {
  const { k1, b, ...tokenizeOptions } = opts
  return scoreQuery(query, buildIndex(documents, tokenizeOptions), { k1, b })
}

/**
 * Normalize raw BM25 scores to [0, 1] by dividing by the top score.
 * Useful when combining with other signals on a 0-1 scale.
 */
export function normalize(scores: Bm25Score[]): Bm25Score[] {
  const maxScore = scores.reduce((m, s) => Math.max(m, s.score), 0)
  if (maxScore === 0) return scores.map((s) => ({ ...s, score: 0 }))
  return scores.map((s) => ({ name: s.name, score: s.score / maxScore }))
}
