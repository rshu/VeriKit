import { lex, type Token } from "./evidence.js"

interface CallableRange {
  owner?: string
  name?: string
  startOffset: number
  endOffset: number
}

interface MethodCall {
  name: string
  line: number
  offset: number
}

export interface ArkUiHandler {
  owner: string
  component: string
  event: string
  line: number
  startOffset: number
  endOffset: number
  methodCalls: MethodCall[]
  stateBinding?: { path: string; writeLine: number; renderLine: number; valueLine: number }
}

const components = new Set([
  "Button", "Checkbox", "CheckboxGroup", "Column", "Counter", "DatePicker", "Flex",
  "Grid", "GridItem", "Image", "List", "ListItem", "LocationButton", "MenuItem",
  "Navigation", "PasteButton", "Radio", "Refresh", "Row", "SaveButton", "Scroll",
  "Search", "Select", "Slider", "Stack", "Swiper", "TabContent", "Tabs", "Text",
  "TextArea", "TextInput", "TimePicker", "Toggle", "XComponent",
])
const events = new Set(["onAppear", "onChange", "onClick", "onDisAppear", "onRefresh", "onSelect", "onSubmit", "onTouch"])
const renderers = new Set([...components, "ForEach", "LazyForEach"])
const lifecycleNames = new Set(["aboutToAppear", "onPageShow"])

function value(tokens: Token[], index: number): string | undefined {
  const token = tokens[index]
  return token?.kind === "name" || token?.kind === "punctuation" ? token.value : undefined
}

function delimiterPairs(tokens: Token[]): Map<number, number> {
  const opening = new Set(["(", "[", "{"])
  const closing = new Map([[")", "("], ["]", "["], ["}", "{"]])
  const stack: number[] = []
  const pairs = new Map<number, number>()
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "punctuation") continue
    if (opening.has(token.value)) {
      stack.push(index)
    } else if (closing.has(token.value)) {
      const start = stack.pop()
      if (start !== undefined && tokens[start].value === closing.get(token.value)) {
        pairs.set(start, index)
        pairs.set(index, start)
      } else {
        stack.length = 0
      }
    }
  }
  return pairs
}

function componentStruct(tokens: Token[], start: number, pairs: ReadonlyMap<number, number>): boolean {
  let index = start - 1
  while (value(tokens, index) === "export" || value(tokens, index) === "default") index--
  while (index > 0) {
    if (value(tokens, index) === ")") index = (pairs.get(index) ?? 0) - 1
    if (tokens[index]?.kind !== "name" || value(tokens, index - 1) !== "@") return false
    if (tokens[index].value === "Component" || tokens[index].value === "ComponentV2") return true
    index -= 2
  }
  return false
}

function structMembers(tokens: Token[], start: number, end: number, pairs: ReadonlyMap<number, number>) {
  const builders = new Set(["build"])
  const state = new Set<string>()
  for (let index = start + 1; index < end; index++) {
    const token = value(tokens, index)
    if (token === "{" || token === "(" || token === "[") {
      index = pairs.get(index) ?? index
      continue
    }
    if (token !== "@") continue
    const decorator = value(tokens, index + 1)
    let name = index + 2
    while (["public", "private", "protected", "async"].includes(value(tokens, name) ?? "")) name++
    if (tokens[name]?.kind !== "name") continue
    if (decorator === "Builder" && value(tokens, name + 1) === "(") builders.add(tokens[name].value)
    if ((decorator === "State" || decorator === "Local") && ["=", ":"].includes(value(tokens, name + 1) ?? "")) state.add(tokens[name].value)
  }
  return { builders, state }
}

function declaredComponentNames(tokens: Token[]): Set<string> {
  const names = new Set<string>()
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "name" || !renderers.has(token.value)) continue
    const previous = value(tokens, index - 1)
    const next = value(tokens, index + 1)
    if (["as", "let", "const", "var", "function", "class", "struct", "import"].includes(previous ?? "") ||
      next === ":" || next === "as" || next === "from") {
      names.add(token.value)
    } else if (["{", ","].includes(previous ?? "")) {
      // Named imports and destructured bindings may use the built-in names.
      let cursor = index - 1
      while (value(tokens, cursor) === "," || tokens[cursor]?.kind === "name") cursor--
      if (value(tokens, cursor) === "{" && ["import", "const", "let", "var"].includes(value(tokens, cursor - 1) ?? "")) {
        names.add(token.value)
      }
    }
  }
  return names
}

function receiver(tokens: Token[], end: number, floor: number, pairs: ReadonlyMap<number, number>): string | undefined {
  for (let index = end; index >= floor;) {
    if (value(tokens, index) === "}") {
      const open = pairs.get(index)
      if (open === undefined || open <= floor) return
      index = open - 1
    }
    if (value(tokens, index) !== ")") return
    const open = pairs.get(index)
    if (open === undefined || open <= floor || tokens[open - 1]?.kind !== "name") return
    const name = tokens[open - 1].value
    const previous = value(tokens, open - 2)
    if (previous !== ".") return previous !== "new" && previous !== "?." && components.has(name) ? name : undefined
    index = open - 3
  }
}

