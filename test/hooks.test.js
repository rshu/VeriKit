import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8'))
const hookDirectory = dirname(manifest.hooks)
const initialTask = 'Build a notification reminder that links back to a todo.'
const recipeKits = ['notification-kit', 'ability-kit', 'arkts']
const initialFeedbackScope = 'a'.repeat(64)
const recipeMenu = [
  'Which Kits should I use?',
  '1. notification-with-action (notification-kit, ability-kit, arkts)',
  '2. Choose a ranked Kit: ringtone-kit or share-kit.',
  '3. Specify your own Kits.',
].join('\n')

function hookFixture(t, { feedbackAvailable = true, feedbackScope = initialFeedbackScope } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'VeriKit hook test '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataPath = join(root, 'data')
  const logDir = join(root, 'log')
  const feedbackLog = join(root, 'feedback.jsonl')
  const transcript = join(root, 'persisted-session.jsonl')
  let currentFeedbackScope = feedbackScope
  writeFileSync(transcript, '')
  mkdirSync(join(root, 'dist'))
  for (const name of [...recipeKits, 'ringtone-kit', 'share-kit', 'arkdata', 'arkui', 'network-kit']) {
    mkdirSync(join(root, 'skills', name), { recursive: true })
  }
  cpSync(join(pluginRoot, hookDirectory), join(root, hookDirectory), { recursive: true })
  cpSync(join(pluginRoot, 'integrations', 'context-budget.js'), join(root, 'integrations', 'context-budget.js'))
  cpSync(join(pluginRoot, 'integrations', 'routing.js'), join(root, 'integrations', 'routing.js'))
  cpSync(join(pluginRoot, 'integrations', 'implementation-guidance.js'), join(root, 'integrations', 'implementation-guidance.js'))
  cpSync(join(pluginRoot, 'integrations', 'kit-module-aliases.js'), join(root, 'integrations', 'kit-module-aliases.js'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(root, 'dist', 'verikit-cli.js'), [
    'import { appendFileSync } from "node:fs"',
    'const args = process.argv.slice(2)',
    'const task = args.find(arg => arg.startsWith("--task=")).slice(7)',
    'const workspace = args.find(arg => arg.startsWith("--workspace="))?.slice(12)',
    'const exact = args.indexOf("--kit")',
    'let result = { task, routing: { status: "single_kit", relevant: false } }',
    'if (exact !== -1) {',
    '  const selected_kits = args[exact + 1].split(",")',
    '  const deep_references = Object.fromEntries(selected_kits.map(name => [name, [{path: "references/" + name + ".md"}]]))',
    '  result = { task, workspace, selected_kits, deep_references }',
    '  if (args.includes("--remember")) {',
    '    const expected = args.find(arg => arg.startsWith("--feedback-scope="))?.slice(17)',
    '    const allowed = process.env.TEST_FEEDBACK_AVAILABLE === "true" && (!expected || expected === process.env.TEST_FEEDBACK_SCOPE)',
    '    result.feedback = { status: allowed ? "recorded" : "unavailable" }',
    '    if (allowed) appendFileSync(process.env.TEST_FEEDBACK_LOG, JSON.stringify({ task, workspace, selected_kits, feedback_scope: expected }) + "\\n")',
    '  }',
    '} else if (task.includes("notification reminder")) {',
    '  const recipe = { id: "notification-with-action", skills: ["notification-kit", "ability-kit", "arkts"] }',
    '  const top_k = [{name:"ringtone-kit"},{name:"share-kit"}]',
    '  result.routing = { status: "conflict", relevant: true, recipes: [recipe], top_k, directive: "Use the canonical options." }',
    '  if (process.env.TEST_FEEDBACK_SCOPE) result.feedback_scope = process.env.TEST_FEEDBACK_SCOPE',
    '} else if (task.includes("ArkData")) {',
    '  result.routing = { status: "agree", relevant: true, directive: "Proceed with arkdata." }',
    '  result.bundle = ["arkdata"]',
    '  result.official_references = { arkdata: [{ local_path: "official-arkdata.md", source: "cache" }] }',
    '} else if (task === "Use the recommended recipe.") {',
    '  result.routing = { status: "single_kit", relevant: true }',
    '}',
    'if (task === "simulate a router failure") process.exit(1)',
    'process.stdout.write(JSON.stringify(result))',
  ].join('\n'))
  const config = JSON.parse(readFileSync(join(root, manifest.hooks), 'utf8'))

  function invoke(event, fields = {}, raw) {
    const { command, args, onFailure } = config.hooks[event][0].hooks[0]
    assert.equal(command, 'node')
    assert.equal(onFailure, 'continue')
    const payload = { cwd: root, session_id: 'session-1', hook_event_name: event, transcript_path: transcript, ...fields }
    const run = spawnSync(process.execPath, args.map(arg => arg.replace('$' + '{CLAUDE_PLUGIN_ROOT}', root)), {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PLUGIN_DATA: dataPath, VK_LOG_DIR: logDir,
        TEST_FEEDBACK_LOG: feedbackLog, TEST_FEEDBACK_AVAILABLE: String(feedbackAvailable), TEST_FEEDBACK_SCOPE: currentFeedbackScope },
      input: raw ?? JSON.stringify(payload),
    })
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  function pendingFile(session = 'session-1') {
    return join(dataPath, 'pending-routes', createHash('sha256').update(session).digest('hex') + '.json')
  }

  function feedbackRecords() {
    return existsSync(feedbackLog) ? readFileSync(feedbackLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  }

  return { root, logDir, invoke, pendingFile, feedbackRecords,
    setFeedbackScope(value) { currentFeedbackScope = value } }
}

function context(output) {
  const result = output.hookSpecificOutput
  assert.equal(result.hookEventName, 'UserPromptSubmit')
  const [, json, , ...guidance] = result.additionalContext.split('\n')
  return { route: JSON.parse(json), guidance: guidance.join('\n') }
}

test('confirmed menu answer ranks the exact Kits against the original task', t => {
  const { invoke, root } = hookFixture(t)
  const first = context(invoke('UserPromptSubmit', { prompt: initialTask }))
  assert.equal(first.route.routing.status, 'conflict')
  assert.match(first.guidance, /Use the numbered conflict menu/)
  assert.doesNotMatch(first.guidance, /isNotificationEnabled/)
  assert.match(first.guidance, /End the turn/)
  assert.deepEqual(invoke('Stop', { last_assistant_message: recipeMenu }), { continue: true })

  const next = context(invoke('UserPromptSubmit', { prompt: 'Use notification-kit, ability-kit, and arkts.', cwd: join(root, 'other') }))
  assert.equal(next.route.routing.status, 'confirmed')
  assert.equal(next.route.task, initialTask)
  assert.equal(next.route.workspace, root)
  assert.deepEqual(next.route.bundle, recipeKits)
  assert.deepEqual(Object.keys(next.route.deep_references), recipeKits)
  assert.match(next.guidance, /Proceed with the confirmed Kits/)
  assert.match(next.guidance, /isNotificationEnabled/)
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })
})

