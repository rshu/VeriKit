import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import { hasRecommendation, parseRememberPrompt, routeContext, runRoute, taskText } from "../routing.js"

const event = "UserPromptSubmit"
// The desktop composer serializes a selected skill as a Markdown link.
const manualSkill = /(?:^|\s)\$(?:verikit:)?verikit-route(?=\s|$)|\[\$(?:verikit:)?verikit-route\]\(/
const followUp = "After the user chooses, use the $verikit:verikit-route skill with their original task and chosen Kit slugs. To save their choice for later, the user can submit `verikit remember <kits> | <original task>`."

function context(additionalContext) {
  return { hookSpecificOutput: { hookEventName: event, additionalContext } }
}

async function handle(input) {
  if (input.hook_event_name !== event || typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return
  const task = taskText(input.prompt)
  if (!task) return

  // Codex supplies the Claude plugin data alias to hooks only. Use the
  // standard CLI cache so the manual skill shares the automatic results.
  const env = { ...process.env }
  delete env.CLAUDE_PLUGIN_DATA

  const choice = parseRememberPrompt(input.prompt)
  if (choice?.invalid) {
    return context("To save a Kit choice, show the user `verikit remember <kit-slug[,kit-slug]> | <original task>`.")
  }
  if (choice) {
    const route = await runRoute(choice.task, input.cwd, { kits: choice.kits, remember: true, manual: true, refs: 3, session: input.session_id, env })
    return context(route ? routeContext(route, input.cwd, { manual: true }) :
      "VeriKit could not save the Kit choice. Tell the user to check the Kit slugs and workspace.")
  }
  if (task.startsWith("/") || manualSkill.test(task)) return

  const route = await runRoute(task, input.cwd, { refs: 3, session: input.session_id, env })
  if (hasRecommendation(route)) {
    return context(routeContext(route, input.cwd, { followUp, agent: "codex", session: input.session_id }))
  }
}

let output
try {
  output = await handle(JSON.parse(readFileSync(0, "utf8")))
} catch {
  // Invalid input or unavailable routing must leave the user turn usable.
}
process.stdout.write(JSON.stringify(output ?? { continue: true }) + "\n")
