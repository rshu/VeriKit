import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { arkUIListChecks, verifyUITrace } from "../src/arkui-list.ts"

const root = fileURLToPath(new URL("../", import.meta.url))
const cli = join(root, "dist/verikit-cli.js")
const all = ["a", "b", "c", "d", "e"]
const matching = all.slice(1)
const search = {
  scenario: "search", all, matching: ["d"],
  observed: { initial: all, filtered: ["d"], cleared: all, noMatch: [], restored: all },
}
const filter = {
  scenario: "filter", all, matching, removed: "b",
  observed: { initial: all, filtered: matching, restored: all, filteredAgain: matching, afterChange: all.slice(2) },
}
const add = {
  scenario: "add", all: ["a"], added: ["b", "c"],
  observed: { initial: ["a"], afterFirst: ["a", "b"], afterSecond: ["a", "b", "c"] },
}

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), "verikit-arkui-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, "build-profile.json5"), "{ app: { targetSdkVersion: 22 } }")
  return cwd
}

test("rendered rows catch the empty search and stale child update even after a successful build", () => {
  for (const trace of [search, filter]) assert.equal(verifyUITrace(trace).status, "pass")
  for (const [trace, step, actual] of [
    [search, "initial", []],
    [search, "filtered", ["b"]], // right count, wrong row
    [search, "cleared", ["d"]],
    [search, "noMatch", all],
    [search, "restored", [...all].reverse()],
    [filter, "filtered", all],
    [filter, "filteredAgain", all],
    [filter, "afterChange", matching],
    [filter, "afterChange", ["c", "d", "d"]],
  ]) {
    const result = verifyUITrace({ ...trace, observed: { ...trace.observed, [step]: actual } })
    assert.equal(result.status, "fail")
    assert.equal(result.step, step)
  }
  // A UI test may stop at the first broken screen.
  assert.equal(verifyUITrace({ ...search, observed: { initial: [] } }).status, "fail")
})

test("a search trace can check the first rows shown for a query entered before loading finishes", () => {
  const delayed = queryBeforeSeed => verifyUITrace({ ...search, observed: { ...search.observed, queryBeforeSeed } })
  assert.equal(delayed(["d"]).status, "pass")
  assert.equal(delayed(null).status, "inconclusive")
  for (const rows of [all, [], ["c"]]) {
    assert.equal(delayed(rows).status, "fail")
    assert.equal(delayed(rows).step, "queryBeforeSeed")
  }
})

test("missing UI evidence, vacuous fixtures and invalid interactions cannot pass", () => {
  for (const input of [
    null, { compiled: true }, { ...filter, removed: "a" }, { ...filter, observed: { initial: all } },
    { ...search, all: [] }, { ...search, all: [...all, "a"] },
    { ...search, matching: all }, { ...search, matching: [] }, { ...search, matching: ["z"] },
    { ...search, observed: { ...search.observed, noMatch: null } },
  ]) assert.equal(verifyUITrace(input).status, "inconclusive")
})

test("a second insertion must render both added identities without a reload", () => {
  assert.equal(verifyUITrace(add).status, "pass")
  assert.equal(verifyUITrace({ ...add, position: "start", observed: {
    initial: ["a"], afterFirst: ["b", "a"], afterSecond: ["c", "b", "a"],
  } }).status, "pass")
  for (const afterSecond of [["a", "b"], ["a", "c", "b"], ["a", "b", "b"]]) {
    const result = verifyUITrace({ ...add, observed: { ...add.observed, afterSecond } })
    assert.equal(result.status, "fail")
    assert.equal(result.step, "afterSecond")
  }
  for (const invalid of [
    { added: ["a", "b"] }, { added: ["b"] }, { added: ["b", "b"] },
    { position: "unknown" }, { observed: { initial: ["a"], afterFirst: ["a", "b"] } },
  ]) assert.equal(verifyUITrace({ ...add, ...invalid }).status, "inconclusive")
})

test("verify-ui accepts files and stdin and distinguishes failures from incomplete captures", t => {
  const file = join(workspace(t), "rendered list.json")
  writeFileSync(file, JSON.stringify(filter))
  for (const [path, input, code, status] of [
    [file, "", 0, "pass"],
    ["-", JSON.stringify(add), 0, "pass"],
    ["-", JSON.stringify({ ...search, observed: { initial: [] } }), 1, "fail"],
    ["-", "compiled successfully", 2, "inconclusive"],
    ["-", "{}", 2, "inconclusive"],
  ]) {
    const result = spawnSync(process.execPath, [cli, "verify-ui", "--trace", path], { input, encoding: "utf8" })
    assert.equal(result.status, code, result.stderr)
    assert.equal(JSON.parse(result.stdout).status, status)
  }
})

test("guidance is specific to applicable ArkUI interactions", () => {
  assert.ok(arkUIListChecks("在待办列表中添加搜索框")?.search)
  assert.ok(arkUIListChecks("为待办事项添加搜索")?.search)
  assert.ok(arkUIListChecks("隐藏已完成任务")?.filter)
  assert.match(arkUIListChecks("新增任务后列表偶尔不更新").add, /two distinct items/)
  assert.match(arkUIListChecks("Fix creating a new todo item").implementation, /updated model/)
  const both = arkUIListChecks("Search the task list and filter by priority")
  assert.ok(both?.search && both?.filter)
  for (const task of [
    "Use ArkUI Search with legacy JS and HML",
    "Implement Search in C++ via NDK",
    "Toggle dark mode on this page",
    "Search the codebase first. Add a label.",
    "Show a completed badge on each task row",
    "Add a Search icon to the toolbar",
    "Add a task counter to the toolbar",
    "Add a task list page",
    "添加任务按钮",
    "添加待办事项图标",
  ]) assert.equal(arkUIListChecks(task), undefined, task)
})

test("Claude Code and Codex deliver the selected list guidance through the packaged router", t => {
  const cwd = workspace(t)
  const env = { ...process.env, VERIKIT_DOCS_MODE: "offline", VERIKIT_DOCS_CACHE_DIR: join(cwd, "docs"),
    VERIKIT_FEEDBACK: "off", CLAUDE_PLUGIN_DATA: join(cwd, "data") }
  const prompt = "Use ArkUI to add a search box to the ToDoList page. Edit entry/src/main/ets/pages/ToDoListPage.ets."
  const input = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "ui-check", prompt, cwd })
  for (const hook of ["claude-code/hooks", "codex"]) {
    const result = spawnSync(process.execPath, [join(root, "integrations", hook, "run-hook.js")], {
      input, env, cwd, encoding: "utf8",
    })
    assert.equal(result.status, 0, result.stderr)
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext
    const route = JSON.parse(context.split("\n")[1])
    assert.deepEqual(route.bundle, ["arkui"])
    assert.match(route.ui_checks.implementation, /ForEach/)
    assert.match(route.ui_checks.implementation, /current query.*load/i)
    assert.match(route.ui_checks.search, /queryBeforeSeed/)
    assert.match(route.ui_checks.search, /clear/)
    assert.equal(route.ui_checks.filter, undefined)
    assert.match(context, /follow ui_checks/)
  }
})
