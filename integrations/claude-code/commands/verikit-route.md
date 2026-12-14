---
description: Find HarmonyOS Kits, a composition recipe, and task-relevant SDK references for a development task.
disable-model-invocation: true
argument-hint: "[HarmonyOS development task]"
---

## Task

$ARGUMENTS

If the task is empty, ask what HarmonyOS feature the user wants to plan. The VeriKit prompt hook runs the bundled router for this command and supplies a <verikit-routing> block for the task. If the block is absent, report that routing is unavailable and point the user to the bundled CLI at ${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js.

- For **agree**, **single_kit**, or **multi_kit**, summarize the Kit bundle, any matched recipe, and the most relevant SDK references.
- For **remembered**, explain that the recommendation uses the user’s earlier Kit correction in this workspace and summarize its references.
- For **conflict**, use the numbered choices in routing.directive. Keep the recipe ID and its Kit slugs on the option 1 line, then wait for the user to choose by option number or by naming the Kits. The next prompt hook provides references for the confirmed Kits against the original task.
- For **uncertain**, explain the evidence available in the result and ask for the target platform or a more specific feature if needed.

When `adaptive_kits` contains a Kit, use its `skill_path` and the
references built for the detected workspace SDK. With an unresolved SDK,
explain any ambiguity before using general guidance. Use `official_references`
for unscoped official snapshots. Use bundled `deep_references` for uncovered topics
in `documentation.bundled_fallback_kits` and verify their SDK compatibility.

A user can also submit `verikit remember <kit-slugs> | <original HarmonyOS task>` to save a correction outside a conflict menu. Use the feedback status supplied by the hook when reporting whether the choice was saved.
