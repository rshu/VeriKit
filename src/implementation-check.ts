import { execFile } from "node:child_process"
import { constants, existsSync } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { promisify } from "node:util"
import JSON5 from "json5"
import { verifyUITrace } from "./arkui-list.js"
import { kitExports } from "./documentation/sdk-symbols.js"
import type { WorkspaceSdk } from "./documentation/workspace-sdk.js"
import { lex, parseStaticImport } from "./recipes/evidence.js"

const execFileAsync = promisify(execFile)

export type Status = "pass" | "fail" | "inconclusive"
type Finding = { evidence: "build" | "source"; code: string; correction: string; line?: number; file?: string }
type Evidence = {
  source: string; sdk: WorkspaceSdk; buildLog?: string; trace?: unknown
  permissions?: ReadonlySet<string>; declarations?: Map<string, ReadonlySet<string> | undefined>
}

export const MAX_SOURCE = 512 * 1024
export const MAX_EVIDENCE = 2 * 1024 * 1024
const APP_STORAGE = "Check the SDK global AppStorage declaration. Remove the invalid named import from @kit.ArkUI and retain the project's state model."
const ROW_HEIGHT = "Check RowAttribute in this SDK. Use .constraintSize({ minHeight: value }) for the Row's minimum height."
const CONNECTION = "Check the NetConnection instance API. Call on(...) on the instance returned by connection.createNetConnection(), register it and unregister it on teardown."

// Represent compiler errors with fixed guidance. Do not feed arbitrary log
// excerpts, workspace paths or source text back into the agent's instructions.
const diagnostics: [RegExp, string, string][] = [
  [/\bAppStorage\b.{0,64}not exported.{0,32}@kit\.ArkUI|@kit\.ArkUI.{0,96}no exported member.{0,32}\bAppStorage\b/, "app-storage", APP_STORAGE],
  [/Cannot find module|no exported member|not exported from Kit/, "import", "Check the exact module path and named exports against this product's SDK declarations."],
  [/Property 'minHeight'.{0,64}RowAttribute/, "row-height", ROW_HEIGHT],
  [/Property 'stopPropagation'.{0,64}ClickEvent/, "click-event", "Check ClickEvent in this SDK. Separate nested click targets and test that one tap triggers exactly one action."],
  [/Property 'editEvent'.{0,64}calendarManager/, "calendar", "Check editEvent on the instance returned by calendarManager.getCalendarManager(context)."],
  [/Property '(?:on|off)'.{0,64}typeof connection/, "connection", CONNECTION],
  [/Conversion of type 'Promise</, "promise", "Await the operation, handle rejection and narrow the resolved value before use."],
  [/arkts-no-any-unknown/, "explicit-type", "Use the concrete SDK type and narrow optional values without any or unknown casts."],
  [/resource .{0,160}(?:not found|does not exist)|failed to (?:resolve|compile) resource/i, "resource", "Check the resource type, key and base definition in the selected product's module."],
  [/does not exist on type|No overload matches|not assignable/, "signature", "Check the receiver, overload, return type and argument types against this SDK."],
]

export function checkBuild(log: string | undefined, findings: Finding[] = []): { status: Status; note?: string } {
  let success = 0
  let failure = 0
  let compileFailure = false
  let previousLocation: string | undefined
  const seen = new Set<string>()
  for (const raw of (log ?? "").split(/\r?\n/)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim()
    if (/^> hvigor BUILD SUCCESSFUL(?: in(?: \d+(?:\.\d+)? ?(?:ms|s|m|min|h)){1,4})?$/.test(line)) success++
    if (/^> hvigor (?:ERROR: )?BUILD FAILED\b/.test(line)) failure++
    if (/^COMPILE RESULT:\s*FAIL\b|^\d+ ERROR: (?:\d+ ArkTS Compiler Error|ArkTS:ERROR)/.test(line)) compileFailure = true
    if (/^\d+ ERROR:/.test(line)) previousLocation = line.slice(0, 1024)
    if (!line.startsWith("Error Message:") && !line.startsWith("> hvigor ERROR:")) continue
    const match = diagnostics.find(([pattern]) => pattern.test(line))
    if (!match || seen.has(match[1])) continue
    const [, code, correction] = match
    seen.add(code)
    const location = /(?:^|[/\\ ])([\w.-]{1,80}\.e?ts):(\d{1,7}):\d+/.exec(line + " " + (previousLocation ?? ""))
    findings.push({ evidence: "build", code, correction, file: location?.[1], line: location ? Number(location[2]) : undefined })
  }
  if (success + failure > 1 || success && (compileFailure || seen.size)) {
    return { status: "inconclusive", note: "Conflicting build evidence. Supply one fresh Hvigor build log." }
  }
  if (failure || compileFailure) return { status: "fail" }
  if (success) return { status: "pass" }
  return { status: "inconclusive", note: "No conclusive Hvigor result supplied." }
}

// Only flag known calls, never an unqualified mention of an API name.
// The API levels correspond to the compatibility guidance sent by the hooks.
const apiCalls = new Map<string, [number, ...string[]]>([
  ["accessibilitySelected", [13, "."]],
  ["accessibilityStateDescription", [23, "."]],
  ["startAsyncTrace", [19, "hiTraceMeter", "."]],
  ["getSystemLocaleInstance", [20, "Intl", ".", "DateTimeFormat", "."]],
  ["isStorageTypeSupported", [18, "preferences", "."]],
])

// Track the ends of Row(...), its optional child block and chained attributes.
// Nested calls and child components have their own receivers.
function rowHeightCall(code: string[]) {
  const stack: { close: string; row: boolean }[] = []
  const ends = new Set<number>()
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "(") {
      const row = code[i - 1] === "Row" && ![".", "?.", "new", "function"].includes(code[i - 2])
      const chained = code[i - 2] === "." && ends.has(i - 3)
      if (chained && code[i - 1] === "minHeight") return i - 1
      stack.push({ close: ")", row: row || chained })
    } else if (code[i] === "{") {
      stack.push({ close: "}", row: ends.has(i - 1) && code[i - 1] === ")" })
    } else if (code[i] === ")" || code[i] === "}") {
      const open = stack.pop()
      if (open?.close !== code[i]) return
      if (open.row) ends.add(i)
    }
  }
}

