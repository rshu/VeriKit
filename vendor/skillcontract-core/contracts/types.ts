// Types for the v1 contract schema. See docs/CONTRACT_SCHEMA.md for the
// authoritative specification.

export type Verifier = "rule" | "test" | "model_judge" | "human"

export const VERIFIER_VALUES: readonly Verifier[] = [
  "rule",
  "test",
  "model_judge",
  "human",
] as const

export type SafetyTier = "low-risk-diagnostic" | "medium-risk" | "high-risk"

export const SAFETY_TIER_VALUES: readonly SafetyTier[] = [
  "low-risk-diagnostic",
  "medium-risk",
  "high-risk",
] as const

export interface Postcondition {
  statement: string
  verifier: Verifier
  rule?: string
  test?: string
  judge_prompt?: string
  /**
   * Optional author-supplied stable identifier. When present it is used
   * verbatim as the postcondition's identity in persisted verifier
   * events; when absent a deterministic id is derived from the skill
   * name and predicate content (see `verifier/record.ts`). Stable ids
   * are what let an offline audit tie a pass/fail back to the exact
   * predicate the author wrote.
   */
  id?: string
}

export interface TieBreak {
  prefer_this_skill_when?: string[]
  prefer_other_skill_when?: string[]
}

export interface Telemetry {
  collect: string[]
}

export interface DeclarativePrerequisite {
  kit: string
  reason: string
  when: string[]
}

export interface ContractRoutingRules {
  prerequisites?: DeclarativePrerequisite[]
  permissions?: string[]
  veto_phrases?: string[]
}

export interface Contract {
  version: string
  use_when: string[]
  do_not_use_when?: string[]
  preconditions?: string[]
  inputs?: string[]
  outputs?: string[]
  postconditions: Postcondition[]
  overlaps_with?: string[]
  tie_break?: TieBreak
  safety_tier?: SafetyTier
  telemetry?: Telemetry
  routing?: ContractRoutingRules
}

export interface ParsedSkill {
  /** Skill name from frontmatter (OpenCode-native field). */
  name: string
  /** Skill description from frontmatter (OpenCode-native field). */
  description: string
  /** Markdown body after the frontmatter. */
  body: string
  /** Absolute path to the source SKILL.md. */
  filePath: string
  /** Parsed contract block, or undefined if the skill is H1-baseline. */
  contract?: Contract
  /** Non-fatal validation warnings encountered during parsing. */
  warnings: string[]
}
