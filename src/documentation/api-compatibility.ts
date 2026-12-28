type ApiVersion = [major: number, minor: number, patch: number]

export interface HuaweiProjection {
  status: "projected" | "unverified" | "incompatible"
  content?: string
  minimumApi?: string
  highestAnnotatedApi?: string
  removedSections: number
  removedRows: number
}

interface Line {
  text: string
  literal: boolean
  minimumApi?: ApiVersion
}

interface Section {
  level: number
  heading?: string
  lines: Line[]
}

interface Fields {
  available: Set<string>
  unavailable: Set<string>
}

const VERSION = String.raw`\d{1,3}(?:\.\d{1,2}\.\d{1,2}(?:\s*\(\d{1,3}\))?)?`
const API_VERSION = /^(\d{1,3})(?:\.(\d{1,2})\.(\d{1,2})(?:\s*\((\d{1,3})\))?)?$/
const INTRODUCED = new RegExp(
  String.raw`(?:\^\{\s*(${VERSION})\s*\+?\s*\}\^?|\^\s*(${VERSION})\s*\+?\s*\^|<sup>\s*(${VERSION})\s*\+?\s*</sup>)`,
  "gi",
)
const MODULE_MINIMUM = new RegExp(
  String.raw`(?:本(?:模块|组件)(?:的)?首批接口从\s*API\s*(?:version|版本)\s*(${VERSION})\s*开始支持|The initial APIs of this (?:module|component) are supported since API(?:\s+version)?\s+(${VERSION})(?!\d|\.\d))`,
  "i",
)
const COMPONENT_MINIMUM = new RegExp(
  String.raw`^\s*(?:>\s*)?(?:[-*+]\s+)?(?:该|本)组件从\s*API\s*(?:version|版本)\s*(${VERSION})\s*开始支持`,
  "i",
)
const SINCE_LABEL = String.raw`(?:起始版本|Since(?:\s+version)?)\s*[:：]\s*(?:API(?:\s+version)?\s*)?(${VERSION})(?!\d|\.\d)`
const SINCE = new RegExp(
  String.raw`^\s*(?:>\s*)?${SINCE_LABEL}`,
  "i",
)
const ROW_SINCE = new RegExp(String.raw`(?:^|[\s|。.;；])${SINCE_LABEL}`, "gi")
// Match quoted literals first so example strings cannot supply API annotations.
const EXAMPLE_COMMENTS = /"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|\/\/([^\r\n]*)|\/\*([\s\S]*?)(?:\*\/|$)/g
const EXAMPLE_MINIMUM = new RegExp(
  String.raw`^[ \t]*(?:\*[ \t]*)?(?:(?:自|从)\s*API\s*(?:version|版本)?\s*(${VERSION})\s*开始支持|(?:Since|Requires|Supported (?:from|since))\s+API(?:\s+version)?\s+(${VERSION})(?!\d|\.\d))`,
  "gim",
)
const EXAMPLE_LANGUAGE = /^(?:arkts|ets|typescript|ts|javascript|js|c|cpp|c\+\+)$/i
const ROW = /^ {0,3}\|((?:[^|\\]|\\.)*)\|/
const DESCRIPTION_CELL = /(?<!\\)\|((?:[^|\\]|\\.)*)\|[ \t]*$/
const TYPE_LINK = /^[ \t]*\[[^\]]+\]\(#([\w$]+)\)/
const API_NAME = /^[A-Za-z_$][\w$]*$/
const FIELD = String.raw`(?:\x60[A-Za-z_$][\w$]*\x60|[A-Za-z_$][\w$]*)`
const FIELD_SEPARATOR = String.raw`[ \t]*[、，和及与][ \t]*`
const FIELD_DELIMITER = new RegExp(FIELD_SEPARATOR)
const FIELD_LIST = new RegExp(
  String.raw`(?:^|(?<=[。！？]))([ \t]*)(${FIELD}(?:${FIELD_SEPARATOR}${FIELD})*)([ \t]*均?为(?:可选|必填)字段。)`,
  "g",
)
const EN_FIELD_SEP = String.raw`(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+)`
const EN_FIELD_DELIMITER = new RegExp(EN_FIELD_SEP, "i")
const EN_FIELD_LIST = new RegExp(
  String.raw`(?:^|(?<=[.!?]\s))([ \t]*)(${FIELD}(?:${EN_FIELD_SEP}${FIELD})*)([ \t]+(?:is|are)[ \t]+(?:an?[ \t]+)?(?:optional|mandatory|required)[ \t]+fields?\.)`,
  "gi",
)

function parseApi(value: string | number): ApiVersion | undefined {
  const match = API_VERSION.exec(String(value).trim())
  if (!match) return
  const [, first, minor, patch, legacyLevel] = match
  if (legacyLevel) {
    const level = Number(legacyLevel)
    if (level > 0 && level < 26) return [level, 0, 0]
    return
  }
  const major = Number(first)
  if (major === 0 || (major < 26 && minor !== undefined)) return
  return [major, Number(minor ?? 0), Number(patch ?? 0)]
}

function newer(a: ApiVersion, b: ApiVersion): boolean {
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
}

export function exceedsApi(version?: string, baseline?: string): boolean {
  const api = version && parseApi(version)
  const minimum = baseline && parseApi(baseline)
  return !!api && !!minimum && newer(api, minimum)
}

function displayApi(api?: ApiVersion) {
  return api && (api[0] < 26 ? String(api[0]) : api.join("."))
}

function highest(a: ApiVersion | undefined, b: ApiVersion | undefined) {
  return a && (!b || newer(a, b)) ? a : b
}

function markerMinimum(text: string): ApiVersion | undefined {
  let result: ApiVersion | undefined
  for (const match of text.matchAll(INTRODUCED)) {
    result = highest(result, parseApi(match[1] ?? match[2] ?? match[3]))
  }
  return result
}

function sinceMinimum(text: string): ApiVersion | undefined {
  const version = SINCE.exec(text.replaceAll("**", ""))?.[1]
  return version ? parseApi(version) : undefined
}

function rowMinimum(text: string, firstCell: string): ApiVersion | undefined {
  let result = markerMinimum(firstCell)
  for (const match of text.replaceAll("**", "").matchAll(ROW_SINCE)) {
    result = highest(result, parseApi(match[1]))
  }
  return result
}

function exampleMinimum(code: string): ApiVersion | undefined {
  let minimum: ApiVersion | undefined
  for (const [, inline, block] of code.matchAll(EXAMPLE_COMMENTS)) {
    const comment = inline ?? block
    if (comment === undefined) continue
    for (const [, chinese, english] of comment.matchAll(EXAMPLE_MINIMUM)) {
      minimum = highest(minimum, parseApi(chinese ?? english))
    }
  }
  return minimum
}

function moduleMinimum(section: Section): ApiVersion | undefined {
  for (const line of section.lines) {
    if (line.literal) continue
    const match = MODULE_MINIMUM.exec(line.text)
    const baseline = match?.[1] ?? match?.[2] ?? COMPONENT_MINIMUM.exec(line.text)?.[1]
    if (baseline) {
      const version = parseApi(baseline)
      if (version) return version
    }
  }
}

function sections(markdown: string): Section[] {
  const result: Section[] = [{ level: 0, lines: [] }]
  let current = result[0]
  let fence: { delimiter: string; language: string; lines: string[] } | undefined
  for (const text of markdown.split(/\r?\n/)) {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1]
      const { delimiter, language, lines } = fence
      if (closing?.startsWith(delimiter)) {
        const minimumApi = !language || EXAMPLE_LANGUAGE.test(language) ? exampleMinimum(lines.slice(1).join("\n")) : undefined
        current.lines.push({ text: [...lines, text].join("\n"), literal: true, minimumApi })
        fence = undefined
      } else {
        lines.push(text)
      }
      continue
    }
    const fenceStart = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)/.exec(text)
    if (fenceStart) {
      fence = { delimiter: fenceStart[1], language: fenceStart[2], lines: [text] }
      continue
    }
    const heading = /^ {0,3}(#{1,6})[\t ]+\S/.exec(text)
    if (heading) {
      current = { level: heading[1].length, heading: text, lines: [] }
      result.push(current)
    } else {
      current.lines.push({ text, literal: /^(?: {4}|\t)/.test(text) })
    }
  }
  if (fence) current.lines.push({ text: fence.lines.join("\n"), literal: true })
  return result
}