// Parse consecutive single-digit punctuation tokens from the lexer into a number.
function readDigits(code: string[], start: number): { value: number; end: number } | undefined {
  let text = ""
  let idx = start
  while (idx < code.length && /^\d$/.test(code[idx]) && text.length < 3) {
    text += code[idx]
    idx++
  }
  return text ? { value: Number(text), end: idx } : undefined
}

function matchingCloseParen(code: string[], open: number): number {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++
    else if (code[i] === ")" && --depth === 0) return i
  }
  return -1
}

// Extract a sound minimum API floor from an `if (...)` header.
// Positive block guard (`if (COND) { ... }`): accepts `&&` conjunctions
// (`deviceInfo.sdkApiVersion >= N`, `canIUse("SystemCapability....")`) and
// rejects top-level `||` that could bypass the guard.
// Early-exit guard (`if (COND) return`): by De Morgan's law, accepts `||`
// disjunctions (`deviceInfo.sdkApiVersion < N || !canIUse(...)`) and rejects
// top-level `&&` that might leave the guard unchecked after the `if`.
function conditionApiGuard(
  code: string[],
  openParen: number,
  closeParen: number,
  receiverAt: (index: number) => string | undefined,
  compileApi: number,
  invert = false,
): number {
  let depth = 0
  for (let j = openParen + 1; j < closeParen; j++) {
    if (code[j] === "(") depth++
    else if (code[j] === ")") depth--
    else if (depth === 0) {
      if (!invert && code[j] === "|" && code[j + 1] === "|") return 0
      if (invert && code[j] === "&" && code[j + 1] === "&") return 0
    }
  }
  let floor = 0
  for (let j = openParen + 1; j < closeParen; j++) {
    if (!invert && code[j] === "canIUse" && code[j - 1] !== "!" && code[j - 1] !== "." && code[j + 1] === "(" && code[j + 2] === "#" && code[j + 3] === ")") {
      floor = Math.max(floor, compileApi)
      continue
    }
    if (invert && code[j] === "!" && code[j + 1] === "canIUse" && code[j + 2] === "(" && code[j + 3] === "#" && code[j + 4] === ")") {
      floor = Math.max(floor, compileApi)
      continue
    }
    if (receiverAt(j) !== "deviceInfo" || code[j + 1] !== "." || code[j + 2] !== "sdkApiVersion") continue
    const op1 = code[j + 3]
    const op2 = code[j + 4]
    if (!invert && op1 === ">" && op2 === "=") {
      const num = readDigits(code, j + 5)
      if (num) floor = Math.max(floor, num.value)
    } else if (!invert && op1 === ">" && op2 !== "=") {
      const num = readDigits(code, j + 4)
      if (num) floor = Math.max(floor, num.value + 1)
    } else if (invert && op1 === "<" && op2 !== "=") {
      const num = readDigits(code, j + 4)
      if (num) floor = Math.max(floor, num.value)
    } else if (invert && op1 === "<" && op2 === "=") {
      const num = readDigits(code, j + 5)
      if (num) floor = Math.max(floor, num.value + 1)
    }
  }
  return floor
}

function isEarlyExitBody(tokens: readonly { line: number }[], code: string[], start: number): { after: number } | undefined {
  const exitWord = (w?: string) => w === "return" || w === "throw" || w === "continue" || w === "break"
  if (exitWord(code[start])) {
    const exitLine = tokens[start].line
    let j = start + 1
    while (j < code.length && code[j] !== ";" && code[j] !== "}" && tokens[j].line === exitLine) j++
    return { after: code[j] === ";" ? j : j - 1 }
  }
  if (code[start] === "{") {
    let depth = 0
    let hasExit = false
    for (let j = start; j < code.length; j++) {
      if (code[j] === "{") depth++
      else if (code[j] === "}") {
        if (--depth === 0) return hasExit ? { after: j } : undefined
      } else if (depth === 1 && exitWord(code[j])) {
        hasExit = true
      }
    }
  }
  return undefined
}

