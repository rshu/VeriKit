import { isAbsolute } from "node:path"
import { hasRecommendation, kitSlug, parseRememberPrompt, routeContext, runRoute, taskText } from "../routing.js"

const routeCommand = /^\/verikit-route(?=\s|$)/
const manualRouteMetadata = "verikit.manualRoute"
const rememberCommandMetadata = "verikit.rememberCommand"
const feedbackMetadata = "verikit.feedbackStatus"
const toolFailure = "VeriKit routing failed. Check the task, selected Kit names, and that Node.js 22 or later is on the server PATH or configured with VeriKit's nodePath option."
const followUp = "Then call verikit_route with the original task and the chosen Kit slugs. To save their choice for later, the user can submit `verikit remember <kits> | <original task>`."
// The plugin supplies scoped files without registering the entire Kit catalog
// in OpenCode's global skill list, where names could collide with user skills.
const referenceAccess = [
  "Do not call the `skill` tool with VeriKit Kit slugs. Use OpenCode's `read` tool to open the supplied files directly.",
  "Use skill_path and reference local_path for adaptive Kits. Resolve each deep_references path relative to the directory containing that Kit's bundled_skills file.",
].join(" ")

function promptText(message) {
  if (typeof message.content === "string") return message.content.trim()
  if (!Array.isArray(message.content)) return ""
  return message.content.filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim()
}

function rememberChoice(text, metadata) {
  return parseRememberPrompt(metadata?.[rememberCommandMetadata] === true ? `verikit remember ${text}` : text)
}

export default {
  id: "verikit",
  async setup(ctx) {
    const configuredNode = ctx.options?.nodePath
    const nodePath = typeof configuredNode === "string" && isAbsolute(configuredNode) ? configuredNode : undefined
    const recent = new Map()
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
      if (event.metadata?.[manualRouteMetadata] === true) return
      const remember = rememberChoice(event.prompt.text, event.metadata)
      if (!remember || remember.invalid) return
      const workspace = await workspaceFor(event.sessionID)
      const key = JSON.stringify([workspace, event.messageID, remember.task, true, remember.kits])
      const route = await cachedRoute(event.sessionID, key, () => runRoute(remember.task, workspace, {
        manual: true, nodePath, kits: remember.kits, remember: true,
      }))
      event.metadata = { ...event.metadata, [feedbackMetadata]: route?.feedback?.status ?? "unavailable" }
    })

    await ctx.session.hook("context", async event => {
      const message = event.messages.findLast(item => item.role === "user")
      if (!message) return
      const prompt = promptText(message)
      const literalCommand = routeCommand.test(prompt)
      const manualRoute = literalCommand || message.metadata?.[manualRouteMetadata] === true
      const remember = !manualRoute ? rememberChoice(prompt, message.metadata) : undefined
      if (remember?.invalid) {
        event.system.push({ type: "text", text: "To save a Kit choice, show the user `verikit remember <kit-slug[,kit-slug]> | <original task>`." })
        return
      }
      const saved = message.metadata?.[feedbackMetadata]
      if (remember && saved !== "recorded" && saved !== "unavailable") return
      const manual = manualRoute || !!remember
      if (prompt.startsWith("/") && !manual) return
      const task = remember?.task ?? taskText(literalCommand ? prompt.replace(routeCommand, "") : prompt)
      if (!task) return

      const workspace = await workspaceFor(event.sessionID)
      const key = JSON.stringify([workspace, message.id, task, manual, remember?.kits])
      // Older OpenCode CLI runs add a JSON string layer to positional prompts.
      // Use that spelling for routing without changing the user message.
      const decodeFeedbackTask = !manual && task.startsWith('"') && task.endsWith('"')
      const route = await cachedRoute(event.sessionID, key, () => runRoute(task, workspace, {
        manual, nodePath, kits: remember?.kits, decodeFeedbackTask,
      }))
      if (remember && !route) {
        event.system.push({ type: "text", text: "VeriKit could not save the Kit choice. Tell the user to check the Kit slugs and workspace." })
      } else if ((remember && route?.selected_kits) || (route?.routing && (manual || hasRecommendation(route)))) {
        const output = remember ? { ...route, feedback: { status: saved } } : route
        event.system.push({ type: "text", text: routeContext(output, workspace, { manual, followUp, referenceAccess }) })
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
    })

    await ctx.tool.transform(editor => editor.add({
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
        const route = await runRoute(taskText(task), workspace, { manual: true, kits, signal: context.signal, nodePath })
        return { content: route ? routeContext(route, workspace, { followUp, referenceAccess }) : toolFailure }
      },
    }))
  },
}