function methodCall(tokens: Token[], index: number): MethodCall | undefined {
  if (value(tokens, index) !== "this" || value(tokens, index + 1) !== "." || tokens[index + 2]?.kind !== "name") return
  const method = tokens[index + 2]
  return { name: method.value, line: method.line, offset: tokens[index].offset }
}

function firstTokenAt(tokens: Token[], offset: number): number {
  let low = 0
  let high = tokens.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (tokens[middle].offset < offset) low = middle + 1
    else high = middle
  }
  return low
}

function memberPath(tokens: Token[], start: number, state: ReadonlySet<string>) {
  if (value(tokens, start) !== "this" || value(tokens, start + 1) !== "." || !state.has(value(tokens, start + 2) ?? "")) return
  const fields = [tokens[start + 2].value]
  let end = start + 3
  while (value(tokens, end) === "." && tokens[end + 1]?.kind === "name") {
    fields.push(tokens[end + 1].value)
    end += 2
  }
  return { path: fields.join("."), end }
}

function qualifiedCall(tokens: Token[], start: number, pairs: ReadonlyMap<number, number>): number | undefined {
  if (tokens[start]?.kind !== "name") return
  let cursor = start + 1
  while (value(tokens, cursor) === "." && tokens[cursor + 1]?.kind === "name") cursor += 2
  if (value(tokens, cursor) === "(") return pairs.get(cursor)
}

function promiseReceiver(tokens: Token[], binding: number, assignment: number, floor: number, pairs: ReadonlyMap<number, number>) {
  const parameterName = tokens[binding]
  if (parameterName?.kind !== "name") return
  let valueEnd = binding + 1
  while (value(tokens, valueEnd) === "." && tokens[valueEnd + 1]?.kind === "name") valueEnd += 2
  const next = tokens[valueEnd]
  if (next && next.line === tokens[valueEnd - 1].line && ![";", "}", ","].includes(value(tokens, valueEnd) ?? "")) return

  for (let index = assignment - 1; index > floor; index--) {
    if (value(tokens, index) !== "then" || value(tokens, index - 1) !== "." || value(tokens, index + 1) !== "(") continue
    const close = pairs.get(index + 1)
    if (close === undefined || close <= binding) continue
    let first = index + 2
    if (value(tokens, first) === "async") first++
    const wrapped = value(tokens, first) === "("
    const last = wrapped ? pairs.get(first) : first
    const name = first + (wrapped ? 1 : 0)
    if (last === undefined || tokens[name]?.kind !== "name" || tokens[name].value !== parameterName.value ||
      value(tokens, last + 1) !== "=>" || value(tokens, last + 2) !== "{") continue
    const bodyEnd = pairs.get(last + 2)
    if (bodyEnd === undefined || assignment <= last + 2 || binding >= bodyEnd) continue

    const receiverEnd = index - 2
    const receiverOpen = value(tokens, receiverEnd) === ")" ? pairs.get(receiverEnd) : undefined
    if (receiverOpen === undefined) continue
    let receiver = receiverOpen - 1
    while (value(tokens, receiver - 1) === "." && tokens[receiver - 2]?.kind === "name") receiver -= 2
    if (receiver < floor || value(tokens, receiver - 1) === "." || qualifiedCall(tokens, receiver, pairs) !== receiverEnd) continue
    return { start: receiver, end: receiverEnd }
  }
}

function assignmentValue(tokens: Token[], assignment: number, equals: number, floor: number, pairs: ReadonlyMap<number, number>) {
  let start = equals + 1
  if (value(tokens, start) === "await") start++
  const end = qualifiedCall(tokens, start, pairs)
  const range = end === undefined ? promiseReceiver(tokens, start, assignment, floor, pairs) : { start, end }
  if (!range) return
  const method = methodCall(tokens, range.start)
  return { startOffset: tokens[range.start].offset, endOffset: tokens[range.end].offset + 1,
    valueLine: tokens[range.start].line, methodCalls: method ? [method] : [] }
}