// Look for a load that copies the same unfiltered result into both the source
// and the rendered subset. Keep the evidence local to one struct.
function asyncSearchReset(code: string[], at: (i: number, ...values: string[]) => boolean) {
  if (!code.includes("filter") || !code.includes("onChange") ||
      !(code.includes("then") || code.includes("await"))) return

  // Accept only whole-array copies. In particular, a slice with a limit or
  // an additional .filter(...) is not evidence of a reset.
  function wholeListCopy(start: number) {
    const spread = at(start, "[", ".", ".", ".")
    const from = at(start, "Array", ".", "from", "(")
    let end = spread || from ? start + 4 : start
    const member = at(end, "this", ".")
    if (member) end += 2
    const name = code[end++]
    if (at(end, ".", "slice", "(", ")") || at(end, ".", "concat", "(", ")")) end += 4
    else if (at(end, ".", "slice", "(", "0", ")")) end += 5
    if (spread || from) {
      if (code[end] !== (spread ? "]" : ")")) return
      end++
    }
    return { member, name, end }
  }

  // Loading flags and counts leave the rows unchanged. Stop on any call,
  // branch or other expression that could reapply the current query.
  function endsWithBookkeeping(start: number, source: string, target: string) {
    let end = start
    while (end < start + 48) {
      if (code[end] === ";") end++
      if (code[end] === "}") return true
      if (!at(end, "this", ".") || code[end + 3] !== "=" ||
          code[end + 2] === source || code[end + 2] === target) return false
      end += 4
      if (["false", "true", "null", "undefined", "#"].includes(code[end])) end++
      else if (at(end, "this", ".") && at(end + 3, ".", "length")) end += 5
      else if (at(end + 1, ".", "length")) end += 3
      else return false
    }
    return false
  }

  const rendered = new Set<string>()
  const filtered = new Map<string, string>()
  const queries = new Set<string>()
  const copies: { index: number; source: string; target: string; guards: string[] }[] = []
  let search = false
  let onChange = false
  let depth = 0
  for (let i = 0; i < code.length; i++) {
    if (!depth) {
      if (code[i] === "struct" && code[i + 2] === "{") {
        depth = 1
        i += 2
      }
      continue
    }
    if (code[i] === "{") depth++
    if (code[i] === "}" && --depth === 0) {
      if (search && onChange) {
        const reset = copies.find(({ source, target, guards }) => rendered.has(target) &&
          filtered.get(target) === source && !guards.some(name => queries.has(name)))
        if (reset) return reset.index
      }
      rendered.clear()
      filtered.clear()
      queries.clear()
      copies.length = 0
      search = false
      onChange = false
      continue
    }
    if (at(i, ".", "onChange", "(")) onChange = true
    if (at(i, "Search", "(") || at(i, "TextInput", "(")) {
      search = true
      for (let j = i + 2; j < i + 40 && j < code.length && !["}", ")"].includes(code[j]); j++) {
        if (at(j, "value", ":", "this", ".")) queries.add(code[j + 4])
      }
    }
    if (at(i, "ForEach", "(", "this", ".") && code[i + 5] === ",") rendered.add(code[i + 4])
    if (!at(i, "this", ".") || code[i + 3] !== "=") continue
    const field = code[i + 2]
    if (at(i + 4, "this", ".") && at(i + 7, ".", "filter", "(")) filtered.set(field, code[i + 6])
    if (code[i + 4] === "this") continue

    // Require adjacent, unconditional assignments to the source and subset.
    let value = code[i + 4]
    let next = i + 5
    if (value === "await") {
      while (next < i + 40 && code[next] !== ";" && code[next] !== "}") {
        if (code[next - 1] === ")" && at(next, "this", ".")) break
        next++
      }
    } else {
      const input = wholeListCopy(i + 4)
      if (!input || input.member) continue
      value = input.name
      next = input.end
    }
    if (code[next] === ";") next++
    if (!at(next, "this", ".") || code[next + 3] !== "=") continue
    const target = code[next + 2]
    const copy = wholeListCopy(next + 4)
    if (!copy) continue
    const sameRows = copy.member ? copy.name === field : value !== "await" && copy.name === value
    if (!sameRows || !endsWithBookkeeping(copy.end, field, target)) continue

    // A check for missing data or an inactive page still lets a loaded
    // list overwrite a search. Only a return on the bound input protects it.
    const guards: string[] = []
    let loaded = value === "await"
    for (let j = i - 1; j >= Math.max(0, i - 40); j--) {
      if (code[j] === "}") {
        if (at(j - 3, "{", "return", ";")) j -= 3
        else if (at(j - 2, "{", "return")) j -= 2
        else break
        continue
      }
      if (at(j, "if", "(", "this", ".") &&
          (at(j + 5, ")", "return") || at(j + 5, ")", "{", "return"))) guards.push(code[j + 4])
      if (at(j, value, "=", "await")) loaded = true
      if (code[j] === "{") {
        if (code[j - 1] === "=>") {
          for (let k = j - 2; k >= Math.max(0, j - 20); k--) {
            if (at(k, ".", "then", "(", value) || at(k, ".", "then", "(", "(", value)) loaded = true
          }
        }
        break
      }
    }
    if (loaded) copies.push({ index: next, source: field, target, guards })
  }
}

