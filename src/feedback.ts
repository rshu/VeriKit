import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { normalizeApiVersion, type WorkspaceSdk } from "./documentation/workspace-sdk.js"

const RECORD_NAME = /^[a-f0-9]{64}\.json$/
const KIT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_BYTES = 2048
const MAX_SIMILAR_RECORDS = 64

export type FeedbackMatch = "exact" | "similar"
interface FeedbackChoice { kits: string[]; match: FeedbackMatch }
interface FeedbackLocation { path: string; scope: string; similar: boolean }

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function normalizeFeedbackTask(task: string): string {
  return task.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ").replace(/[.!?。！？]+$/u, "").trimEnd()
}

export function decodeFeedbackTask(task: string): string | undefined {
  try {
    const decoded = JSON.parse(task)
    if (typeof decoded === "string" && JSON.stringify(decoded) === task) return decoded.trim() || undefined
  } catch {
    // Ordinary quoted prose and incomplete strings have no alternate spelling.
  }
}

export function feedbackTokens(task: string): string[] {
  const text = task.replace(/(?:^|\s)please,?(?=\s|$)/gu, " ")
  return text.match(/[\p{L}\p{M}\p{N}]+|[^\s]/gu) ?? []
}

export async function feedbackLocation(workspace: string, sdk: WorkspaceSdk, catalog: string, task: string,
  terms: readonly string[], hasNegation: boolean): Promise<FeedbackLocation | undefined> {
  const wordCount = terms.filter(term => /[\p{L}\p{N}]/u.test(term)).length
  if (process.env.VERIKIT_FEEDBACK === "off" || sdk.status === "ambiguous" || task.length > 16_000 || !wordCount) return
  const directory = await realpath(sdk.workspaceRoot ?? resolve(workspace)).catch(() => undefined)
  if (!directory) return
  const fingerprint = digest(JSON.stringify([directory, catalog, sdk.status, sdk.sdkVersion, sdk.runtimeOS,
    normalizeApiVersion(sdk.compileSdkVersion), normalizeApiVersion(sdk.targetSdkVersion), normalizeApiVersion(sdk.compatibleSdkVersion),
    sdk.product, sdk.products?.slice().sort()]))
  const normalized = normalizeFeedbackTask(task)
  const exact = digest(normalized)
  const similar = wordCount >= 4 && !hasNegation
  // Keep the ordered request tokens, including short words, units, and direction.
  const group = similar ? digest(JSON.stringify(terms)) : exact
  const storage = process.env.VERIKIT_FEEDBACK_DIR || join(homedir(), ".verikit", "feedback")
  return { path: resolve(storage, "v1", fingerprint, group, `${exact}.json`), scope: fingerprint, similar }
}

export async function recordFeedback(location: FeedbackLocation | undefined, kits: string[]): Promise<boolean> {
  if (!location) return false
  const data = JSON.stringify({ version: 1, kits })
  if (Buffer.byteLength(data) > MAX_BYTES) return false
  const directory = dirname(location.path)
  const staging = join(directory, `.${randomUUID()}.tmp`)
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(staging, data, { flag: "wx", mode: 0o600 })
    await rename(staging, location.path)
    return true
  } catch {
    return false
  } finally {
    await rm(staging, { force: true }).catch(() => {})
  }
}

async function readKits(path: string): Promise<string[] | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_BYTES) return
      const bytes = Buffer.alloc(MAX_BYTES + 1)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      if (bytesRead > MAX_BYTES) return
      const value = JSON.parse(bytes.toString("utf8", 0, bytesRead))
      const kits = value?.kits
      if (value?.version === 1 && Array.isArray(kits) && kits.length <= 5 &&
        new Set(kits).size === kits.length && kits.every(kit => typeof kit === "string" && KIT_NAME.test(kit))) return kits
    } finally {
      await file.close()
    }
  } catch {
    // A bad entry is equivalent to unavailable feedback for routing.
  }
}

export async function recallFeedback(location: FeedbackLocation, accepts: (kits: string[], match: FeedbackMatch) => boolean,
  alternate?: () => Promise<FeedbackChoice | undefined>): Promise<FeedbackChoice | undefined> {
  const exact = await readKits(location.path)
  if (exact) return exact.length && accepts(exact, "exact") ? { kits: exact, match: "exact" } : undefined
  if (!location.similar) return alternate?.()
  const directory = dirname(location.path)
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files = entries.filter(entry => entry.isFile() && RECORD_NAME.test(entry.name))
  if (files.length > MAX_SIMILAR_RECORDS || files.some(entry => entry.name === basename(location.path))) return
  const candidates = await Promise.all(files.map(entry => readKits(join(directory, entry.name))))
  if (candidates.some(kits => kits === undefined)) return
  const active = candidates.filter((kits): kits is string[] => !!kits?.length)
  const first = active[0]
  if (!first) return alternate?.()
  if (active.every(kits => kits.join(",") === first.join(",")) && accepts(first, "similar")) {
    return { kits: first, match: "similar" }
  }
}

export async function forgetFeedback(location: FeedbackLocation | undefined): Promise<"forgotten" | "not-found" | "unavailable"> {
  if (!location) return "unavailable"
  if (!await recallFeedback(location, () => true)) return "not-found"
  // An empty exact choice suppresses re-matching this task from similar records.
  return await recordFeedback(location, []) ? "forgotten" : "unavailable"
}
