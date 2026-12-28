import { readFile } from "node:fs/promises"
import * as yaml from "js-yaml"

import {
  Contract,
  ContractRoutingRules,
  DeclarativePrerequisite,
  ParsedSkill,
  Postcondition,
  SAFETY_TIER_VALUES,
  SafetyTier,
  TieBreak,
  Telemetry,
  VERIFIER_VALUES,
  Verifier,
} from "./types.js"

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/

/**
 * Maximum SKILL.md file size we will parse. Bounds parse time and
 * caps the depth of YAML structures js-yaml's JSON_SCHEMA does not
 * itself limit. Files above this size are rejected with a warning
 * rather than silently consuming unbounded memory or stack.
 */
const MAX_SKILL_FILE_BYTES = 256 * 1024 // 256 KB

export async function parseSkillFile(filePath: string): Promise<ParsedSkill> {
  const raw = await readFile(filePath, "utf-8")
  if (raw.length > MAX_SKILL_FILE_BYTES) {
    return {
      name: "",
      description: "",
      body: "",
      filePath,
      warnings: [
        `SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes (${raw.length}); refusing to parse`,
      ],
    }
  }
  return parseSkillSource(raw, filePath)
}

export function parseSkillSource(
  source: string,
  filePath: string,
): ParsedSkill {
  const warnings: string[] = []

  const match = FRONTMATTER_RE.exec(source)
  if (!match) {
    return {
      name: "",
      description: "",
      body: source,
      filePath,
      warnings: ["No YAML frontmatter found between '---' delimiters"],
    }
  }

  const [, fmText, body] = match as unknown as [string, string, string]

  let frontmatter: unknown
  try {
    frontmatter = yaml.load(fmText, { schema: yaml.JSON_SCHEMA })
  } catch (err) {
    return {
      name: "",
      description: "",
      body,
      filePath,
      warnings: [
        `Failed to parse frontmatter as YAML: ${
          err instanceof Error ? err.message : String(err)
        }`,
      ],
    }
  }

  if (!isRecord(frontmatter)) {
    return {
      name: "",
      description: "",
      body,
      filePath,
      warnings: ["Frontmatter is not a YAML mapping"],
    }
  }

  const name = typeof frontmatter.name === "string" ? frontmatter.name : ""
  const description =
    typeof frontmatter.description === "string" ? frontmatter.description : ""

  if (!name) warnings.push("Missing or non-string `name` field")
  if (!description) warnings.push("Missing or non-string `description` field")

  let contract: Contract | undefined
  if ("contract" in frontmatter && frontmatter.contract !== undefined) {
    const validated = validateContract(frontmatter.contract)
    contract = validated.contract
    warnings.push(...validated.warnings)
  }

  return { name, description, body, filePath, contract, warnings }
}

export function validateContract(raw: unknown): {
  contract?: Contract
  warnings: string[]
} {
  const warnings: string[] = []

  if (!isRecord(raw)) {
    return {
      warnings: ["`contract` is not a YAML mapping; ignoring contract block"],
    }
  }

  const version = typeof raw.version === "string" ? raw.version : undefined
  if (!version) {
    return {
      warnings: [
        "`contract.version` missing or non-string; treating skill as H1-baseline (no contract)",
      ],
    }
  }

  const useWhen = parseStringArray(raw.use_when, "contract.use_when", warnings)
  if (!useWhen || useWhen.length === 0) {
    warnings.push(
      "`contract.use_when` is empty; skill will not match any positive trigger",
    )
  }

  const postconditions = parsePostconditions(raw.postconditions, warnings)
  if (postconditions.length === 0) {
    warnings.push(
      "`contract.postconditions` is empty; verifier has nothing to check at runtime",
    )
  }

  const contract: Contract = {
    version,
    use_when: useWhen ?? [],
    postconditions,
  }

  if (raw.do_not_use_when !== undefined) {
    const v = parseStringArray(raw.do_not_use_when, "contract.do_not_use_when", warnings)
    if (v) contract.do_not_use_when = v
  }
  if (raw.preconditions !== undefined) {
    const v = parseStringArray(raw.preconditions, "contract.preconditions", warnings)
    if (v) contract.preconditions = v
  }
  if (raw.inputs !== undefined) {
    const v = parseStringArray(raw.inputs, "contract.inputs", warnings)
    if (v) contract.inputs = v
  }
  if (raw.outputs !== undefined) {
    const v = parseStringArray(raw.outputs, "contract.outputs", warnings)
    if (v) contract.outputs = v
  }
  if (raw.overlaps_with !== undefined) {
    const v = parseStringArray(raw.overlaps_with, "contract.overlaps_with", warnings)
    if (v) contract.overlaps_with = v
  }

  if (raw.tie_break !== undefined) {
    const tb = parseTieBreak(raw.tie_break, warnings)
    if (tb) contract.tie_break = tb
  }

  if (raw.safety_tier !== undefined) {
    contract.safety_tier = parseSafetyTier(raw.safety_tier, warnings)
  }

  if (raw.telemetry !== undefined) {
    const t = parseTelemetry(raw.telemetry, warnings)
    if (t) contract.telemetry = t
  }

  if (raw.routing !== undefined) {
    const r = parseRoutingRules(raw.routing, warnings)
    if (r) contract.routing = r
  }

  return { contract, warnings }
}

function parseStringArray(
  raw: unknown,
  label: string,
  warnings: string[],
): string[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) {
    warnings.push(`\`${label}\` is not an array; ignoring`)
    return undefined
  }
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (typeof item === "string") {
      out.push(item)
    } else {
      warnings.push(`\`${label}[${i}]\` is not a string; skipping`)
    }
  }
  return out
}

