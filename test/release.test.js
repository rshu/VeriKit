import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const root = new URL("../", import.meta.url)
const read = path => readFileSync(new URL(path, root), "utf8")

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
