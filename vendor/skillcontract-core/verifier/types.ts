import type { Postcondition } from "../contracts/types.js"

/**
 * Phase 4: types for the postcondition runner.
 */

/**
 * Input the verifier checks against. The `text` field is what `rule`
 * verifiers regex against — typically the skill body, the agent's
 * accumulated code/edits since the skill was loaded, or both
 * concatenated. Phase 4 MVP uses the skill body as the only source;
 * Phase 5 will extend this with session-level agent-output tracking.
 */
export interface VerificationContext {
  /** Free-text the rule verifier matches against. */
  text: string
  /** Optional file map for postconditions referencing specific paths. */
  files?: Record<string, string>
  /** Skill safety tier (from contract.safety_tier), used by the budget gate. */
  safetyTier?: "low-risk-diagnostic" | "medium-risk" | "high-risk"
  /** Free-form metadata for downstream verifiers. */
  metadata?: Record<string, unknown>
}

export type PostconditionStatus = "pass" | "fail" | "skipped" | "deferred"

export interface PostconditionResult {
  postcondition: Postcondition
  status: PostconditionStatus
  /** Why pass / fail / skipped / deferred. */
  reason: string
  /** Cost-tracking: how this verifier ran. */
  ranAs: "rule" | "test" | "model_judge" | "human"
}

export interface VerificationResult {
  skillName: string
  results: PostconditionResult[]
  /** True iff every rule + test postcondition passed. model_judge and
   *  deferred entries do not affect this flag — they are treated as
   *  "not yet contradicting" rather than "passing." */
  pass: boolean
  warnings: string[]
}

export type VerifierMode = "always" | "gated" | "never"

export interface VerifierOptions {
  /** §11.7 cost-budget regime. */
  mode?: VerifierMode
  /** True if the upstream policy passed with low confidence; the
   *  verifier should run stricter (more model_judge calls) in that case. */
  lowConfidence?: boolean
  /**
   * If `false`, run model_judge stubs only (record intent, do not call
   * an LLM). Phase 5 flips this to true once the LLM client is wired.
   */
  enableModelJudge?: boolean
  /** Optional model_judge invoker; receives the prompt + context, returns
   *  pass/fail/uncertain. Phase 5 will provide a real implementation. */
  modelJudgeInvoker?: (
    prompt: string,
    ctx: VerificationContext,
  ) => Promise<"pass" | "fail" | "uncertain">
  /**
   * Optional test invoker for `verifier: test` postconditions. Receives
   * the test command string; should return exit code 0 for pass, non-zero
   * for fail. Default (undefined) → test verifications are deferred.
   */
  testInvoker?: (command: string) => Promise<{ exitCode: number; stderr?: string }>
}
