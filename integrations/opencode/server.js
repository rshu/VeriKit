import { readdirSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { unwrapPositional } from "./positional.js"
import {
  checkWorkspaceFile, hasRecommendation, kitSlug, parseRememberPrompt,
  routeContext, runDoctor, runDocsCoverage, runRoute, runVerifyUi, taskText,
} from "../routing.js"

const pluginRoot = fileURLToPath(new URL("../../", import.meta.url))
const routeCommand = /^\/verikit-route(?=\s|$)/
const doctorCommand = /^\/verikit-doctor(?=\s|$)/
const manualRouteMetadata = "verikit.manualRoute"
const doctorCommandMetadata = "verikit.doctorCommand"
const rememberCommandMetadata = "verikit.rememberCommand"
const feedbackMetadata = "verikit.feedbackStatus"
const toolFailure = "VeriKit routing failed. Check the task, selected Kit names, and that Node.js 22 or later is on the server PATH or configured with VeriKit's nodePath option."
const followUp = "Then reply with the chosen option number or Kit slugs (or call verikit_route with the original task and chosen Kit slugs). To save their choice for later, the user can submit `verikit remember <kits> | <original task>`."
const ordinalReply = /^(?:(?:i choose|choose|select|use|go with)\s+)?(?:option\s+)?([1-9]\d*)(?:[.)。])?(?:,?\s+please)?$|^(?:我)?(?:选项|选择|选|方案)\s*([1-9]\d*)(?:[。.)])?$/i
const recipeReply = /^(?:(?:use|choose|go with)\s+)?(?:the\s+)?(?:recommended\s+)?recipe(?:,?\s+please)?[.!。！]?$|^(?:就?用|选择|采用)?(?:推荐配方|推荐方案|配方)[。！]?$/
const numberedOption = /^\s*(?:[-•]\s+)?(?:option\s*|(?:选项|方案)\s*)?([1-9]\d*)\s*[.)、:：–—-]\s*(.+)$/i
// The plugin supplies scoped files without registering the entire Kit catalog
// in OpenCode's global skill list, where names could collide with user skills.
const referenceAccess = [
  "Do not call the `skill` tool with VeriKit Kit slugs. Use OpenCode's `read` tool to open the supplied files directly.",
  "Use skill_path and reference local_path for adaptive Kits. Use local_path when available. Otherwise resolve each deep_references path relative to the directory containing that Kit's bundled_skills file.",
].join(" ")

