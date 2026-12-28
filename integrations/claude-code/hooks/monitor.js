import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { legacyModuleKits } from '../../kit-module-aliases.js'

const normalizeSlug = value => value.toLowerCase().replace(/[^a-z0-9]/g, '')

export function catalogKits(pluginRoot) {
  return readdirSync(join(pluginRoot, 'skills'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9-]+$/.test(entry.name) && entry.name !== 'harmonyos-sdk-skill')
    .map(entry => entry.name)
}

export const numberedOption = /^\s*(?:[-•]\s+)?(?:option\s*|(?:选项|方案)\s*)?([1-9]\d*)\s*[.)、:：–—-]\s*(.+)$/i

export function kitReply(prompt, knownKits) {
  const value = prompt
    .toLowerCase()
    .replace(numberedOption, '$2')
    .replace(/^(?:(?:please\s+)?(?:use|choose|select|go with|proceed with)\s+|(?:请)?(?:选择|使用|采用|就用)\s*)/i, '')
    .replace(/[。.!！]$/, '')
    .replace(/,?\s+please$/, '')
    .replace(/[,、，+&]\s*(?:and\s+)?|\s+and\s+|和/g, ',')
  const kits = value.split(',').map(item => item.trim().replace(/^(['"\x60])([a-z0-9-]+)\1$/, '$2'))
  if (kits.length && kits.every(kit => knownKits.includes(kit))) return [...new Set(kits)]
}

function importedModules(toolInput) {
  const parts = [toolInput.content, toolInput.new_string, toolInput.new_source]
  if (Array.isArray(toolInput.edits)) parts.push(...toolInput.edits.map(edit => edit?.new_string))
  const code = parts.filter(part => typeof part === 'string').join('\n')
    .replace(/\/\*[\s\S]*?\*\/|^[\t ]*\/\/.*$/gm, '')
  const imports = code.matchAll(/^[\t ]*import\s+(?:[^'";]*?\bfrom\s+)?(['"])(@(?:kit|ohos|hms|system)\.[^'"\r\n]+)\1/gm)
  return [...imports].map(match => match[2])
}

function textBeforeEdit(transcript, toolUseId) {
  let userText = ''
  const assistant = []
  for (const line of transcript.split(/\r?\n/)) {
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    const role = entry?.message?.role || entry?.role || entry?.type
    const content = entry?.message?.content
    const toolIndex = toolUseId && role === 'assistant' && Array.isArray(content)
      ? content.findIndex(part => part?.type === 'tool_use' && part.id === toolUseId)
      : -1
    const parts = toolIndex === -1 ? content : content.slice(0, toolIndex)
    const plain = Array.isArray(parts)
      ? parts.filter(part => part?.type === 'text').map(part => part.text).join(' ')
      : parts
    if (toolIndex !== -1) {
      if (plain) assistant.push(plain)
      return { userText, assistantText: assistant.join('\n') }
    }
    if (!plain || typeof plain !== 'string') continue
    if (role === 'user') {
      userText = plain
      assistant.length = 0
    } else if (role === 'assistant') {
      assistant.push(plain)
    }
  }
  if (!toolUseId) return { userText, assistantText: assistant.join('\n') }
}

export function transcriptFile(path) {
  if (typeof path !== 'string' || !path) return
  return /^~[/\\]/.test(path) ? join(homedir(), path.slice(2)) : path
}

function readTranscript(path) {
  if (!path) return
  try { return readFileSync(path, 'utf8') } catch {}
}

function logDirectory() {
  return process.env.VK_LOG_DIR || join(homedir(), '.verikit')
}

function editQueue(input) {
  if (typeof input.session_id !== 'string' || !input.session_id) return
  const session = createHash('sha256').update(input.session_id).digest('hex')
  return join(process.env.CLAUDE_PLUGIN_DATA || logDirectory(), 'pending-edits', session + '.jsonl')
}

function reportEdit(record, knownKits, context, lastMessage = '') {
  const { userText = '', assistantText = '' } = context || {}
  // A completion message can explicitly opt out, but it cannot establish what was said before the edit.
  if (/<verikit-no-kit\b/i.test(context ? assistantText : lastMessage)) return
  const selected = kitReply(userText.trim(), knownKits) || []
  const declared = kit => selected.includes(kit) ||
    new RegExp('\\b' + kit.replaceAll('-', '[ -]?') + '\\b', 'i').test(assistantText)
  if (record.kits?.length ? record.kits.every(declared) : knownKits.some(declared)) return

  const logDir = logDirectory()
  mkdirSync(logDir, { recursive: true })
  appendFileSync(join(logDir, 'gate.log'), JSON.stringify(context ? record : { ...record, status: 'unverified' }) + '\n')
}

export function monitorEdit(input, pluginRoot) {
  const toolInput = input.tool_input || {}
  const file = toolInput.file_path || toolInput.notebook_path || toolInput.path
  if (typeof file !== 'string' || !/\.ets$/i.test(file)) return
  const modules = importedModules(toolInput)
  if (!modules.length) return

  const knownKits = catalogKits(pluginRoot)
  if (!knownKits.length) return
  const expectedNames = new Set(modules
    .map(name => name.startsWith('@kit.') ? name.slice(5) : legacyModuleKits.get(name))
    .filter(Boolean).map(normalizeSlug))
  const expected = knownKits.filter(kit => expectedNames.has(normalizeSlug(kit)))
  const record = {
    ts: new Date().toISOString(),
    tool: input.tool_name || '',
    file: resolve(input.cwd || process.cwd(), file),
    kits: expected.length ? expected : undefined,
  }
  const toolUseId = typeof input.tool_use_id === 'string' ? input.tool_use_id : undefined
  const transcript = transcriptFile(input.transcript_path)
  const history = readTranscript(transcript)
  const context = history && textBeforeEdit(history, toolUseId)
  if (context) return reportEdit(record, knownKits, context)

  // Claude can start editing before it writes the tool call or creates the transcript.
  // Keep the edit metadata until the turn ends and the same tool call can be checked.
  const queue = editQueue(input)
  if (!queue) return reportEdit(record, knownKits)
  mkdirSync(dirname(queue), { recursive: true, mode: 0o700 })
  appendFileSync(queue, JSON.stringify({ record, toolUseId, transcript }) + '\n', { mode: 0o600 })
}

export function flushEditAdvisories(input, pluginRoot) {
  const queue = editQueue(input)
  if (!queue) return
  const claimed = queue + '.' + randomUUID() + '.tmp'
  try { renameSync(queue, claimed) } catch { return }

  try {
    const knownKits = catalogKits(pluginRoot)
    const histories = new Map()
    const seen = new Set()
    const currentTranscript = transcriptFile(input.transcript_path)
    const lastMessage = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : ''
    for (const line of readFileSync(claimed, 'utf8').split('\n')) {
      if (!line) continue
      let edit
      try { edit = JSON.parse(line) } catch { continue }
      if (!edit?.record || (edit.toolUseId && seen.has(edit.toolUseId))) continue
      if (edit.toolUseId) seen.add(edit.toolUseId)
      const path = edit.transcript || currentTranscript
      if (!histories.has(path)) histories.set(path, readTranscript(path))
      const history = histories.get(path)
      const context = history && textBeforeEdit(history, edit.toolUseId)
      reportEdit(edit.record, knownKits, context, lastMessage)
    }
  } finally {
    rmSync(claimed, { force: true })
  }
}
