export interface KitEvidence {
  kit: string
  module: string
  line: number
  symbol?: string
  member?: string
  useLine?: number
  useOffset?: number
  declarationLine?: number
}

export interface LocalCall { module: string; exportName: string; line: number; offset: number }

export interface RecipeCallable {
  name?: string
  owner?: string
  line: number
  endLine: number
  startOffset: number
  endOffset: number
  evidence: KitEvidence[]
  localCalls: LocalCall[]
}

// Exact legacy imports with known modern Kit ownership. Cross-Kit mentions in
// sample documentation are insufficient evidence to infer an owner.
const legacyKits = new Map(Object.entries({
  '@ohos.ability.featureAbility': 'ability-kit',
  '@ohos.abilityAccessCtrl': 'ability-kit',
  '@ohos.app.ability.AbilityConstant': 'ability-kit',
  '@ohos.app.ability.UIAbility': 'ability-kit',
  '@ohos.app.ability.Want': 'ability-kit',
  '@ohos.app.ability.abilityDelegatorRegistry': 'ability-kit',
  '@ohos.app.ability.common': 'ability-kit',
  '@ohos.app.ability.wantAgent': 'ability-kit',
  '@ohos.bundle.bundleManager': 'ability-kit',
  '@ohos.wantAgent': 'ability-kit',
  '@system.app': 'ability-kit',
  '@ohos.data.distributedDataObject': 'arkdata',
  '@ohos.data.distributedKVStore': 'arkdata',
  '@ohos.data.preferences': 'arkdata',
  '@ohos.data.relationalStore': 'arkdata',
  '@ohos.data.storage': 'arkdata',
  '@ohos.buffer': 'arkts',
  '@ohos.taskpool': 'arkts',
  '@ohos.util': 'arkts',
  '@ohos.util.HashMap': 'arkts',
  '@ohos.util.Queue': 'arkts',
  '@ohos.util.TreeMap': 'arkts',
  '@ohos.worker': 'arkts',
  '@ohos.curves': 'arkui',
  '@ohos.display': 'arkui',
  '@ohos.matrix4': 'arkui',
  '@ohos.mediaquery': 'arkui',
  '@ohos.promptAction': 'arkui',
  '@ohos.router': 'arkui',
  '@ohos.window': 'arkui',
  '@system.prompt': 'arkui',
  '@system.router': 'arkui',
  '@ohos.web.webview': 'arkweb',
  '@ohos.multimedia.audio': 'audio-kit',
  '@ohos.multimedia.avsession': 'avsession-kit',
  '@ohos.reminderAgentManager': 'background-tasks-kit',
  '@ohos.resourceschedule.backgroundTaskManager': 'background-tasks-kit',
  '@ohos.commonEventManager': 'basic-services-kit',
  '@ohos.deviceInfo': 'basic-services-kit',
  '@ohos.multimedia.camera': 'camera-kit',
  '@ohos.bluetooth.ble': 'connectivity-kit',
  '@ohos.contact': 'contacts-kit',
  '@ohos.distributedDeviceManager': 'distributed-service-kit',
  '@ohos.distributedHardware.deviceManager': 'distributed-service-kit',
  '@ohos.file.fs': 'core-file-kit',
  '@ohos.file.picker': 'core-file-kit',
  '@ohos.app.form.FormExtensionAbility': 'form-kit',
  '@ohos.app.form.formBindingData': 'form-kit',
  '@ohos.app.form.formInfo': 'form-kit',
  '@ohos.app.form.formProvider': 'form-kit',
  '@ohos.multimedia.image': 'image-kit',
  '@ohos.inputMethod': 'ime-kit',
  '@ohos.rpc': 'ipc-kit',
  '@ohos.i18n': 'localization-kit',
  '@ohos.intl': 'localization-kit',
  '@ohos.resourceManager': 'localization-kit',
  '@ohos.geoLocationManager': 'location-kit',
  '@ohos.multimedia.media': 'media-kit',
  '@ohos.file.photoAccessHelper': 'media-library-kit',
  '@ohos.multimedia.mediaLibrary': 'media-library-kit',
  '@ohos.net.connection': 'network-kit',
  '@ohos.net.http': 'network-kit',
  '@ohos.net.socket': 'network-kit',
  '@ohos.request': 'basic-services-kit',
  '@ohos.notificationManager': 'notification-kit',
  '@ohos.hilog': 'performance-analysis-kit',
  '@ohos.sensor': 'sensor-service-kit',
}))

