---
name: verikit-verify
description: Run VeriKit static ArkTS implementation checks, Hvigor build-log parsing, or UiTest rendered-row trace verification for HarmonyOS changes.
---

Verify HarmonyOS ArkTS source files in the active workspace using VeriKit's bundled CLI (`dist/verikit-cli.js`, found from the ancestor directory containing `.codex-plugin/plugin.json`) with Node.js 22 or later.

- For specific file(s), run:
  ```bash
  node "/path/to/plugin/dist/verikit-cli.js" verify-change --workspace "/path/to/workspace" --output "@/path/to/File.ets"
  ```
- For all locally modified `.ets` files in a git workspace, run:
  ```bash
  node "/path/to/plugin/dist/verikit-cli.js" verify-change --workspace "/path/to/workspace" --changed-files
  ```
- Pass `--module "/path/to/module.json5"` when available, `--build-log` for Hvigor logs, `--trace` for device/emulator UI traces, and `--sdk-root` to verify `@kit.*` exports against exact local SDK declarations.

Report `status` (`pass`, `fail`, or `inconclusive`), summarize every item in `findings` with line and remediation, and list `next` verification steps.