function parsePostconditions(raw: unknown, warnings: string[]): Postcondition[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    warnings.push("`contract.postconditions` is not an array; treating as empty")
    return []
  }
  const out: Postcondition[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    const label = `contract.postconditions[${i}]`
    if (!isRecord(item)) {
      warnings.push(`\`${label}\` is not a mapping; skipping`)
      continue
    }
    const statement = typeof item.statement === "string" ? item.statement : ""
    if (!statement) {
      warnings.push(`\`${label}.statement\` missing or non-string; skipping`)
      continue
    }
    const verifierRaw = item.verifier
    if (!isVerifier(verifierRaw)) {
      warnings.push(
        `\`${label}.verifier\` is not one of {${VERIFIER_VALUES.join(
          ", ",
        )}}; skipping`,
      )
      continue
    }
    const pc: Postcondition = { statement, verifier: verifierRaw }
    if (verifierRaw === "rule") {
      if (typeof item.rule !== "string" || !item.rule) {
        warnings.push(`\`${label}.rule\` required for verifier=rule; skipping`)
        continue
      }
      pc.rule = item.rule
    } else if (verifierRaw === "test") {
      if (typeof item.test !== "string" || !item.test) {
        warnings.push(`\`${label}.test\` required for verifier=test; skipping`)
        continue
      }
      pc.test = item.test
    } else if (verifierRaw === "model_judge") {
      if (typeof item.judge_prompt !== "string" || !item.judge_prompt) {
        warnings.push(
          `\`${label}.judge_prompt\` required for verifier=model_judge; skipping`,
        )
        continue
      }
      pc.judge_prompt = item.judge_prompt
    }
    // human postconditions carry no inline data; they are graded offline
    out.push(pc)
  }
  return out
}

function parseTieBreak(raw: unknown, warnings: string[]): TieBreak | undefined {
  if (!isRecord(raw)) {
    warnings.push("`contract.tie_break` is not a mapping; ignoring")
    return undefined
  }
  const tb: TieBreak = {}
  if (raw.prefer_this_skill_when !== undefined) {
    const v = parseStringArray(
      raw.prefer_this_skill_when,
      "contract.tie_break.prefer_this_skill_when",
      warnings,
    )
    if (v) tb.prefer_this_skill_when = v
  }
  if (raw.prefer_other_skill_when !== undefined) {
    const v = parseStringArray(
      raw.prefer_other_skill_when,
      "contract.tie_break.prefer_other_skill_when",
      warnings,
    )
    if (v) tb.prefer_other_skill_when = v
  }
  // Return undefined when both fields are absent so downstream truthy
  // checks like `if (skill.contract.tie_break)` accurately reflect
  // whether the contract author actually populated tie-break data.
  if (!tb.prefer_this_skill_when && !tb.prefer_other_skill_when) return undefined
  return tb
}

function parseSafetyTier(raw: unknown, warnings: string[]): SafetyTier {
  if (
    typeof raw === "string" &&
    (SAFETY_TIER_VALUES as readonly string[]).includes(raw)
  ) {
    return raw as SafetyTier
  }
  warnings.push(
    `\`contract.safety_tier\` is not one of {${SAFETY_TIER_VALUES.join(
      ", ",
    )}}; defaulting to medium-risk`,
  )
  return "medium-risk"
}

function parseTelemetry(
  raw: unknown,
  warnings: string[],
): Telemetry | undefined {
  if (!isRecord(raw)) {
    warnings.push("`contract.telemetry` is not a mapping; ignoring")
    return undefined
  }
  const collect = parseStringArray(
    raw.collect,
    "contract.telemetry.collect",
    warnings,
  )
  if (!collect) return undefined
  return { collect }
}

function parseRoutingRules(
  raw: unknown,
  warnings: string[],
): ContractRoutingRules | undefined {
  if (!isRecord(raw)) {
    warnings.push("`contract.routing` is not a mapping; ignoring")
    return undefined
  }
  const rules: ContractRoutingRules = {}
  if (raw.permissions !== undefined) {
    const perms = parseStringArray(raw.permissions, "contract.routing.permissions", warnings)
    if (perms?.length) rules.permissions = perms.filter(p => /^ohos\.permission\.[A-Z0-9_]+$/.test(p))
  }
  if (raw.veto_phrases !== undefined) {
    const vetoes = parseStringArray(raw.veto_phrases, "contract.routing.veto_phrases", warnings)
    if (vetoes?.length) rules.veto_phrases = vetoes.filter(v => v.trim().length >= 2 && v.length <= 120)
  }
  if (raw.prerequisites !== undefined) {
    if (!Array.isArray(raw.prerequisites)) {
      warnings.push("`contract.routing.prerequisites` is not an array; ignoring")
    } else {
      const prereqs: DeclarativePrerequisite[] = []
      for (let i = 0; i < raw.prerequisites.length; i++) {
        const entry = raw.prerequisites[i]
        if (!isRecord(entry) || typeof entry.kit !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(entry.kit) ||
          typeof entry.reason !== "string" || !entry.reason.trim()) {
          warnings.push(`\`contract.routing.prerequisites[${i}]\` is invalid; skipping`)
          continue
        }
        const when = parseStringArray(entry.when, `contract.routing.prerequisites[${i}].when`, warnings)
        if (!when?.length) continue
        prereqs.push({ kit: entry.kit, reason: entry.reason.trim().slice(0, 160), when: when.filter(w => w.trim().length >= 2 && w.length <= 120) })
      }
      if (prereqs.length) rules.prerequisites = prereqs
    }
  }
  if (!rules.permissions?.length && !rules.veto_phrases?.length && !rules.prerequisites?.length) return undefined
  return rules
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isVerifier(v: unknown): v is Verifier {
  return (
    typeof v === "string" && (VERIFIER_VALUES as readonly string[]).includes(v)
  )
}
