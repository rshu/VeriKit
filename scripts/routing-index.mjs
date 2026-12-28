import { join } from "node:path"
import { tsImport } from "tsx/esm/api"

// Routing does not need to parse every frontmatter and sidecar on every
// keystroke. Generate the same searchable text as the standalone ranker.
// Verifiers and custom catalogs always read the live source files.
export async function routingIndex(root) {
  const { discoverSkillFiles, loadSidecarContracts, parseSkillFile } =
    await tsImport("../vendor/skillcontract-core/index.ts", import.meta.url)
  const { toSearchDocuments } = await tsImport("../vendor/skillcontract-core/router/document.ts", import.meta.url)
  const { buildIndex } = await tsImport("../vendor/skillcontract-core/router/bm25.ts", import.meta.url)
  const { restoreRankingText } = await tsImport("../src/skill-description.ts", import.meta.url)
  const files = (await discoverSkillFiles([root])).sort()
  const skills = await Promise.all(files.map(async path => restoreRankingText(await parseSkillFile(path))))
  const loaded = await loadSidecarContracts(skills, join(root, "dist", "contracts"))
  if (loaded.errors.length || loaded.orphaned.length || !loaded.attached) throw Error("Invalid routing contracts")
  const docs = skills.filter(skill => skill.contract)
  const index = buildIndex(toSearchDocuments(docs))
  // Store each term once. Alternating document IDs and frequencies allow
  // the CLI to materialize only the postings needed for this request.
  const terms = Object.create(null)
  const lengths = []
  for (const [id, skill] of docs.entries()) {
    const postings = index.postings.get(skill.name)
    lengths.push(postings.values().next().value?.documentLength ?? 0)
    for (const [word, { termFrequency }] of postings) {
      const row = terms[word] ??= []
      row.push(id, termFrequency)
    }
  }
  return { lengths, terms, skills: skills.map(({ name, contract }) => {
    if (!contract) return { name }
    const { use_when, do_not_use_when, inputs, outputs, routing } = contract
    return { name, contract: { use_when, do_not_use_when, inputs, outputs, ...(routing ? { routing } : {}) } }
  }) }
}
