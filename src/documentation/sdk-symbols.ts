import { isAbsolute, join } from "node:path"
import { readdir, realpath, stat } from "node:fs/promises"
import { lex } from "../recipes/evidence.js"
import { regularText } from "../recipes/corpus.js"
import { exceedsApi } from "./api-compatibility.js"
import { normalizeApiVersion, type WorkspaceSdk } from "./workspace-sdk.js"

const declarationCache = new Map<string, { mtimeMs: number; content: string }>()
const MAX_DECLARATION_CACHE = 128

async function exactSdk(sdkRoot: string, sdk: WorkspaceSdk) {
  if (!sdkRoot || !isAbsolute(sdkRoot) || sdk.status !== "resolved" || !sdk.sdkVersion) return
  const root = await realpath(sdkRoot).catch(() => undefined)
  if (!root) return
  for (const path of [root, join(root, "ets")]) {
    const raw = await regularText(join(path, "oh-uni-package.json"), 8192).catch(() => undefined)
    if (!raw) continue
    try {
      const meta = JSON.parse(raw)
      const api = normalizeApiVersion(meta.apiVersion)
      if (!api || meta.path && meta.path !== "ets") continue
      const installed = Number.parseInt(api) >= 26 ? normalizeApiVersion(meta.platformVersion ?? meta.apiVersion) : api
      if (installed === sdk.sdkVersion && Number.parseInt(api) === Number.parseInt(installed)) return path
    } catch { /* An invalid descriptor cannot establish compatibility. */ }
  }
}

async function declaration(root: string, dir: "api" | "kits", name: string) {
  if (!/^@(?:kit|ohos|system|hms)(?:\.\w+)+$/.test(name)) return
  const path = join(root, dir, name + ".d.ts")
  if (await realpath(path).catch(() => "") !== path) return
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) return
  const cached = declarationCache.get(path)
  if (cached && cached.mtimeMs === info.mtimeMs) return cached.content
  const content = await regularText(path, 2048 * 1024).catch(() => undefined)
  if (content !== undefined) {
    if (declarationCache.size >= MAX_DECLARATION_CACHE) {
      declarationCache.delete(declarationCache.keys().next().value!)
    }
    declarationCache.set(path, { mtimeMs: info.mtimeMs, content })
  }
  return content
}

