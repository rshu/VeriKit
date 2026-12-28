import { featureCost } from "../scripts/feature-cost.mjs"
import assert from "node:assert/strict"
import test from "node:test"

function run(feature, arm, buildOnly = false) {
  return { feature, arm, input_tokens: 10, output_tokens: 12, cache_creation_input_tokens: 3,
    cache_read_input_tokens: 75, duration_ms: 1234, verification: { status: "pass", attempts: [
      { status: "pass", build: { status: "pass" }, ui: { scenario: "add", status: buildOnly ? "inconclusive" : "pass" },
        semantic_checks: [{ kit:"arkui", statuses: ["pass"] }] },
    ] } }
}

test("feature metrics count failed work and never silently give credit for a build alone", () => {
  const rows = [run("one", "enabled"),run("two", "enabled",true),run("one", "disabled"),run("two", "disabled")]
  const r = featureCost(rows)
  assert.equal(r.enabled.verified,1)
  assert.equal(r.enabled.per_verified_feature.tokens_excluding_cache_reads,50)
  assert.equal(r.enabled.per_verified_feature.token_traffic,200)
  assert.equal(r.percent_change_per_verified_feature.duration_ms,100)
  rows[0].verification.attempts[0].semantic_checks = []
  assert.equal(featureCost(rows).enabled.per_verified_feature,null)
  assert.equal(featureCost(rows).percent_change_per_verified_feature.token_traffic,null)
  assert.throws(() => featureCost(rows.slice(1)), /Mismatched/)
  assert.throws(() => featureCost([...rows,rows[0]]),/duplicate/)
  delete rows[0].input_tokens
  assert.throws(() => featureCost(rows),/Invalid/)
})

test("matched completion costs compare the same scenarios and stay separate from failed work", () => {
  const a = run("one", "enabled")
  const b = run("one", "disabled")
  const rows = [run("two", "disabled"), a, run("two", "enabled", true), b]
  a.duration_ms = 617
  const report = featureCost(rows)
  assert.equal(report.percent_change_per_verified_feature.duration_ms, 50)
  assert.equal(report.verified_in_both.enabled.features, 1)
  assert.equal(report.verified_in_both.percent_change_per_verified_feature.duration_ms, -50)
  a.verification.attempts[0].ui.scenario = "search"
  assert.throws(() => featureCost(rows), /Mismatched UI scenarios/)
  a.verification.attempts[0].ui.scenario = "add"
  delete a.verification.attempts[0].semantic_checks[0].kit
  assert.equal(featureCost(rows).verified_in_both.percent_change_per_verified_feature.duration_ms, null)
})