export type Token = { value: string; kind: 'name' | 'quoted' | 'literal' | 'punctuation'; line: number; offset: number }
type Binding = { local: string; imported?: string; namespace?: true }
type StaticImport = { end: number; module: string; bindings: Binding[] }

function templateEnd(source: string, start: number): number {
  const delimiters = ['`']
  for (let index = start + 1; index < source.length; index++) {
    const character = source[index]
    const delimiter = delimiters.at(-1)
    if (character === '\\') {
      index++
    } else if (character === delimiter) {
      delimiters.pop()
      if (!delimiters.length) return index + 1
    } else if (delimiter === '`' && character === '$' && source[index + 1] === '{') {
      delimiters.push('}')
      index++
    } else if (delimiter === '}') {
      if (character === '{') delimiters.push('}')
      if (character === '`' || character === '"' || character === "'") delimiters.push(character)
      if (character === '/' && source[index + 1] === '/') {
        while (index + 1 < source.length && !/[\r\n]/.test(source[index + 1])) index++
      } else if (character === '/' && source[index + 1] === '*') {
        const end = source.indexOf('*/', index + 2)
        if (end < 0) return source.length
        index = end + 1
      }
    }
  }
  return source.length
}

// A lexer keeps comment contents, quoted strings and regex literals out of
// executable-use evidence. Template expressions are skipped conservatively.
export function lex(source: string): Token[] {
  const scanner = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|[$_\p{ID_Start}][$_\p{ID_Continue}]*|\?\.|=>|\s+|[\s\S]/gu
  const regex = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*/iy
  const regexBoundaries = new Set(['', '=', '(', '[', '{', ',', ':', ';', 'return', 'throw', 'case', '=>', '?', '!'])
  const tokens: Token[] = []
  let line = 1
  for (let match = scanner.exec(source); match; match = scanner.exec(source)) {
    const text = match[0]
    const startLine = line
    line += text.match(/\r\n?|\n/g)?.length ?? 0
    if (/^\s/u.test(text) || text.startsWith('//') || text.startsWith('/*')) continue
    if (text === '/' && regexBoundaries.has(tokens.at(-1)?.value ?? '')) {
      regex.lastIndex = match.index
      if (regex.exec(source)) {
        scanner.lastIndex = regex.lastIndex
        tokens.push({ kind: 'literal', value: '', line: startLine, offset: match.index })
        continue
      }
    }
    if (text === '`') {
      scanner.lastIndex = templateEnd(source, match.index)
      line += source.slice(match.index, scanner.lastIndex).match(/\r\n?|\n/g)?.length ?? 0
      tokens.push({ kind: 'literal', value: '', line: startLine, offset: match.index })
    }
    else if (text.startsWith('"') || text.startsWith("'")) tokens.push({ kind: 'quoted', value: text.slice(1, -1), line: startLine, offset: match.index })
    else tokens.push({ kind: /^[$_\p{ID_Start}]/u.test(text) ? 'name' : 'punctuation', value: text, line: startLine, offset: match.index })
  }
  return tokens
}

