import assert from "node:assert/strict"
import test from "node:test"
import { checkPair, pairedCases, sourceCoverage } from "../scripts/recipe-audit.mjs"
import { migrate, readCatalog } from "../scripts/recipe-catalog.mjs"
import { auditSupport, audits, catalogLock, inspectSource } from "../scripts/recipe-evidence.mjs"
import { matchesRecipeRequirements, projectRecipe, recipeCapabilities, reviewChecks } from "../src/recipes/review.ts"

const pairs = pairedCases()

test("every bundled scenario has an explicit core and two distinct, adjacent routing probes", () => {
  assert.equal(pairs.length, 130)
  const catalog = readCatalog()
  assert.deepEqual(migrate(catalog), catalog)
  for (const { recipe, positive, negative, probe } of pairs) {
    const { id, lifecycle, required_kits, optional_kits } = recipe
    const tests = { positive: probe ? [positive, probe] : [positive], negative: [negative] }
    const { fields } = reviewChecks({ ...recipe, tests }, recipe.skills, recipe.when, id)
    assert.deepEqual(fields.required_kits, required_kits, id)
    assert.deepEqual(fields.optional_kits, optional_kits, id)
    assert.deepEqual(fields.routing_tests, recipe.routing_tests, id)
    assert.ok(required_kits.length > 0, id)
    assert.equal(recipe.evidence_level, lifecycle.validated?.exemplar && lifecycle.validated.against_sdk
      ? "historical-example" : probe ? "source-audited" : "draft", id)
    if (probe) assert.equal(matchesRecipeRequirements(recipe, probe), true, id)
    assert.equal(matchesRecipeRequirements(recipe, positive), true, id)
    assert.equal(matchesRecipeRequirements(recipe, negative), false, id)
  }
})

test("audits retain historical evidence, bind roles and routing probes, and expose only scoped facts", () => {
  const audited = pairs.filter(({ probe }) => probe)
  assert.equal(audited.length, 14)
  assert.equal(audited.filter(({ recipe }) => recipe.evidence_level === "historical-example").length, 2)
  assert.equal(audited.filter(({ recipe }) => recipe.support.independent_projects > 1).length, 3)
  for (const { recipe, probe } of audited) {
    const rule = audits[recipe.id]
    const { support } = recipe
    assert.deepEqual(auditSupport(recipe, rule), support)
    assert.deepEqual(support.source_audit.required_kits, recipe.required_kits)
    assert.equal(support.feedback_choice, false)
    assert.doesNotMatch(JSON.stringify(support), /[0-9a-f]{32}|\.ets|\/Users\/|_lock|catalog|\.ts\b|operations/)
    const projected = projectRecipe(recipe, probe, [], new Set())
    assert.equal(matchesRecipeRequirements(projected, probe), true)
    assert.throws(() => auditSupport({ ...recipe, roles: {} }, rule), /Recheck/)
    assert.throws(() => auditSupport(recipe, { ...rule, probe: "Different operation" }), /Recheck/)
    assert.throws(() => auditSupport(recipe, { ...rule, operations: {} }), /exactly the required Kit roles/)
    for (const overrides of [{ source_audit: { interaction: "x", required_kits: recipe.required_kits.slice(1) } },
      { observations: 0 }, { independent_projects: support.observations + 1 }, { api_versions: [] }]) {
      assert.equal(matchesRecipeRequirements({ ...recipe, support: { ...support, ...overrides } }, probe), false)
    }
  }
  const draft = pairs.find(({ recipe }) => recipe.evidence_level === "draft").recipe
  assert.equal(draft.support, undefined)
  assert.equal(matchesRecipeRequirements({ ...draft, evidence_level: "source-audited" }, "task"), false)
})

test("audits reject file co-occurrence, unrelated operations, disconnected evidence and stale sources", () => {
  const { recipe } = pairs.find(({ recipe }) => recipe.id === "arkdata-form")
  const rule = audits[recipe.id]
  const observation = {
    id: "first", kind: "same-callable", anchor_line: 3, sdk: { status: "resolved", api_version: "12" },
    project: "v1/Private", source_sha256: "private", evidence: [
      { kit: "arkdata", symbol: "relationalStore", member: "RdbPredicates" },
      { kit: "form-kit", symbol: "formProvider", member: "updateForm" },
    ],
  }
  const report = (...observations) => ({ candidates: [{ skills: recipe.required_kits, observations }] })
  for (const changes of [{ kind: undefined }, { kind: "linked-calls", links: [] }, { kind: "arkui-handler" },
    { sdk: { status: "unknown" } }, { anchor_line: undefined },
    { evidence: [observation.evidence[0], { ...observation.evidence[1], member: "deleteForm" }] }]) {
    assert.throws(() => inspectSource(recipe, rule, report({ ...observation, ...changes })), /No matching/)
  }
  const separate = observation.evidence.map((op, index) => ({ ...observation, id: String(index), evidence: [op] }))
  assert.throws(() => inspectSource(recipe, rule, report(...separate)), /No matching/)
  const input = report(observation, observation,
    { ...observation, id: "second", project: "v2/PRIVATE", source_sha256: "other" },
    { ...observation, id: "copy", project: "v2/Copy" })
  const bound = { ...rule, ...inspectSource(recipe, rule, input) }
  bound.catalog_lock = catalogLock(recipe, bound)
  const result = auditSupport(recipe, bound, input)
  assert.equal(result.observations, 3)
  assert.equal(result.independent_projects, 1)
  assert.doesNotMatch(JSON.stringify(result), /private/i)
  input.candidates[0].observations.at(-1).id = "modified"
  assert.throws(() => auditSupport(recipe, bound, input), /Source evidence changed/)
})