function exportedNames(source: string) {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
  if (/\bexport\s+(?!\{)/.test(code)) return
  const names = new Set<string>()
  for (const [, list] of code.matchAll(/\bexport\s*\{([^{}]+)\}/g)) {
    for (const item of list.split(",")) {
      const name = item.trim().split(/\s+as\s+/).at(-1)!
      if (!name) continue
      if (!/^[a-zA-Z_$][\w$]*$/.test(name)) return
      names.add(name)
    }
  }
  if (names.size) return names
}

export async function kitExports(sdkRoot: string, module: string, sdk: WorkspaceSdk): Promise<ReadonlySet<string> | undefined> {
  if (!/^@kit\.\w+$/.test(module)) return
  const root = await exactSdk(sdkRoot, sdk)
  const content = root && await declaration(root, "kits", module)
  return content ? exportedNames(content) : undefined
}

function signatures(source: string, receiver: string, qualified: string, sdk: WorkspaceSdk) {
  const chain = qualified.split(".")
  const member = chain.pop()!
  const tokens = lex(source)
  const scope: ({ kind: "namespace" | "type" | "enum"; name: string } | undefined)[] = []
  const allowedFunctions = new Set<number>()
  const allowedMembers = new Set<number>()
  const allowedEnums = new Set<number>()
  let exported = false
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind === "quoted" || token.kind === "literal") continue
    if (token.value === "{") {
      // Find declaration keyword (`namespace`, `interface`, `class`, `enum`) before optional generics/extends/implements.
      let container: { kind: "namespace" | "type" | "enum"; name: string } | undefined
      for (let back = i - 1; back >= Math.max(0, i - 12); back--) {
        const kw = tokens[back]?.value
        if (kw === ";" || kw === "{" || kw === "}") break
        if (kw === "namespace" && tokens[back + 1]?.kind === "name") {
          container = { kind: "namespace", name: tokens[back + 1].value }
          break
        }
        if ((kw === "interface" || kw === "class") && tokens[back + 1]?.kind === "name") {
          container = { kind: "type", name: tokens[back + 1].value }
          break
        }
        if (kw === "enum" && tokens[back + 1]?.kind === "name") {
          const enumName = tokens[back + 1].value
          if (enumName === member && scope[0]?.kind === "namespace" && scope[0].name === receiver &&
              scope.length === chain.length + 1 && chain.every((part, index) => part === scope[index + 1]?.name)) {
            allowedEnums.add(tokens[back].offset)
          }
          container = { kind: "enum", name: enumName }
          break
        }
      }
      scope.push(container)
    } else if (token.value === "}") scope.pop()
    else if (!scope.length && token.value === "export" && tokens[i + 1]?.value === "default" && tokens[i + 2]?.value === receiver) {
      exported = true
    } else if (!scope.length && token.value === "export" && tokens[i + 1]?.value === "{") {
      for (let k = i + 2; k < Math.min(tokens.length, i + 40) && tokens[k].value !== "}"; k++) {
        if (tokens[k].value === receiver) exported = true
      }
    } else if (token.value === "function" && scope[0]?.kind === "namespace" && scope[0].name === receiver &&
      scope.length === chain.length + 1 && chain.every((part, index) => part === scope[index + 1]?.name)) {
      allowedFunctions.add(token.offset)
    } else if (token.kind === "name" && token.value === member && tokens[i + 1]?.value === "(") {
      const top = scope.at(-1)
      if (top?.kind === "type") {
        // Match either top-level `interface/class Receiver { member(...) }` or
        // nested `namespace ns { interface Type { member(...) } }` via `Type.member` or `ns.Type.member`.
        const matchDirectType = chain.length === 0 && top.name === receiver
        const matchQualifiedType = scope[0]?.name === receiver && scope.length === chain.length + 1 &&
          chain.every((part, index) => part === scope[index + 1]?.name)
        if (matchDirectType || matchQualifiedType) allowedMembers.add(token.offset)
      }
    } else if (token.kind === "name" && token.value === member && scope.at(-1)?.kind === "enum") {
      const top = scope.at(-1)!
      const matchDirectEnum = chain.length === 0 && top.name === receiver
      const matchQualifiedEnum = scope[0]?.name === receiver && scope.length === chain.length + 1 &&
        chain.every((part, index) => part === scope[index + 1]?.name)
      if (matchDirectEnum || matchQualifiedEnum) allowedEnums.add(token.offset)
    }
  }
  const hasFunctions = exported && allowedFunctions.size > 0
  const hasMembers = allowedMembers.size > 0
  const hasEnums = allowedEnums.size > 0
  if (!hasFunctions && !hasMembers && !hasEnums) return []
  // Read complete, documented ArkTS function, class/interface method, or enum declarations only.
  // Do not attach the preceding declaration's @since metadata to an undocumented one.
  const rows: { signature: string; since: string; check_runtime_guards?: boolean }[] = []
  const pushRow = (doc: string, name: string, signatureText: string) => {
    if (name !== member || /@(?:systemapi|internal|deprecated)\b/i.test(doc)) return
    const since = normalizeApiVersion(doc.match(/@since\s+([\d.]+)/)?.[1])
    if (!since || exceedsApi(since, sdk.sdkVersion)) return
    rows.push({
      signature: signatureText.replace(/\s+/g, " ").trim(),
      since,
      ...(exceedsApi(since, normalizeApiVersion(sdk.compatibleSdkVersion)) ? { check_runtime_guards: true } : {}),
    })
  }
  if (hasFunctions) {
    const fnEntry = /\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(?:export\s+)?function\s+(\w+)\s*(\([^;{}]{1,480};)/g
    for (const match of source.matchAll(fnEntry)) {
      const [whole, doc, name, args] = match
      const offset = match.index! + whole.indexOf("function", doc.length + 5)
      if (!allowedFunctions.has(offset)) continue
      pushRow(doc, name, name + args)
    }
  }
  if (hasMembers) {
    const memberEntry = /\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(?:(?:public|readonly|static|abstract)\s+)*(\w+)\s*(\([^;{}]{1,480};)/g
    for (const match of source.matchAll(memberEntry)) {
      const [whole, doc, name, args] = match
      if (name === "function") continue
      const offset = match.index! + whole.indexOf(name, doc.length + 5)
      if (!allowedMembers.has(offset)) continue
      pushRow(doc, name, name + args)
    }
  }
  if (hasEnums) {
    const enumDecl = /\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(?:export\s+)?enum\s+(\w+)\s*\{/g
    for (const match of source.matchAll(enumDecl)) {
      const [whole, doc, name] = match
      const offset = match.index! + whole.indexOf("enum", doc.length + 5)
      if (!allowedEnums.has(offset)) continue
      pushRow(doc, name, "enum " + name)
    }
    const enumMember = /\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(\w+)\s*(?:=\s*[^,}\n]{1,64})?[,}]/g
    for (const match of source.matchAll(enumMember)) {
      const [whole, doc, name] = match
      const offset = match.index! + whole.indexOf(name, doc.length + 5)
      if (!allowedEnums.has(offset)) continue
      pushRow(doc, name, receiver + "." + name)
    }
  }
  return rows.sort((a, b) => Number(b.signature.includes("Promise<")) - Number(a.signature.includes("Promise<"))).slice(0, 4)
}