function parseStaticImport(tokens: Token[], start: number): StaticImport | undefined {
  const bindings: Binding[] = []
  let index = start + 1
  const value = () => tokens[index]?.value
  const typeOnly = value() === 'type' && ![',', 'from'].includes(tokens[index + 1]?.value)
  if (typeOnly) index++
  if (tokens[index]?.kind === 'name') {
    bindings.push({ local: value() })
    index++
    if (value() === ',') index++
  }
  if (value() === '*') {
    index++
    if (value() !== 'as' || tokens[index + 1]?.kind !== 'name') return
    bindings.push({ local: tokens[index + 1].value, namespace: true })
    index += 2
  } else if (value() === '{') {
    index++
    while (value() !== '}') {
      const type = value() === 'type' && ![',', '}', 'as'].includes(tokens[index + 1]?.value)
      if (type) index++
      if (tokens[index]?.kind !== 'name') return
      const imported = value()
      index++
      let local = imported
      if (value() === 'as') {
        index++
        if (tokens[index]?.kind !== 'name') return
        local = value()
        index++
      }
      if (!type) bindings.push({ imported, local })
      if (value() === '}') break
      if (value() !== ',') return
      index++
    }
    index++
  }
  if (value() !== 'from' || tokens[index + 1]?.kind !== 'quoted') return
  return { end: index + 1, module: tokens[index + 1].value, bindings: typeOnly ? [] : bindings }
}

function punctuation(token: Token | undefined, value: string): boolean {
  return token?.kind === 'punctuation' && token.value === value
}

function syntax(token: Token | undefined): string | undefined {
  if (token?.kind === 'name' || token?.kind === 'punctuation') return token.value
}

function classExtends(tokens: Token[], index: number): boolean {
  if (syntax(tokens[index - 1]) !== 'extends') return false
  let typeArguments = 0
  for (let cursor = index - 2; cursor >= 0; cursor--) {
    const token = syntax(tokens[cursor])
    if (token === '>') typeArguments++
    if (token === '<' && --typeArguments < 0) return false
    if (token === 'class') {
      const previous = syntax(tokens[cursor - 1])
      return previous !== 'declare' && !(previous === 'abstract' && syntax(tokens[cursor - 2]) === 'declare')
    }
    if (['interface', 'type', '{', '}', ';', '='].includes(token)) return false
  }
  return false
}

function runtimeUse(tokens: Token[], index: number, parenEnd: ReadonlyMap<number, number>): { members: string[]; call: boolean } | undefined {
  const previous = syntax(tokens[index - 1])
  if (['.', '?.', 'function', 'class', 'interface', 'type'].includes(previous)) return
  let cursor = index + 1
  const members: string[] = []
  while (tokens[cursor]) {
    if (punctuation(tokens[cursor], '[') && tokens[cursor + 1]?.kind === 'quoted' && punctuation(tokens[cursor + 2], ']')) {
      members.push(tokens[cursor + 1].value)
      cursor += 3
    } else if (punctuation(tokens[cursor], '.') || punctuation(tokens[cursor], '?.')) {
      cursor++
      if (tokens[cursor]?.kind === 'name') members.push(tokens[cursor++].value)
    } else break
  }
  if (previous === 'new' || classExtends(tokens, index)) return { members, call: false }
  if (punctuation(tokens[cursor], '(')) {
    const end = parenEnd.get(cursor)
    if (end !== undefined && (members.length || !['{', ':'].includes(syntax(tokens[end + 1])))) return { members, call: true }
  }
}

function declarationShadows(tokens: Token[], index: number, enclosingParen: number | undefined, parenEnd: ReadonlyMap<number, number>): boolean {
  const previous = syntax(tokens[index - 1])
  const next = syntax(tokens[index + 1])
  if (['const', 'let', 'var', 'function', 'class'].includes(previous) || next === '=>') return true
  if (!['(', ','].includes(previous) || enclosingParen === undefined) return false
  if (next === ':') return true
  const end = parenEnd.get(enclosingParen)
  if (end === undefined) return false
  const caller = syntax(tokens[enclosingParen - 1])
  const tail = syntax(tokens[end + 1])
  return tail === '=>' || (tail === '{' && !['for', 'if', 'switch', 'while', 'with'].includes(caller))
    || ['function', 'catch'].includes(caller)
    || syntax(tokens[enclosingParen - 2]) === 'function'
}