function lifecycleBindings(tokens: Token[], owner: string, members: readonly CallableRange[], builders: readonly CallableRange[],
    state: ReadonlySet<string>, shadowed: ReadonlySet<string>, pairs: ReadonlyMap<number, number>): ArkUiHandler[] {
  const lifecycles = members.filter(scope => scope.name && lifecycleNames.has(scope.name))
  if (!state.size || !lifecycles.length) return []

  const reads = new Map<string, { component: string; line: number }>()
  for (const builder of builders) {
    for (let cursor = firstTokenAt(tokens, builder.startOffset); tokens[cursor]?.offset < builder.endOffset; cursor++) {
      const token = tokens[cursor]
      if (token.kind !== "name" || !renderers.has(token.value) || shadowed.has(token.value) || value(tokens, cursor + 1) !== "(" ||
        [".", "?.", "new"].includes(value(tokens, cursor - 1) ?? "")) continue
      const read = memberPath(tokens, cursor + 2, state)
      if (read && [",", ")"].includes(value(tokens, read.end) ?? "") && !reads.has(read.path)) {
        reads.set(read.path, { component: token.value, line: token.line })
      }
    }
  }
  if (!reads.size) return []

  const handlers: ArkUiHandler[] = []
  for (const lifecycle of lifecycles) {
    const start = firstTokenAt(tokens, lifecycle.startOffset)
    const writers = new Set([lifecycle])
    for (let cursor = start; tokens[cursor]?.offset < lifecycle.endOffset; cursor++) {
      const call = value(tokens, cursor + 3) === "(" ? methodCall(tokens, cursor) : undefined
      const matches = call ? members.filter(scope => scope.name === call.name) : []
      if (matches.length === 1) writers.add(matches[0])
    }
    for (const writer of writers) {
      const writerStart = firstTokenAt(tokens, writer.startOffset)
      for (let cursor = writerStart; tokens[cursor]?.offset < writer.endOffset; cursor++) {
        const property = memberPath(tokens, cursor, state)
        const read = property ? reads.get(property.path) : undefined
        if (!property || !read || value(tokens, property.end) !== "=" || value(tokens, property.end + 1) === "=") continue
        const result = assignmentValue(tokens, cursor, property.end, writerStart, pairs)
        if (!result) continue
        handlers.push({ owner, component: read.component, event: lifecycle.name!, line: tokens[start].line,
          startOffset: result.startOffset, endOffset: result.endOffset, methodCalls: result.methodCalls,
          stateBinding: { path: property.path, writeLine: tokens[cursor].line, renderLine: read.line, valueLine: result.valueLine } })
      }
    }
  }
  return handlers
}

function callback(tokens: Token[], open: number, close: number, pairs: ReadonlyMap<number, number>) {
  const direct = open + 4 === close ? methodCall(tokens, open + 1) : undefined
  if (direct) return { startOffset: direct.offset, endOffset: direct.offset, methodCalls: [direct] }

  let start = open + 1
  if (value(tokens, start) === "async") start++
  if (value(tokens, start) === "(") start = (pairs.get(start) ?? close) + 1
  else if (tokens[start]?.kind === "name") start++
  if (value(tokens, start) !== "=>" || start + 1 >= close) return
  start++
  let end = close
  if (value(tokens, start) === "{") {
    if (pairs.get(start) !== close - 1) return
    start++
    end--
  }
  const methodCalls: MethodCall[] = []
  for (let index = start; index < end; index++) {
    const call = value(tokens, index + 3) === "(" ? methodCall(tokens, index) : undefined
    if (call) methodCalls.push(call)
  }
  return { startOffset: tokens[start].offset, endOffset: tokens[end].offset, methodCalls }
}

/** Find declarative event handlers whose source spans can be joined to executable evidence. */
export function findArkUiHandlers(source: string, callables: readonly CallableRange[]): ArkUiHandler[] {
  if (!callables.length || !source.includes("@Component")) return []
  const tokens = lex(source)
  const pairs = delimiterPairs(tokens)
  const shadowed = declaredComponentNames(tokens)
  const handlers: ArkUiHandler[] = []
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "name" || token.value !== "struct" || tokens[index + 1]?.kind !== "name" ||
      value(tokens, index + 2) !== "{" || !componentStruct(tokens, index, pairs)) continue
    const end = pairs.get(index + 2)
    if (end === undefined) continue
    const owner = tokens[index + 1].value
    const { builders, state } = structMembers(tokens, index + 2, end, pairs)
    const members = callables.filter(scope => scope.owner === owner && scope.startOffset > token.offset && scope.endOffset <= tokens[end].offset)
    const declarations = members.filter(scope => scope.name && builders.has(scope.name))
    if (!declarations.length) continue

    for (let cursor = index + 3; cursor < end; cursor++) {
      const event = tokens[cursor]
      if (event.kind !== "name" || !events.has(event.value) || value(tokens, cursor - 1) !== "." || value(tokens, cursor + 1) !== "(") continue
      const builder = declarations.find(scope => scope.startOffset <= event.offset && event.offset < scope.endOffset)
      if (!builder) continue
      const component = receiver(tokens, cursor - 2, index + 3, pairs)
      if (!component || shadowed.has(component)) continue
      const close = pairs.get(cursor + 1)
      if (close === undefined || tokens[close].offset >= builder.endOffset) continue
      const body = callback(tokens, cursor + 1, close, pairs)
      if (body) handlers.push({ owner, component, event: event.value, line: event.line, ...body })
    }
    handlers.push(...lifecycleBindings(tokens, owner, members, declarations, state, shadowed, pairs))
  }
  return handlers
}
