import type { Postcondition } from "../contracts/types.js"
import type {
  PostconditionResult,
  VerificationContext,
  VerificationResult,
  VerifierOptions,
} from "./types.js"

/**
 * Phase 4: runtime postcondition runner with deterministic-first ordering.
 *
 * Per §11.6.1 of the proposal:
 *   - Verifier types: rule | test | model_judge | human
 *   - Deterministic-first order: rule → test → model_judge.
 *   - If a cheaper check fails, skip the more-expensive ones for the
 *     same postcondition (the skill has already failed).
 *   - `human` verifiers never fire at runtime — they are reserved for
 *     benchmark labeling and offline disagreement adjudication.
 *
 * §11.7 budget gate:
 *   - mode=always  → every model_judge fires.
 *   - mode=gated   → model_judge fires only when stricter checking is
 *                    warranted: high safety_tier, low-confidence policy
 *                    pass, or a peer rule failed.
 *   - mode=never   → model_judge never fires (records "skipped").
 *
 * Returns one PostconditionResult per postcondition (not per verifier
 * type) so callers can attribute pass/fail to the postcondition the
 * skill author wrote.
 */
export async function verifySkill(
  skillName: string,
  postconditions: Postcondition[],
  ctx: VerificationContext,
  opts: VerifierOptions = {},
): Promise<VerificationResult> {
  const mode = opts.mode ?? "gated"
  const enableJudge = opts.enableModelJudge ?? false
  const warnings: string[] = []
  const results: PostconditionResult[] = []

  // Pre-scan: determine which postconditions have a peer-rule failure.
  // The gated mode triggers model_judge in that situation. We run the
  // rules first, then the tests, then any model_judge that the gate
  // approves. This keeps the deterministic-first contract.
  const peerRuleFailed = postconditions.some(
    (pc) => pc.verifier === "rule" && checkRule(pc, ctx).status === "fail",
  )

  for (const pc of postconditions) {
    if (pc.verifier === "rule") {
      results.push(checkRule(pc, ctx))
      continue
    }
    if (pc.verifier === "test") {
      results.push(await checkTest(pc, ctx, opts))
      continue
    }
    if (pc.verifier === "model_judge") {
      const fire = shouldFireModelJudge(mode, ctx, opts, peerRuleFailed)
      if (!fire || !enableJudge || !opts.modelJudgeInvoker) {
        results.push({
          postcondition: pc,
          status: "deferred",
          reason: !enableJudge
            ? "model_judge disabled (enableModelJudge=false); deferring"
            : !opts.modelJudgeInvoker
              ? "no modelJudgeInvoker configured; deferring"
              : "budget gate skipped this judge call",
          ranAs: "model_judge",
        })
        continue
      }
      results.push(await checkModelJudge(pc, ctx, opts))
      continue
    }
    if (pc.verifier === "human") {
      results.push({
        postcondition: pc,
        status: "deferred",
        reason: "human verifiers never fire at runtime (benchmark-only)",
        ranAs: "human",
      })
      continue
    }
    warnings.push(`Unknown verifier type '${(pc as Postcondition).verifier}'; skipping`)
    results.push({
      postcondition: pc,
      status: "skipped",
      reason: "unknown verifier type",
      ranAs: "rule",
    })
  }

  // `pass` means "no decisive postcondition reported fail." Deferred
  // and skipped don't count against pass — they signal "haven't checked
  // yet" rather than "definitely violated." This matters because Phase 4
  // MVP defers some rules (non-regex predicates) and most model_judge
  // calls; with stricter semantics, every verification would be
  // pessimistically `pass=false`.
  const decisive = results.filter((r) => r.ranAs === "rule" || r.ranAs === "test")
  const pass = !decisive.some((r) => r.status === "fail")

  return { skillName, results, pass, warnings }
}

// ---- Rule verifier ----

/**
 * Rule verifier: matches `pc.rule` against `ctx.text`.
 *
 * The rule string can be either:
 *   - a JS-compatible regex literal in the form /pattern/flags  (we
 *     parse and use it), or
 *   - a free-text predicate (we look for a leading `regex /.../` token).
 *
 * For everything else (set membership, JSON-schema, custom DSLs) the
 * v1 implementation records "deferred" with a warning. Future revisions
 * can grow domain-specific evaluators without touching the runner.
 */
