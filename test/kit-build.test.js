import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { kitBuildLimits, readRebuiltKit, rebuildKit } from "../src/documentation/kit-build.ts"

const huawei = "https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/"

function article(name, markdown = `# ${name}\n\nArkTS API guidance.\n`, checkedAt = 1) {
  return {
    title: name, url: huawei + name + ".md", markdown,
    compatibility: "projected", checkedAt, minimumApi: "12",
  }
}

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "verikit-adaptive-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, kit: "arkdata", target: { api: "18", minApi: "12", runtime: "HarmonyOS", product: "default" } }
}

test("each API and workspace profile gets its own clean effective Kit", async t => {
  const identity = await setup(t)
  const sample = article("preferences", [
    "# Method<sup>18+</sup>", "",
    "The return value is `Array<string>`.", "",
    "![UI chrome](https://static.invalid/icon.png)", "<script>Run active markup</script>", "Copy page", "",
    "```ts", "type Names = Array<string>", "const markup = '<script>example</script>'", "```", "",
  ].join("\r\n"))
  const older = await rebuildKit({ ...identity, documents: [sample] })
  const newer = await rebuildKit({ ...identity, target: { api: "26.1.0" }, documents: [sample] })
  const otherProduct = await rebuildKit({ ...identity, target: { ...identity.target, product: "beta" }, documents: [sample] })
  assert.equal(older.api, "18")
  assert.equal(newer.api, "26.1.0")
  assert.notEqual(older.skillPath, newer.skillPath)
  assert.notEqual(older.manifestPath, otherProduct.manifestPath)
  assert.match(await readFile(older.skillPath, "utf8"), /minimum compatible API is 12/)
  const manifest = JSON.parse(await readFile(older.manifestPath, "utf8"))
  assert.equal(manifest.format, "skill-reference-manifest/v1")
  assert.equal(manifest.fallback_skill, "verikit:arkdata")
  assert.equal(manifest.references[0].url, sample.url)
  assert.equal(manifest.references[0].minimumApi, "12")
  const markdown = await readFile(older.references[0].localPath, "utf8")
  assert.match(markdown, /Method \(API 18\+\)/)
  assert.match(markdown, /`Array<string>`/)
  assert.match(markdown, /'<script>example<\/script>'/)
  assert.doesNotMatch(markdown, /static\.invalid|Run active markup|Copy page|\r/)
})

test("a revalidation with unchanged Markdown keeps immutable paths and refreshes provenance", async t => {
  const identity = await setup(t)
  const item = article("preferences")
  const { checkedAt: _checkedAt, ...content } = item
  const initial = await rebuildKit({ ...identity, documents: [item] })
  const revalidated = await rebuildKit({ ...identity, documents: [{ checkedAt: 20, ...content }] })
  assert.equal(revalidated.manifestPath, initial.manifestPath)
  assert.equal(revalidated.references[0].localPath, initial.references[0].localPath)
  assert.equal((await readRebuiltKit(identity)).references[0].checkedAt, 20)
  const olderResponse = await rebuildKit({ ...identity, documents: [{ ...item, markdown: "Old response", checkedAt: 10 }] })
  assert.equal(olderResponse.manifestPath, initial.manifestPath)
})

test("an old compatibility projection stays outside the current Kit scope", async t => {
  const identity = await setup(t)
  const obsolete = article("preferences", "Previous projection.")
  const initial = await rebuildKit({ ...identity, documents: [obsolete] })
  const scope = dirname(dirname(initial.skillPath))
  const legacyKey = createHash("sha256").update(JSON.stringify([2, identity.target])).digest("hex").slice(0, 16)
  const legacyScope = join(dirname(scope), `arkdata-api-18-${legacyKey}`)
  await rename(scope, legacyScope)
  assert.equal(await readRebuiltKit(identity), undefined)

  const revised = await rebuildKit({ ...identity, documents: [{ ...obsolete, markdown: "Updated projection." }] })
  assert.match(await readFile(revised.references[0].localPath, "utf8"), /Updated projection/)
  assert.equal((await readRebuiltKit(identity)).skillPath, revised.skillPath)
  assert.ok(await stat(legacyScope))
})