let cachedCatalogKits
function knownCatalogKits() {
  if (!cachedCatalogKits) {
    try {
      cachedCatalogKits = readdirSync(join(process.env.VERIKIT_SKILL_ROOT || pluginRoot, "skills"), { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^[a-z0-9-]+$/.test(entry.name) && entry.name !== "harmonyos-sdk-skill")
        .map(entry => entry.name)
    } catch {
      cachedCatalogKits = []
    }
  }
  return cachedCatalogKits
}

function sameKits(left, right) {
  return left.length === right.length && left.every(kit => right.includes(kit))
}

function parseKitReply(text, catalog) {
  const value = text
    .toLowerCase()
    .replace(numberedOption, "$2")
    .replace(/^(?:(?:please\s+)?(?:use|choose|select|go with|proceed with)\s+|(?:请)?(?:选择|使用|采用|就用)\s*)/i, "")
    .replace(/[。.!！]$/, "")
    .replace(/,?\s+please$/, "")
    .replace(/[,、，+&]\s*(?:and\s+)?|\s+and\s+|和/g, ",")
  const kits = value.split(",").map(item => item.trim().replace(/^(['"\x60])([a-z0-9-]+)\1$/, "$2"))
  if (kits.length && kits.every(kit => catalog.includes(kit))) return [...new Set(kits)]
}

function verifyMenuShown(assistantText, pending, catalog) {
  if (typeof assistantText !== "string" || (!pending?.recipe && !pending?.choices)) return
  const lines = assistantText.normalize("NFKC").toLowerCase().replace(/[*_\x60]/g, "").split(/\r?\n/)
  const options = new Map()
  for (const line of lines) {
    const option = line.match(numberedOption)
    if (option && options.has(option[1])) return
    if (option) options.set(option[1], new Set(option[2].match(/[a-z0-9-]+/g)))
  }
  const catalogSet = new Set(catalog)
  const shownKits = n => [...(options.get(String(n)) ?? [])].filter(word =>
    catalogSet.has(word) || (word.endsWith("-kit") && word !== pending.recipe?.id))
  const custom = pending.choices ? pending.choices.length + 1 : pending.alternatives?.length ? 3 : 2
  const bundles = pending.choices ?? [pending.recipe.skills]
  if (!bundles.every((kits, i) => sameKits(kits, shownKits(i + 1))) || shownKits(custom).length) return
  const shownAlternatives = !pending.choices && pending.alternatives?.length ? shownKits(2) : []
  if (shownAlternatives.every(kit => pending.alternatives.includes(kit))) {
    return { shownAlternatives, customShown: options.has(String(custom)), custom }
  }
}

function resolveMenuSelection(prompt, pending, shown, catalog) {
  const reply = prompt.toLowerCase().normalize("NFKC")
  const ordinalMatch = reply.match(ordinalReply)
  if (pending.recipe && (reply === pending.recipe.id || recipeReply.test(reply))) {
    return { kits: pending.recipe.skills }
  }
  const number = Number(ordinalMatch?.[1] || ordinalMatch?.[2] || reply.match(numberedOption)?.[1])
  const option = pending.choices?.[number - 1] ?? (number === 1 ? pending.recipe?.skills : undefined)
  const ranked = number === 2 && shown.shownAlternatives.length
  if (ordinalMatch) {
    if (option) return { kits: option }
    if (ranked) return { kits: ranked === 1 ? shown.shownAlternatives : [] }
    if (shown.customShown && number === shown.custom) return { kits: [] }
    return
  }
  const kits = parseKitReply(reply, catalog)
  if (!kits) return
  if (option) return sameKits(option, kits) ? { kits: option } : undefined
  if (ranked) return kits.length === 1 && shown.shownAlternatives.includes(kits[0]) ? { kits } : undefined
  if (number && (!shown.customShown || number !== shown.custom)) return
  return { kits }
}

function promptText(message) {
  if (typeof message.content === "string") return message.content.trim()
  if (!Array.isArray(message.content)) return ""
  return message.content.filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim()
}

function rememberChoice(text, metadata, encoded = false) {
  if (metadata?.[rememberCommandMetadata] === true) return parseRememberPrompt(`verikit remember ${text}`)
  return parseRememberPrompt(encoded ? unwrapPositional(text) ?? text : text)
}

export default {
  id: "verikit",
  async setup(ctx) {
    const legacyRun = ctx.app?.version === "2.2.5"
    const configuredNode = ctx.options?.nodePath
    const nodePath = typeof configuredNode === "string" && isAbsolute(configuredNode) ? configuredNode : undefined
    const recent = new Map()
    const pendingConflicts = new Map()
    async function workspaceFor(sessionID) {
      if (sessionID && typeof ctx.session.get === "function") {
        try {
          const session = await ctx.session.get({ sessionID })
          if (session.location?.directory) return session.location.directory
        } catch {
          // The plugin location is available during session transitions.
        }
      }
      return ctx.location.directory
    }

    function cachedRoute(sessionID, key, run) {
      const previous = recent.get(sessionID)
      if (previous?.key === key) return previous.route
      const route = run()
      recent.delete(sessionID)
      recent.set(sessionID, { key, route })
      if (recent.size > 64) recent.delete(recent.keys().next().value)
      return route
    }

    // The prompt hook runs at user admission. Context can also run for old
    // messages and tool continuations, so its routes only read saved feedback.
    await ctx.session.hook("prompt", async event => {
      if (event.metadata?.[manualRouteMetadata] === true || event.metadata?.[doctorCommandMetadata] === true) return
      // OpenCode 2.2.5 quotes positional `run` prompts. On newer hosts
      // the same quoted text can be a literal example and must not cause a write.
      const encoded = legacyRun && event.delivery === "steer" && !event.prompt.files?.length
      const remember = rememberChoice(event.prompt.text, event.metadata, encoded)
      if (!remember || remember.invalid) return
      const workspace = await workspaceFor(event.sessionID)
      const key = JSON.stringify([workspace, event.messageID, remember.task, true, remember.kits])
      const route = await cachedRoute(event.sessionID, key, () => runRoute(remember.task, workspace, {
        manual: true, nodePath, inProcess: !nodePath, session: event.sessionID, kits: remember.kits, remember: true,
      }))
      event.metadata = { ...event.metadata, [feedbackMetadata]: route?.feedback?.status ?? "unavailable" }
    })

    await ctx.session.hook("context", async event => {
      const userIndex = event.messages.findLastIndex(item => item.role === "user")
      if (userIndex < 0) return
      const message = event.messages[userIndex]
      const prompt = promptText(message)
      const isDoctor = doctorCommand.test(prompt) || message.metadata?.[doctorCommandMetadata] === true
      if (isDoctor) {
        const workspace = await workspaceFor(event.sessionID)
        const report = await runDoctor(workspace, { nodePath, inProcess: !nodePath })
        event.system.push({ type: "text", text: `<verikit-doctor>\n${JSON.stringify(report).replace(/</g, "\\u003c")}\n</verikit-doctor>\nSummarize this VeriKit workspace diagnostic report and highlight any actionable hints.` })
        return
      }
      const literalCommand = routeCommand.test(prompt)
      const manualRoute = literalCommand || message.metadata?.[manualRouteMetadata] === true
      const saved = message.metadata?.[feedbackMetadata]
      const admitted = saved === "recorded" || saved === "unavailable"
      const remember = !manualRoute ? rememberChoice(prompt, message.metadata, legacyRun && admitted) : undefined
      if (remember?.invalid) {
        event.system.push({ type: "text", text: "To save a Kit choice, show the user `verikit remember <kit-slug[,kit-slug]> | <original task>`." })
        return
      }
      if (remember && !admitted) return
      const manual = manualRoute || !!remember
      if (prompt.startsWith("/") && !manual) return
      const workspace = await workspaceFor(event.sessionID)

      // Stateful conflict-menu confirmation (parity with Claude Code):
      // check whether the assistant displayed the numbered conflict menu from
      // the previous turn and the user replied with an option number or Kits.
      const pending = !manual && event.sessionID ? pendingConflicts.get(event.sessionID) : undefined
      if (pending && pending.workspace === workspace && pending.messageID !== message.id) {
        const originIndex = event.messages.findLastIndex((item, idx) => idx < userIndex && item.role === "user" && item.id === pending.messageID)
        const assistantMessages = originIndex >= 0
          ? event.messages.slice(originIndex + 1, userIndex).filter(item => item.role === "assistant")
          : []
        const assistantText = assistantMessages.map(promptText).join("\n")
        const catalog = knownCatalogKits()
        const shown = assistantText ? verifyMenuShown(assistantText, pending, catalog) : undefined
        const selected = shown ? resolveMenuSelection(prompt, pending, shown, catalog) : undefined
        if (selected?.kits?.length) {
          const confirmKey = JSON.stringify([workspace, message.id, pending.task, "confirmed", selected.kits])
          const confirmed = await cachedRoute(event.sessionID, confirmKey, () => runRoute(pending.task, workspace, {
            manual: true, nodePath, inProcess: !nodePath, session: event.sessionID, kits: selected.kits,
          }))
          if (confirmed?.selected_kits) {
            const output = {
              ...confirmed,
              routing: { status: "confirmed", relevant: true },
              bundle: selected.kits,
              bundle_source: "user",
            }
            event.system.push({
              type: "text",
              text: routeContext(output, workspace, { manual: true, followUp, referenceAccess, agent: "opencode", session: event.sessionID, message: message.id }),
            })
            return
          }
        }
        if (selected && selected.kits.length === 0) {
          event.system.push({
            type: "text",
            text: "The user selected a custom or ranked option without naming specific Kit slugs. Ask them to name the Kit slugs they want to use for the original task.",
          })
          return
        }
      }

      let task = remember?.task ?? taskText(literalCommand ? prompt.replace(routeCommand, "") : prompt)
      // A full-length task can fit only after removing the host's quotes.
      // Never interpret a truncated prefix as a complete wrapper.
      const truncated = !manual && task !== prompt
      if (legacyRun && truncated) task = taskText(unwrapPositional(prompt) ?? task)
      if (!task) return

      const key = JSON.stringify([workspace, message.id, task, manual, remember?.kits])
      // Always check a saved literal choice before considering a host wrapper.
      // Unversioned clients retain the old canonical JSON fallback.
      const decodeFeedbackTask = !manual && !truncated && task.startsWith('"') && task.endsWith('"') &&
        (legacyRun ? "opencode-2.2.5" : !ctx.app?.version)
      const route = await cachedRoute(event.sessionID, key, () => runRoute(task, workspace, {
        manual, nodePath, inProcess: !nodePath, session: event.sessionID, kits: remember?.kits, decodeFeedbackTask,
      }))
      if (remember && !route) {
        event.system.push({ type: "text", text: "VeriKit could not save the Kit choice. Tell the user to check the Kit slugs and workspace." })
      } else if ((remember && route?.selected_kits) || (route?.routing && (manual || hasRecommendation(route)))) {
        if (event.sessionID) {
          if (route?.routing?.status === "conflict" && (route.routing.choices?.length || route.compositions?.[0]?.skills?.length)) {
            const recipe = route.compositions?.[0]
            const alternatives = (route.routing.top_k ?? []).filter(item => !recipe?.skills?.includes(item.name)).map(item => item.name)
            pendingConflicts.delete(event.sessionID)
            pendingConflicts.set(event.sessionID, {
              workspace, task, messageID: message.id,
              choices: route.routing.choices,
              recipe: recipe ? { id: recipe.id, skills: recipe.skills } : undefined,
              alternatives,
            })
            if (pendingConflicts.size > 64) pendingConflicts.delete(pendingConflicts.keys().next().value)
          } else if (pendingConflicts.get(event.sessionID)?.messageID !== message.id) {
            pendingConflicts.delete(event.sessionID)
          }
        }
        const output = remember ? { ...route, feedback: { status: saved } } : route
        event.system.push({ type: "text", text: routeContext(output, workspace, { manual, followUp, referenceAccess, agent: "opencode", session: event.sessionID, message: message.id }) })
      }
    })

    await ctx.command.transform(editor => {
      editor.add({
        name: "verikit-route",
        description: "Find relevant HarmonyOS SDK Kits and references",
        async execute({ sessionID, prompt, delivery }) {
          await ctx.session.prompt({ ...prompt, sessionID, delivery,
            metadata: { ...prompt.metadata, [manualRouteMetadata]: true } })
        },
      })
      editor.add({
        name: "verikit-remember",
        description: "Remember a Kit choice for this workspace. Use <kits> | <original task>.",
        async execute({ sessionID, prompt, delivery }) {
          await ctx.session.prompt({ ...prompt, sessionID, delivery,
            metadata: { ...prompt.metadata, [rememberCommandMetadata]: true } })
        },
      })
      editor.add({
        name: "verikit-doctor",
        description: "Diagnose VeriKit setup, workspace SDK detection, docs cache, and advisories",
        async execute({ sessionID, prompt, delivery }) {
          await ctx.session.prompt({ ...prompt, sessionID, delivery,
            metadata: { ...prompt.metadata, [doctorCommandMetadata]: true } })
        },
      })
    })

    await ctx.tool.transform(editor => {
      editor.add({
        name: "verikit_route",
        description: "Find HarmonyOS SDK Kits and version-matched references. Pass kits only when they have already been selected.",
        input: {
          type: "object",
          properties: {
            task: { type: "string", minLength: 1, maxLength: 4_000 },
            kits: { type: "array", minItems: 1, maxItems: 5, items: { type: "string", pattern: kitSlug.source } },
          },
          required: ["task"],
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute({ task, kits = [] }, context) {
          if (!Array.isArray(kits) || kits.length > 5 || kits.some(kit => typeof kit !== "string" || !kitSlug.test(kit))) {
            return { content: "Provide up to five valid VeriKit Kit slugs." }
          }
          const workspace = await workspaceFor(context.sessionID)
          const route = await runRoute(taskText(task), workspace, { manual: true, kits, session: context.sessionID, signal: context.signal, nodePath, inProcess: !nodePath })
          return { content: route ? routeContext(route, workspace, { manual: true, followUp, referenceAccess }) : toolFailure }
        },
      })
      editor.add({
        name: "verikit_check_file",
        description: "Run static HarmonyOS ArkTS checks (API version guards, imports, layout modifiers, permissions, resource teardown) on a workspace file or all git-changed .ets files.",
        input: {
          type: "object",
          properties: {
            file: { type: "string", minLength: 1, maxLength: 512 },
            changed_files: { type: "boolean" },
            module: { type: "string", minLength: 1, maxLength: 512 },
          },
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute({ file, changed_files = false, module: modulePath } = {}, context) {
          if (!file && !changed_files) return { content: JSON.stringify({ status: "inconclusive", findings: [], next: ["Provide file or changed_files: true."] }) }
          const workspace = await workspaceFor(context.sessionID)
          const result = await checkWorkspaceFile(file, workspace, { module: modulePath, changedFiles: changed_files, nodePath, inProcess: !nodePath, signal: context.signal })
          return { content: JSON.stringify(result) }
        },
      })
      editor.add({
        name: "verikit_verify_ui",
        description: "Verify an ArkUI rendered-row interaction trace (search, filter, or add scenario) against VeriKit expectations.",
        input: {
          type: "object",
          properties: {
            trace: { type: "object" },
          },
          required: ["trace"],
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute({ trace }, context) {
          const result = await runVerifyUi(trace, { nodePath, inProcess: !nodePath, signal: context.signal })
          return { content: JSON.stringify(result) }
        },
      })
      editor.add({
        name: "verikit_doctor",
        description: "Diagnose VeriKit catalog integrity, workspace SDK detection, source Kit profile, docs cache coverage, feedback store, and edit advisories.",
        input: {
          type: "object",
          properties: {
            product: { type: "string", minLength: 1, maxLength: 128 },
            sdk_root: { type: "string", minLength: 1, maxLength: 512 },
          },
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute({ product, sdk_root } = {}, context) {
          const workspace = await workspaceFor(context.sessionID)
          const result = await runDoctor(workspace, { product, sdkRoot: sdk_root, nodePath, inProcess: !nodePath, signal: context.signal })
          return { content: JSON.stringify(result) }
        },
      })
      editor.add({
        name: "verikit_docs_coverage",
        description: "Inspect cached documentation coverage and freshness for the active HarmonyOS workspace SDK.",
        input: {
          type: "object",
          properties: {
            product: { type: "string", minLength: 1, maxLength: 128 },
            prefetch: { type: "boolean" },
          },
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute({ product, prefetch = false } = {}, context) {
          const workspace = await workspaceFor(context.sessionID)
          const result = await runDocsCoverage(workspace, { product, prefetch, nodePath, inProcess: !nodePath, signal: context.signal })
          return { content: JSON.stringify(result) }
        },
      })
    })
  },
}
