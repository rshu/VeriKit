// One record per feature and arm. Account for every failed attempt, including
// retries, in the numerator. Builds alone never count as verified features.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

function completed(result) {
  const final = result.attempts?.at(-1)
  return result.status === "pass" && final?.status === "pass" && final.build?.status === "pass" &&
    final.ui?.status === "pass" && ["search", "add", "filter"].includes(final.ui.scenario) &&
    Array.isArray(final.semantic_checks) && final.semantic_checks.length > 0 &&
    final.semantic_checks.every(row => typeof row?.kit === "string" && row.kit.trim() &&
      Array.isArray(row.statuses) && row.statuses.length > 0 && row.statuses.every(status => status === "pass"))
}

const fields = ["input_tokens","output_tokens","cache_creation_input_tokens","cache_read_input_tokens","duration_ms"]
function measure(rows) {
  const sum = key => rows.reduce((total, row) => total + row[key], 0)
  const verified = rows.filter(row => completed(row.verification)).length
  const builds = rows.filter(row => row.verification.attempts?.at(-1)?.build?.status === "pass").length
  const nonRead = sum("input_tokens") + sum("output_tokens") + sum("cache_creation_input_tokens")
  const total = nonRead + sum("cache_read_input_tokens")
  return {
    features: rows.length, builds, verified, tokens_excluding_cache_reads: nonRead, token_traffic: total,
    duration_ms: sum("duration_ms"),
    per_verified_feature: verified ? { tokens_excluding_cache_reads: nonRead / verified,
      token_traffic: total / verified, duration_ms: sum("duration_ms") / verified } : null,
  }
}

function compare(groups, features) {
  const enabled = measure(features.map(key => groups.enabled.get(key)))
  const disabled = measure(features.map(key => groups.disabled.get(key)))
  const difference = {}
  for (const key of ["tokens_excluding_cache_reads","token_traffic","duration_ms"]) {
    const a = enabled.per_verified_feature?.[key]
    const b = disabled.per_verified_feature?.[key]
    difference[key] = a !== undefined && b > 0 ? 100 * (a / b - 1) : null
  }
  return { enabled, disabled, percent_change_per_verified_feature: difference }
}

export function featureCost(rows) {
  const groups = { enabled: new Map(), disabled: new Map() }
  if (!Array.isArray(rows) || !rows.length) throw Error("Expected a nonempty array of paired feature runs")
  for (const row of rows) {
    if (!Object.hasOwn(groups, row?.arm) || typeof row.feature !== "string" || !row.feature.trim() ||
        groups[row.arm].has(row.feature) || !["pass","fail","inconclusive"].includes(row.verification?.status) ||
        (row.verification.attempts !== undefined && !Array.isArray(row.verification.attempts)) ||
        fields.some(key => !Number.isSafeInteger(row[key]) || row[key] < 0)) throw Error("Invalid or duplicate feature run")
    groups[row.arm].set(row.feature, row)
  }
  const features = [...groups.enabled.keys()]
  if (groups.enabled.size !== groups.disabled.size ||
      features.some(k => !groups.disabled.has(k))) throw Error("Mismatched feature sets")
  const paired = []
  for (const feature of features) {
    const a = groups.enabled.get(feature).verification
    const b = groups.disabled.get(feature).verification
    const left = a.attempts?.at(-1)?.ui?.scenario
    const right = b.attempts?.at(-1)?.ui?.scenario
    if (left && right && left !== right) throw Error("Mismatched UI scenarios for a paired feature")
    if (completed(a) && completed(b)) paired.push(feature)
  }
  // Keep failed work in the primary estimate. Separately compare identical
  // successful tasks so different completion rates cannot obscure their cost.
  return { ...compare(groups, features), verified_in_both: compare(groups, paired) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error("Usage: node scripts/feature-cost.mjs paired-features.json")
  console.log(JSON.stringify(featureCost(JSON.parse(readFileSync(process.argv[2],"utf8"))), null, 2))
}
