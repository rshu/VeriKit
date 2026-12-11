import { posix } from "node:path"
import { normalizeApiVersion } from "../documentation/workspace-sdk.js"
import type { RecipeSource } from "./corpus.js"
import type { analyzeRecipeSource, KitEvidence } from "./evidence.js"

type Analysis = ReturnType<typeof analyzeRecipeSource>
type Call = Analysis["localCalls"][number]

export interface AnalyzedSource {
  source: RecipeSource
  sha256: string
  analysis: Analysis
}

export interface SourceEvidence extends KitEvidence {
  file: string
  kind?: "arkui-handler"
}

export interface CallLink {
  from: string
  line: number
  to: string
  export: string
  declaration_line: number
}

interface LinkedEvidence {
  evidence: SourceEvidence[]
  links: CallLink[]
  sources: Array<{ file: string; sha256: string }>
}

const extensions = [".ets", ".ts", ".js"]
const maxHops = 2
const maxLinks = 12

function importTarget(from: string, specifier: string, files: ReadonlyMap<string, AnalyzedSource>) {
  if (!/^\.{1,2}\//.test(specifier) || specifier.includes("\\")) return
  const path = posix.normalize(posix.join(posix.dirname(from), specifier))
  if (path.startsWith("../") || path === "..") return
  if (extensions.includes(posix.extname(path))) return files.get(path)
  const matches = extensions.flatMap(extension => [path + extension, posix.join(path, "index" + extension),
    posix.join(path, "Index" + extension)]).flatMap(name => files.get(name) ?? [])
  if (matches.length === 1) return matches[0]
}

function compatible(a: RecipeSource, b: RecipeSource): boolean {
  if (a.scope === b.scope) return true
  const first = a.sdk
  const second = b.sdk
  return first.status === "resolved" && second.status === "resolved" && first.sdkVersion === second.sdkVersion &&
    first.runtimeOS === second.runtimeOS &&
    normalizeApiVersion(first.compileSdkVersion) === normalizeApiVersion(second.compileSdkVersion) &&
    normalizeApiVersion(first.targetSdkVersion) === normalizeApiVersion(second.targetSdkVersion) &&
    normalizeApiVersion(first.compatibleSdkVersion) === normalizeApiVersion(second.compatibleSdkVersion)
}

// Preserve the published evidence shape. Offsets are only needed to associate
// a platform API call with its enclosing function or UI callback.
export function locateEvidence(file: string, items: readonly KitEvidence[]): SourceEvidence[] {
  return items.map(({ useOffset: _offset, ...item }) => ({ ...item, file }))
}

export function traceLocalCalls(root: AnalyzedSource, calls: readonly Call[], files: ReadonlyMap<string, AnalyzedSource>,
  isFeature: (evidence: KitEvidence) => boolean): LinkedEvidence | undefined {
  let steps = 0
  const visited = new Map<string, number>()
  const evidence: SourceEvidence[] = []
  const links: CallLink[] = []
  const sources = new Map([[root.source.path, root.sha256]])

  function visit(caller: AnalyzedSource, localCalls: readonly Call[], depth: number): boolean {
    let reachesKit = false
    for (const call of localCalls) {
      const file = importTarget(caller.source.path, call.module, files)
      if (!file || file === caller || !compatible(caller.source, file.source)) continue
      const callable = file.analysis.exports.get(call.exportName)
      if (!callable) continue
      const key = JSON.stringify([file.source.path, call.exportName])
      if ((visited.get(key) ?? Infinity) <= depth) continue
      visited.set(key, depth)
      if (++steps > maxLinks) return reachesKit
      const nestedEvidence = depth < maxHops && visit(file, callable.localCalls, depth + 1)
      if (!callable.evidence.some(isFeature) && !nestedEvidence) continue
      reachesKit = true
      evidence.push(...locateEvidence(file.source.path, callable.evidence))
      links.push({ from: caller.source.path, line: call.line, to: file.source.path, export: call.exportName,
        declaration_line: callable.line })
      sources.set(file.source.path, file.sha256)
    }
    return reachesKit
  }

  visit(root, calls, 1)
  if (steps > maxLinks || !links.length) return
  return { evidence, links: links.reverse(), sources: [...sources].map(([file, sha256]) => ({ file, sha256 })) }
}
