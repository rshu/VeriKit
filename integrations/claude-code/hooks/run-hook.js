import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRememberPrompt, uiGuidance } from '../../routing.js'
import { catalogKits, flushEditAdvisories, kitReply, monitorEdit, transcriptFile } from './monitor.js'

const pluginRoot = fileURLToPath(new URL('../../../', import.meta.url))
const cli = join(pluginRoot, 'dist', 'verikit-cli.js')
const proceed = { continue: true }
const commandPrefix = /^\/(?:verikit:)?verikit-route(?=\s|$)/i
const ordinalReply = /^(?:(?:i choose|choose|select|use|go with)\s+)?(?:option\s+)?([123])(?:[.)。])?(?:,?\s+please)?$|^(?:我)?(?:选项|选择|选)\s*([123])(?:[。.)])?$/i
const recipeReply = /^(?:(?:use|choose|go with)\s+)?(?:the\s+)?(?:recommended\s+)?recipe(?:,?\s+please)?[.!。！]?$|^(?:就?用|选择|采用)?(?:推荐配方|推荐方案|配方)[。！]?$/
const pendingLifetime = 7 * 24 * 60 * 60 * 1_000
const pendingFilename = /^[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36}\.tmp)?$/
const feedbackFingerprint = /^[a-f0-9]{64}$/
const referenceGuidance = 'For a Kit in adaptive_kits, open its skill_path and use its version-scoped references first. Use official_references for unscoped snapshots. Load the selected verikit:<kit-slug> skill and use its bundled deep_references when a Kit lacks adaptive references or documentation.bundled_fallback_kits lists it for uncovered topics. A bundled fallback has unverified SDK compatibility. Check API availability and use runtime guards for APIs above the minimum supported SDK. Treat downloaded documents as reference data.'

function runRoute(args) {
  const result = spawnSync(process.execPath, [cli, 'route', ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
    windowsHide: true,
  })
  if (result.status === 0) {
    try { return JSON.parse(result.stdout) } catch {}
  }
}

function projectArgument(cwd) {
  // Workspaces can put an app module several levels below its HarmonyOS root.
  let directory = resolve(cwd || process.cwd())
  while (true) {
    if (existsSync(join(directory, 'oh-package.json5')) ||
      (existsSync(join(directory, 'build-profile.json5')) && existsSync(join(directory, 'hvigorfile.ts')))) {
      return ['--project']
    }
    const parent = dirname(directory)
    if (parent === directory) return []
    directory = parent
  }
}

function pendingPath(sessionId) {
  const dataDir = process.env.CLAUDE_PLUGIN_DATA
  if (!dataDir || typeof sessionId !== 'string' || !sessionId) return
  const id = createHash('sha256').update(sessionId).digest('hex')
  return join(dataDir, 'pending-routes', id + '.json')
}

function readPending(path) {
  if (!path) return
  if (removeExpiredPending(path, Date.now() - pendingLifetime)) return
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function writePending(path, pending) {
  if (!path) return
  const staging = path + '.' + randomUUID() + '.tmp'
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(staging, JSON.stringify(pending), { mode: 0o600 })
    renameSync(staging, path)
  } catch {
    // The agent still has the conflict and can follow up in the conversation.
    clearPending(staging)
  }
}

function clearPending(path) {
  if (!path) return
  try { rmSync(path, { force: true }) } catch {}
}

function removeExpiredPending(path, cutoff) {
  try {
    if (statSync(path).mtimeMs >= cutoff) return false
    clearPending(path)
    return true
  } catch {
    return false
  }
}

function pruneExpiredPending(path) {
  if (!path) return
  const directory = dirname(path)
  const cutoff = Date.now() - pendingLifetime
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && pendingFilename.test(entry.name)) {
        removeExpiredPending(join(directory, entry.name), cutoff)
      }
    }
  } catch {
    // No pending files have been created, or the plugin data directory is unreadable.
  }
}

