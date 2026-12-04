import type { Contract, ParsedSkill } from "../contracts/types.js"

/**
 * Build the searchable text representation of a parsed skill. This is what
 * the BM25 retriever (and later the embedding retriever) score against.
 *
 * Composition:
 *   - skill name (1× weight)
 *   - description (1×)
 *   - contract.use_when clauses, joined (1×)
 *   - body markdown (1×), with one exception: see "CJK body trimming" below
 *
 * Deliberately excluded:
 *   - contract.do_not_use_when — these are negation contexts; including
 *     them would inflate retrieval scores on tokens the skill should
 *     NOT match. The trigger matcher already handles negative triggers
 *     separately.
 *   - postcondition statements — generally describe what the skill
 *     produces, which can pollute the retrieval signal with overly
 *     generic action verbs (the §11.6.1 rule/test/judge metadata is
 *     for verification, not retrieval).
 *   - tie_break, telemetry, safety_tier — operational metadata, not
 *     content the user query should match against.
 *
 * CJK body trimming: for a body that is predominantly CJK (e.g. a CJK SDK
 * catalog), everything from the first "## 参考文档" / "## References"
 * heading onward is dropped. That trailing section is just a directory of
 * reference-doc titles — pure routing noise that, once character-bigrammed,
 * floods the index with structural Chinese and dilutes the IDF of the few
 * discriminative bigrams. The useful early sections (功能说明 / 使用场景 /
 * 典型场景) are kept. Latin/English bodies are never trimmed, so the
 * Latin regression corpus and the existing regression suite are unaffected.
 */

const CJK_CHAR_RE = /[㐀-鿿豈-﫿]/g
/** Headings that begin the "reference doc index" tail of a CJK SKILL.md. */
const REF_SECTION_RE = /^##\s*(参考文档|参考资料|References?)\b/im

function cjkRatio(text: string): number {
  const nonSpace = text.replace(/\s+/g, "")
  if (nonSpace.length === 0) return 0
  return (nonSpace.match(CJK_CHAR_RE)?.length ?? 0) / nonSpace.length
}

function bodyForSearch(body: string): string {
  if (cjkRatio(body) < 0.3) return body // Latin / English — unchanged
  const m = body.match(REF_SECTION_RE)
  if (m && m.index !== undefined) return body.slice(0, m.index).trimEnd()
  // No reference section heading found — fall back to a generous cap so a
  // huge CJK body still can't dominate.
  return body.length > 3000 ? body.slice(0, 3000) : body
}

/**
 * How many times to repeat the `use_when` block in the search text. Term
 * weighting by repetition is a standard BM25 trick: `use_when` clauses are
 * the most concentrated, hand/LLM-curated signal of when a skill applies,
 * so they should outweigh incidental matches in the much longer `body`.
 * 2× is conservative — it doesn't make `use_when` dominate, just lifts it
 * above body noise. (Helps the CJK case especially: a skill with a large
 * body was getting its discriminative `use_when` bigrams swamped.)
 */
const USE_WHEN_WEIGHT = 2

export function buildSearchText(skill: ParsedSkill): string {
  const parts: string[] = [skill.name, skill.description]
  if (skill.contract) {
    const c: Contract = skill.contract
    if (c.use_when?.length) {
      const block = c.use_when.join("\n")
      for (let i = 0; i < USE_WHEN_WEIGHT; i++) parts.push(block)
    }
  }
  if (skill.body) parts.push(bodyForSearch(skill.body))
  return parts.join("\n")
}

/** Convenience wrapper used by Bm25 corpus construction. */
export interface SearchDocument {
  name: string
  text: string
}

export function toSearchDocuments(skills: ParsedSkill[]): SearchDocument[] {
  return skills.map((s) => ({ name: s.name, text: buildSearchText(s) }))
}
