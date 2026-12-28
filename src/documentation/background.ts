import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { huaweiResourceKind } from "./huawei.js"
import { type KitBuildTarget } from "./kit-build.js"
import { normalizeApiVersion } from "./workspace-sdk.js"

export interface BackgroundRefreshJob {
  directory: string
  kit: string
  target: KitBuildTarget
  urls: string[]
  // On a cold cache, pass public catalog row numbers instead of a user task.
  referenceIndices?: number[]
}

const KIT = /^[a-z0-9][a-z0-9-]{0,63}$/
const LABEL = /^[a-z0-9][a-z0-9_.-]{0,63}$/i
const TOKEN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const MARKER = /^(queued|running|cooldown)-([a-f0-9-]{36})\.json$/
const SCOPE = /^[a-f0-9]{64}$/
const MAX_URLS = 3
const MAX_PAYLOAD_BYTES = 8192
const WORKER_TIMEOUT_MS = 15_000
const QUEUE_LIFETIME_MS = WORKER_TIMEOUT_MS + 5_000
const REFRESH_QUIET_MS = 60_000
const CLOCK_SKEW_MS = 5_000
const MAX_DISCOVERIES = 3
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"])
const RENAME_RETRIES = 6
const REMOVE_RETRY = { maxRetries: 5, retryDelay: 20 } as const

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function normalizeJob(value: unknown): BackgroundRefreshJob | undefined {
  if (!object(value)) return
  const { directory, kit, target, urls, referenceIndices } = value
  if (typeof directory !== "string" || !directory || directory.includes("\0") ||
    typeof kit !== "string" || !KIT.test(kit) || !object(target) || !Array.isArray(urls) ||
    urls.length > MAX_URLS || !urls.every(url =>
      typeof url === "string" && huaweiResourceKind(url) === "document")) return

  if (!urls.length) {
    if (!Array.isArray(referenceIndices) || !referenceIndices.length || referenceIndices.length > MAX_URLS ||
      !referenceIndices.every(index => Number.isSafeInteger(index) && index >= 0 && index < 100_000)) return
  } else if (referenceIndices !== undefined) return

  const { runtime, product } = target
  if (runtime !== undefined && (typeof runtime !== "string" || !LABEL.test(runtime))) return
  if (product !== undefined && (typeof product !== "string" || !LABEL.test(product))) return
  const api = normalizeApiVersion(target.api)
  const minApi = normalizeApiVersion(target.minApi)
  const compileApi = normalizeApiVersion(target.compileApi)
  const targetApi = normalizeApiVersion(target.targetApi)
  if (!api || (target.minApi !== undefined && !minApi) || (target.compileApi !== undefined && !compileApi) ||
    (target.targetApi !== undefined && !targetApi)) return

  return {
    directory: resolve(directory), kit, target: { api, minApi, runtime, product, compileApi, targetApi },
    urls: [...new Set(urls.map(url => new URL(url).href))],
    ...(Array.isArray(referenceIndices) ? { referenceIndices: [...new Set(referenceIndices)] } : {}),
  }
}

function leasePaths(job: BackgroundRefreshJob) {
  const store = join(job.directory, "background-refresh", "v1")
  const key = createHash("sha256").update(JSON.stringify([job.kit, job.target])).digest("hex")
  return { store, scope: join(store, key) }
}

function liveSince(modified: number, lifetime: number) {
  const age = Date.now() - modified
  // Filesystem timestamps (e.g. NTFS/APFS sub-millisecond mtimeMs or Windows
  // timer ticks) can sit slightly ahead of integer Date.now() on fresh writes.
  return age >= -CLOCK_SKEW_MS && age < lifetime
}

async function renameFile(source: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, target)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ""
      if (attempt >= RENAME_RETRIES || !RETRYABLE_RENAME.has(code)) throw error
      await new Promise(done => setTimeout(done, 15 * (attempt + 1)))
    }
  }
}

async function removeMarker(scope: string, marker: string): Promise<void> {
  await rm(join(scope, marker), { force: true, ...REMOVE_RETRY }).catch(() => {})
  await rmdir(scope).catch(() => {})
}

async function leaseAvailable(scope: string): Promise<boolean> {
  const directory = await lstat(scope).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!directory) return true
  if (!directory.isDirectory()) return false
  const markers = await readdir(scope).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return []
  })
  for (const marker of markers) {
    const match = MARKER.exec(marker)
    if (!match) return false
    const info = await lstat(join(scope, marker)).catch(() => undefined)
    if (info?.isFile() && liveSince(info.mtimeMs, match[1] === "queued" ? QUEUE_LIFETIME_MS : REFRESH_QUIET_MS)) return false
    await removeMarker(scope, marker)
  }
  if (!markers.length) await rmdir(scope).catch(() => {})
  return true
}

// Only a successfully published projection can release a Kit's cooldown for
// a different primary topic. Keep the active lease exclusive across topics.
// The small list contains public manifest row numbers, never user text.
async function nextTopic(scope: string, index: number | undefined) {
  if (index === undefined || !(await lstat(scope)).isDirectory()) return
  const entries = await readdir(scope)
  const marker = entries[0]
  if (entries.length !== 1 || MARKER.exec(marker)?.[1] !== "cooldown") return
  const path = join(scope, marker)
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_PAYLOAD_BYTES || !liveSince(info.mtimeMs, REFRESH_QUIET_MS)) return
  const { topics } = JSON.parse(await readFile(path, "utf8"))
  if (!Array.isArray(topics) || !topics.length || topics.length >= MAX_DISCOVERIES || topics.includes(index) ||
      !topics.every(id => Number.isSafeInteger(id) && id >= 0 && id < 100_000)) return
  return { marker, topics }
}

