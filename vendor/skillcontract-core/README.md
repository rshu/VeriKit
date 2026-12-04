# SkillContract Core snapshot

The standalone plugin builds against the required subset of
`VeriSkill/packages/core/src` from commit
`1575d98bc6d24cf40ad2d255763a87485a136033`. The index and package manifest adapt
that subset for the standalone build. The vendored TypeScript is covered by
the accompanying MIT license.

When updating the snapshot, copy the matching upstream modules, keep the
upstream license, record the new commit here, and run the build and tests from
the plugin repository.
