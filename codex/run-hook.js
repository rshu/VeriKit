import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import { hasRecommendation, routeContext, runRoute, taskText } from "../integrations/routing.js"

const event = "UserPromptSubmit"
// The desktop composer serializes a selected skill as a Markdown link.
const manualSkill = /(?:^|\s)\$(?:verikit:)?verikit-route(?=\s|$)|\[\$(?:verikit:)?verikit-route\]\(/
const followUp = "After the user chooses, use the $verikit:verikit-route skill with their original task and chosen Kit slugs."

async function handle(input) {
  if (input.hook_event_name !== event || typeof input.cwd !== "string" || !isAbsolute(input.cwd)) return
  const task = taskText(input.prompt)
  if (!task || task.startsWith("/") || manualSkill.test(task)) return

  // Codex supplies the Claude plugin data alias to hooks only. Use the
  // standard CLI cache so the manual skill shares the automatic results.
  const env = { ...process.env }
  delete env.CLAUDE_PLUGIN_DATA
  const route = await runRoute(task, input.cwd, { refs: 3, env })
  if (hasRecommendation(route)) {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: routeContext(route, input.cwd, { followUp }) } }
  }
}

let output
try {
  output = await handle(JSON.parse(readFileSync(0, "utf8")))
} catch {
  // Invalid input or unavailable routing must leave the user turn usable.
}
process.stdout.write(JSON.stringify(output ?? { continue: true }) + "\n")
