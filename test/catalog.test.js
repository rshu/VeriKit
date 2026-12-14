import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parseSkillFile } from "@skillcontract/core"
import { restoreRankingText } from "../src/skill-description.ts"

const root = fileURLToPath(new URL("../", import.meta.url))
const skillsDir = join(root, "skills")
const indexName = "harmonyos-sdk-skill"
const kitNames = readdirSync(skillsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== indexName)
  .map((entry) => entry.name)
  .sort()

function readJson(...segments) {
  return JSON.parse(readFileSync(join(root, ...segments), "utf8"))
}

test("Claude lists compact skills while the CLI ranks the full descriptions", async () => {
  const output = execFileSync(process.execPath, [join(root, "dist/verikit-cli.js"), "list-skills"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  })
  const listed = new Map(output.trim().split("\n").map(line => {
    const { name, description } = JSON.parse(line)
    return [name, description]
  }))
  const names = [indexName, ...kitNames]
  assert.equal(listed.size, names.length)
  let menuLength = 0
  for (const name of names) {
    const path = join(skillsDir, name, "SKILL.md")
    const skill = await parseSkillFile(path)
    assert.equal(skill.name, name)
    assert.deepEqual(skill.warnings, [], name)
    assert.doesNotMatch(readFileSync(path, "utf8"), /^disable-model-invocation:\s*true/m, name)
    menuLength += `- verikit:${name}: ${skill.description}\n`.length
    const ranked = restoreRankingText(skill)
    assert.ok(ranked.description.length > skill.description.length, name)
    assert.equal(listed.get(name), ranked.description.slice(0, 200), name)
    assert.match(ranked.body, /^\r?\n## 功能说明\r?\n/, name)
  }
  // Track the actual listing format without adding a model tokenizer dependency.
  assert.ok(menuLength <= 42 * names.length, `Claude skill menu is ${menuLength} characters`)
})

test("only the marked first paragraph is promoted into the ranking description", () => {
  const skill = { name: "example", description: "Short", body: "\r\nAn ordinary paragraph.\r\n\r\nMore" }
  assert.equal(restoreRankingText(skill), skill)
  const marked = { ...skill, body: "\r\n<!-- verikit:summary -->\r\nFull description\r\n" + skill.body }
  assert.deepEqual(restoreRankingText(marked), { ...skill, description: "Full description" })
  const later = { ...skill, body: skill.body + marked.body }
  assert.equal(restoreRankingText(later), later)
})

test("the SDK index links to every shipped Kit skill", () => {
  const index = readFileSync(join(skillsDir, indexName, "SKILL.md"), "utf8")
  const links = Array.from(index.matchAll(/\]\(([^\s)]+)\)/g), (match) => match[1])
  assert.deepEqual(links.sort(), kitNames.map((kit) => `../${kit}/SKILL.md`))
})

test("each Kit has a contract and a manifest that matches its references", () => {
  for (const folder of ["contracts", "manifests"]) {
    const files = readdirSync(join(root, "dist", folder))
      .filter((file) => file.endsWith(".json"))
      .sort()
    assert.deepEqual(files, kitNames.map((kit) => `${kit}.json`), folder)
  }

  for (const kit of kitNames) {
    const kitDir = join(skillsDir, kit)
    const document = readFileSync(join(kitDir, "SKILL.md"), "utf8")
    const contract = readJson("dist", "contracts", `${kit}.json`)
    const manifest = readJson("dist", "manifests", `${kit}.json`)
    assert.equal(contract.skill, kit)
    assert.equal(contract.source_path, `skills/${kit}/SKILL.md`)
    assert.equal(manifest.skill, kit)

    const referenceFiles = readdirSync(join(kitDir, "references"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `references/${file}`)
      .sort()
    const indexedPaths = manifest.references.map((reference) => reference.path).sort()
    assert.deepEqual(indexedPaths, referenceFiles, `${kit} manifest`)

    const links = new Set()
    for (const [, href] of document.matchAll(/\]\((references\/[^\n]*?\.md)\)/g)) {
      assert.doesNotMatch(href, /\s/, `${kit} link contains unescaped whitespace: ${href}`)
      links.add(decodeURIComponent(href))
    }
    assert.deepEqual([...links].sort(), referenceFiles, `${kit} skill links`)
  }
})

test("composition recipes use unique IDs and name shipped Kits", () => {
  const { compositions } = readJson("dist", "compositions", "recipes.json")
  const kits = new Set(kitNames)
  const ids = new Set()

  for (const recipe of compositions) {
    assert.ok(!ids.has(recipe.id), `duplicate recipe ID: ${recipe.id}`)
    ids.add(recipe.id)
    assert.ok(recipe.skills.length > 0, `${recipe.id} names no Kits`)
    for (const kit of recipe.skills) {
      assert.ok(kits.has(kit), `${recipe.id} names missing Kit ${kit}`)
    }
  }
})
