import { createHash, randomUUID } from "node:crypto"
import { dirname, join, resolve } from "node:path"
import { homedir } from "node:os"
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import { arkUIListChecks } from "./arkui-list.js"
import type { WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { regularText } from "./recipes/corpus.js"

const DAY = 86_400_000

export function requestedScenarios(task: string) {
  const required = arkUIListChecks(task)
  return (["search", "filter", "add"] as const).filter(key => required?.[key])
}

// An outcome is historical evidence for one exact recommendation. It is
// separate from user preferences and must never turn into a routing vote.
export async function outcomeLocation(workspace: string, sdk: WorkspaceSdk, task: string, kits: readonly string[], catalog = "bundled") {
  const days = Number(process.env.VERIKIT_FEEDBACK_MAX_AGE_DAYS || 90)
  if ((process.env.VERIKIT_FEEDBACK || "workspace") !== "workspace" || !Number.isInteger(days) || days < 1 || days > 3650 ||
      !task.trim() || task.length > 16000 || sdk.status !== "resolved" || !sdk.apiVersion || sdk.products?.length ||
      !kits.length || kits.length > 5 || new Set(kits).size !== kits.length ||
      !kits.every(kit => kit.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(kit))) return
  const scenarios = requestedScenarios(task.trim())
  if (scenarios.length !== 1) return
  const directory = await realpath(sdk.workspaceRoot ?? resolve(workspace)).catch(() => undefined)
  if (!directory) return
  const sorted = [...kits].sort()
  const scope = JSON.stringify([directory, catalog, sdk.sdkVersion, sdk.apiVersion, sdk.runtimeOS, sdk.product,
    sdk.compileApi, sdk.targetApi, sdk.compatibleApi, sdk.compileSdkVersion, sdk.targetSdkVersion, sdk.compatibleSdkVersion,
    task.trim(), sorted])
  const key = createHash("sha256").update(scope).digest("hex")
  const storage = process.env.VERIKIT_FEEDBACK_DIR || join(homedir(), ".verikit", "feedback")
  return { path: resolve(storage, "outcomes", "v1", key + ".json"), kits: sorted,
    scenario: scenarios[0], maxAge: Math.min(days, 90) * DAY }
}

type Location = NonNullable<Awaited<ReturnType<typeof outcomeLocation>>>
type Evidence = { scenario: string; checks: number }

function valid(evidence: Evidence, location: Location) {
  return evidence?.scenario === location.scenario &&
    Number.isSafeInteger(evidence.checks) && evidence.checks >= location.kits.length && evidence.checks <= 10000
}

export async function saveOutcome(location: Location, evidence?: Evidence) {
  const dir = dirname(location.path)
  const temp = join(dir, "." + randomUUID() + ".tmp")
  try {
    // A failed rerun with recording enabled supersedes a previous pass.
    if (!evidence) {
      await rm(location.path, { force: true })
      return "cleared"
    }
    if (!valid(evidence, location)) return "unavailable"
    const at = Date.now()
    const record = { version: 1, kits: location.kits, at, expires: at + location.maxAge, scenario: evidence.scenario, checks: evidence.checks }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 })
    await rename(temp, location.path)
    return "recorded"
  } catch {
    return "unavailable"
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

export async function verifiedOutcome(workspace: string, sdk: WorkspaceSdk, task: string, kits: readonly string[], catalog = "bundled") {
  const location = await outcomeLocation(workspace, sdk, task, kits, catalog)
  if (!location) return
  try {
    const text = await regularText(location.path, 2048)
    if (!text) return
    const item = JSON.parse(text)
    const now = Date.now()
    if (item?.version !== 1 || JSON.stringify(item.kits) !== JSON.stringify(location.kits) ||
        !Number.isSafeInteger(item.at) || !Number.isSafeInteger(item.expires) || item.at > now ||
        item.expires > item.at + 90 * DAY || now >= Math.min(item.expires, item.at + location.maxAge) || !valid(item, location)) return
    return { status: "verified", verified_at: new Date(item.at).toISOString(), scenario: item.scenario,
      kits: location.kits, checks: item.checks }
  } catch {
    // An unreadable or malformed entry cannot endorse a recommendation.
  }
}