function sectionMinimum(section: Section): ApiVersion | undefined {
  let minimum = section.heading ? markerMinimum(section.heading) : undefined
  for (const line of section.lines) {
    if (!line.literal) minimum = highest(minimum, sinceMinimum(line.text))
  }
  return minimum
}

function headingAnchor(heading: string): string | undefined {
  // Huawei links simple type headings with the introduction level appended.
  // For example, Options^10+^ is referenced as #options10.
  const label = heading.replace(/^ {0,3}#{1,6}\s+/, "")
    .replace(INTRODUCED, (_, a: string, b: string, c: string) => (a ?? b ?? c).replace(/\D/g, "")).trim()
  if (API_NAME.test(label)) return label.toLowerCase()
}

function cleanFieldList(text: string, types: ReadonlyMap<string, Fields>): string {
  const row = ROW.exec(text)
  if (!row) return text
  const anchor = TYPE_LINK.exec(text.slice(row[0].length))?.[1]
  const fields = anchor === undefined ? undefined : types.get(anchor)
  if (!fields?.unavailable.size) return text
  const cell = DESCRIPTION_CELL.exec(text)
  if (!cell || cell.index < row[0].length) return text
  // Keep the row structure and supported clauses. Rewrite only explicit field
  // lists in the description of a parameter whose local type owns the fields.
  let description = cell[1].replace(FIELD_LIST, (sentence, spacing: string, list: string, suffix: string) => {
    const names = list.split(FIELD_DELIMITER)
    const supported = names.filter(entry => {
      const name = entry.replaceAll("`", "")
      return !fields.unavailable.has(name) || fields.available.has(name)
    })
    if (supported.length === names.length) return sentence
    if (!supported.length) return ""
    return spacing + supported.join("、") + (supported.length === 1 ? suffix.replace(/^[ \t]*均/, "") : suffix)
  })
  description = description.replace(EN_FIELD_LIST, (sentence, spacing: string, list: string, suffix: string) => {
    const names = list.split(EN_FIELD_DELIMITER).map(item => item.trim()).filter(Boolean)
    const supported = names.filter(entry => {
      const name = entry.replaceAll("`", "")
      return !fields.unavailable.has(name) || fields.available.has(name)
    })
    if (supported.length === names.length) return sentence
    if (!supported.length) return ""
    if (supported.length === 1) {
      const kind = /\b(?:mandatory|required)\b/i.test(suffix) ? "a required field." : "an optional field."
      return spacing + supported[0] + " is " + kind
    }
    const joined = supported.length === 2 ? `${supported[0]} and ${supported[1]}` : `${supported.slice(0, -1).join(", ")}, and ${supported.at(-1)}`
    const kind = /\b(?:mandatory|required)\b/i.test(suffix) ? "required fields." : "optional fields."
    return spacing + joined + " are " + kind
  })
  const start = cell.index + 1
  return text.slice(0, start) + description + text.slice(start + cell[1].length)
}

/**
 * Project a unified reference using Huawei's documented module baseline and
 * API-introduction annotations. This is not a historical archive snapshot.
 * Guides without a whole-page baseline stay unverified, even if they discuss
 * the release date of a particular feature.
 */
export function projectHuaweiArticle(
  markdown: string,
  api: string | number,
  corroboratedMinimumApi?: string | number,
): HuaweiProjection {
  return projectArticle(markdown, api, undefined, corroboratedMinimumApi)
}

/** A guide may contain reliable exclusions without establishing a baseline
 * for the entire page. Never promote such a guide into an adaptive Kit. */
export function filterBundledGuide(markdown: string, api: string, kit: string, title: string): string | undefined {
  return projectArticle(markdown, api, { kit, title }).content
}

function projectArticle(
  markdown: string,
  api: string | number,
  guide?: { kit: string; title: string },
  corroboratedMinimumApi?: string | number,
): HuaweiProjection {
  const unverified = { status: "unverified", content: markdown, removedSections: 0, removedRows: 0 } as const
  const target = parseApi(api)
  if (!target) return unverified

  const blocks = sections(markdown)
  const title = blocks.find(block => block.level === 1)
  if (!title) return unverified
  const overview = blocks[blocks.indexOf(title) + 1]
  let minimum = highest(
    highest(moduleMinimum(blocks[0]), sectionMinimum(blocks[0])),
    moduleMinimum(title),
  )
  minimum = highest(minimum, sectionMinimum(title))
  if (!minimum && overview?.level === 2 && /^\s*##\s+(?:概述|Overview)\s*#*\s*$/i.test(overview.heading ?? "")) {
    minimum = highest(moduleMinimum(overview), sectionMinimum(overview))
  }
  if (!minimum && corroboratedMinimumApi !== undefined) {
    minimum = parseApi(corroboratedMinimumApi)
  }
  if (!minimum && !guide) return unverified

  const minimumApi = displayApi(minimum)
  if (minimum && newer(minimum, target)) return { status: "incompatible", minimumApi, removedSections: 0, removedRows: 0 }

  // The bundled ArkTS Preferences guide dates GSKV to API 18 in prose.
  // Later steps use it without markers. The native guide has different
  // version rules, so never apply this evidence across languages or Kits.
  const omitGskv = guide?.kit === "arkdata" && /(?:用户首选项|Preferences).*ArkTS/i.test(guide.title)
    && target[0] < 18
  const preferencesModule = target[0] < 18 && /@ohos\.data\.preferences\b/i.test(title.heading ?? "")
  const futureStorage = /GSKV|storageType/i

  const projected: Line[] = []
  const types = new Map<string, Fields>()
  let excludedLevel: number | undefined
  let removedSections = 0
  let removedRows = 0
  let highestKept = minimum
  for (const block of blocks) {
    if (excludedLevel !== undefined && block.level <= excludedLevel) excludedLevel = undefined
    const added = sectionMinimum(block)
    const future = (added && newer(added, target)) || (omitGskv && futureStorage.test(block.heading ?? ""))
    if (future && excludedLevel === undefined) excludedLevel = block.level
    if (excludedLevel !== undefined) {
      removedSections++
      continue
    }
    highestKept = highest(highestKept, added)

    const anchor = block.heading && headingAnchor(block.heading)
    let fields = anchor ? types.get(anchor) : undefined
    if (anchor && !fields) {
      fields = { available: new Set(), unavailable: new Set() }
      types.set(anchor, fields)
    }
    if (block.heading) projected.push({ text: block.heading, literal: true })
    let skipExample = false
    for (const line of block.lines) {
      if (preferencesModule && line.literal && /\bpreferences\.(?:StorageType|isStorageTypeSupported)\b/.test(line.text)) continue
      if (omitGskv) {
        // The observer example inherits the storage mode from the preceding
        // paragraph. It is syntactically valid but incorrect in XML mode.
        if (futureStorage.test(line.text)) {
          skipExample = !line.literal
          continue
        }
        if (skipExample && /^(?:示例代码如下所示：|\s*)$/.test(line.text)) continue
        if (skipExample && line.literal) {
          skipExample = false
          continue
        }
        skipExample = false
      }
      // Keep examples intact. Removing just the annotated line can change the example's behavior.
      if (line.minimumApi && newer(line.minimumApi, target)) continue
      const cell = !line.literal ? ROW.exec(line.text)?.[1] : undefined
      const introduced = cell === undefined ? undefined : rowMinimum(line.text, cell)
      const future = introduced && newer(introduced, target)
      if (fields && cell !== undefined) {
        const name = cell.replace(INTRODUCED, "").trim().replace(/^`|`$/g, "")
        if (API_NAME.test(name)) (future ? fields.unavailable : fields.available).add(name)
      }
      if (future) {
        removedRows++
        continue
      }
      highestKept = highest(highestKept, introduced ?? line.minimumApi)
      projected.push(line)
    }
  }

  const content = projected.map(({ text, literal }) => literal ? text : cleanFieldList(text, types)).join("\n")
  return {
    status: minimum ? "projected" : "unverified", content, minimumApi, removedSections, removedRows,
    highestAnnotatedApi: displayApi(highestKept),
  }
}
