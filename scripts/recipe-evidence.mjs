import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { independentProjects, validAuditSupport } from "../src/recipes/support.mjs"

const fixture = name => JSON.parse(readFileSync(new URL("../test/fixtures/" + name + ".json", import.meta.url), "utf8"))
export const cases = fixture("recipe-cases")
export const audits = fixture("recipe-audits")
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex")

// An audit is a scoped observation of a particular collaboration. Whole-file
// co-occurrence and evidence spread across unrelated observations never count.
function supports(item, rule) {
  if (item.sdk?.status !== "resolved" || !/^\d+$/.test(item.sdk.api_version) || !item.anchor_line) return false
  if (item.kind === "linked-calls") {
    if (!item.links?.length) return false
  } else if (item.kind === "arkui-handler") {
    if (!item.evidence.some(op => op.kind === "arkui-handler")) return false
  } else if (item.kind !== "same-callable") return false
  if (rule.requires_state_binding && !item.state_binding) return false
  return Object.entries(rule.operations).every(([kit, names]) =>
    item.evidence.some(op => op.kit === kit && names.includes(op.symbol + "." + op.member)))
}

function checkRoles(recipe, rule) {
  const { required_kits, id } = recipe
  if (required_kits.length < 2 || Object.keys(rule.operations).length !== required_kits.length ||
      required_kits.some(kit => !Array.isArray(rule.operations[kit]) || !rule.operations[kit].length)) {
    throw new Error("Audit must cover exactly the required Kit roles for " + id)
  }
}

// Used after reading the underlying code. There is deliberately no command
// to accept new evidence or refresh the fixture automatically. Changes to
// source, roles, fixtures or scope need another inspection.
export function inspectSource(recipe, rule, { candidates }) {
  checkRoles(recipe, rule)
  const matches = new Map()
  for (const { skills, observations } of candidates) {
    if (!recipe.required_kits.every(kit => skills.includes(kit)) || !skills.every(kit => recipe.skills.includes(kit))) continue
    for (const item of observations) {
      if (supports(item, rule)) matches.set(item.id, item)
    }
  }
  if (!matches.size) throw new Error("No matching source interaction for " + recipe.id)
  const items = [...matches.values()]
  return {
    observations: items.length,
    independent_projects: independentProjects(items),
    api_versions: [...new Set(items.map(o => o.sdk.api_version))].sort((a, b) => Number(a) - Number(b)),
    // Observation IDs already bind all participating source files, SDK and
    // directed call evidence. Keep this aggregate in the test fixture only.
    source_lock: digest([...matches.keys()].sort()),
  }
}

export function catalogLock(recipe, rule) {
  // Skip generated fields so re-annotating the same catalog is idempotent.
  const { evidence_level, support, routing_tests, ...inputs } = recipe
  const { catalog_lock, ...audit } = rule
  return digest([inputs, cases[recipe.id], audit])
}

export function auditSupport(recipe, rule, report) {
  checkRoles(recipe, rule)
  const { observations, independent_projects, api_versions, interaction } = rule
  const support = { observations, independent_projects, api_versions, feedback_choice: false,
    source_audit: { interaction, required_kits: recipe.required_kits } }
  if (!validAuditSupport(support, recipe.required_kits) || !rule.probe?.trim() ||
      rule.catalog_lock !== catalogLock(recipe, rule)) {
    throw new Error("Recheck the source audit for " + recipe.id)
  }
  if (report) {
    const current = inspectSource(recipe, rule, report)
    if (Object.entries(current).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(rule[key]))) {
      throw new Error("Source evidence changed for " + recipe.id)
    }
  }
  return support
}