test('a displayed recipe choice can be selected only in its own session', t => {
  const { invoke } = hookFixture(t)
  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: 'I will inspect the code.' })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: '1' }), { continue: true })

  invoke('UserPromptSubmit', { prompt: initialTask })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Use the recommended recipe.' }), { continue: true })

  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: recipeMenu })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: '1', session_id: 'session-2' }), { continue: true })
  const pending = context(invoke('UserPromptSubmit', { prompt: 'Option 2' }))
  assert.equal(pending.route.routing.status, 'awaiting_selection')
  assert.deepEqual(context(invoke('UserPromptSubmit', { prompt: 'Option 1' })).route.bundle, recipeKits)

  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', {
    last_assistant_message: '**选项 1**：notification-with-action (notification-kit, ability-kit, arkts)\r\n' +
      '**选项 2**：ringtone-kit\r\n**选项 3**：Specify your own Kits.',
  })
  invoke('SessionEnd', { reason: 'resume' })
  assert.deepEqual(context(invoke('UserPromptSubmit', { prompt: '选项 2' })).route.bundle, ['ringtone-kit'])

  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: recipeMenu })
  invoke('SessionEnd', { reason: 'clear' })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: '1' }), { continue: true })
})

test('automatic routes abstain on unrelated prompts and proceed directly on agreement', t => {
  const { invoke } = hookFixture(t)
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Write a Python function.' }), { continue: true })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'simulate a router failure' }), { continue: true })
  assert.deepEqual(invoke('UserPromptSubmit', {}, '{invalid'), { continue: true })
  const { route, guidance } = context(invoke('UserPromptSubmit', { prompt: 'Add ArkData Preferences.' }))
  assert.equal(route.routing.status, 'agree')
  assert.equal(route.official_references.arkdata[0].local_path, 'official-arkdata.md')
  assert.match(guidance, /adaptive_kits/)
  assert.match(guidance, /official_references/)
  assert.doesNotMatch(guidance, /menu|wait for/i)
})

