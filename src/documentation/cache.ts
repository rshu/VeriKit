import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

export interface CachedResource {
  url: string
  content: string
  checkedAt: number
  requestStartedAt?: number
  etag?: string
  lastModified?: string
  title?: string
}

export const documentationCacheLimits = {
  resourceBytes: 6 * 1024 * 1024,
  totalBytes: 48 * 1024 * 1024,
  entries: 128,
} as const

const RESOURCE_FILE = /^(doc-v1-[a-f0-9]{64})(\.json|\.[a-f0-9]{64}\.md)$/
const TEMP_FILE = /^doc-v1-[a-f0-9]{64}(?:\.json|\.[a-f0-9]{64}\.md)\.[a-f0-9-]{36}\.tmp$/
const TEMP_MAX_AGE_MS = 60 * 60 * 1000
const MARKDOWN_VERSIONS_PER_ENTRY = 2
const MAX_DATE_MS = 8_640_000_000_000_000
const WRITER_STAGE = /^\.cache-writer-[a-z0-9]{6}$/i
const WRITER_OWNER = /^([1-9]\d{0,9})-[a-f0-9-]{36}$/
const WRITER_STALE_MS = 60_000
const WRITER_RETRIES = 15

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

function cacheKey(url: string): string {
  return `doc-v1-${digest(url)}`
}

function validHeader(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && !/[\r\n]/.test(value))
}

function validTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE_MS
}

function isCachedResource(value: unknown): value is CachedResource & { version: 1 } {
  if (!value || typeof value !== "object") return false
  const entry = value as Record<string, unknown>
  return entry.version === 1
    && typeof entry.url === "string" && entry.url.length > 0
    && typeof entry.content === "string" && entry.content.length > 0
    && validTimestamp(entry.checkedAt)
    && (entry.requestStartedAt === undefined || validTimestamp(entry.requestStartedAt))
    && validHeader(entry.etag) && validHeader(entry.lastModified)
    && (entry.title === undefined || typeof entry.title === "string")
}

async function readBounded(path: string): Promise<string | undefined> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size === 0 || info.size > documentationCacheLimits.resourceBytes) return
    const buffer = Buffer.allocUnsafe(info.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    // The extra byte lets us detect a change to the file size during the read.
    if (offset === info.size) return buffer.toString("utf8", 0, offset)
  } finally {
    await file.close()
  }
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o600 })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function releaseWriter(path: string, owner: string): Promise<void> {
  await rm(join(path, owner), { force: true }).catch(() => {})
  await rmdir(path).catch(() => {})
}

function writerExited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
  }
}

async function reapStaleWriter(path: string): Promise<void> {
  const info = await lstat(path).catch(() => undefined)
  if (!info?.isDirectory()) return
  const owners = await readdir(path).catch(() => [])
  if (!owners.length) await rmdir(path).catch(() => {})
  if (owners.length !== 1) return
  const owner = owners[0]
  const match = WRITER_OWNER.exec(owner)
  if (!match) return
  const marker = await lstat(join(path, owner)).catch(() => undefined)
  if (marker?.isFile() && Date.now() - marker.mtimeMs > WRITER_STALE_MS && writerExited(Number(match[1]))) {
    await releaseWriter(path, owner)
  }
}

async function lockCacheWrites(directory: string): Promise<(() => Promise<void>) | undefined> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(directory, ".cache-writer-"))
  const lock = join(directory, ".cache-writer")
  const owner = `${process.pid}-${randomUUID()}`
  try {
    await writeFile(join(stage, owner), "", { flag: "wx", mode: 0o600 })
    for (let attempt = 0; attempt <= WRITER_RETRIES; attempt++) {
      try {
        // Install a nonempty directory atomically. Cleanup can only remove
        // its own marker and cannot displace a newly installed writer.
        await rename(stage, lock)
        return () => releaseWriter(lock, owner)
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      }
      await reapStaleWriter(lock)
      if (attempt < WRITER_RETRIES) await delay(20)
    }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}

interface CacheFile {
  path: string
  size: number
  modified: number
}

interface CacheGroup {
  key: string
  metadata?: CacheFile
  markdown: CacheFile[]
}

/** The caller supplies canonical URLs and decides when cached resources are fresh. */
export class DocumentationCache {
  private readonly directory: string

  constructor(directory: string) {
    this.directory = resolve(directory)
  }

  async read(url: string): Promise<CachedResource | undefined> {
    try {
      const raw = await readBounded(join(this.directory, `${cacheKey(url)}.json`))
      if (!raw) return
      const entry: unknown = JSON.parse(raw)
      if (!isCachedResource(entry) || entry.url !== url) return
      const { version: _version, ...resource } = entry
      return resource
    } catch {
      // A missing, corrupt, or inaccessible file is a cache miss.
    }
  }