test("recipe projection omits unsupported helpers, keeps positive dependencies and cannot bypass malformed metadata", () => {
  const { recipe, positive } = pairs.find(pair => pair.recipe.id === "arkdata-background-tasks-kit-location")
  const original = structuredClone(recipe)
  const minimal = projectRecipe(recipe, positive, [], new Set())
  assert.deepEqual(minimal.skills, ["arkdata", "background-tasks-kit", "location-kit"])
  assert.deepEqual(minimal.omitted_kits, ["ability-kit", "arkts", "arkui"])
  assert.deepEqual(Object.keys(minimal.roles), minimal.skills)
  assert.equal(matchesRecipeRequirements(minimal, positive), true)
  const extended = projectRecipe(recipe, positive + " Render an ArkUI page in ArkTS.", ["ability-kit"], new Set(["arkts"]))
  assert.deepEqual(extended.omitted_kits, ["arkts"])
  assert.ok(extended.skills.includes("ability-kit"))
  assert.ok(extended.skills.includes("arkui"))
  assert.deepEqual(recipe, original)
  const legacy = { id: "custom", skills: ["arkui", "arkts"] }
  assert.equal(projectRecipe(legacy, "", [], new Set()), legacy)
  for (const malformed of [null, {}, { skills: ["arkui"], optional_kits: "arkui" },
    { ...recipe, required_kits: [] }, { ...recipe, optional_kits: recipe.skills },
    { ...recipe, optional_kits: ["arkui", "arkui"] }, { ...recipe, omitted_kits: ["location-kit"] }]) {
    const projected = projectRecipe(malformed, "", [], new Set())
    assert.ok(!projected?.skills || !matchesRecipeRequirements(projected, positive))
  }
})

test("source review rejects unobserved helper choices and malformed prerequisites", () => {
  const { recipe, positive, negative } = pairs.find(pair => pair.recipe.id === "arkdata-form")
  const check = options => reviewChecks({ ...recipe, tests: { positive: [positive], negative: [negative] }, ...options },
    recipe.skills, recipe.when, recipe.id)
  assert.throws(() => check({ optional_kits: ["ipc-kit"] }), /optional Kits/)
  assert.throws(() => check({ prerequisites: [null] }), /prerequisites/)
  assert.throws(() => check({ permissions: ["ohos.permission"] }), /permission/)
})

test("source coverage requires the whole core and never publishes names, fingerprints or inflated replication", () => {
  const { recipe } = pairs.find(pair => pair.recipe.id === "arkdata-form")
  const observation = { sdk: { api_version: "12" }, project: "private", source_sha256: "private", kind: "linked-calls" }
  const candidates = [["arkdata"], ["arkdata", "form-kit"], ["arkdata", "form-kit", "ipc-kit"]]
    .map(skills => ({ skills, observations: [observation, observation], independent_projects: 1 }))
  const source = sourceCoverage([{ recipe }], { stats: { projects: 3 }, candidates })
  assert.equal(source.matching_recipes, 1)
  assert.equal(source.replicated_recipes, 0)
  assert.equal(source.matching[0].combinations.length, 1)
  assert.deepEqual(source.matching[0].combinations[0].api_versions, ["12"])
  assert.doesNotMatch(JSON.stringify(source), /private/)
  delete observation.kind
  const weak = sourceCoverage([{ recipe }], { stats: { projects: 3 }, candidates })
  assert.deepEqual(weak.matching[0].combinations[0].evidence, ["same-file"])
})

test("compound operations need specific evidence, excluding edits to source, UI labels and supplied text", () => {
  const kits = task => recipeCapabilities(task).map(item => item.kit)
  assert.deepEqual(kits("Read a source file before editing the project."), [])
  assert.deepEqual(kits("Add a button above the existing WebView."), [])
  assert.deepEqual(kits("Rename the background task label."), [])
  assert.deepEqual(kits("Update the playback title using supplied text."), [])
  assert.deepEqual(new Set(kits("Persist metadata from another process through IPC.")), new Set(["arkdata", "ipc-kit"]))
  assert.deepEqual(new Set(kits("在后台任务中写入本地数据库。")), new Set(["arkdata", "background-tasks-kit"]))
})

test("the packaged router accepts supported examples and withholds the target recipe on adjacent requests", async () => {
  for (const id of ["notification-with-action", "image", "location", "arkdata-form", "image-kit-network"]) {
    const result = await checkPair(pairs.find(pair => pair.recipe.id === id))
    assert.ok(result.covered, JSON.stringify(result))
    assert.deepEqual(result.extra, [], id)
    assert.ok(result.within_scope, id)
    if (audits[id]) assert.equal(result.interaction_matched, true, id)
    assert.equal(result.listed_on_negative, false, id)
    assert.equal(result.removed_kit_recommended, null, id)
  }
})