test('a recipe name alone cannot authorize changed Kits or a conflicting numbered reply', t => {
  const { invoke, feedbackRecords } = hookFixture(t)
  for (const [last_assistant_message, prompt] of [
    [recipeMenu.replace('ability-kit, arkts', 'arkdata'), 'Option 1'],
    [recipeMenu.replace('ringtone-kit or share-kit', 'network-kit'), '2'],
    [recipeMenu, 'Option 1: arkdata'],
    [recipeMenu, 'Option 2: arkdata'],
    [recipeMenu, 'Option 4: arkdata'],
  ]) {
    invoke('UserPromptSubmit', { prompt: initialTask })
    invoke('Stop', { last_assistant_message })
    assert.deepEqual(invoke('UserPromptSubmit', { prompt }), { continue: true })
  }
  assert.deepEqual(feedbackRecords(), [])
})

test('normal exits preserve a shown menu for the same resumed session', t => {
  const { invoke, pendingFile } = hookFixture(t)
  for (const reason of ['other', 'prompt_input_exit']) {
    invoke('UserPromptSubmit', { prompt: initialTask })
    invoke('Stop', { last_assistant_message: recipeMenu })
    invoke('SessionEnd', { reason })
    assert.equal(existsSync(pendingFile()), true)
    assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1', session_id: 'fresh-session' }), { continue: true })
    const { route } = context(invoke('UserPromptSubmit', { prompt: 'Option 1' }))
    assert.equal(route.routing.status, 'confirmed')
    assert.equal(route.task, initialTask)
    assert.deepEqual(route.bundle, recipeKits)
  }
})

test('a resumed custom Kit correction records the original task exactly once', t => {
  const { invoke, root, feedbackRecords } = hookFixture(t)
  const conflict = invoke('UserPromptSubmit', { prompt: initialTask })
  assert.equal(context(conflict).route.feedback_scope, undefined)
  assert.ok(!conflict.hookSpecificOutput.additionalContext.includes(initialFeedbackScope))
  invoke('Stop', { last_assistant_message: recipeMenu })
  invoke('SessionEnd', { reason: 'prompt_input_exit' })
  assert.deepEqual(context(invoke('UserPromptSubmit', { prompt: 'Option 3' })).route.routing, { status: 'awaiting_selection' })
  assert.deepEqual(feedbackRecords(), [])

  const prompt = 'Use notification-kit and arkdata.'
  const { route, guidance } = context(invoke('UserPromptSubmit', { prompt }))
  assert.deepEqual(route.bundle, ['notification-kit', 'arkdata'])
  assert.equal(route.feedback.status, 'recorded')
  assert.match(guidance, /saved the user’s choice/)
  const expected = [{ task: initialTask, workspace: root, selected_kits: ['notification-kit', 'arkdata'], feedback_scope: initialFeedbackScope }]
  assert.deepEqual(feedbackRecords(), expected)
  assert.deepEqual(invoke('UserPromptSubmit', { prompt }), { continue: true })
  assert.deepEqual(feedbackRecords(), expected)
})

test('a menu with missing, malformed, or changed feedback scope cannot teach the new scope', t => {
  const { invoke, feedbackRecords, setFeedbackScope } = hookFixture(t)
  const prompt = 'Use arkdata and notification-kit.'
  for (const scope of ['', 'invalid', initialFeedbackScope]) {
    setFeedbackScope(scope)
    invoke('UserPromptSubmit', { prompt: initialTask })
    invoke('Stop', { last_assistant_message: recipeMenu })
    setFeedbackScope('b'.repeat(64))
    const { route } = context(invoke('UserPromptSubmit', { prompt }))
    assert.equal(route.routing.status, 'confirmed')
    assert.deepEqual(route.bundle, ['arkdata', 'notification-kit'])
    assert.equal(route.feedback?.status, scope === initialFeedbackScope ? 'unavailable' : undefined)
    assert.deepEqual(feedbackRecords(), [])
  }
})