  async write(resource: CachedResource, ifMatching?: CachedResource): Promise<CachedResource | undefined> {
    const entry = { version: 1, ...resource }
    if (!isCachedResource(entry)) return
    try {
      const encoded = JSON.stringify(entry)
      if (Buffer.byteLength(encoded) > documentationCacheLimits.resourceBytes) return
      const unlock = await lockCacheWrites(this.directory)
      if (!unlock) return
      try {
        const previous = await this.read(resource.url)
        if (ifMatching) {
          // A 304 only validates the representation used to make the request.
          if (!previous || previous.checkedAt !== ifMatching.checkedAt
            || previous.requestStartedAt !== ifMatching.requestStartedAt
            || previous.etag !== ifMatching.etag || previous.lastModified !== ifMatching.lastModified
            || previous.content !== ifMatching.content || previous.checkedAt > resource.checkedAt) return previous
        } else if (previous) {
          // An earlier HTTP request can finish after a newer one. When their
          // recorded start times tie, keep the first body already committed.
          const superseded = resource.requestStartedAt === undefined
            ? previous.checkedAt > resource.checkedAt
            : (previous.requestStartedAt ?? previous.checkedAt) >= resource.requestStartedAt
          if (superseded) return previous
        }
        const key = cacheKey(resource.url)
        await atomicWrite(join(this.directory, `${key}.json`), encoded)
        await this.prune(key)
        return resource
      } finally {
        await unlock()
      }
    } catch {
      // A disk failure must not discard a successful documentation fetch.
    }
  }

  async exposeMarkdown(resource: CachedResource): Promise<string | undefined> {
    const cached = await this.read(resource.url)
    if (!cached || cached.content !== resource.content) return
    const key = cacheKey(resource.url)
    const path = join(this.directory, `${key}.${digest(cached.content)}.md`)
    try {
      if (await readBounded(path).catch(() => undefined) === cached.content) return path
      const unlock = await lockCacheWrites(this.directory)
      if (!unlock) return
      try {
        if ((await this.read(resource.url))?.content !== resource.content) return
        if (await readBounded(path).catch(() => undefined) !== cached.content) {
          await atomicWrite(path, cached.content)
          await this.prune(key, path)
        }
        return path
      } finally {
        await unlock()
      }
    } catch {
      // The caller can still provide the official URL or the bundled document.
    }
  }

  private async prune(preserveKey: string, preserveMarkdown?: string): Promise<void> {
    const groups = new Map<string, CacheGroup>()
    const entries = await readdir(this.directory, { withFileTypes: true })
    await Promise.all(entries.map(async entry => {
      const path = join(this.directory, entry.name)
      if (entry.isDirectory() && WRITER_STAGE.test(entry.name)) {
        const info = await lstat(path).catch(() => undefined)
        if (info?.isDirectory() && Date.now() - info.mtimeMs > TEMP_MAX_AGE_MS) {
          await rm(path, { recursive: true, force: true }).catch(() => {})
        }
      }
      if (!entry.isFile()) return
      const match = RESOURCE_FILE.exec(entry.name)
      if (!match && !TEMP_FILE.test(entry.name)) return
      const info = await lstat(path).catch(() => undefined)
      if (!info?.isFile()) return
      if (!match) {
        if (Date.now() - info.mtimeMs > TEMP_MAX_AGE_MS) await rm(path, { force: true }).catch(() => {})
        return
      }
      const [, key, extension] = match
      let group = groups.get(key)
      if (!group) {
        group = { key, markdown: [] }
        groups.set(key, group)
      }
      const file = { path, size: info.size, modified: info.mtimeMs }
      if (extension === ".json") group.metadata = file
      else group.markdown.push(file)
    }))

    const retained: { key: string; metadata: CacheFile; markdown: CacheFile[]; bytes: number }[] = []
    for (const group of groups.values()) {
      if (!group.metadata) {
        // Another process may have installed the JSON since the directory read.
        const metadata = await lstat(join(this.directory, `${group.key}.json`)).catch(() => undefined)
        if (!metadata?.isFile()) {
          await Promise.all(group.markdown.map(file => rm(file.path, { force: true }).catch(() => {})))
        }
        continue
      }
      group.markdown.sort((a, b) => {
        if (a.path === preserveMarkdown) return -1
        if (b.path === preserveMarkdown) return 1
        return b.modified - a.modified || a.path.localeCompare(b.path)
      })
      const markdown = group.markdown.slice(0, MARKDOWN_VERSIONS_PER_ENTRY)
      await Promise.all(group.markdown.slice(MARKDOWN_VERSIONS_PER_ENTRY).map(async file => {
        try {
          await rm(file.path, { force: true })
        } catch {
          markdown.push(file)
        }
      }))
      const bytes = group.metadata.size + markdown.reduce((total, file) => total + file.size, 0)
      retained.push({ key: group.key, metadata: group.metadata, markdown, bytes })
    }

    let bytes = retained.reduce((total, group) => total + group.bytes, 0)
    let count = retained.length
    retained.sort((a, b) => a.metadata.modified - b.metadata.modified || a.key.localeCompare(b.key))
    for (const group of retained) {
      if (count <= documentationCacheLimits.entries && bytes <= documentationCacheLimits.totalBytes) break
      if (group.key === preserveKey) continue
      try {
        await rm(group.metadata.path, { force: true })
        count--
        bytes -= group.metadata.size
        for (const file of group.markdown) {
          await rm(file.path, { force: true }).then(() => { bytes -= file.size }).catch(() => {})
        }
      } catch {
        // Try the next entry if another process has this file open.
      }
    }
  }
}
