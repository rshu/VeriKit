---
name: verikit-doctor
description: Inspect VeriKit installation health, HarmonyOS workspace SDK detection, source Kit profile, documentation cache coverage, feedback records, and edit advisories.
---

Run VeriKit's workspace diagnostics using the bundled CLI (`dist/verikit-cli.js`, located from the ancestor directory containing `.codex-plugin/plugin.json`) with Node.js 22 or later:

```bash
node "/path/to/plugin/dist/verikit-cli.js" doctor --workspace "/path/to/workspace" --json
```

Pass `--product` or `--sdk-root` if specified by the user. Summarize Node.js compatibility, catalog integrity, detected `workspace_sdk`, `workspace_profile` (imported Kits, permissions, extension abilities), local documentation cache freshness, active feedback preferences, `gate.log` edit advisories, and every item in `hints`.
