import { isAbsolute } from "node:path"
import { hasRecommendation, kitSlug, routeContext, runRoute, taskText } from "../integrations/routing.js"

const routeCommand = /^\/verikit-route(?=\s|$)/
const manualRouteMetadata = "verikit.manualRoute"
const toolFailure = "VeriKit routing failed. Check the task, selected Kit names, and that Node.js 20 or later is on the server PATH or configured with VeriKit's nodePath option."
const followUp = "Then call verikit_route with the original task and the chosen Kit slugs."

function promptText(message) {
  if (typeof message.content === "string") return message.content.trim()
  if (!Array.isArray(message.content)) return ""
  return message.content.filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim()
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

    await ctx.session.hook("context", async event => {
      const message = event.messages.findLast(item => item.role === "user")
      if (!message) return
      const prompt = promptText(message)
      const literalCommand = routeCommand.test(prompt)
      const manual = literalCommand || message.metadata?.[manualRouteMetadata] === true
      if (prompt.startsWith("/") && !manual) return
      const task = taskText(literalCommand ? prompt.replace(routeCommand, "") : prompt)
      if (!task) return

      const workspace = await workspaceFor(event.sessionID)
      const key = JSON.stringify([workspace, message.id, task, manual])
      let previous = recent.get(event.sessionID)
      if (previous?.key !== key) {
        previous = { key, route: runRoute(task, workspace, { manual, nodePath }) }
        recent.delete(event.sessionID)
        recent.set(event.sessionID, previous)
        if (recent.size > 64) recent.delete(recent.keys().next().value)
      }
      const route = await previous.route
      if (route?.routing && (manual || hasRecommendation(route))) {
        event.system.push({ type: "text", text: routeContext(route, workspace, { manual, followUp }) })
      }
    })

    await ctx.command.transform(editor => editor.add({
      name: "verikit-route",
      description: "Find relevant HarmonyOS SDK Kits and references",
      async execute({ sessionID, prompt, delivery }) {
        await ctx.session.prompt({ ...prompt, sessionID, delivery,
          metadata: { ...prompt.metadata, [manualRouteMetadata]: true } })
      },
    }))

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
        return { content: route ? routeContext(route, workspace, { followUp }) : toolFailure }
      },
    }))
  },
}
