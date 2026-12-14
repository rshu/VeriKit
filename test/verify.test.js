import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../dist/verikit-cli.js", import.meta.url))

function verify(skill, input, extra = []) {
  const result = spawnSync(process.execPath, [cli, "verify", "--skill", skill, "--output", "-", ...extra], {
    input, encoding: "utf8",
  })
  assert.ifError(result.error)
  return { code: result.status, output: JSON.parse(result.stdout) }
}

test("the shipped checks defer when no model judge is configured", () => {
  const { code, output } = verify("arkdata", "Plain text without a storage implementation.")
  assert.equal(code, 2)
  assert.equal(output.status, "inconclusive")
  assert.equal(output.pass, false)
  assert.equal(output.satisfied, false)
  assert.ok(output.results.length > 0)
  assert.ok(output.results.every(check => check.status === "deferred"))
})

test("a trusted local judge can pass, fail, or defer the shipped ArkData checks", t => {
  const root = mkdtempSync(join(tmpdir(), "verikit-local-judge-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const judge = join(root, "arkdata judge.mjs")
  writeFileSync(judge, `
    import assert from "node:assert/strict"
    import { readFileSync } from "node:fs"

    const { skill, prompt, text } = JSON.parse(readFileSync(0, "utf8"))
    assert.equal(skill, "arkdata")
    assert.ok(prompt.length > 0)
    if (text === "broken evaluator") {
      process.stdout.write("private diagnostic that should never appear in results")
      process.exit(1)
    }
    const verdict = {
      "ArkData implementation": "pass",
      "Unrelated text": "fail",
      "Ambiguous text": "uncertain",
      "Unsupported result": true,
    }[text]
    process.stdout.write(JSON.stringify({ verdict }))
  `)

  for (const [text, statusCode, checkStatus] of [
    ["ArkData implementation", 0, "pass"],
    ["Unrelated text", 1, "fail"],
    ["Ambiguous text", 2, "deferred"],
    ["Unsupported result", 2, "skipped"],
    ["broken evaluator", 2, "skipped"],
  ]) {
    const { code, output } = verify("arkdata", text, ["--judge", judge])
    assert.equal(code, statusCode)
    assert.ok(output.results.length > 0)
    assert.ok(output.results.every(check => check.status === checkStatus))
    assert.doesNotMatch(JSON.stringify(output), /private diagnostic/)
  }
})

test("a skill without postconditions reports insufficient evidence", () => {
  const { code, output } = verify("harmonyos-sdk-skill", "Plain text.")
  assert.equal(code, 2)
  assert.equal(output.status, "inconclusive")
  assert.deepEqual(output.results, [])
})

test("a deterministic check can pass or fail", t => {
  const root = mkdtempSync(join(tmpdir(), "verikit-verify-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const skill = join(root, "skills", "sample")
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, "SKILL.md"), [
    "---",
    "name: sample",
    "description: A fixture for verification.",
    "contract:",
    "  version: 1.0.0",
    "  postconditions:",
    "    - statement: Output includes the completion marker",
    "      verifier: rule",
    "      rule: /complete/",
    "---",
    "",
  ].join("\n"))

  const passed = verify("sample", "complete", ["--root", root])
  assert.equal(passed.code, 0)
  assert.equal(passed.output.status, "pass")
  assert.equal(passed.output.pass, true)

  const failed = verify("sample", "unrelated", ["--root", root])
  assert.equal(failed.code, 1)
  assert.equal(failed.output.status, "fail")
  assert.equal(failed.output.pass, false)
})
