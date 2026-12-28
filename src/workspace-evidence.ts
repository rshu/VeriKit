import { realpath } from "node:fs/promises"
import { join } from "node:path"
import { analyzeRecipeSource } from "./recipes/evidence.js"
import { regularText } from "./recipes/corpus.js"
import type { Evidence } from "./capabilities.js"

// An imported Kit is weak evidence. Require the same receiver and member
// in the positive instruction and in an actual call in a named source file.
export async function workspaceEvidence(root: string, files: string[], task: string, kits: Set<string>): Promise<Evidence[]> {
  const calls = new Set([...task.matchAll(/\b([a-zA-Z_$][\w$]*\.[a-zA-Z_$][\w$]*)\b/g)].map(match => match[1]))
  if (!files.length || !calls.size || process.env.VERIKIT_WORKSPACE_EVIDENCE === "off") return []
  const owners = new Map<string, Set<string>>()
  const directory = await realpath(root).catch(() => undefined)
  if (!directory) return []
  for (const file of new Set(files.slice(0, 3))) {
    if (!/^(?:\.\/)?(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-]+\.(?:ets|ts)$/u.test(file)) continue
    try {
      const path = join(directory, file)
      if (await realpath(path) !== path) continue
      const source = await regularText(path, 128 * 1024)
      if (!source) continue
      for (const use of analyzeRecipeSource(source, kits).uses) {
        if (use.useOffset === undefined || !use.member) continue
        const name = source.slice(use.useOffset, use.useOffset + 128).match(/^[\w$]+/)?.[0]
        if (!name || name === "this") continue
        const call = name + "." + use.member
        if (!calls.has(call)) continue
        if (!owners.has(call)) owners.set(call, new Set())
        owners.get(call)!.add(use.kit)
      }
    } catch {
      // Missing, inaccessible and malformed source must leave routing usable.
    }
  }
  return [...owners.values()].flatMap(found => found.size === 1
    ? [{ kit: [...found][0], source: "workspace" as const, reason: "matching imported API call" }] : [])
}