async function installLease(store: string, scope: string, marker: string, payload: string, previous?: string): Promise<void> {
  const stage = await mkdtemp(join(store, ".stage-"))
  try {
    await writeFile(join(stage, marker), payload, { flag: "wx", mode: 0o600 })
    if (previous) {
      // Claim the previous cooldown exclusively with O_EXCL/CREATE_NEW; on
      // Windows concurrent renames of the same file can otherwise both succeed.
      // Keep a marker in the directory throughout the exchange.
      const claim = join(scope, previous.replace("cooldown-", "running-"))
      await writeFile(claim, "", { flag: "wx", mode: 0o600 })
      try {
        await renameFile(join(scope, previous), join(stage, previous))
        await renameFile(join(stage, marker), join(scope, marker))
      } finally {
        await rm(claim, { force: true, ...REMOVE_RETRY }).catch(() => {})
      }
      return
    }
    // A nonempty fixed directory cannot be replaced. Reclaiming an old lease
    // removes only its unique marker, so it cannot erase a new reservation.
    await rename(stage, scope)
  } finally {
    await rm(stage, { recursive: true, force: true, ...REMOVE_RETRY }).catch(() => {})
  }
}

export async function queueDocumentationRefresh(entrypoint: string, job: BackgroundRefreshJob): Promise<boolean> {
  try {
    const normalized = normalizeJob(job)
    if (!normalized) return false
    const token = randomUUID()
    const { store, scope } = leasePaths(normalized)
    const available = await leaseAvailable(scope)
    const previous = available ? undefined : await nextTopic(scope, normalized.referenceIndices?.[0])
    if (!available && !previous) return false
    const payload = JSON.stringify({ ...normalized, token, previousTopics: previous?.topics })
    if (Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) return false
    await mkdir(store, { recursive: true, mode: 0o700 })
    if (!(await lstat(store)).isDirectory()) return false
    const marker = `queued-${token}.json`
    await installLease(store, scope, marker, payload, previous?.marker)
    try {
      const child = spawn(process.execPath, [entrypoint, "__refresh-docs", payload], {
        detached: true, stdio: "ignore", windowsHide: true,
      })
      child.unref()
      const started = await new Promise<boolean>(done => {
        child.once("spawn", () => done(true))
        child.once("error", () => done(false))
      })
      if (started) return true
    } catch {
      // If spawning fails, let a later request retry the lease immediately.
    }
    await removeMarker(scope, marker)
  } catch {
    // Cache and lease errors must not block the interactive route.
  }
  return false
}

export async function runDocumentationRefresh(
  payload: string, refresh: (job: BackgroundRefreshJob) => Promise<void | boolean>,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  let started = false
  try {
    if (typeof payload !== "string" || Buffer.byteLength(payload) > MAX_PAYLOAD_BYTES) return
    const parsed: unknown = JSON.parse(payload)
    const job = normalizeJob(parsed)
    if (!job || !object(parsed) || typeof parsed.token !== "string" || !TOKEN.test(parsed.token)) return
    timeout = setTimeout(() => process.exit(0), WORKER_TIMEOUT_MS)
    const { store, scope } = leasePaths(job)
    if (!(await lstat(scope)).isDirectory()) return
    const queued = join(scope, `queued-${parsed.token}.json`)
    const running = join(scope, `running-${parsed.token}.json`)
    const info = await lstat(queued)
    if (!info.isFile() || info.size !== Buffer.byteLength(payload) || !liveSince(info.mtimeMs, QUEUE_LIFETIME_MS) ||
      await readFile(queued, "utf8") !== payload) return
    // Only a detached child holding the pending lease may start the refresh.
    await renameFile(queued, running)
    started = true
    let published = false
    try {
      published = await refresh(job) === true
    } finally {
      const now = new Date()
      await utimes(running, now, now)
      const cooldown = join(scope, `cooldown-${parsed.token}.json`)
      if (published && job.referenceIndices) {
        const prior = Array.isArray(parsed.previousTopics) ? parsed.previousTopics : []
        await writeFile(cooldown, JSON.stringify({ ...parsed, topics: [...prior, job.referenceIndices[0]] }),
          { flag: "wx", mode: 0o600 })
        await rm(running, REMOVE_RETRY)
      } else await renameFile(running, cooldown)
      // Prune expired leases on the detached path to keep the state bounded.
      const entries = await readdir(store, { withFileTypes: true })
      await Promise.allSettled(entries.filter(entry => entry.isDirectory()).map(async ({ name }) => {
        const path = join(store, name)
        if (SCOPE.test(name) && path !== scope) await leaseAvailable(path)
        if (/^\.stage-[a-z0-9]{6}$/i.test(name) && !liveSince((await lstat(path)).mtimeMs, REFRESH_QUIET_MS)) {
          await rm(path, { recursive: true, force: true })
        }
      }))
    }
  } catch {
    // The worker has no output contract and refresh failures preserve the Kit.
  } finally {
    // Let a completed worker exit naturally, while still capping its lifetime
    // if a provider or open handle keeps the child alive after completion.
    if (started) timeout?.unref()
    else clearTimeout(timeout)
  }
}