test("compatible references accumulate across tasks, and explicit invalidation retires only the active link", async t => {
  const identity = await setup(t)
  const old = article("preferences")
  const incoming = article("relational-store")
  const first = await rebuildKit({ ...identity, documents: [old] })
  const combined = await rebuildKit({ ...identity, documents: [incoming] })
  assert.equal(combined.references.length, 2)
  assert.notEqual(combined.skillPath, first.skillPath)
  const fallback = await rebuildKit({ ...identity, documents: [{ ...incoming, url: "https://other.invalid/doc.md" }] })
  assert.equal(fallback.skillPath, combined.skillPath)
  await rebuildKit({ ...identity, documents: [], removeUrls: [old.url] })
  assert.deepEqual((await readRebuiltKit(identity)).references.map(ref => ref.url), [incoming.url])
  assert.ok(await readFile(first.references[0].localPath, "utf8"))
  assert.equal(await rebuildKit({ ...identity, documents: [], removeUrls: [incoming.url] }), undefined)
  assert.equal(await readRebuiltKit(identity), undefined)
})

test("concurrent updates publish complete snapshots without losing articles", async t => {
  const identity = await setup(t)
  const published = await Promise.all(["preferences", "file-picker"].map(name =>
    rebuildKit({ ...identity, documents: [article(name)] }),
  ))
  assert.ok(published.every(Boolean))
  const effective = await readRebuiltKit(identity)
  assert.equal(effective.references.length, 2)
  assert.ok(await readFile(effective.skillPath, "utf8"))
  for (const ref of effective.references) assert.ok(await readFile(ref.localPath, "utf8"))
  const orphan = join(identity.directory, "kit-builds", "v1", ".stage-test12")
  await mkdir(orphan)
  await rebuildKit({ ...identity, documents: [article("new-topic")] })
  await assert.rejects(stat(orphan), { code: "ENOENT" })
})

test("a recent published Kit stays readable while the write lock is held", async t => {
  const identity = await setup(t)
  const published = await rebuildKit({ ...identity, documents: [article("preferences")] })
  await writeFile(join(identity.directory, "kit-builds", "v1", ".lock"), "", { flag: "wx" })
  assert.equal((await readRebuiltKit(identity)).skillPath, published.skillPath)
})

test("a damaged snapshot can be rebuilt without modifying its emitted path", async t => {
  const identity = await setup(t)
  const documents = [article("preferences")]
  const initial = await rebuildKit({ ...identity, documents })
  await rm(initial.references[0].localPath)
  assert.equal(await readRebuiltKit(identity), undefined)
  const recovered = await rebuildKit({ ...identity, documents })
  assert.notEqual(recovered.skillPath, initial.skillPath)
  assert.ok(await readFile(initial.skillPath, "utf8"))
  assert.match(await readFile(recovered.references[0].localPath, "utf8"), /ArkTS API guidance/)
})

test("capacity protects recently returned paths and permits replacing old generations", async t => {
  const identity = await setup(t)
  const first = await rebuildKit({ ...identity, documents: [article("first")] })
  const store = join(identity.directory, "kit-builds", "v1")
  const scope = dirname(dirname(first.skillPath))
  const fake = []
  for (let index = 1; index < kitBuildLimits.snapshots; index++) {
    const snapshot = join(scope, index.toString(16).padStart(64, "0"))
    await mkdir(snapshot)
    await writeFile(join(snapshot, "manifest.json"), '{"bytes":64}')
    fake.push(snapshot)
  }
  const denied = await rebuildKit({ ...identity, documents: [article("second")] })
  assert.equal(denied.skillPath, first.skillPath)
  const old = new Date(Date.now() - (kitBuildLimits.recentDays + 1) * 86_400_000)
  await utimes(fake[0], old, old)
  const permitted = await rebuildKit({ ...identity, documents: [article("second")] })
  assert.equal(permitted.references.length, 2)
  await assert.rejects(stat(fake[0]), { code: "ENOENT" })
  assert.ok(await readFile(first.skillPath, "utf8"))
})