function checkSource({ source, sdk, permissions, declarations }: Evidence, findings: Finding[]) {
  const tokens = lex(source)
  const code = tokens.map(t => t.kind === "quoted" || t.kind === "literal" ? "#" : t.value)
  const at = (i: number, ...values: string[]) => values.every((value, k) => code[i + k] === value)
  const reported = new Set(findings.map(f => f.code))
  const report = (i: number, key: string, correction: string) => {
    if (reported.has(key)) return
    reported.add(key)
    findings.push({ evidence: "source", code: key, line: tokens[i].line, correction })
  }
  let list = false
  let add = -1
  let insertionDepth = 0
  const refreshed = new Set<string>()
  const connections = new Map<string, number>()
  const registered = new Set<string>()
  const unregistered = new Set<string>()
  const files = new Map<string, number>()
  const http = new Map<string, number>()
  const images = new Map<string, number>()
  const aliases = new Map<string, string>()
  const connectionModules = new Set<string>()
  const calendarModules = new Set<string>()
  let hasArkWebImport = false
  // Suppress ambiguous receivers when a local declaration or parameter
  // could hide an import or the global component.
  const localNames = new Set<string>()
  for (let i = 0; i < code.length; i++) {
    if (tokens[i].kind !== "name") continue
    if (["let", "const", "var", "function", "class", "struct"].includes(code[i - 1]) ||
        code[i + 1] === "=>" || (["(", ","].includes(code[i - 1]) &&
          (code[i + 1] === ":" || at(i + 1, ")", "=>") || at(i + 1, ")", "{")))) localNames.add(code[i])
  }
  const height = code.includes("minHeight") ? rowHeightCall(code) : undefined
  // Resolve only a standalone receiver. A property named like an import
  // (for example, this.prefs) does not refer to the imported object.
  const receiverAt = (index: number) => {
    if (code[index - 1] === "." || code[index - 1] === "?.") return
    return aliases.get(code[index]) ?? code[index]
  }
  const permission = (index: number, name: string) => {
    if (!permissions?.has("ohos.permission." + name)) {
      report(index, "permission-" + name.toLowerCase(), "Verify ohos.permission." + name +
        " in this module's requestPermissions and check runtime authorization where required. Supply --module <module.json5> to recheck.")
    }
  }
  const compile = Math.min(sdk.apiVersion ?? 0, sdk.compileApi ?? Infinity)
  const guards = [sdk.compatibleApi ?? compile]
  const blockGuards = new Map<number, number>()
  const earlyExitAt = new Map<number, number>()
  for (let i = 0; i < tokens.length; i++) {
    const name = code[i]
    if (name === "if" && code[i + 1] === "(") {
      const close = matchingCloseParen(code, i + 1)
      if (close > i + 1) {
        if (code[close + 1] === "{") {
          const floor = conditionApiGuard(code, i + 1, close, receiverAt, compile, false)
          if (floor) blockGuards.set(close + 1, floor)
        }
        const earlyFloor = conditionApiGuard(code, i + 1, close, receiverAt, compile, true)
        if (earlyFloor) {
          const exit = isEarlyExitBody(tokens, code, close + 1)
          if (exit) earlyExitAt.set(exit.after, Math.max(earlyExitAt.get(exit.after) ?? 0, earlyFloor))
        }
      }
    }
    if (name === "import") {
      const entry = parseStaticImport(tokens, i)
      if (entry?.module === "@ohos.systemShare") {
        report(i, "legacy-module", "Module @ohos.systemShare does not exist. Import { systemShare } from '@kit.ShareKit'.")
      } else if (entry?.module === "@ohos.ai.textToSpeech") {
        report(i, "legacy-module", "Module @ohos.ai.textToSpeech does not exist. Import { textToSpeech } from '@kit.CoreSpeechKit'.")
      }
      if (entry?.module === "@kit.ArkWeb" || entry?.module === "@ohos.web.webview") hasArkWebImport = true
      for (const binding of entry?.bindings ?? []) {
        if (binding.local === "Row") localNames.add("Row")
        if ((entry?.module === "@kit.NetworkKit" && binding.imported === "connection") ||
            (entry?.module === "@ohos.net.connection" && !binding.namespace && (!binding.imported || binding.imported === "default"))) {
          connectionModules.add(binding.local)
        }
        if ((entry?.module === "@kit.CalendarKit" && binding.imported === "calendarManager") ||
            (entry?.module === "@ohos.calendarManager" && !binding.namespace && (!binding.imported || binding.imported === "default"))) {
          calendarModules.add(binding.local)
        }
      }
      if (entry?.module.startsWith("@kit.")) {
        const symbols = declarations?.get(entry.module)
        if (declarations && !symbols) {
          report(i, "sdk-unavailable", "Supply a trusted --sdk-root with matching API version and readable Kit declarations.")
        }
        for (const binding of entry.bindings) {
          if (!binding.imported) continue
          aliases.set(binding.local, binding.imported)
          if (symbols && !symbols.has(binding.imported)) {
            report(i, "sdk-export", "A named import is absent from the matching SDK's Kit declaration. Verify the original symbol and Kit before aliasing.")
          }
        }
      } else if (entry?.module.startsWith("@ohos.")) {
        for (const binding of entry.bindings) {
          if (!binding.imported) aliases.set(binding.local, entry.module.split(".").at(-1)!)
        }
      }
    }
    if ((name === "ForEach" || name === "LazyForEach") && code[i + 1] === "(") list = true
    if (name === "import" && code[i + 1] === "{") {
      const end = code.slice(i + 2, i + 82).indexOf("}")
      if (end >= 0 && code[i + end + 3] === "from" && tokens[i + end + 4]?.value === "@kit.ArkUI" &&
          code.slice(i + 2, i + end + 2).some((symbol, k) => symbol === "AppStorage" && code[i + k + 1] !== "as")) {
        report(i, "app-storage", APP_STORAGE)
      }
    }
    // Recognize scoped device guards (`if (deviceInfo.sdkApiVersion >= N) { ... }`,
    // compound `&&` guards, and early-return guards `if (deviceInfo.sdkApiVersion < N) return`).
    // A guard cannot raise the compile SDK, and a check in a closed sibling block expires.
    if (name === "{") {
      const next = blockGuards.get(i) ?? 0
      guards.push(Math.max(guards.at(-1)!, next))
    }
    if (name === "}" && guards.length > 1) guards.pop()
    const lifted = earlyExitAt.get(i)
    if (lifted && guards.length) guards[guards.length - 1] = Math.max(guards.at(-1)!, lifted)
    const api = apiCalls.get(name)
    if (api && code[i + 1] === "(") {
      const [minimum, ...prefix] = api
      const first = i - prefix.length
      const qualified = prefix.length === 1 ? at(first, ".") :
        receiverAt(first) === prefix[0] && at(first + 1, ...prefix.slice(1))
      if (qualified && Math.min(compile, guards.at(-1)!) < minimum) {
        report(i, "api-" + name, name + " requires API " + minimum + ". Verify the compile SDK and guard older supported devices or use a compatible alternative.")
      }
    }
    if (at(i, "resourceManager", ".", "getStringSync", "(", "$r", "(", "#", ")") &&
        /^(?:app|sys)\.(?:color|media|float|boolean|integer)\./.test(tokens[i + 6].value)) {
      report(i, "resource-type", "Check the referenced resource type. Use a string key for getStringSync or the corresponding typed resource accessor.")
    }
    if (name === "=" && receiverAt(i + 1) === "connection" && at(i + 2, ".", "createNetConnection", "(")) {
      connections.set(code[i - 1], i)
    }
    if (at(i, ".", "register", "(")) registered.add(code[i - 1])
    if (at(i, ".", "unregister", "(") || at(i, "?.", "unregister", "(")) unregistered.add(code[i - 1])
    if (at(i, "this", ".") && code[i + 3] === "=" && connections.has(code[i + 4])) {
      connections.set(code[i + 2], connections.get(code[i + 4])!)
    }
    const receiver = receiverAt(i)
    if (i === height && !localNames.has("Row")) report(i, "row-height", ROW_HEIGHT)
    if (receiver && connectionModules.has(name) && !localNames.has(name) &&
        [".", "?."].includes(code[i + 1]) && ["on", "off"].includes(code[i + 2]) && code[i + 3] === "(") {
      report(i, "connection", CONNECTION)
    }
    if (receiver && calendarModules.has(name) && !localNames.has(name) && [".", "?."].includes(code[i + 1])) {
      if (code[i + 2] === "CalendarEvent") {
        report(i, "calendar-type", "Namespace calendarManager exports Event, not CalendarEvent.")
      } else if (code[i + 2] === "editEvent" && code[i + 3] === "(") {
        report(i, "calendar", "Check editEvent on the CalendarManager instance returned by calendarManager.getCalendarManager(context), not on the calendarManager namespace.")
      }
    }
    if (hasArkWebImport && [".", "?."].includes(code[i]) &&
        ["setJavaScriptAccess", "setDomStorageAccess", "setFileAccessEnabled"].includes(code[i + 1]) && code[i + 2] === "(") {
      report(i + 1, "webview-controller", "WebviewController does not expose setJavaScriptAccess, setDomStorageAccess, or setFileAccessEnabled. Configure .javaScriptAccess(), .domStorageAccess(), and .fileAccess() on the Web component.")
    }
    if ((name === "any" || name === "unknown") && (code[i - 1] === ":" || code[i - 1] === "as") &&
        (!code[i + 1] || /^[,;)=|&}\[\]>?]$/.test(code[i + 1]))) {
      report(i, "explicit-type", "Use concrete SDK types instead of any or unknown in ArkTS (arkts-no-any-unknown).")
    }
    if ((receiver === "fileIo" || receiver === "fs" && aliases.has(name)) && code[i + 1] === "." && code[i + 3] === "(") {
      const assignment = code[i - 1] === "await" ? i - 2 : i - 1
      if (["open", "openSync"].includes(code[i + 2]) && code[assignment] === "=" && tokens[assignment - 1]?.kind === "name") {
        files.set(code[assignment - 1], i)
      }
      if (["close", "closeSync"].includes(code[i + 2])) files.delete(at(i + 4, "this", ".") ? code[i + 6] : code[i + 4])
      // Callback overloads have additional arguments. Restrict this warning
      // to bare one-argument expressions with no return, await or chaining.
      if (["open", "close", "readText", "unlink"].includes(code[i + 2]) && at(i + 5, ")", ";") &&
          (!i || [";", "{", "}"].includes(code[i - 1]))) {
        report(i, "unhandled-promise", "Await the asynchronous file operation and handle rejection, or return its promise to the caller.")
      }
    }
    if (aliases.has(name) && code[i + 1] === "." && code[i + 3] === "(") {
      const method = code[i + 2]
      if (receiver === "vibrator" && ["vibrate", "startVibration", "stopVibration"].includes(method)) permission(i, "VIBRATE")
      if (receiver === "geoLocationManager" && method === "getCurrentLocation") permission(i, "APPROXIMATELY_LOCATION")
      if (receiver === "camera" && method === "getCameraManager") permission(i, "CAMERA")
      if (receiver === "audio" && method === "createAudioCapturer") permission(i, "MICROPHONE")
      if (receiver === "ble" && ["startBLEScan", "startAdvertising"].includes(method)) permission(i, "ACCESS_BLUETOOTH")
      if (receiver === "reminderAgentManager" && method === "publishReminder") permission(i, "PUBLISH_AGENT_REMINDER")
      if (receiver === "contact" && ["queryContacts", "queryContact"].includes(method)) permission(i, "READ_CONTACTS")
      if (receiver === "contact" && ["addContact", "updateContact", "deleteContact"].includes(method)) permission(i, "WRITE_CONTACTS")
      if (receiver === "http" && method === "createHttp" && at(i + 4, ")", ".") &&
          ["request", "requestInStream"].includes(code[i + 6]) && code[i + 7] === "(") {
        permission(i, "INTERNET")
        report(i, "http-destroy", "Keep the HttpRequest instance and call destroy() after the request, including failure paths.")
        continue
      }
      if (code[i - 1] === "=" && tokens[i - 2]?.kind === "name") {
        if (receiver === "http" && method === "createHttp") http.set(code[i - 2], i)
        if (receiver === "image" && method === "createImageSource") images.set(code[i - 2], i)
      }
    }
    if ([".", "?."].includes(code[i + 1]) && code[i + 3] === "(") {
      if (http.has(name) && ["request", "requestInStream"].includes(code[i + 2])) permission(i, "INTERNET")
      if (code[i + 2] === "destroy") http.delete(name)
      if (code[i + 2] === "release") images.delete(name)
    }

    // Look for a model insertion and a later self-copy in the same block.
    // A local push, reassignment from the model or an unrelated handler
    // breaks the link. This is a test trigger, never proof of broken UI.
    if (insertionDepth) {
      if (name === "(") insertionDepth++
      if (name === ")" && --insertionDepth === 0) {
        add = i
        refreshed.clear()
      }
      continue
    }
    if (name === "{" || name === "}") add = -1
    if (/^(?:add|append|insert|create)(?:Task|Todo|Item|Row)?$/.test(name) &&
        code[i + 1] === "(" && code[i - 1] === "." && /(?:model|store|repository|repo|service)$/i.test(code[i - 2])) {
      insertionDepth = 1
      i++ // skip the opening parenthesis counted above
      continue
    }
    if (add < 0 || tokens[i].line - tokens[add].line > 8 || !at(i, "this", ".")) continue
    const rows = code[i + 2]
    if (!refreshed.has(rows) && code[i + 3] === "=" && (at(i + 4, "this", ".", rows, ".", "slice", "(", ")") ||
        at(i + 4, "[", ".", ".", ".", "this", ".", rows, "]"))) {
      report(i, "detached-list", "Refresh the observed rows from the updated model after every insertion. Add two items in sequence without reloading and compare rendered IDs.")
    }
    if (code[i + 3] === "=" || at(i + 3, ".", "push", "(") || at(i + 3, ".", "splice", "(") || at(i + 3, ".", "unshift", "(")) refreshed.add(rows)
  }
  const closed = new Set([...unregistered].map(name => connections.get(name)))
  for (const name of registered) {
    const creation = connections.get(name)
    if (creation !== undefined && !closed.has(creation)) {
      report(creation, "connection-teardown", "Check ownership of the registered NetConnection and unregister it on teardown.")
    }
  }
  for (const i of files.values()) report(i, "file-close", "Verify ownership of the open file and close it in finally, including on write failures.")
  for (const i of http.values()) report(i, "http-destroy", "Verify ownership and call destroy() on the HttpRequest after completion, including failure paths.")
  for (const i of images.values()) report(i, "image-release", "Verify ownership and release the ImageSource after decoding, including failure paths.")
  const reset = list ? asyncSearchReset(code, at) : undefined
  if (reset !== undefined) {
    report(reset, "async-search-reset", "The load may overwrite an active search. Apply the current query to the loaded rows or derive the displayed rows from both observed values in ForEach.")
  }
  return { empty: tokens.length === 0, list, detached: reported.has("detached-list"), reset: reset !== undefined }
}

