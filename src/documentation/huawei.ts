const HUAWEI_ORIGIN = "https://developer.huawei.com"
export const HUAWEI_INDEX_URL = HUAWEI_ORIGIN + "/config/llms.txt"
const INDEX_PATH = /^\/consumer\/(?:cn|en)\/llms\/docs-[a-z0-9-]+\.txt$/i
const ARTICLE_PATH = /^\/consumer\/(?:cn|en)\/doc\/(?:[a-z0-9_-]+\/)+[a-z0-9_~-]+(?:\.[a-z0-9_~-]+)*\.md$/i
const MAX_SECTION_BYTES = 6 * 1024 * 1024
const MAX_ARTICLE_BYTES = 2 * 1024 * 1024

type HuaweiResourceKind = "index" | "document"

export interface HuaweiIndexEntry {
  title: string
  url: string
  description: string
  kind: HuaweiResourceKind
}

interface Validators {
  etag?: string
  lastModified?: string
}

interface FetchOptions extends Validators {
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
}

type HuaweiResponse = ({ url: string } & Validators) & (
  | { status: "ok"; text: string; title?: string }
  | { status: "not_modified" }
)

function allowedUrl(value: string | URL): URL | undefined {
  try {
    const url = new URL(value)
    if (url.origin === HUAWEI_ORIGIN && !url.username && !url.password && !/[?#]/.test(url.href)) {
      return url
    }
  } catch {
    // Invalid index links are skipped.
  }
}

export function huaweiResourceKind(value: string | URL): HuaweiResourceKind | undefined {
  const url = allowedUrl(value)
  if (!url) return
  if (url.href === HUAWEI_INDEX_URL || INDEX_PATH.test(url.pathname)) return "index"
  if (ARTICLE_PATH.test(url.pathname)) return "document"
}

/** Huawei publishes root-to-section links and section-to-article links. */
export function parseHuaweiIndex(text: string, baseUrl: string): HuaweiIndexEntry[] {
  if (huaweiResourceKind(baseUrl) !== "index") return []
  const expected = new URL(baseUrl).href === HUAWEI_INDEX_URL ? "index" : "document"
  const entries = new Map<string, HuaweiIndexEntry>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*[-*]\s+\[(.+?)\]\(\s*(?:<([^<>\s]+)>|([^()\s]+))\s*\)\s*(?:[:：]\s*(.*))?$/.exec(line)
    if (!match) continue
    const title = match[1].trim()
    const description = (match[4] ?? "").trim()
    let target: URL
    try {
      target = new URL(match[2] ?? match[3], baseUrl)
    } catch {
      continue
    }
    if (!title || huaweiResourceKind(target) !== expected || target.href === HUAWEI_INDEX_URL || entries.has(target.href)) continue
    entries.set(target.href, { title, description, url: target.href, kind: expected })
  }
  return [...entries.values()]
}

export class HuaweiFetchError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = "HuaweiFetchError"
  }
}

async function readText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new HuaweiFetchError("Empty Huawei documentation response")
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0
  let text = ""
  try {
    if (Number(response.headers.get("content-length")) > maxBytes) {
      throw new HuaweiFetchError("Huawei documentation response exceeds its size limit")
    }
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      size += chunk.value.byteLength
      if (size > maxBytes) throw new HuaweiFetchError("Huawei documentation response exceeds its size limit")
      text += decoder.decode(chunk.value, { stream: true })
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

export async function fetchHuaweiResource(value: string, options: FetchOptions = {}): Promise<HuaweiResponse> {
  const kind = huaweiResourceKind(value)
  if (!kind) throw new HuaweiFetchError("Unsupported Huawei documentation URL")
  const fetcher = options.fetch ?? globalThis.fetch
  let url = new URL(value)
  const headers = new Headers({ accept: "text/markdown, text/plain;q=0.9" })
  if (options.etag) headers.set("if-none-match", options.etag)
  if (options.lastModified) headers.set("if-modified-since", options.lastModified)

  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetcher(url.href, { headers, signal: options.signal, redirect: "manual" })
    const observed = response.url ? allowedUrl(response.url) : url
    if (observed?.href !== url.href) {
      await response.body?.cancel().catch(() => {})
      throw new HuaweiFetchError("Unexpected Huawei documentation response URL")
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel().catch(() => {})
      const location = response.headers.get("location")
      if (!location || redirects === 3) throw new HuaweiFetchError("Invalid Huawei documentation redirect")
      const next = new URL(location, url)
      if (huaweiResourceKind(next) !== kind
        || (url.href === HUAWEI_INDEX_URL) !== (next.href === HUAWEI_INDEX_URL)) {
        throw new HuaweiFetchError("Huawei documentation redirect leaves its allowed paths")
      }
      url = next
      continue
    }

    const metadata = {
      url: url.href,
      etag: response.headers.get("etag") ?? undefined,
      lastModified: response.headers.get("last-modified") ?? undefined,
    }
    if (response.status === 304 && (options.etag || options.lastModified)) {
      return { status: "not_modified", ...metadata }
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      throw new HuaweiFetchError(`Huawei documentation returned HTTP ${response.status}`, response.status)
    }
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
    if (mime !== "text/plain" && mime !== "text/markdown") {
      await response.body?.cancel().catch(() => {})
      throw new HuaweiFetchError("Huawei documentation response is not plain text or Markdown")
    }
    const text = await readText(response, kind === "index" ? MAX_SECTION_BYTES : MAX_ARTICLE_BYTES)
    const title = /^\s*#[ \t]+([^\r\n]+)\r?\n/.exec(text)?.[1].trim()
    if (!title || (kind === "document" && !/\r?\n\s*\S/.test(text.trim()))
      || (kind === "index" && !parseHuaweiIndex(text, url.href).length)) {
      throw new HuaweiFetchError("Unexpected Huawei documentation format")
    }
    return { status: "ok", ...metadata, text, title }
  }
  throw new HuaweiFetchError("Too many Huawei documentation redirects")
}