test('default, ordinal, unseen and cross-workspace selections cannot teach a preference', t => {
  const { invoke, root, feedbackRecords } = hookFixture(t)
  const alternativeMenu = recipeMenu.replace('ringtone-kit or share-kit', 'ringtone-kit')
  for (const prompt of ['Option 1', 'Option 2', 'Use notification-kit, ability-kit, and arkts.']) {
    invoke('UserPromptSubmit', { prompt: initialTask })
    invoke('Stop', { last_assistant_message: alternativeMenu })
    const { route } = context(invoke('UserPromptSubmit', { prompt }))
    assert.equal(route.routing.status, 'confirmed')
    assert.equal(route.feedback, undefined)
  }

  const custom = 'Use arkdata and notification-kit.'
  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: '1. unrelated-notification-with-action [unrelated-notification-kit, unrelated-ability-kit, unrelated-arkts]' })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: custom }), { continue: true })

  const other = join(root, 'other workspace')
  mkdirSync(other)
  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: recipeMenu })
  const { route } = context(invoke('UserPromptSubmit', { prompt: custom, cwd: other }))
  assert.equal(route.workspace, root)
  assert.deepEqual(route.bundle, ['arkdata', 'notification-kit'])
  assert.equal(route.feedback, undefined)
  assert.deepEqual(feedbackRecords(), [])
})

test('explicit correction works without a pending menu and a failed save leaves the route usable', t => {
  const recorded = hookFixture(t)
  const prompt = 'verikit remember notification-kit,arkdata | ' + initialTask
  const { route, guidance } = context(recorded.invoke('UserPromptSubmit', { prompt }))
  assert.equal(route.feedback.status, 'recorded')
  assert.equal(route.task, initialTask)
  assert.deepEqual(route.bundle, ['notification-kit', 'arkdata'])
  assert.doesNotMatch(guidance, /Proceed with/)
  assert.equal(recorded.feedbackRecords().length, 1)
  assert.equal(recorded.feedbackRecords()[0].feedback_scope, undefined)

  const invalid = context(recorded.invoke('UserPromptSubmit', { prompt: 'verikit remember | ' + initialTask }))
  assert.equal(invalid.route.routing.status, 'feedback_unavailable')
  assert.equal(recorded.feedbackRecords().length, 1)

  const unavailable = hookFixture(t, { feedbackAvailable: false })
  const refused = context(unavailable.invoke('UserPromptSubmit', { prompt }))
  assert.equal(refused.route.feedback.status, 'unavailable')
  assert.deepEqual(refused.route.bundle, ['notification-kit', 'arkdata'])
  assert.match(refused.guidance, /could not save/)
  assert.deepEqual(unavailable.feedbackRecords(), [])
})

test('unshown, cleared, logged-out, nonpersistent, and expired menus cannot consume a reply', t => {
  const { root, invoke, pendingFile } = hookFixture(t)
  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('SessionEnd', { reason: 'other' })
  assert.equal(existsSync(pendingFile()), false)
  invoke('Stop', { last_assistant_message: recipeMenu })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })

  for (const reason of ['clear', 'logout']) {
    invoke('UserPromptSubmit', { prompt: initialTask })
    invoke('Stop', { last_assistant_message: recipeMenu })
    invoke('SessionEnd', { reason })
    assert.equal(existsSync(pendingFile()), false)
    assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })
  }

  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: recipeMenu })
  invoke('SessionEnd', { reason: 'other', transcript_path: join(root, 'unrecorded-session.jsonl') })
  assert.equal(existsSync(pendingFile()), false)
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })

  const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000)
  for (const session of ['session-1', 'session-2', 'session-3']) {
    invoke('UserPromptSubmit', { session_id: session, prompt: initialTask })
    invoke('Stop', { session_id: session, last_assistant_message: recipeMenu })
    if (session !== 'session-3') utimesSync(pendingFile(session), expired, expired)
  }
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })
  invoke('SessionEnd', { session_id: 'session-3', reason: 'other' })
  assert.equal(existsSync(pendingFile()), false)
  assert.equal(existsSync(pendingFile('session-2')), false)
  assert.equal(existsSync(pendingFile('session-3')), true)
})

