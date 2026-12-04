import { buildIndex, scoreQuery, normalize, type Bm25Options } from "./bm25.js"
import type { SearchDocument } from "./document.js"

/**
 * Second-stage retrieval: within one already-selected skill, rank that
 * skill's reference documents against the task.
 *
 * Motivation: large catalogs ship a "skill card" (SKILL.md, used by the
 * first-stage `SkillRanker`) plus a `references/` directory of 50–100
 * detail docs per skill. Loading all of them into the agent's context for
 * one task is wasteful — typically 2–3 are relevant. After the first stage
 * picks the skill, this stage picks which reference docs to actually load.
 *
 * Implementation reuses the BM25 machinery (and therefore the CJK-aware
 * tokenizer) from `bm25.ts`. The corpus is small (one skill's references),
 * so building the index per query is cheap.
 *
 * A reference doc is represented compactly so the second-stage corpus can
 * be precomputed and shipped (a per-skill manifest) without bundling every
 * full reference file:
 *   - `path`: location of the reference doc, relative to the skill dir
 *     (e.g. "references/数据持久化概述.md") — what the agent loads if selected.
 *   - `title`: human title (first markdown heading, or the filename stem).
 *   - `snippet`: first paragraph(s) of the body, ~200–500 chars — enough
 *     for BM25 to discriminate without carrying the whole file.
 */
export interface ReferenceDoc {
  path: string
  title: string
  snippet: string
}

export interface RankedReference {
  path: string
  title: string
  /** Normalized BM25 score in [0, 1] (1 = top of this skill's references). */
  score: number
}

export interface RankReferencesOptions extends Bm25Options {
  /** How many references to return. Default 3. */
  topK?: number
  /** Drop references whose normalized score is below this. Default 0 (keep all up to topK). */
  minScore?: number
}

/**
 * Rank `refs` against `task` and return the top-K. The BM25 corpus text for
 * each reference is `title + "\n" + snippet` — the title carries the most
 * concentrated signal (it's the doc's name), the snippet adds recall.
 *
 * Returns an empty array if `refs` is empty. Never throws.
 *
 * Score semantics: in the multi-doc case the result is normalized to [0, 1]
 * (top-ranked = 1.0). With exactly one reference doc, `normalize` would always
 * push it to 1.0 regardless of how irrelevant the query is — actively
 * misleading. In that case we return the *raw* BM25 score (≥ 0); the caller
 * should treat any positive value as "the only ref this skill has, with these
 * many tokens matched", not as a normalized relevance.
 */
export function rankReferences(
  task: string,
  refs: ReferenceDoc[],
  opts: RankReferencesOptions = {},
): RankedReference[] {
  if (refs.length === 0) return []
  const topK = opts.topK ?? 3
  const minScore = opts.minScore ?? 0

  const docs: SearchDocument[] = refs.map((r) => ({
    name: r.path, // use path as the doc key (unique within a skill)
    text: `${r.title}\n${r.snippet}`,
  }))
  const index = buildIndex(docs)
  const rawScored = scoreQuery(task, index, opts)
  // For 1-doc corpora, `normalize` would always emit 1.0 — preserve raw so an
  // irrelevant single-doc result and a perfect single-doc result are
  // distinguishable. Multi-doc: normalize as before.
  const scored = refs.length <= 1 ? rawScored : normalize(rawScored)

  const byPath = new Map(refs.map((r) => [r.path, r]))
  const out: RankedReference[] = []
  for (const s of scored) {
    if (s.score < minScore) continue
    const ref = byPath.get(s.name)
    if (!ref) continue
    out.push({ path: ref.path, title: ref.title, score: Number(s.score.toFixed(4)) })
    if (out.length >= topK) break
  }
  return out
}
