import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const read = path => readFileSync(new URL(path, root), "utf8")

test("VeriKit documentation uses release names and omits raw hashes", () => {
  const docs = globSync(["*.md", "docs/**/*.md", "vendor/**/*.md", "integrations/**/*.md", "skills/*/SKILL.md"], {
    cwd: fileURLToPath(root),
  })
  const digest = /\b(?:[a-f0-9]{32}|[a-f0-9]{40}|[a-f0-9]{64}|[a-f0-9]{128})\b/i
  const revision = /\b(?:commit|revision|sha)\b[\s/:=`]*[a-f0-9]{7,}\b/i
  for (const path of docs) {
    const text = read(path)
    assert.ok(!digest.test(text) && !revision.test(text), `Replace the hash in ${path} with a release name or description`)
  }
})

test("the packaged executable runs directly with Node and release versions agree", () => {
  const pkg = JSON.parse(read("package.json"))
  const plugin = JSON.parse(read(".claude-plugin/plugin.json"))
  const marketplace = JSON.parse(read(".claude-plugin/marketplace.json"))
  const entry = marketplace.plugins.find(item => item.name === plugin.name)
  const codexPlugin = JSON.parse(read(".codex-plugin/plugin.json"))
  const lock = JSON.parse(read("package-lock.json"))

  assert.equal(entry?.version, pkg.version)
  assert.equal(plugin.version, pkg.version)
  assert.equal(codexPlugin.version, pkg.version)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[""].version, pkg.version)
  assert.deepEqual(lock.packages[""].engines, pkg.engines)
  assert.match(read(pkg.bin.verikit), /^#!\/usr\/bin\/env node\r?\n/)
})