test('manual slash routing takes task text directly and shares the confirmation flow', t => {
  const { invoke } = hookFixture(t)
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: '/verikit:verikit-route' }), { continue: true })
  const taskWithQuotes = '--settings "友好" ' + initialTask
  const first = context(invoke('UserPromptSubmit', { prompt: '/verikit:verikit-route ' + taskWithQuotes }))
  assert.equal(first.route.task, taskWithQuotes)
  assert.equal(first.route.routing.status, 'conflict')
  invoke('Stop', { last_assistant_message: recipeMenu })
  const { route } = context(invoke('UserPromptSubmit', { prompt: '选项 1' }))
  assert.equal(route.task, taskWithQuotes)
  assert.deepEqual(route.bundle, recipeKits)
})

test('another slash command retires a previously displayed Kit menu', t => {
  const { invoke, pendingFile } = hookFixture(t)
  invoke('UserPromptSubmit', { prompt: initialTask })
  invoke('Stop', { last_assistant_message: recipeMenu })
  assert.equal(existsSync(pendingFile()), true)

  assert.deepEqual(invoke('UserPromptSubmit', { prompt: '/review-options summarize the JavaScript options' }), { continue: true })
  assert.equal(existsSync(pendingFile()), false)
  invoke('Stop', { last_assistant_message: 'Choose how to proceed.\n1. Review lint errors.\n2. Review build errors.' })
  assert.deepEqual(invoke('UserPromptSubmit', { prompt: 'Option 1' }), { continue: true })
})

test('the edit monitor ignores comments and remains log-only for a different Kit', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'transcript.jsonl')
  writeFileSync(transcript, [
    { message: { role: 'user', content: 'Persist local settings.' } },
    { message: { role: 'assistant', content: 'Notification Kit seems unrelated.' } },
  ].map(entry => JSON.stringify(entry)).join('\n'))
  const input = {
    transcript_path: transcript,
    tool_name: 'Write',
    tool_input: { file_path: 'settings.ets', content: "// import { preferences } from '@kit.ArkData'" },
  }
  assert.deepEqual(invoke('PreToolUse', input), { continue: true })
  assert.equal(existsSync(join(logDir, 'gate.log')), false)
  input.tool_input.content = "import { preferences } from '@kit.ArkData'"
  assert.deepEqual(invoke('PreToolUse', input), { continue: true })
  const record = JSON.parse(readFileSync(join(logDir, 'gate.log'), 'utf8'))
  assert.deepEqual(record.kits, ['arkdata'])
})

test('a legacy HTTP import requires Network Kit even when the transcript names ArkUI', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'transcript.jsonl')
  const log = join(logDir, 'gate.log')
  const input = {
    transcript_path: transcript,
    tool_name: 'Edit',
    tool_use_id: 'http-edit',
    tool_input: { file_path: 'Index.ets', new_string: "import http from '@ohos.net.http';" },
  }
  for (const assistantText of ['I will use ArkUI.', 'I will use ArkUI and Network Kit.']) {
    const messages = [
      { role: 'user', content: 'Load the Todo list from the network.' },
      { role: 'assistant', content: [{ type: 'text', text: assistantText }, { type: 'tool_use', id: input.tool_use_id }] },
    ]
    writeFileSync(transcript, messages.map(message => JSON.stringify({ message })).join('\n'))
    assert.deepEqual(invoke('PreToolUse', input), { continue: true })
    const entries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0].kits, ['network-kit'])
    assert.equal(entries[0].status, undefined)
  }
})

