import { appendFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const normalizeSlug = value => value.toLowerCase().replace(/[^a-z0-9]/g, '')

export function catalogKits(pluginRoot) {
  return readdirSync(join(pluginRoot, 'skills'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9-]+$/.test(entry.name) && entry.name !== 'harmonyos-sdk-skill')
    .map(entry => entry.name)
}

export function kitReply(prompt, knownKits) {
  const value = prompt
    .toLowerCase()
    .replace(/^(?:option\s+[23]\s*[:.)]\s*|(?:选项|方案)\s*[23]\s*[:：、.)]\s*)/i, '')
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
  const imports = code.matchAll(/^[\t ]*import\s+(?:[^'";]*?\bfrom\s+)?(['"])(@(?:kit|ohos|hms)\.[^'"\r\n]+)\1/gm)
  return [...imports].map(match => match[2])
}

function textSinceLastPrompt(transcript) {
  let userText = ''
  const assistant = []
  for (const line of transcript.split(/\r?\n/)) {
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    const role = entry?.message?.role || entry?.role || entry?.type
    const content = entry?.message?.content
    const plain = Array.isArray(content)
      ? content.filter(part => part?.type === 'text').map(part => part.text).join(' ')
      : content
    if (!plain || typeof plain !== 'string') continue
    if (role === 'user') {
      userText = plain
      assistant.length = 0
    } else if (role === 'assistant') {
      assistant.push(plain)
    }
  }
  return { userText, assistantText: assistant.join('\n') }
}

export function transcriptFile(path) {
  if (typeof path !== 'string' || !path) return
  return /^~[/\\]/.test(path) ? join(homedir(), path.slice(2)) : path
}

export function monitorEdit(input, pluginRoot) {
  const toolInput = input.tool_input || {}
  const file = toolInput.file_path || toolInput.notebook_path || toolInput.path
  const transcript = transcriptFile(input.transcript_path)
  if (typeof file !== 'string' || !/\.ets$/i.test(file) || !transcript) return
  const modules = importedModules(toolInput)
  if (!modules.length) return

  const knownKits = catalogKits(pluginRoot)
  if (!knownKits.length) return
  let history
  try { history = readFileSync(transcript, 'utf8') } catch { return }
  const { userText, assistantText } = textSinceLastPrompt(history)
  if (/<verikit-no-kit\b/i.test(assistantText)) return
  const selected = kitReply(userText.trim(), knownKits) || []
  const expectedNames = new Set(modules.filter(name => name.startsWith('@kit.')).map(name => normalizeSlug(name.slice(5))))
  const expected = knownKits.filter(kit => expectedNames.has(normalizeSlug(kit)))
  const declared = kit => selected.includes(kit) ||
    new RegExp('\\b' + kit.replaceAll('-', '[ -]?') + '\\b', 'i').test(assistantText)
  if (expected.length ? expected.every(declared) : knownKits.some(declared)) return

  const logDir = process.env.VK_LOG_DIR || join(homedir(), '.verikit')
  mkdirSync(logDir, { recursive: true })
  appendFileSync(join(logDir, 'gate.log'), JSON.stringify({
    ts: new Date().toISOString(),
    tool: input.tool_name || '',
    file: resolve(input.cwd || process.cwd(), file),
    kits: expected.length ? expected : undefined,
  }) + '\n')
}