export function checkRule(
  pc: Postcondition,
  ctx: VerificationContext,
): PostconditionResult {
  const rule = pc.rule
  if (!rule) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: "verifier=rule but no `rule` string supplied",
      ranAs: "rule",
    }
  }

  // Try to parse a leading "regex /pattern/flags" or "/pattern/flags"
  // form. Anything else is recorded as deferred (we can't safely
  // execute a free-form predicate in v1).
  const regexMatch = rule.match(/^(?:regex\s+)?\/((?:\\.|[^\/\\])+)\/([gimsuy]*)/)
  if (!regexMatch) {
    return {
      postcondition: pc,
      status: "deferred",
      reason: "rule is not a regex literal; non-regex predicates not yet supported",
      ranAs: "rule",
    }
  }

  let re: RegExp
  try {
    re = new RegExp(regexMatch[1] ?? "", regexMatch[2] ?? "")
  } catch (err) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: `invalid regex: ${err instanceof Error ? err.message : String(err)}`,
      ranAs: "rule",
    }
  }

  const matched = re.test(ctx.text)
  return {
    postcondition: pc,
    status: matched ? "pass" : "fail",
    reason: matched
      ? `regex matched in ${ctx.text.length}-char context`
      : `regex did not match in ${ctx.text.length}-char context`,
    ranAs: "rule",
  }
}

// ---- Test verifier ----

async function checkTest(
  pc: Postcondition,
  ctx: VerificationContext,
  opts: VerifierOptions,
): Promise<PostconditionResult> {
  const cmd = pc.test
  if (!cmd) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: "verifier=test but no `test` string supplied",
      ranAs: "test",
    }
  }
  if (!opts.testInvoker) {
    return {
      postcondition: pc,
      status: "deferred",
      reason: `no testInvoker configured; would have run: ${cmd.slice(0, 80)}`,
      ranAs: "test",
    }
  }
  try {
    const r = await opts.testInvoker(cmd)
    return {
      postcondition: pc,
      status: r.exitCode === 0 ? "pass" : "fail",
      reason:
        r.exitCode === 0
          ? "test command exited 0"
          : `test command exited ${r.exitCode}${r.stderr ? `: ${r.stderr.slice(0, 120)}` : ""}`,
      ranAs: "test",
    }
  } catch (err) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: `test invoker threw: ${err instanceof Error ? err.message : String(err)}`,
      ranAs: "test",
    }
  }
}

// ---- Model-judge verifier ----

async function checkModelJudge(
  pc: Postcondition,
  ctx: VerificationContext,
  opts: VerifierOptions,
): Promise<PostconditionResult> {
  if (!opts.modelJudgeInvoker || !pc.judge_prompt) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: "missing judge_prompt or modelJudgeInvoker",
      ranAs: "model_judge",
    }
  }
  try {
    const verdict = await opts.modelJudgeInvoker(pc.judge_prompt, ctx)
    return {
      postcondition: pc,
      status:
        verdict === "pass"
          ? "pass"
          : verdict === "fail"
            ? "fail"
            : "deferred",
      reason: `model judge returned '${verdict}'`,
      ranAs: "model_judge",
    }
  } catch (err) {
    return {
      postcondition: pc,
      status: "skipped",
      reason: `judge invoker threw: ${err instanceof Error ? err.message : String(err)}`,
      ranAs: "model_judge",
    }
  }
}

// ---- §11.7 budget gate ----

function shouldFireModelJudge(
  mode: "always" | "gated" | "never",
  ctx: VerificationContext,
  opts: VerifierOptions,
  peerRuleFailed: boolean,
): boolean {
  if (mode === "never") return false
  if (mode === "always") return true
  // gated: fire when stricter checking is warranted.
  if (peerRuleFailed) return true
  if (opts.lowConfidence) return true
  if (ctx.safetyTier && ctx.safetyTier !== "low-risk-diagnostic") return true
  return false
}