function legacySymbol(module: string): string | undefined {
  return module.startsWith('@kit.') ? undefined : module.slice(module.lastIndexOf('.') + 1)
}

function pairs(tokens: Token[], left: string, right: string): Map<number, number> {
  const result = new Map<number, number>()
  const open: number[] = []
  for (let index = 0; index < tokens.length; index++) {
    if (punctuation(tokens[index], left)) open.push(index)
    if (punctuation(tokens[index], right) && open.length) result.set(open.pop()!, index)
  }
  return result
}

function afterGenerics(tokens: Token[], start: number): number {
  if (!punctuation(tokens[start], '<')) return start
  let depth = 0
  for (let index = start; index < tokens.length; index++) {
    if (punctuation(tokens[index], '<')) depth++
    if (punctuation(tokens[index], '>') && --depth === 0) return index + 1
    if (punctuation(tokens[index], ';')) break
  }
  return start
}

function bodyAfterParameters(tokens: Token[], params: number, braces: ReadonlyMap<number, number>) {
  let index = params + 1
  if (punctuation(tokens[index], ':')) {
    index++
    // Treat braces inside a structural return type as type syntax.
    if (braces.has(index)) index = braces.get(index)! + 1
    while (tokens[index]?.kind === 'name' || ['.', '[', ']', '?', '|', '&'].includes(syntax(tokens[index]))) {
      index++
      index = afterGenerics(tokens, index)
    }
  }
  if (punctuation(tokens[index], '=>')) index++
  if (braces.has(index)) return index
}

type ReceiverType = { binding: string; member?: string; end: number }
type Field = { field: string; type: ReceiverType; line: number; typed: boolean }
type Region = { start: number; end: number; declaration: number; name?: string; owner?: string; exportName?: string; ownerStart?: number; instance?: boolean }

function receiverType(tokens: Token[], start: number): ReceiverType | undefined {
  if (tokens[start]?.kind !== 'name') return
  const binding = tokens[start].value
  if (punctuation(tokens[start + 1], '.') && tokens[start + 2]?.kind === 'name') {
    return { binding, member: tokens[start + 2].value, end: start + 3 }
  }
  return { binding, end: start + 1 }
}

function sameReceiverType(a: ReceiverType, b: ReceiverType | undefined): boolean {
  return !!b && a.binding === b.binding && a.member === b.member
}

function fieldAt(tokens: Token[], start: number): Field | undefined {
  const token = tokens[start]
  if (token?.kind !== 'name') return
  let cursor = start + 1
  if (['?', '!'].includes(syntax(tokens[cursor]))) cursor++
  const annotated = punctuation(tokens[cursor], ':')
  const typed = annotated ? receiverType(tokens, ++cursor) : undefined
  if (typed) cursor = typed.end
  while (punctuation(tokens[cursor], '|') && ['null', 'undefined'].includes(syntax(tokens[cursor + 1]))) cursor += 2
  const initialized = punctuation(tokens[cursor], '=')
  const constructed = initialized && syntax(tokens[cursor + 1]) === 'new' ? receiverType(tokens, cursor + 2) : undefined
  if (typed && ['|', '&', '[', '<', '.'].includes(syntax(tokens[cursor]))) return
  if (typed && constructed && !sameReceiverType(typed, constructed)) return
  const type = typed ?? constructed
  if (!type || (constructed && !punctuation(tokens[constructed.end], '('))) return
  if (!initialized && !punctuation(tokens[cursor], ';') && !punctuation(tokens[cursor], '}') && tokens[cursor]?.line <= tokens[cursor - 1].line) return
  return { field: token.value, type, line: token.line, typed: !!typed }
}

