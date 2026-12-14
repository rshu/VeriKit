import type { ParsedSkill } from "@skillcontract/core"

// Claude lists every frontmatter description at startup. Keep the full text in
// the skill itself and restore it exactly once for VeriKit's ranking fields.
const summary = /^\r?\n<!-- verikit:summary -->\r?\n([^\r\n]+)\r?\n(?=\r?\n)/

export function restoreRankingText(skill: ParsedSkill): ParsedSkill {
  const match = summary.exec(skill.body)
  if (!match) return skill
  return { ...skill, description: match[1], body: skill.body.slice(match[0].length) }
}
