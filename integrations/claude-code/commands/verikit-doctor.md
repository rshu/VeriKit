---
description: Diagnose VeriKit setup, workspace HarmonyOS SDK detection, source profile, docs cache coverage, feedback store, and recent edit advisories.
disable-model-invocation: true
argument-hint: "[--product <name>] [--sdk-root <dir>]"
---

## Options

$ARGUMENTS

Run VeriKit's workspace diagnostics using the bundled CLI (`${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js`) with Node.js 22 or later:

`node "${CLAUDE_PLUGIN_ROOT}/dist/verikit-cli.js" doctor --workspace "<workspace>" --json`

Pass any `--product` or `--sdk-root` option from the user's arguments as literal CLI flags.

Summarize:
1. Node.js compatibility and catalog health (`skills`, `contracts`, `recipes`, `routing_index_present`).
2. Detected `workspace_sdk` (`api_version`, `minimum_api`, `product`, `status`), `workspace_profile` (imported Kits, declared permissions, extension abilities), and `sdk_root` status.
3. Local documentation cache coverage (`fresh_kits`, `stale_kits`, `lang`, `mode`), active UFI feedback records, and any unverified `edit_advisories` from `gate.log`.
4. All actionable `hints` reported by `doctor`.