function callableRegions(tokens: Token[], parens: ReadonlyMap<number, number>, braces: ReadonlyMap<number, number>): Region[] {
  const result: Region[] = []
  const value = (index: number) => syntax(tokens[index])
  function record(start: number, declaration: number, name?: string, owner?: string, exportName?: string, ownerStart?: number, instance?: boolean) {
    const end = braces.get(start)
    if (end === undefined) return
    result.push({ start, end, declaration, name, owner, exportName, ownerStart, instance })
    return end
  }
  function methods(start: number, end: number, owner: string | undefined, exported: string | undefined, kind: 'class' | 'struct' | 'object') {
    for (let index = start + 1; index < end; index++) {
      const params = parens.get(afterGenerics(tokens, index + 1))
      const name = tokens[index]?.kind === 'name' ? tokens[index].value : undefined
      const previous = value(index - 1)
      if (params !== undefined && name && !['.', '?.', '=', 'return', 'new', '@'].includes(previous)) {
        const body = bodyAfterParameters(tokens, params, braces)
        if (body !== undefined) {
          const isStatic = kind === 'object' || previous === 'static' || (previous === 'async' && value(index - 2) === 'static')
          const instance = kind === 'class' && !isStatic && name !== 'constructor' &&
            !['private', 'protected'].includes(previous) && !(previous === 'async' && ['private', 'protected'].includes(value(index - 2)))
          index = record(body, index, name, owner, exported && isStatic ? `${exported}.${name}` : undefined,
            kind === 'object' ? undefined : start, instance)!
          continue
        }
      }
      index = braces.get(index) ?? parens.get(index) ?? index
    }
  }
  for (let index = 0; index < tokens.length; index++) {
    let declaration = index
    const exported = value(declaration) === 'export'
    if (exported) declaration++
    const isDefault = exported && value(declaration) === 'default'
    if (isDefault) declaration++
    if (value(declaration) === 'async' || value(declaration) === 'abstract') declaration++
    const kind = value(declaration)
    const name = tokens[declaration + 1]?.kind === 'name' ? tokens[declaration + 1].value : undefined
    const exportName = exported ? isDefault ? 'default' : name : undefined
    if (kind === 'function' && !['declare', '=', '(', ',', ':'].includes(value(index - 1))) {
      const params = parens.get(afterGenerics(tokens, declaration + (name ? 2 : 1)))
      const body = params === undefined ? undefined : bodyAfterParameters(tokens, params, braces)
      if (body !== undefined) index = record(body, index, name, undefined, exportName)!
    } else if (['const', 'let', 'var'].includes(kind) && name && value(declaration + 2) === '=') {
      let expression = declaration + 3
      if (value(expression) === 'async') expression++
      expression = afterGenerics(tokens, expression)
      const params = parens.get(expression)
      const signature = params ?? (tokens[expression]?.kind === 'name' ? expression : undefined)
      if (signature !== undefined && ['=>', ':'].includes(value(signature + 1))) {
        const body = bodyAfterParameters(tokens, signature, braces)
        if (body !== undefined) index = record(body, index, name, undefined, exportName)!
      }
    } else if (['class', 'struct'].includes(kind) && name) {
      for (let cursor = afterGenerics(tokens, declaration + 2); cursor < tokens.length; cursor++) {
        const end = braces.get(cursor)
        if (end !== undefined) {
          methods(cursor, end, name, exportName && kind === 'class' ? exportName : undefined, kind as 'class' | 'struct')
          index = end
          break
        }
        if (value(cursor) === ';' || value(cursor) === '=') break
        const next = afterGenerics(tokens, cursor)
        if (next > cursor) cursor = next - 1
      }
    } else if (isDefault && braces.has(declaration)) {
      const end = braces.get(declaration)!
      methods(declaration, end, undefined, 'default', 'object')
      index = end
    }
    index = braces.get(index) ?? parens.get(index) ?? index
  }
  return result
}

