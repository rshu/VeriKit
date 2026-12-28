import {
  matchTriggers,
  type TaskContext,
  type TriggerMatch,
} from "./trigger_matcher.js"
import { buildIndex, normalize, scoreQuery } from "./bm25.js"
import { toSearchDocuments } from "./document.js"
import type { ParsedSkill } from "../contracts/types.js"

/**
 * Combined ranking output for a single skill. Carries the components so
 * downstream code (the §11.4 selection policy) can inspect them — e.g.,
 * the trigger match supplies positive/negative-clause hits used in
 * clarification-question templates.
 */
export interface RankedSkill {
  name: string
  combinedScore: number
  triggerScore: number
  bm25Score: number
  disqualified: boolean
  trigger: TriggerMatch
  /** The parsed skill, for downstream consumers (policy, verifier). */
  skill: ParsedSkill
}

export interface RankerOptions {
  /**
   * Weight on the deterministic trigger score versus the BM25 retrieval
   * score. `combined = alpha * trigger + (1 - alpha) * bm25`. Default 0.5
   * gives equal weight; tuning is left for §11.7's calibration work.
   */
  alpha?: number
}

/**
 * Combines the deterministic trigger matcher (Phase 2a) and the BM25
 * retriever (Phase 2b) into a single ranking. The class indexes the
 * corpus once at construction and reuses the index for every rank()
 * call; rebuild a new ranker if the skill set changes.
 *
 * Skills without a contract are ignored — they are H1-baseline and the
 * router has no information to score them on. The plugin surfaces them
 * separately at the unannotated tier.
 */
export class SkillRanker {
  private readonly contractedSkills: Array<{
    name: string
    parsed: ParsedSkill
  }>
  private readonly indexFor: (query: string) => ReturnType<typeof buildIndex>

  constructor(allSkills: ParsedSkill[], indexFor?: (query: string) => ReturnType<typeof buildIndex>) {
    const contracted = allSkills.filter((s) => s.contract !== undefined)
    this.contractedSkills = contracted.map((s) => ({ name: s.name, parsed: s }))
    if (indexFor) this.indexFor = indexFor
    else {
      const index = buildIndex(toSearchDocuments(contracted))
      this.indexFor = () => index
    }
  }

  /** Number of contract-bearing skills in the corpus. */
  get size(): number {
    return this.contractedSkills.length
  }

  /**
   * Rank all contract-bearing skills against the task context. Returns
   * sorted descending by combinedScore; disqualified skills (negative
   * trigger fired) are pushed to the end with combinedScore = 0.
   */
  rank(ctx: TaskContext, opts: RankerOptions = {}): RankedSkill[] {
    const alpha = opts.alpha ?? 0.5

    const triggerMatches = new Map<string, TriggerMatch>()
    for (const s of this.contractedSkills) {
      if (!s.parsed.contract) continue
      triggerMatches.set(
        s.name,
        matchTriggers(s.name, s.parsed.contract, ctx),
      )
    }

    const bm25Raw = scoreQuery(ctx.instruction ?? "", this.indexFor(ctx.instruction ?? ""))
    const bm25 = normalize(bm25Raw)
    const bm25ByName = new Map<string, number>()
    for (const s of bm25) bm25ByName.set(s.name, s.score)

    const ranked: RankedSkill[] = []
    for (const s of this.contractedSkills) {
      const trigger = triggerMatches.get(s.name)
      if (!trigger) continue
      const bm25Score = bm25ByName.get(s.name) ?? 0
      const combinedScore = trigger.disqualified
        ? 0
        : alpha * trigger.score + (1 - alpha) * bm25Score
      ranked.push({
        name: s.name,
        combinedScore,
        triggerScore: trigger.score,
        bm25Score,
        disqualified: trigger.disqualified,
        trigger,
        skill: s.parsed,
      })
    }

    ranked.sort((a, b) => {
      if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1
      return b.combinedScore - a.combinedScore
    })
    return ranked
  }
}
