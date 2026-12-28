import { SkillRanker, tokenize, type ParsedSkill } from "@skillcontract/core"

export interface RoutingIndex {
  lengths: number[]
  terms: Record<string, number[]>
  skills: ParsedSkill[]
}

export function indexedRanker(index: RoutingIndex) {
  const documents = index.skills.filter(skill => skill.contract)
  const { lengths, terms } = index
  const documentCount = documents.length
  const averageDocumentLength = lengths.reduce((a, b) => a + b, 0) / documentCount
  return new SkillRanker(index.skills, query => {
    const postings = new Map(documents.map(skill =>
      [skill.name, new Map<string, { termFrequency: number; documentLength: number }>()]))
    const documentFrequency = new Map<string, number>()
    for (const token of new Set(tokenize(query))) {
      if (!Object.hasOwn(terms, token)) continue
      const row = terms[token]
      documentFrequency.set(token, row.length / 2)
      for (let i = 0; i < row.length; i += 2) {
        const id = row[i]
        postings.get(documents[id].name)!.set(token, { documentLength: lengths[id], termFrequency: row[i+1] })
      }
    }
    return { postings, documentFrequency, averageDocumentLength, documentCount, tokenizeOptions: {} }
  })
}