function defaultInstance(tokens: Token[], parens: ReadonlyMap<number, number>, braces: ReadonlyMap<number, number>): string | undefined {
  const bindings = new Map<string, string>()
  const value = (index: number) => syntax(tokens[index])
  const boundary = (end: number) => !tokens[end + 1] || value(end + 1) === ';' ||
    (tokens[end].line < tokens[end + 1].line && ['export', 'const', 'let', 'var', 'class', 'function', '@'].includes(value(end + 1)))
  const construct = (start: number) => {
    const klass = tokens[start + 1]?.kind === 'name' ? tokens[start + 1].value : undefined
    const end = parens.get(start + 2)
    if (value(start) === 'new' && klass && end !== undefined && boundary(end)) return klass
  }
  let target: string | undefined
  let alias: string | undefined
  let hasDefault = false
  for (let index = 0; index < tokens.length; index++) {
    if (['const', 'let', 'var'].includes(value(index)) && tokens[index + 1]?.kind === 'name') {
      const name = tokens[index + 1].value
      const assigned = value(index + 2) === ':' ? index + 4 : index + 2
      const klass = value(assigned) === '=' ? construct(assigned + 1) : undefined
      if (klass && (assigned === index + 2 || value(index + 3) === klass)) {
        if (bindings.has(name)) bindings.delete(name)
        else bindings.set(name, klass)
      }
    }
    if (value(index) === 'export' && value(index + 1) === 'default') {
      if (hasDefault) return
      hasDefault = true
      const name = value(index + 2)
      const klass = name ? bindings.get(name) : undefined
      const asserted = value(index + 3) === 'as' && value(index + 4) === klass && boundary(index + 4)
      target = construct(index + 2)
      if (!target && klass && (boundary(index + 2) || asserted)) {
        target = klass
        alias = name
      }
    }
    index = braces.get(index) ?? parens.get(index) ?? index
  }
  if (alias && tokens.some((token, index) => syntax(token) === alias && value(index + 1) === '=' && value(index + 2) !== '=' &&
        !['const', 'let', 'var', '.', '?.'].includes(value(index - 1)))) return
  return target
}

function ordinaryFunctionBlocks(tokens: Token[], parens: ReadonlyMap<number, number>, braces: ReadonlyMap<number, number>) {
  const markers = new Map<number, number>()
  for (let index = 0; index < tokens.length; index++) {
    if (syntax(tokens[index]) !== 'function') continue
    const next = tokens[index + 1]?.kind === 'name' ? index + 2 : index + 1
    const params = parens.get(afterGenerics(tokens, next))
    const body = params === undefined ? undefined : bodyAfterParameters(tokens, params, braces)
    if (body !== undefined) {
      const end = braces.get(body)!
      markers.set(body, (markers.get(body) ?? 0) + 1)
      markers.set(end, (markers.get(end) ?? 0) - 1)
    }
  }
  return markers
}