test('an early ArkTS edit is checked once its own transcript entry is available', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'late-transcript.jsonl')
  const log = join(logDir, 'gate.log')
  const edit = {
    transcript_path: transcript,
    tool_name: 'Write',
    tool_use_id: 'this-edit',
    tool_input: { file_path: 'settings.ets', content: "import { preferences } from '@kit.ArkData'" },
  }
  assert.deepEqual(invoke('PreToolUse', edit), { continue: true })
  assert.equal(existsSync(log), false)
  const messages = [
    { role: 'user', content: 'Use arkdata.' },
    { role: 'assistant', content: 'Will do.' },
  ]
  writeFileSync(transcript, messages.map(message => JSON.stringify({ message })).join('\n') + '\n')
  // An already readable transcript can still belong to the previous turn.
  assert.deepEqual(invoke('PreToolUse', { ...edit, tool_use_id: 'second-edit' }), { continue: true })
  assert.equal(existsSync(log), false)
  messages.push(
    { role: 'user', content: 'Persist the settings.' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'this-edit' }, { type: 'tool_use', id: 'second-edit' }] },
    { role: 'assistant', content: 'Completed using ArkData.' },
  )
  writeFileSync(transcript, messages.map(message => JSON.stringify({ message })).join('\n') + '\n')
  invoke('Stop', { session_id: 'different-session', transcript_path: transcript })
  assert.equal(existsSync(log), false)
  assert.deepEqual(invoke('Stop', { transcript_path: transcript }), { continue: true })
  invoke('SessionEnd', { transcript_path: transcript, reason: 'other' })
  const entries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.length, 2)
  for (const entry of entries) {
    assert.deepEqual(entry.kits, ['arkdata'])
    assert.equal(entry.file, join(root, 'settings.ets'))
    assert.equal(entry.status, undefined)
  }
})

test('deferred edits still honor a selected Kit and the no-kit marker', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'late-transcript.jsonl')
  for (const [index, userText, assistantText] of [
    [0, 'Use arkdata.', 'I will proceed.'],
    [1, 'Persist the settings.', 'I will use ArkData.'],
    [2, 'Persist the settings.', '<verikit-no-kit>'],
  ]) {
    const toolUseId = `edit-${index}`
    invoke('PreToolUse', {
      transcript_path: undefined,
      tool_name: 'Edit',
      tool_use_id: toolUseId,
      tool_input: { file_path: 'settings.ets', new_string: "import { preferences } from '@kit.ArkData'" },
    })
    const messages = [
      { role: 'user', content: userText },
      { role: 'assistant', content: [{ type: 'text', text: assistantText }, { type: 'tool_use', id: toolUseId }] },
    ]
    writeFileSync(transcript, messages.map(message => JSON.stringify({ message })).join('\n') + '\n')
    assert.deepEqual(invoke('Stop', { transcript_path: transcript }), { continue: true })
    assert.equal(existsSync(join(logDir, 'gate.log')), false)
  }
})

test('an edit without a saved transcript stays advisory and records the verification gap', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'never-written.jsonl')
  const log = join(logDir, 'gate.log')
  const edit = {
    transcript_path: transcript,
    tool_name: 'Edit',
    tool_use_id: 'edited-settings',
    tool_input: { file_path: 'settings.ets', new_string: "import { preferences } from '@kit.ArkData'" },
  }
  invoke('PreToolUse', { ...edit, tool_use_id: 'explicit-skip' })
  invoke('Stop', { transcript_path: transcript, last_assistant_message: '<verikit-no-kit>' })
  assert.equal(existsSync(log), false)
  assert.deepEqual(invoke('PreToolUse', edit), { continue: true })
  assert.deepEqual(invoke('SessionEnd', { transcript_path: transcript, reason: 'other' }), { continue: true })
  const record = JSON.parse(readFileSync(log, 'utf8'))
  assert.equal(record.status, 'unverified')
  assert.deepEqual(record.kits, ['arkdata'])
})

test('a Kit named only in the completion summary does not hide an unverified edit', t => {
  const { root, logDir, invoke } = hookFixture(t)
  const transcript = join(root, 'never-written.jsonl')
  invoke('PreToolUse', {
    transcript_path: transcript,
    tool_name: 'Edit',
    tool_use_id: 'edited-settings',
    tool_input: { file_path: 'settings.ets', new_string: "import { preferences } from '@kit.ArkData'" },
  })
  assert.deepEqual(invoke('Stop', {
    transcript_path: transcript,
    last_assistant_message: 'I added ArkData persistence.',
  }), { continue: true })
  const record = JSON.parse(readFileSync(join(logDir, 'gate.log'), 'utf8'))
  assert.equal(record.status, 'unverified')
  assert.deepEqual(record.kits, ['arkdata'])
})