export async function symbolReferences(sdkRoot: string, sdk: WorkspaceSdk, task: string, kits: string[]) {
  const calls = [...task.matchAll(/(?<![\w.])([a-zA-Z]\w{1,63})\.([a-zA-Z]\w{1,63}(?:\.\w{1,64}){0,3})\b/g)].slice(0, 6)
  if (!calls.length) return
  const root = await exactSdk(sdkRoot, sdk)
  if (!root) return
  const files = await readdir(join(root, "kits")).catch(() => [] as string[])
  const output: Record<string, unknown[]> = Object.create(null)
  for (const kit of kits.slice(0, 6)) {
    const module = files.find(file => file.toLowerCase() === "@kit." + kit.replaceAll("-", "") + ".d.ts")?.slice(0, -5)
    if (!module) continue
    const source = await declaration(root, "kits", module)
    const names = source && exportedNames(source)
    if (!source || !names) continue
    const imports = new Map([...source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
      .matchAll(/\bimport\s+(\w+)\s+from\s+['"](@\w+(?:\.\w+)+)['"]/g)].map(([, name, spec]) => [name, spec]))
    const apiContents = new Map<string, string>()
    const loadSpec = async (spec: string) => {
      if (!apiContents.has(spec)) {
        const content = await declaration(root, "api", spec)
        if (content) apiContents.set(spec, content)
      }
      return apiContents.get(spec)
    }
    for (const [, receiver, member] of calls) {
      const directSpec = names.has(receiver) ? imports.get(receiver) : undefined
      if (directSpec) {
        const content = await loadSpec(directSpec)
        const overloads = content ? signatures(content, receiver, member, sdk) : []
        if (overloads.length) {
          (output[kit] ??= []).push({ module, symbol: receiver + "." + member, overloads })
          continue
        }
      }
      // Fallback: look up exported interface/class/enum members (e.g. RdbStore.query,
      // Preferences.put, StorageType.XML, RowAttribute.constraintSize) inside API
      // declaration files re-exported by this Kit.
      if (/^[A-Z]/.test(receiver)) {
        for (const [importedName, spec] of imports) {
          if (!names.has(importedName)) continue
          const content = await loadSpec(spec)
          if (!content || !content.includes(receiver)) continue
          const overloads = signatures(content, receiver, member, sdk)
          if (overloads.length) {
            (output[kit] ??= []).push({ module, symbol: receiver + "." + member, overloads })
            break
          }
        }
      }
    }
  }
  if (Object.keys(output).length) return output
}

// Independently corroborate the minimum API of an unannotated Huawei guide
// (for example, Hypium/UiTest guides lacking an article-level "since API N"
// header) using exact local SDK declarations in `--sdk-root`.
export async function corroborateArticleApi(
  sdkRoot: string,
  sdk: WorkspaceSdk,
  kit: string,
  markdown: string,
): Promise<string | undefined> {
  const root = await exactSdk(sdkRoot, sdk)
  if (!root || !sdk.sdkVersion) return undefined
  const files = await readdir(join(root, "kits")).catch(() => [] as string[])
  const kitModule = files.find(file => file.toLowerCase() === "@kit." + kit.replaceAll("-", "") + ".d.ts")?.slice(0, -5)
  const mentionedSpecs = new Set<string>()
  for (const match of markdown.matchAll(/['"](@(?:kit|ohos|hms)[./][\w.-]+)['"]/g)) {
    const normalized = match[1].replace("/", ".")
    if (/^@(?:kit|ohos|hms)(?:\.\w+)+$/.test(normalized)) mentionedSpecs.add(normalized)
  }

  const candidateApis = new Set<string>()
  let matchedArticle = false
  if (kitModule) {
    const kitSource = await declaration(root, "kits", kitModule)
    const names = kitSource && exportedNames(kitSource)
    if (kitSource && names) {
      const imports = new Map([...kitSource.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
        .matchAll(/\bimport\s+(\w+)\s+from\s+['"](@\w+(?:\.\w+)+)['"]/g)].map(([, name, spec]) => [name, spec]))
      if (mentionedSpecs.has(kitModule)) matchedArticle = true
      for (const name of names) {
        const spec = imports.get(name)
        if (!spec) continue
        if (mentionedSpecs.has(spec) || new RegExp(`\\b${name}\\b`).test(markdown)) {
          matchedArticle = true
          candidateApis.add(spec)
        }
      }
    }
  }
  for (const spec of mentionedSpecs) {
    if (spec.startsWith("@ohos.") || spec.startsWith("@hms.")) {
      candidateApis.add(spec)
      matchedArticle = true
    }
  }
  if (!matchedArticle || !candidateApis.size) return undefined

  let lowest: number | undefined
  let lowestLabel: string | undefined
  const targetNum = Number.parseInt(sdk.sdkVersion, 10)
  for (const spec of [...candidateApis].slice(0, 8)) {
    const content = await declaration(root, "api", spec)
    if (!content) continue
    for (const block of content.matchAll(/\/\*\*((?:(?!\*\/)[^])*)\*\//g)) {
      const doc = block[1]
      if (/@(?:systemapi|internal|deprecated)\b/i.test(doc)) continue
      const raw = normalizeApiVersion(doc.match(/@since\s+([\d.]+)/)?.[1])
      if (!raw || exceedsApi(raw, sdk.sdkVersion)) continue
      const num = Number.parseInt(raw, 10)
      if (!Number.isFinite(num) || num > targetNum) continue
      if (lowest === undefined || num < lowest) {
        lowest = num
        lowestLabel = raw
      }
    }
  }
  return lowestLabel
}