export function verifyChange(evidence: Evidence) {
  const { source, sdk, buildLog, trace } = evidence
  if (!source.trim() || source.includes("\0") || Buffer.byteLength(source) > MAX_SOURCE || Buffer.byteLength(buildLog ?? "") > MAX_EVIDENCE) {
    return { status: "inconclusive", note: "Supply nonempty ArkTS source up to 512 KiB and one build log up to 2 MiB." } as const
  }
  const findings: Finding[] = []
  const build = checkBuild(buildLog, findings)
  const issues = checkSource(evidence, findings)
  const scenario = (trace as { scenario?: unknown } | null)?.scenario
  const recognized = scenario === "add" || scenario === "filter" || scenario === "search"
  const ui = trace !== undefined ? { ...verifyUITrace(trace, issues.reset), scenario: recognized ? scenario : undefined } :
    issues.list || issues.detached ? { status: "inconclusive" } as const : { status: "not_requested" } as const
  const next: string[] = []
  if (issues.empty) next.push("Supply the changed ArkTS implementation in --output.")
  if (sdk.status !== "resolved") next.push("Resolve the workspace product or specify --api-version.")
  if (build.status !== "pass") next.push("Rebuild the same product using the project's trusted build process and provide a fresh --build-log.")
  if (ui.status === "fail") {
    if (scenario === "filter") next.push("Notify the parent when a child changes membership and refresh visible rows from the updated model.")
    if (scenario === "search") next.push("Check that ForEach observes both the source collection and query, including async load and clear.")
    if (scenario === "add") next.push("Refresh observed rows from the model after each insert and check for duplicate row keys.")
  }
  const needsAdd = issues.detached && (scenario !== "add" || ui.status !== "pass")
  const needsSearch = issues.reset && (scenario !== "search" || ui.status !== "pass")
  if (needsAdd) next.push("Capture an add trace with initial, afterFirst and afterSecond rendered IDs on a device or emulator.")
  if (needsSearch) next.push("Enter the matching query before loading finishes. Capture the first resulting row IDs in observed.queryBeforeSeed on a device or emulator.")
  if (!needsAdd && !needsSearch && (ui.status === "fail" || ui.status === "inconclusive")) next.push("Repeat the interaction on a device or emulator and supply a fresh --trace.")
  if (findings.some(f => f.code !== "detached-list" && f.code !== "async-search-reset")) next.push("Review the reported sites, correct confirmed issues and rerun verify-change with fresh evidence.")
  const status: Status = build.status === "fail" || ui.status === "fail" ? "fail" : next.length ? "inconclusive" : "pass"
  return { status, sdk: { status: sdk.status, api_version: sdk.apiVersion, minimum_api: sdk.compatibleApi },
    build, ui, findings, next, semantic_checks: "not_run" }
}

