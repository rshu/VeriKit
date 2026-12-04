import { readdir, stat } from "node:fs/promises"
import * as path from "node:path"

/**
 * Discover SKILL.md files under one or more "skill root" directories.
 * For each `root`, looks at `root/skills/<name>/SKILL.md` (the convention
 * shared by Claude Code, Anthropic agent-skills, OpenCode, and the
 * Liu et al. 2026 Skill-Usage corpus).
 *
 * Errors reading a single root are swallowed (not all roots will exist
 * on every machine). Returns absolute paths, deduplicated.
 */
export async function discoverSkillFiles(roots: string[]): Promise<string[]> {
  const found = new Set<string>()
  for (const root of roots) {
    const skillsDir = path.join(root, "skills")
    let entries
    try {
      entries = await readdir(skillsDir, { withFileTypes: true })
    } catch {
      continue // root or root/skills doesn't exist; skip silently
    }
    for (const entry of entries) {
      // Accept real dirs AND symlinks-to-dirs: the retrieval-pool harness
      // (swap-skills.sh) populates .claude/skills with per-skill symlinks,
      // for which isDirectory() is false. The stat() below follows the link.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const skillPath = path.join(skillsDir, entry.name, "SKILL.md")
      try {
        const s = await stat(skillPath)
        if (s.isFile()) found.add(path.resolve(skillPath))
      } catch {
        // SKILL.md missing in this dir; skip
      }
    }
  }
  return Array.from(found)
}

/**
 * Default skill-root list for an OpenCode plugin running at `directory`.
 * Looks at the project's `.claude`, `.agents`, `.opencode` plus the
 * user's home `.claude`. Mirrors OpenCode's own EXTERNAL_DIRS convention.
 */
export function defaultSkillRoots(directory: string): string[] {
  const roots = [
    path.join(directory, ".claude"),
    path.join(directory, ".agents"),
    path.join(directory, ".opencode"),
  ]
  if (process.env.HOME) {
    roots.push(path.join(process.env.HOME, ".claude"))
  }
  return roots
}