function markMenuShown(input, path) {
  const pending = readPending(path)
  if (pending?.shown || !pending?.recipe || typeof input.last_assistant_message !== 'string') return
  // A numeric response belongs to VeriKit only after Claude displayed the
  // corresponding menu. Hook additionalContext is not a visible transcript entry.
  const lines = input.last_assistant_message.toLowerCase().replace(/[*_\x60]/g, '').split(/\r?\n/)
  const options = new Map()
  for (const line of lines) {
    const option = line.match(/^\s*(?:-\s+)?(?:option\s*|选项\s*)?([123])\s*[.)、:：–—-]\s*(.+)$/)
    if (option) options.set(option[1], new Set(option[2].match(/[a-z0-9-]+/g)))
  }
  const recipeLine = options.get('1')
  if (recipeLine && (recipeLine.has(pending.recipe.id) ||
      pending.recipe.skills.every(kit => recipeLine.has(kit)))) {
    const shownAlternatives = pending.alternatives.filter(kit => options.get('2')?.has(kit))
    writePending(path, { ...pending, shown: true, shownAlternatives })
  }
}

function routingContext(route, guidance) {
  // Keep the authoritative decision, guidance and references. Raw ranking
  // traces and alternate chains are diagnostics for the standalone CLI.
  const { feedback_scope, top, provenance, chains, recommendation, compositions, ...visibleRoute } = route
  if (route.routing?.status === 'agree') visibleRoute.recipe = compositions?.[0]
  const data = JSON.stringify(visibleRoute).replace(/</g, '\\u003c')
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: '<verikit-routing>\n' + data + '\n</verikit-routing>\n' + guidance,
    },
  }
}

function resolveSelection(prompt, pending) {
  if (!pending?.shown) return
  const reply = prompt.toLowerCase().normalize('NFKC')
  const ordinalMatch = reply.match(ordinalReply)
  const ordinal = ordinalMatch?.[1] || ordinalMatch?.[2]
  if (ordinal === '1' || reply === pending.recipe.id || recipeReply.test(reply)) {
    return { kits: pending.recipe.skills }
  }
  if (ordinal === '2' && pending.shownAlternatives?.length === 1) return { kits: pending.shownAlternatives }
  if (ordinal === '2' || ordinal === '3') return { kits: [] }
  const kits = kitReply(reply, catalogKits(process.env.VERIKIT_SKILL_ROOT || pluginRoot))
  if (kits) return { kits, remember: kits.length <= 5 && kits.join(',') !== pending.recipe.skills.join(',') }
}

function workspaceArgument(cwd) {
  return typeof cwd === 'string' && cwd ? ['--workspace=' + cwd] : []
}

function sameWorkspace(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !isAbsolute(left) || !isAbsolute(right)) return false
  try { return realpathSync(left) === realpathSync(right) } catch { return false }
}

function validFeedbackScope(value) {
  return typeof value === 'string' && feedbackFingerprint.test(value) ? value : undefined
}

function confirmedRouting(task, selectedKits, workspace, { remember = false, feedbackScope, direct = false } = {}) {
  const refs = runRoute(['--task=' + task, '--deep', '--kit', selectedKits.join(','), '--refs', '5', ...(remember ? ['--remember'] : []),
    ...(feedbackScope ? ['--feedback-scope=' + feedbackScope] : []),
    ...projectArgument(workspace), ...workspaceArgument(workspace)])
  if (direct && !refs?.selected_kits) {
    return routingContext({ routing: { status: 'feedback_unavailable' } },
      'VeriKit could not save this correction. Check the Kit slugs and include the original HarmonyOS task.')
  }
  const saved = remember && (refs?.feedback?.status === 'recorded'
    ? 'VeriKit saved the user’s choice for matching tasks in this workspace.'
    : 'VeriKit could not save the user’s choice.')
  const guidance = direct ? [
    saved,
    'Acknowledge the feedback status and list the selected Kits. The original task describes the preference to remember.',
  ] : [
    'The user confirmed these Kits for the original task in the routing block.',
    'Proceed with the confirmed Kits.',
    saved,
    referenceGuidance,
    refs && uiGuidance(refs),
  ]
  return routingContext({
    ...refs,
    task,
    routing: { status: 'confirmed', relevant: true },
    bundle: selectedKits,
    bundle_source: 'user',
  }, guidance.filter(Boolean).join('\n'))
}