export function modulePermissions(text: string) {
  const module = JSON5.parse(text)?.module
  if (!module || typeof module !== "object" || Array.isArray(module)) throw new Error("Invalid module")
  const permissions = module.requestPermissions === undefined ? [] : module.requestPermissions
  if (!Array.isArray(permissions) || !permissions.every(value => typeof value?.name === "string")) throw new Error("Invalid permissions")
  return new Set<string>(permissions.map(value => value.name))
}

// Consult only explicitly supplied SDK declarations. Limit unique reads even
// if untrusted code contains hundreds of distinct import specifiers.
export async function sdkDeclarations(source: string, sdk: WorkspaceSdk, root?: string) {
  if (root === undefined) return
  if (!isAbsolute(root)) throw new Error("Invalid SDK root")
  const declarations = new Map<string, ReadonlySet<string> | undefined>()
  const tokens = lex(source)
  for (let i = 0; i < tokens.length && declarations.size < 16; i++) {
    if (tokens[i].kind !== "name" || tokens[i].value !== "import") continue
    const spec = parseStaticImport(tokens, i)?.module
    if (!spec?.startsWith("@kit.") || declarations.has(spec)) continue
    declarations.set(spec, await kitExports(root, spec, sdk).catch(() => undefined))
  }
  return declarations
}

