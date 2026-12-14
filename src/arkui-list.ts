import { ARKTS_TASK, LEGACY_TASK, NATIVE_TASK, SEARCH_CONTROL } from "./reference-ranking.js"

const FILTER = /\bfilter(?:s|ed|ing)?\b|筛选|过滤/i
const COMPLETION = /\b(?:completed|finished|done)\b|已完成|未完成/i
const TOGGLE = /\b(?:toggle|switch|visibility)\b|开关|切换/i
const LIST = /\b(?:lists?|rows?|items?|tasks?|todos?|todolist|foreach)\b|列表|清单|任务|条目|待办/i
const VISIBILITY = /\b(?:show|hide|exclude)\s+(?:(?:all|the|only|already)\s+){0,2}(?:completed|finished|done)\b(?!\s+(?:badges?|icons?|labels?)\b)|(?:显示|隐藏)(?:所有|全部)?[未已]完成(?!图标|标签|徽标)/i

// The instructions travel with the selected bundle, including on cache hits
// and explicit or remembered selections. Never infer a new Kit from a check.
export function arkUIListChecks(task: string) {
  if (LEGACY_TASK.test(task) || (NATIVE_TASK.test(task) && !ARKTS_TASK.test(task))) return
  const search = SEARCH_CONTROL.test(task)
  const filter = VISIBILITY.test(task) || (COMPLETION.test(task) && (TOGGLE.test(task) || FILTER.test(task))) ||
    (FILTER.test(task) && LIST.test(task) && (!search || /\bfilter\s+by\b|按.+筛选/i.test(task)))
  if (!search && !filter) return
  return {
    implementation: [
      "For a reactive ArkUI list, preserve the project's state model. Keep the source collection intact and key rows by stable IDs.",
      "Pass the observed collection and current query or filter explicitly to the pure helper used by ForEach so async loads and state changes re-render.",
      filter && "When a child changes filter membership, notify the parent. Update the model once and invalidate the observed collection (for example, reassign a copy in V1).",
    ].filter(Boolean).join(" "),
    search: search ? "Wait for seeded rows, enter a matching query, clear it, enter a nonmatch, then clear again. Check row identities at every step." : undefined,
    filter: filter ? "Hide a known subset, restore it, then hide it again. Change a visible row so it no longer matches and check that it disappears immediately without toggling again." : undefined,
    verification: "Exercise applicable steps on a device or emulator. Compare actual rendered row IDs with independent fixture IDs using verify-ui --trace (see CLI help). If only compiled, report UI behavior as unverified.",
  }
}

type Verdict = { status: "pass" | "fail" | "inconclusive"; step?: string; note?: string }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function rows(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === "string" && id.trim().length > 0)
}

// Expected identities come from the test fixture, never from the first frame.
// This catches an empty first render as well as a stale row with the right count.
export function verifyUITrace(input: unknown): Verdict {
  const invalid = (note: string): Verdict => ({ status: "inconclusive", note })
  if (!object(input) || !object(input.observed)) return invalid("Expected a JSON trace with observed row IDs.")
  const { scenario, all, matching, removed, observed } = input
  if (scenario !== "search" && scenario !== "filter") return invalid("Expected a search or filter scenario.")
  if (!rows(all) || !rows(matching)) return invalid("Supply all and matching as arrays of string IDs.")
  const ids = new Set(all)
  if (ids.size !== all.length || !matching.length || matching.length >= all.length ||
      new Set(matching).size !== matching.length || !matching.every(id => ids.has(id))) {
    return invalid("Use unique fixture IDs and a nonempty, proper matching subset.")
  }
  const expected: Record<string, string[]> = { initial: all, filtered: matching }
  if (scenario === "search") {
    expected.cleared = all
    expected.noMatch = []
    expected.restored = all
  } else {
    if (typeof removed !== "string" || !matching.includes(removed)) return invalid("Specify a matching row ID to remove.")
    expected.restored = all
    expected.filteredAgain = matching
    expected.afterChange = matching.filter(id => id !== removed)
  }
  let missing: string | undefined
  for (const [step, wanted] of Object.entries(expected)) {
    const actual = observed[step]
    if (!rows(actual)) {
      missing ??= step
    } else if (actual.length !== wanted.length || wanted.some((id, index) => id !== actual[index])) {
      return { status: "fail", step, note: "Rendered rows differ from the expected IDs or order." }
    }
  }
  return missing ? { status: "inconclusive", step: missing, note: "Missing or invalid rendered rows." } : { status: "pass" }
}
