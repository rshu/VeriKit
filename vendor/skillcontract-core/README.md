# SkillContract Core snapshot

The standalone plugin uses a subset of `VeriSkill/packages/core/src`.
The index and package manifest adapt those modules for the standalone build.
The trigger matcher reuses query tokens across clauses. The ranker also accepts
a prebuilt index for the bundled catalog. Preserve both changes when updating.
The accompanying MIT license covers the vendored TypeScript.

When updating the snapshot, copy the matching upstream modules, keep the
upstream license, and run the build and tests from the plugin repository.
Use release names or versions when documenting updates.