// Only explicit regular files or one stdin stream. Never load a workspace
// module, execute a build, fetch documentation or write the supplied inputs.
async function readInput(path: string, limit: number) {
  const handle = path === "-" ? undefined : await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (handle) {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > limit) throw new Error()
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of handle ? handle.createReadStream({ autoClose: false }) : process.stdin) {
      size += chunk.length
      if (size > limit) throw new Error()
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString("utf8")
  } finally {
    await handle?.close()
  }
}

export async function discoverChangedEtsFiles(workspace: string): Promise<string[]> {
  const root = await realpath(workspace).catch(() => undefined)
  if (!root) return []
  const { stdout } = await execFileAsync("git", ["status", "--porcelain", "-uall"], {
    cwd: root, timeout: 5_000, maxBuffer: 1024 * 1024,
  }).catch(() => ({ stdout: "" }))
  const found: string[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 4) continue
    const status = rawLine.slice(0, 2)
    if (status.includes("D")) continue
    let entry = rawLine.slice(3).trim()
    if (entry.includes(" -> ")) entry = entry.split(" -> ").at(-1)!.trim()
    if (entry.startsWith('"') && entry.endsWith('"')) {
      try { entry = JSON.parse(entry) } catch { continue }
    }
    if (!/\.ets$/i.test(entry)) continue
    const target = resolve(root, entry)
    const rel = relative(root, target)
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) continue
    const resolvedTarget = await realpath(target).catch(() => undefined)
    if (!resolvedTarget || resolvedTarget !== target) continue
    found.push(resolvedTarget)
    if (found.length >= 16) break
  }
  return found
}

export function findNearestModuleManifest(filePath: string, workspaceRoot?: string): string | undefined {
  let dir = dirname(filePath)
  const stop = workspaceRoot ? resolve(workspaceRoot) : undefined
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(dir, "module.json5")
    if (existsSync(candidate)) return candidate
    if (stop && resolve(dir) === stop) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
}

