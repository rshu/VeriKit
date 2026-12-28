import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readdir, readFile, rm, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { build } from "esbuild"
import { queueDocumentationRefresh, runDocumentationRefresh } from "../src/documentation/background.ts"

const runNode = promisify(execFile)
const root = fileURLToPath(new URL("../", import.meta.url))
const preferences = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/js-apis-data-preferences.md"

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "verikit background "))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const entrypoint = join(temp, "entrypoint.mjs")
  const directory = join(temp, "cache")
  const store = join(directory, "background-refresh", "v1")
  await build({
    stdin: {
      resolveDir: root,
      contents: `
        import { appendFile } from "node:fs/promises"
        import { join } from "node:path"
        import { queueDocumentationRefresh, runDocumentationRefresh } from "./src/documentation/background.ts"

        const [, entrypoint, command, payload] = process.argv
        if (command === "queue") {
          console.log(await queueDocumentationRefresh(entrypoint, JSON.parse(payload)))
        } else if (command === "__refresh-docs") {
          if (JSON.parse(payload).kit === "hanging-kit") {
            const realSetTimeout = globalThis.setTimeout
            globalThis.setTimeout = (callback, ms) => realSetTimeout(callback, Math.min(ms, 250))
          }
          await runDocumentationRefresh(payload, async job => {
            await appendFile(join(job.directory, "worker.jsonl"), JSON.stringify({ job, pid: process.pid, args: process.argv.slice(2) }) + "\\n")
            if (job.kit === "crashed-kit") process.exit(1)
            if (job.kit === "failing-kit") throw new Error("simulated upstream failure")
            if (job.kit === "hanging-kit") setInterval(() => {}, 1_000)
            if (job.referenceIndices) return job.kit !== "empty-kit"
          })
        }
      `,
    },
    outfile: entrypoint, bundle: true, platform: "node", target: "node20", format: "esm",
  })
  return {
    entrypoint, store,
    job: { directory, kit: "arkdata", target: { api: "22", product: "default" }, urls: [preferences] },
    async mark(prefix) {
      for (const scope of await readdir(store)) {
        if (!/^[a-f0-9]{64}$/.test(scope)) continue
        const markers = await readdir(join(store, scope)).catch(() => [])
        const marker = markers.find(name => name.startsWith(prefix))
        if (marker) return join(store, scope, marker)
      }
    },
    async requests() {
      const report = await readFile(join(directory, "worker.jsonl"), "utf8").catch(() => "")
      return report.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    },
  }
}

async function until(check) {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(20)
  }
  assert.fail("background worker did not reach the expected state")
}

test("a cross-process lease queues one detached worker and passes only the normalized refresh job", async t => {
  const f = await fixture(t)
  const expanded = {
    ...f.job,
    target: { product: "default", api: "6.0.2(22)" },
    task: "This prompt must never reach the worker",
    workspace: "/private/workspace",
  }
  const attempts = await Promise.all([
    queueDocumentationRefresh(f.entrypoint, expanded),
    ...Array.from({ length: 4 }, async () => {
      const { stdout } = await runNode(process.execPath, [f.entrypoint, "queue", JSON.stringify(expanded)])
      return stdout.trim() === "true"
    }),
  ])
  assert.equal(attempts.filter(Boolean).length, 1)
  await until(() => f.mark("cooldown-"))
  assert.equal(await queueDocumentationRefresh(f.entrypoint, f.job), false)
  const requests = await f.requests()
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].job, f.job)
  assert.equal(requests[0].args.length, 2)
  assert.equal(requests[0].args[0], "__refresh-docs")
  const { token, ...workerJob } = JSON.parse(requests[0].args[1])
  assert.match(token, /^[a-f0-9-]{36}$/)
  assert.deepEqual(workerJob, f.job)

  const nextTarget = { ...f.job, target: { ...f.job.target, api: "18" } }
  assert.equal(await queueDocumentationRefresh(f.entrypoint, nextTarget), true)
  await until(async () => (await f.requests()).length === 2)
  assert.deepEqual((await f.requests())[1].job, nextTarget)
})

