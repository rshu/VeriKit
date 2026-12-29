import { ARKTS_TASK, LEGACY_TASK, NATIVE_TASK, SEARCH_CONTROL } from "./reference-ranking.js"

const FILTER = /\bfilter(?:s|ed|ing)?\b|筛选|过滤/i
const TYPING = /\b(?:keystrokes?|(?:as|while) (?:(?:I|you|(?:the )?users?) )?typ(?:e|es|ing))\b|每次输入|输入时|边输入/i
const TEXT_INPUT = /\b(?:text\s*input|text field)\b|输入框/i
const TEXT_CRITERION = /\bfilter(?:s|ed|ing)? (?:[\w-]+ ){0,5}(?:titles?|names?|substrings?|query|keywords?)\b|(?:标题|名称|关键词)(?:实时)?(?:筛选|过滤)/i
const CHECKBOX = /\bcheck ?box(?:es)?\b|复选框/i
const CLAUSE_BREAK = /[;!?。；！？\n]|\.\s+|[,，](?!\s*(?:filter\b|筛选|过滤))|\b(?:and|then)\b(?!\s+ForEach\b)|并且?|同时/i
const COMPLETION = /\b(?:completed|finished|done)\b|已完成|未完成/i
const TOGGLE = /\b(?:toggle|switch|visibility)\b|开关|切换/i
const LIST = /\b(?:lists?|rows?|items?|tasks?|todos?|todolist|foreach)\b|列表|清单|任务|条目|待办/i
const ADD = /\b(?:(?:add|append|insert)(?:ing|ed)?|creat(?:e|ed|ing))\s+(?:(?:a|an|one|two|another|new|more|todo|list)\s+){0,3}(?:tasks?|todos?|items?|rows?)\b(?!\s+(?:list|page|button|icon|label|badge|counter|field|menu|filter|search|view|model)\b)|(?:添加|新增|创建|插入)(?:一条|一个|两个|新的?)?(?:待办事项|待办(?!事项)|任务|条目)(?!列表|页面|按钮|图标|标签|徽标|字段|筛选|搜索)/i
const VISIBILITY = /\b(?:show|hide|exclude)\s+(?:(?:all|the|only|already)\s+){0,2}(?:completed|finished|done)\b(?!\s+(?:badges?|icons?|labels?)\b)|(?:显示|隐藏)(?:所有|全部)?[未已]完成(?!图标|标签|徽标)/i

// The instructions travel with the selected bundle, including on cache hits
// and explicit or remembered selections. Never infer a new Kit from a check.
export function arkUIListChecks(task: string) {
  if (LEGACY_TASK.test(task) || (NATIVE_TASK.test(task) && !ARKTS_TASK.test(task))) return
  // Typing can drive a search even when the developer uses TextInput.
  // A field for editing a row and a separate checkbox filter are different.
  const filters = LIST.test(task) ? task.split(CLAUSE_BREAK).filter(part => FILTER.test(part)) : []
  const typed = (part: string) => !CHECKBOX.test(part) &&
    (TYPING.test(part) || (TEXT_INPUT.test(part) && TEXT_CRITERION.test(part)))
  const search = SEARCH_CONTROL.test(task) || filters.some(typed)
  const filter = VISIBILITY.test(task) || (COMPLETION.test(task) && (TOGGLE.test(task) || FILTER.test(task))) ||
    filters.some(part => !search || CHECKBOX.test(part) || (!typed(part) && /\bfilter\s+by\b|按.+筛选/i.test(part)))
  const add = ADD.test(task)
  if (!search && !filter && !add) return
  return {
    implementation: [
      "For a reactive ArkUI list, preserve the project's state model. Keep the source collection intact and key rows by stable IDs.",
      (search || filter) && "Pass the observed collection and current query or filter directly to a pure helper in ForEach. When an async load finishes, reapply the latest input before displaying rows. Never reset filtered rows to all items unconditionally.",
      filter && "When a child changes filter membership, notify the parent. Update the model once and refresh the observed collection from the updated model.",
      add && "After each successful insert, refresh the observed rows from the updated model. Copying a detached page array can silently lose later items.",
    ].filter(Boolean).join(" "),
    search: search ? "Enter a match, clear it, enter a nonmatch, then clear again. On a separate delayed load, type the match before rows arrive. Record the first resulting IDs as queryBeforeSeed." : undefined,
    filter: filter ? "Hide a known subset, restore it, then hide it again. Change a visible row so it no longer matches and check that it disappears immediately without toggling again." : undefined,
    add: add ? "Clear filters, add two distinct items in sequence without reloading and check the rendered row IDs after each add." : undefined,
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
export function verifyUITrace(input: unknown, requireEarlyQuery = false): Verdict {
  const invalid = (note: string): Verdict => ({ status: "inconclusive", note })
  if (!object(input) || !object(input.observed)) return invalid("Expected a JSON trace with observed row IDs.")
  const { scenario, all, matching, removed, observed, added } = input
  if (scenario === "add") {
    if (!rows(all) || !rows(added) || added.length !== 2 || new Set([...all, ...added]).size !== all.length + 2) {
      return invalid("Supply unique initial IDs in all and exactly two new IDs in added.")
    }
    if (input.position !== undefined && input.position !== "start" && input.position !== "end") {
      return invalid("Set position to start or end.")
    }
    const insert = (rows: string[], id: string) => input.position === "start" ? [id, ...rows] : [...rows, id]
    const afterFirst = insert(all, added[0])
    return compareRows(observed, { initial: all, afterFirst, afterSecond: insert(afterFirst, added[1]) })
  }
  if (scenario !== "search" && scenario !== "filter") return invalid("Expected a search, filter or add scenario.")
  if (!rows(all) || !rows(matching)) return invalid("Supply all and matching as arrays of string IDs.")
  const ids = new Set(all)
  if (ids.size !== all.length || !matching.length || matching.length >= all.length ||
      new Set(matching).size !== matching.length || !matching.every(id => ids.has(id))) {
    return invalid("Use unique fixture IDs and a nonempty, proper matching subset.")
  }
  const expected: Record<string, string[]> = { initial: all, filtered: matching }
  if (scenario === "search") {
    if (requireEarlyQuery || Object.hasOwn(observed, "queryBeforeSeed")) expected.queryBeforeSeed = matching
    expected.cleared = all
    expected.noMatch = []
    expected.restored = all
  } else {
    if (typeof removed !== "string" || !matching.includes(removed)) return invalid("Specify a matching row ID to remove.")
    expected.restored = all
    expected.filteredAgain = matching
    expected.afterChange = matching.filter(id => id !== removed)
  }
  return compareRows(observed, expected)
}

function compareRows(observed: Record<string, unknown>, expected: Record<string, string[]>): Verdict {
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