export async function verifyChangeCommand(flags: Map<string, string>, sdk: WorkspaceSdk) {
  const output = flags.get("output")
  const changedFiles = flags.get("changed-files") === "true"
  const log = flags.get("build-log")
  const trace = flags.get("trace")
  const manifest = flags.get("module")
  try {
    if ((!output && !changedFiles) || output === "@-" || (output && output !== "-" && !output.startsWith("@")) ||
        [output, log, trace].filter(path => path === "-").length > 1) throw new Error()
    const buildLog = log === undefined ? undefined : await readInput(log, MAX_EVIDENCE)
    if (manifest === "-") throw new Error()
    let permissions = manifest === undefined ? undefined : modulePermissions(await readInput(manifest, MAX_SOURCE))
    let rows: unknown
    if (trace !== undefined) {
      try { rows = JSON.parse(await readInput(trace, MAX_EVIDENCE)) } catch { rows = null }
    }
    const workspace = flags.get("workspace") ?? sdk.workspaceRoot ?? process.cwd()
    let rawTargets: string[]
    if (changedFiles && !output) {
      rawTargets = await discoverChangedEtsFiles(workspace)
      if (!rawTargets.length) {
        process.stdout.write(JSON.stringify({
          status: "inconclusive",
          files: 0,
          sdk: { status: sdk.status, api_version: sdk.apiVersion, minimum_api: sdk.compatibleApi },
          build: { status: "inconclusive", note: "No modified .ets files detected in git status." },
          ui: { status: "not_requested" },
          findings: [],
          next: ["Modify an .ets file or pass --output @<file> explicitly."],
          semantic_checks: "not_run",
        }) + "\n")
        process.exitCode = 2
        return
      }
      if (!permissions) {
        const nearby = findNearestModuleManifest(rawTargets[0], sdk.workspaceRoot ?? workspace)
        if (nearby) {
          try { permissions = modulePermissions(await readInput(nearby, MAX_SOURCE)) } catch { /* ignore invalid manifest */ }
        }
      }
    } else {
      rawTargets = output === "-" ? ["-"] : output!.slice(1).split(",").map(s => s.trim()).filter(Boolean)
    }
    if (!rawTargets.length || rawTargets.length > 16 || (rawTargets.length > 1 && rawTargets.includes("-"))) throw new Error()
    if (rawTargets.length === 1) {
      const source = await readInput(rawTargets[0], MAX_SOURCE)
      const declarations = await sdkDeclarations(source, sdk, flags.get("sdk-root"))
      const result = verifyChange({ source, sdk, buildLog, trace: rows, permissions, declarations })
      process.stdout.write(JSON.stringify(result) + "\n")
      process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status]
      return
    }
    // Multi-file verification: run static checks on each file and merge findings with file labels.
    const mergedFindings: Finding[] = []
    let combinedBuild: ReturnType<typeof checkBuild> = { status: "inconclusive" }
    let combinedUi: Record<string, unknown> = { status: "not_requested" }
    const nextSet = new Set<string>()
    let anyFail = false
    let anyInconclusive = false
    for (let idx = 0; idx < rawTargets.length; idx++) {
      const target = rawTargets[idx]
      const source = await readInput(target, MAX_SOURCE)
      const declarations = await sdkDeclarations(source, sdk, flags.get("sdk-root"))
      const fileResult = verifyChange({
        source, sdk,
        buildLog: idx === 0 ? buildLog : undefined,
        trace: idx === 0 ? rows : undefined,
        permissions, declarations,
      })
      if (!("build" in fileResult)) throw new Error()
      if (idx === 0) {
        combinedBuild = fileResult.build
        combinedUi = fileResult.ui
      } else if (fileResult.ui.status === "inconclusive" && combinedUi.status === "not_requested") {
        combinedUi = fileResult.ui
      }
      const label = target.split(/[/\\]/).at(-1)
      for (const f of fileResult.findings) {
        mergedFindings.push(f.file ? f : { ...f, file: label })
      }
      for (const step of fileResult.next) {
        if (idx > 0 && step.includes("--build-log")) continue
        nextSet.add(step)
      }
      if (fileResult.status === "fail") anyFail = true
      if (fileResult.status === "inconclusive" && (idx === 0 || fileResult.findings.length > 0)) anyInconclusive = true
    }
    const status: Status = anyFail || combinedBuild.status === "fail" || combinedUi.status === "fail"
      ? "fail" : (anyInconclusive || nextSet.size > 0 || combinedBuild.status !== "pass") ? "inconclusive" : "pass"
    const result = {
      status,
      files: rawTargets.length,
      sdk: { status: sdk.status, api_version: sdk.apiVersion, minimum_api: sdk.compatibleApi },
      build: combinedBuild,
      ui: combinedUi,
      findings: mergedFindings,
      next: [...nextSet],
      semantic_checks: "not_run",
    }
    process.stdout.write(JSON.stringify(result) + "\n")
    process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status]
  } catch {
    process.stdout.write(JSON.stringify({ status: "inconclusive", note: "Use --output @file or -, regular files up to 512 KiB for source or module.json5 and 2 MiB per capture, at most one stdin input and an absolute --sdk-root if supplied." }) + "\n")
    process.exitCode = 2
  }
}