test("failed refreshes enter cooldown and an expired crashed worker lease can be reclaimed", async t => {
  const f = await fixture(t)
  const failed = { ...f.job, kit: "failing-kit" }
  assert.equal(await queueDocumentationRefresh(f.entrypoint, failed), true)
  await until(() => f.mark("cooldown-"))
  assert.equal(await queueDocumentationRefresh(f.entrypoint, failed), false)

  const crashed = { ...f.job, kit: "crashed-kit" }
  assert.equal(await queueDocumentationRefresh(f.entrypoint, crashed), true)
  const marker = await until(() => f.mark("running-"))
  await until(async () => (await f.requests()).length === 2)
  assert.equal(await queueDocumentationRefresh(f.entrypoint, crashed), false)
  const expired = new Date(Date.now() - 120_000)
  await utimes(marker, expired, expired)
  assert.equal(await queueDocumentationRefresh(f.entrypoint, crashed), true)
  await until(async () => (await f.requests()).length === 3)
})

test("successful discovery allows two distinct topic follow-ups, never parallel or repeated refreshes", async t => {
  const f = await fixture(t)
  const queue = (index, kit = "arkui") => queueDocumentationRefresh(f.entrypoint, {
    ...f.job, kit, urls: [], referenceIndices: [index, 999],
  })
  const finished = n => until(async () => (await f.requests()).length === n && await f.mark("cooldown-") &&
    !(await f.mark("running-")))
  assert.equal(await queue(1), true)
  await finished(1)
  const skewed = new Date(Date.now() + 500)
  await utimes(await f.mark("cooldown-"), skewed, skewed)
  assert.equal(await queue(1), false)
  const attempts = await Promise.all([queue(2), queue(2), queue(2)])
  assert.equal(attempts.filter(Boolean).length, 1)
  await finished(2)
  assert.equal(await queue(1), false)
  const queued3 = await queue(3)
  if (!queued3) {
    const scopes = await readdir(f.store).catch(() => [])
    const state = await Promise.all(scopes.map(async s => {
      const files = await readdir(join(f.store, s)).catch(() => [])
      const contents = await Promise.all(files.map(async name => [name, await readFile(join(f.store, s, name), "utf8").catch(() => null)]))
      return [s, contents]
    }))
    assert.fail(`queue(3) returned false; requests=${(await f.requests()).length}; store=${JSON.stringify(state)}`)
  }
  await finished(3)
  assert.equal(await queue(4), false)
  const marker = await f.mark("cooldown-")
  const old = new Date(Date.now() - 61_000)
  await utimes(marker, old, old)
  assert.equal(await queue(4), true)
  await finished(4)
  assert.equal(await queue(1, "empty-kit"), true)
  await finished(5)
  assert.equal(await queue(2, "empty-kit"), false)
  assert.equal((await f.requests()).length, 5)
})

test("private worker requests require a live lease and public Huawei article URLs", async t => {
  const f = await fixture(t)
  assert.equal(await queueDocumentationRefresh(f.entrypoint, {
    ...f.job, urls: ["https://example.com/references/preferences.md"],
  }), false)
  const validJob = JSON.stringify({ ...f.job, token: "00000000-0000-0000-0000-000000000000" })
  let called = false
  await runDocumentationRefresh(validJob, async () => { called = true })
  assert.equal(called, false)
})

test("a detached worker exits at the hard bound even when a refresh leaves an open handle", async t => {
  const f = await fixture(t)
  assert.equal(await queueDocumentationRefresh(f.entrypoint, { ...f.job, kit: "hanging-kit" }), true)
  const [{ pid }] = await until(async () => {
    const requests = await f.requests()
    return requests.length && requests
  })
  const hasExited = () => {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      if (error.code === "ESRCH") return true
      throw error
    }
  }
  t.after(() => { if (!hasExited()) process.kill(pid) })
  await until(hasExited)
  assert.ok(await f.mark("cooldown-"))
})
