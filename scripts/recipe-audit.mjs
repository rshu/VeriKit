import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { catalogPath, migrate, readCatalog } from "./recipe-catalog.mjs"
import { audits, auditSupport, cases } from "./recipe-evidence.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const execute = promisify(execFile)

// Each independently written pair identifies the Kit whose functionality
// was removed from the neighboring request. Never infer that label from a
// prediction. New source-reviewed entries have their own compile-time tests.
export function pairedCases() {
  const catalog = readCatalog()
  if (JSON.stringify(catalog) !== JSON.stringify(migrate(catalog))) throw new Error("Run node scripts/recipe-catalog.mjs --write")
  const legacy = catalog.compositions.filter(recipe => recipe.lifecycle?.status !== "reviewed")
  if (new Set(legacy.map(recipe => recipe.id)).size !== Object.keys(cases).length) throw new Error("Check recipe case inventory")
  if (Object.keys(audits).some(id => !legacy.some(recipe => recipe.id === id))) throw new Error("Check source audit inventory")
  return legacy.map(recipe => {
    const [removed, positive, negative] = cases[recipe.id] ?? []
    const probe = audits[recipe.id]?.probe
    if (!recipe.required_kits.includes(removed) || !positive || !negative || positive === negative ||
      (probe && [positive, negative].includes(probe)) ||
      recipe.when.some(trigger => trigger.split(" / ").some(text => [positive, negative, probe].includes(text)))) {
      throw new Error("Check paired tasks for " + recipe.id)
    }
    return { recipe, removed, positive, negative, probe }
  })
}

export async function route(task) {
  const { stdout } = await execute(process.execPath, ["dist/verikit-cli.js", "route", "--compose", "--project", "--task", task], {
    cwd: root, env: { VERIKIT_FEEDBACK: "off", VERIKIT_DOCS_MODE: "offline", VERIKIT_COMPOSITIONS_FILE: fileURLToPath(catalogPath) },
    timeout: 30000,
  })
  return JSON.parse(stdout)
}

export async function checkPair({ recipe, removed, positive, negative, probe }) {
  const yes = await route(positive)
  const no = await route(negative)
  const interaction = probe && await route(probe)
  const listed = response => response.compositions.some(entry => entry.id === recipe.id)
  const adopted = response => response.routing.status === "agree" && response.routing.recipes[0]?.id === recipe.id
  const missing = recipe.required_kits.filter(kit => !yes.bundle.includes(kit))
  const extra = yes.bundle.filter(kit => !recipe.skills.includes(kit))
  return {
    id: recipe.id,
    evidence: recipe.evidence_level,
    positive_status: yes.routing.status,
    listed: listed(yes),
    adopted: adopted(yes),
    interaction_matched: interaction && adopted(interaction) &&
      recipe.required_kits.every(kit => interaction.bundle.includes(kit)) &&
      interaction.bundle.every(kit => recipe.skills.includes(kit)),
    missing,
    extra,
    within_scope: !missing.length && !extra.length,
    covered: !missing.length,
    listed_on_negative: listed(no),
    removed_kit_recommended: no.bundle.includes(removed) ? removed : null,
  }
}

// Exact feature coverage is useful for finding reviews to do. It does not
// establish that an implementation works, or promote a draft. Keep paths,
// project names, source fingerprints and code out of the public summary.
export function sourceCoverage(pairs, { stats, candidates }) {
  const matching = pairs.flatMap(({ recipe }) => {
    const matches = candidates.filter(candidate => recipe.required_kits.every(kit => candidate.skills.includes(kit))
      && candidate.skills.every(kit => recipe.skills.includes(kit)))
    if (!matches.length) return []
    return [{ id: recipe.id, combinations: matches.map(({ skills, observations, independent_projects }) => ({
      skills, independent_projects, observations: observations.length,
      api_versions: [...new Set(observations.flatMap(item => item.sdk?.api_version ?? []))].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
      evidence: [...new Set(observations.map(item => item.kind ?? "same-file"))].sort(),
    })) }]
  })
  return {
    projects: stats.projects, files_skipped: stats.unreadable_or_oversize_files,
    observations: candidates.reduce((sum, candidate) => sum + candidate.observations.length, 0),
    combinations: candidates.length, replicated_combinations: candidates.filter(item => item.independent_projects >= 2).length,
    matching_recipes: matching.length,
    replicated_recipes: matching.filter(item => item.combinations.some(combo => combo.independent_projects >= 2)).length,
    matching,
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const pairs = pairedCases()
  const corpusFlag = process.argv.indexOf("--corpus")
  const verifySource = process.argv.includes("--verify-source")
  if (verifySource && corpusFlag === -1) throw new Error("--verify-source requires --corpus")
  let source
  if (corpusFlag !== -1) {
    const directory = process.argv[corpusFlag + 1]
    if (!directory || directory.startsWith("--")) throw new Error("Pass a directory after --corpus")
    const { stdout } = await execute(process.execPath, ["dist/verikit-cli.js", "extract-recipes", "--corpus", resolve(directory)], {
      cwd: root, env: { VERIKIT_FEEDBACK: "off", VERIKIT_DOCS_MODE: "offline" }, maxBuffer: 32 * 1024 * 1024,
    })
    const report = JSON.parse(stdout)
    source = sourceCoverage(pairs, report)
    if (verifySource) {
      for (const { recipe, probe } of pairs) {
        if (probe) auditSupport(recipe, audits[recipe.id], report)
      }
      source.verified_audits = Object.keys(audits).length
    }
  }
  const results = []
  let index = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (index < pairs.length) {
      const n = index++
      results[n] = await checkPair(pairs[n])
    }
  }))
  const counts = rows => Object.fromEntries(["listed", "adopted", "covered", "within_scope", "listed_on_negative", "removed_kit_recommended"]
    .map(field => [field, rows.filter(row => row[field]).length]))
  const audited = results.filter(row => row.interaction_matched !== undefined)
  const summary = { pairs: pairs.length, ...counts(results), source_audited: audited.length,
    audited_adopted: audited.filter(row => row.adopted).length,
    interaction_matched: audited.filter(row => row.interaction_matched).length }
  console.log(JSON.stringify({ summary, source, results }, null, 2))
  if (summary.listed_on_negative || (process.argv.includes("--strict") &&
      (summary.removed_kit_recommended || summary.within_scope !== pairs.length ||
       audited.some(row => !row.adopted || !row.interaction_matched)))) process.exitCode = 1
}
