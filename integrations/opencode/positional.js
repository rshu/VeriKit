// OpenCode 2.2.5 wraps a positional argument in quotes and prefixes each
// inner quote with one backslash. Everything else is literal, including
// Windows paths, tabs, actual line breaks and the two characters \n.
export function unwrapPositional(text) {
  if (typeof text !== "string" || text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return
  const body = text.slice(1, -1)
  if (/(?<!\\)"/.test(body)) return
  return body.replaceAll('\\"', '"')
}
