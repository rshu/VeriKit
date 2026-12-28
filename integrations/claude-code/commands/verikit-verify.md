---
description: Run VeriKit static ArkTS checks (API version guards, imports, layout modifiers, permissions, resource teardown) on changed or specified files.
disable-model-invocation: true
argument-hint: "[file.ets or --changed-files]"
---

## Target

$ARGUMENTS

Run VeriKit's static verifier using the bundled CLI (`${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js`) with Node.js 22 or later:

- If a specific `.ets` or `.ts` file (or comma-separated list of files) was provided, run:
  `node "${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js" verify-change --workspace "<workspace>" --output "@<file>"`
  (add `--module "<path/to/module.json5>"` when present, and `--sdk-root "<sdk>"` if `VERIKIT_SDK_ROOT` is configured).
- If no file was provided or `--changed-files` was requested, run:
  `node "${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js" verify-change --workspace "<workspace>" --changed-files`
- If a Hvigor build log (`--build-log`) or device UI trace (`--trace`) is available, pass them along for combined build + UI verification.

Summarize any `findings` by file, line, code, and correction, then report `status` (`pass`, `fail`, or `inconclusive`) and the concrete `next` actions.