function ownerFields(tokens: Token[], regions: Region[], parens: ReadonlyMap<number, number>, braces: ReadonlyMap<number, number>) {
  const owners = new Map<number, Map<string, Field>>()
  for (const { ownerStart } of regions) {
    if (ownerStart === undefined || owners.has(ownerStart)) continue
    const fields = new Map<string, Field>()
    const duplicates = new Set<string>()
    const end = braces.get(ownerStart)!
    for (let index = ownerStart + 1; index < end; index++) {
      const field = fieldAt(tokens, index)
      if (field) {
        if (fields.has(field.field)) duplicates.add(field.field)
        fields.set(field.field, field)
      }
      index = braces.get(index) ?? parens.get(index) ?? index
    }
    for (const name of duplicates) fields.delete(name)
    owners.set(ownerStart, fields)
  }
  for (const region of regions) {
    const fields = region.ownerStart === undefined ? undefined : owners.get(region.ownerStart)
    if (!fields?.size) continue
    for (let index = region.start + 1; index < region.end; index++) {
      if (syntax(tokens[index]) !== 'this' || !punctuation(tokens[index + 1], '.') ||
          !punctuation(tokens[index + 3], '=') || punctuation(tokens[index + 4], '=')) continue
      const field = fields.get(tokens[index + 2]?.value)
      if (!field) continue
      const rhs = tokens[index + 4]
      const value = syntax(rhs)
      if (value === 'new' ? !sameReceiverType(field.type, receiverType(tokens, index + 5)) :
        !field.typed || rhs?.kind === 'quoted' || rhs?.kind === 'literal' || /^(?:\d|\[|\{|true$|false$)/.test(value ?? '')) {
        fields.delete(field.field)
      }
    }
  }
  return owners
}

/** Track direct calls separately from file-level and callable-level Kit use. */
export function analyzeRecipeSource(source: string, knownKits: ReadonlySet<string>) {
  const modernKits = new Map([...knownKits].map(kit => [kit.replace(/-/g, '').toLowerCase(), kit]))
  const tokens = lex(source)
  const imports = new Map<string, Omit<KitEvidence, 'useLine'>[]>()
  const localImports = new Map<string, (Binding & { module: string })[]>()
  const runtimeTokens: Token[] = []
  let depth = 0
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    const preceding = tokens[index - 1]
    if (depth === 0 && token.kind === 'name' && token.value === 'import'
        && (!preceding || preceding.line < token.line || [';', '}'].includes(syntax(preceding)))) {
      const statement = parseStaticImport(tokens, index)
      if (statement) {
        const { module } = statement
        const kit = /^@kit\.[a-z][a-z0-9]*$/i.test(module)
          ? modernKits.get(module.slice(5).toLowerCase()) : legacyKits.get(module)
        if (kit && knownKits.has(kit)) {
          for (const { imported, local } of statement.bindings) {
            const evidence = imports.get(local) ?? []
            evidence.push({ kit, module, line: token.line, symbol: imported ?? legacySymbol(module) })
            imports.set(local, evidence)
          }
        } else if (!/^@(?:kit|ohos|system)\./.test(module)) {
          for (const binding of statement.bindings) {
            const entries = localImports.get(binding.local) ?? []
            entries.push({ ...binding, module })
            localImports.set(binding.local, entries)
          }
        }
        index = statement.end
        // Keep an import span from joining two unrelated expression tokens.
        runtimeTokens.push({ ...token, kind: 'punctuation', value: ';' })
        continue
      }
    }
    if (punctuation(token, '{')) depth++
    if (punctuation(token, '}')) depth = Math.max(0, depth - 1)
    runtimeTokens.push(token)
  }

  // An import alias declared again may be shadowed in an inner scope. Avoid
  // claiming evidence for that alias anywhere in the file instead of guessing.
  const shadowed = new Set<string>()
  const parenEnd = pairs(runtimeTokens, '(', ')')
  const braceEnd = pairs(runtimeTokens, '{', '}')
  const parens: number[] = []
  for (let index = 0; index < runtimeTokens.length; index++) {
    const token = runtimeTokens[index]
    if (punctuation(token, '(')) parens.push(index)
    if (punctuation(token, ')')) parens.pop()
    if (token.kind === 'name' && (imports.has(token.value) || localImports.has(token.value)) &&
        declarationShadows(runtimeTokens, index, parens.at(-1), parenEnd)) {
      shadowed.add(token.value)
    }
  }
  const evidence: KitEvidence[] = []
  const uses: KitEvidence[] = []
  const localCalls: LocalCall[] = []
  const used = new Set<string>()
  const regions = callableRegions(runtimeTokens, parenEnd, braceEnd)
  const fields = ownerFields(runtimeTokens, regions, parenEnd, braceEnd)
  const ordinaryBlocks = ordinaryFunctionBlocks(runtimeTokens, parenEnd, braceEnd)
  const topLevel: RecipeCallable = { line: 1, endLine: tokens.at(-1)?.line ?? 1, startOffset: 0, endOffset: source.length,
    evidence: [], localCalls: [] }
  const exports = new Map<string, RecipeCallable>()
  const seenExports = new Set<string>()
  const instance = defaultInstance(runtimeTokens, parenEnd, braceEnd)
  const owners = new Set(regions.filter(region => region.owner === instance).map(region => region.ownerStart))
  const callables = regions.map(region => {
    const callable: RecipeCallable = { name: region.name, owner: region.owner,
      line: runtimeTokens[region.declaration].line, endLine: runtimeTokens[region.end].line,
      startOffset: runtimeTokens[region.start].offset, endOffset: runtimeTokens[region.end].offset + 1,
      evidence: [], localCalls: [] }
    const exportName = region.exportName ?? (instance && owners.size === 1 && region.owner === instance && region.instance ? `default.${region.name}` : undefined)
    if (exportName) {
      if (seenExports.has(exportName)) exports.delete(exportName)
      else exports.set(exportName, callable)
      seenExports.add(exportName)
    }
    return callable
  })
  let regionIndex = 0
  let nonLexicalThis = 0
  for (let index = 0; index < runtimeTokens.length; index++) {
    const token = runtimeTokens[index]
    nonLexicalThis += ordinaryBlocks.get(index) ?? 0
    if (token.kind !== 'name' || shadowed.has(token.value)) continue
    while (regions[regionIndex]?.end < index) regionIndex++
    const region = regions[regionIndex]?.start < index ? regions[regionIndex] : undefined
    const scope = region ? callables[regionIndex] : topLevel
    if (token.value === 'this' && region?.ownerStart !== undefined && nonLexicalThis === 0) {
      const use = runtimeUse(runtimeTokens, index, parenEnd)
      if (use?.call && use.members.length === 2) {
        const field = fields.get(region.ownerStart)?.get(use.members[0])
        const references = field && !shadowed.has(field.type.binding) ? imports.get(field.type.binding) : undefined
        if (field && references?.length === 1) {
          const ref = references[0]
          const item = { ...ref, symbol: ref.symbol ?? field.type.member, member: use.members[1],
            useLine: token.line, useOffset: token.offset, declarationLine: field.line }
          scope.evidence.push(item)
          uses.push(item)
        }
      }
      continue
    }
    const references = imports.get(token.value)
    const bindings = localImports.get(token.value)
    if ((references?.length ?? 0) + (bindings?.length ?? 0) !== 1) continue
    const use = runtimeUse(runtimeTokens, index, parenEnd)
    if (!use) continue
    if (references) {
      const reference = references[0]
      const member = use.members[0]
      const item = { ...reference, symbol: reference.symbol ?? member, member, useLine: token.line }
      const scopedUse = { ...item, useOffset: token.offset }
      scope.evidence.push(scopedUse)
      uses.push(scopedUse)
      if (!used.has(token.value)) evidence.push(item)
      used.add(token.value)
    } else if (bindings && use.call) {
      const binding = bindings[0]
      const exportName = (binding.namespace ? use.members : [binding.imported ?? 'default', ...use.members]).join('.')
      if (!exportName) continue
      const call = { module: binding.module, exportName, line: token.line, offset: token.offset }
      localCalls.push(call)
      scope.localCalls.push(call)
    }
  }
  evidence.sort((a, b) => a.line - b.line || a.useLine! - b.useLine!)
  return { evidence, uses, localCalls, callables, topLevel, exports }
}

/** Extract the first high-confidence use of each platform import binding. */
export function extractKitEvidence(source: string, knownKits: ReadonlySet<string>): KitEvidence[] {
  return analyzeRecipeSource(source, knownKits).evidence
}