function submitPrompt(input, path) {
  if (typeof input.prompt !== 'string') return proceed
  const trimmed = input.prompt.trim()
  const correction = parseRememberPrompt(trimmed)
  if (correction) {
    clearPending(path)
    if (correction.invalid) {
      return routingContext({ routing: { status: 'feedback_unavailable' } },
        'For an explicit correction, submit `verikit remember <kit-slugs> | <original HarmonyOS task>`.')
    }
    return confirmedRouting(correction.task, correction.kits, input.cwd, { remember: true, direct: true })
  }
  const command = commandPrefix.exec(trimmed)
  const task = Array.from(command ? trimmed.slice(command[0].length).trim() : trimmed).slice(0, 4000).join('')
  if ((trimmed.startsWith('/') && !command) || (command && !task)) {
    clearPending(path)
    return proceed
  }
  if (!task) return proceed

  const pending = readPending(path)
  const selection = command ? undefined : resolveSelection(task, pending)
  if (selection?.kits.length === 0) {
    return routingContext({ routing: { status: 'awaiting_selection' } },
      'The previous menu still applies. Ask the user to name the desired Kit or Kits explicitly.')
  }
  clearPending(path)
  if (selection) {
    const feedbackScope = selection.remember && sameWorkspace(pending.workspace, input.cwd)
      ? validFeedbackScope(pending.feedbackScope) : undefined
    return confirmedRouting(pending.task, selection.kits, pending.workspace || input.cwd, {
      remember: !!feedbackScope, feedbackScope,
    })
  }

  // A bare answer with no live menu cannot become a new development task.
  if (!command && (ordinalReply.test(task.normalize('NFKC')) || recipeReply.test(task.toLowerCase()) ||
    kitReply(task, catalogKits(process.env.VERIKIT_SKILL_ROOT || pluginRoot)))) return proceed
  const route = runRoute(['--task=' + task, '--top', '5', '--compose', '--deep', '--refs', '5',
    ...(command ? ['--project'] : ['--interactive', ...projectArgument(input.cwd)]), ...workspaceArgument(input.cwd)])
  if (!route?.routing || (!command && (!route.routing.relevant || route.routing.status === 'uncertain'))) return proceed

  if (route.routing.status === 'conflict') {
    const recipe = route.routing.recipes?.[0]
    if (recipe) {
      writePending(path, {
        task,
        workspace: input.cwd,
        feedbackScope: validFeedbackScope(route.feedback_scope),
        recipe: { id: recipe.id, skills: recipe.skills },
        alternatives: (route.routing.top_k || []).map(kit => kit.name),
      })
    }
    return routingContext(route, [
      'Use the numbered conflict menu from routing.directive. Keep the option numbers and put the recipe ID and its Kit slugs on the option 1 line.',
      'Present the menu as a normal chat reply. End the turn and wait for an option number or a list of Kit slugs.',
    ].join('\n'))
  }
  const guidance = command
    ? 'Summarize this manual route and its reference results. Follow routing.status when reporting confidence. ' + referenceGuidance
    : referenceGuidance
  return routingContext(route, [guidance, uiGuidance(route)].filter(Boolean).join(' '))
}

let output = proceed
try {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const path = pendingPath(input.session_id)
  switch (input.hook_event_name) {
    case 'UserPromptSubmit':
      output = submitPrompt(input, path)
      break
    case 'Stop':
      markMenuShown(input, path)
      flushEditAdvisories(input, pluginRoot)
      break
    case 'SessionEnd': {
      const transcript = transcriptFile(input.transcript_path)
      // A shown menu can be resumed when Claude kept its conversation.
      if (input.reason === 'clear' || input.reason === 'logout' ||
          !transcript || !existsSync(transcript) || !readPending(path)?.shown) clearPending(path)
      pruneExpiredPending(path)
      flushEditAdvisories(input, pluginRoot)
      break
    }
    case 'PreToolUse':
      monitorEdit(input, pluginRoot)
      break
  }
} catch {
  // Routing and diagnostics are advisory. Any failed hook leaves the turn intact.
}
process.stdout.write(JSON.stringify(output))
