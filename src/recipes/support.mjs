// Use the same family boundaries for extraction, compilation and the offline
// audit. Several examples can share a name or reuse a complete source file.
export function independentProjects(observations) {
  const parents = new Map()
  const families = new Set()
  function representative(key) {
    while (parents.has(key)) key = parents.get(key)
    return key
  }
  for (const observation of observations) {
    // The corpus often repeats a project under a versioned parent directory.
    const family = "project:" + observation.project.split("/").at(-1).normalize("NFKC").toLowerCase()
    families.add(family)
    const project = representative(family)
    const fingerprints = observation.sources?.map(item => item.sha256).sort()
    const source = representative("source:" + (fingerprints && fingerprints.length > 1
      ? JSON.stringify(fingerprints) : observation.source_sha256))
    if (source !== project) parents.set(source, project)
  }
  return new Set([...families].map(representative)).size
}


// Only the required roles in the recorded interaction carry source evidence.
// Optional helpers can be added or omitted without altering those roles.
export function validAuditSupport(support, required) {
  const audit = support?.source_audit
  return !!audit && typeof audit.interaction === "string" && !!audit.interaction.trim() &&
    Array.isArray(required) && required.length >= 2 &&
    Array.isArray(audit.required_kits) && audit.required_kits.length === required.length &&
    audit.required_kits.every((kit, i) => kit === required[i]) &&
    Number.isInteger(support.observations) && Number.isInteger(support.independent_projects) &&
    support.independent_projects > 0 && support.observations >= support.independent_projects &&
    Array.isArray(support.api_versions) && support.api_versions.length > 0 &&
    support.api_versions.every(version => typeof version === "string" && /^\d+$/.test(version))
}
