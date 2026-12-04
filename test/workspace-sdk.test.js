import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { discoverWorkspaceSdk, parseApiVersion } from "../src/documentation/workspace-sdk.ts"

async function workspace(t, profile) {
  const root = await mkdtemp(join(tmpdir(), "verikit-workspace-sdk-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  if (profile !== undefined) {
    await writeFile(join(root, "build-profile.json5"), profile)
  }
  return root
}

test("SDK parsing recognizes HarmonyOS level suffixes and modern versions", () => {
  assert.equal(parseApiVersion("5.1.0(18)"), 18)
  assert.equal(parseApiVersion("6.1.1（24）"), 24)
  assert.equal(parseApiVersion("API version 26.1.0"), 26)
  assert.equal(parseApiVersion(24), 24)
  assert.equal(parseApiVersion("26"), 26)
  for (const invalid of ["6.1.1", "26.0.0.123", "24more", 4.5, -1, null]) {
    assert.equal(parseApiVersion(invalid), undefined)
  }
})

test("finds the enclosing app from a nested module and prefers compile to target", async t => {
  const root = await workspace(t, `{
    // Real Hvigor profiles use JSON5 keys, comments, and trailing commas.
    app: { products: [{
      name: 'release',
      compileSdkVersion: '6.1.1(24)',
      targetSdkVersion: '6.1.0(23)',
      compatibleSdkVersion: '5.0.0(12)',
      runtimeOS: 'HarmonyOS',
    }] },
  }`)
  const module = join(root, "entry")
  const inner = join(module, "src", "main", "ets")
  await mkdir(inner, { recursive: true })
  await writeFile(join(module, "build-profile.json5"), "{ apiType: 'stageMode', targets: [{name:'default'}], }")

  const sdk = await discoverWorkspaceSdk(inner)
  assert.equal(sdk.status, "resolved")
  assert.equal(sdk.source, "compile")
  assert.equal(sdk.apiVersion, 24)
  assert.equal(sdk.sdkVersion, "24")
  assert.equal(sdk.targetApi, 23)
  assert.equal(sdk.compatibleApi, 12)
  assert.equal(sdk.compileSdkVersion, "6.1.1(24)")
  assert.equal(sdk.profilePath, join(root, "build-profile.json5"))
  assert.equal(sdk.workspaceRoot, root)
  assert.equal(sdk.runtimeOS, "HarmonyOS")
})

test("conflicting products require a choice and distinguish SDK minor versions", async t => {
  const root = await workspace(t, `{
    app: {products: [
      {name: 'default', runtimeOS: 'HarmonyOS', compileSdkVersion: '26.0.0'},
      {name: 'preview', runtimeOS: 'HarmonyOS', compileSdkVersion: '26.1.0'},
    ]},
    modules: [{
      name: 'previewFeatures', srcPath: './features/preview',
      targets: [{name: 'previewTarget', applyToProducts: ['preview']}],
    }],
  }`)
  const nested = join(root, "features", "preview", "src")
  await mkdir(nested, { recursive: true })

  const ambiguous = await discoverWorkspaceSdk(root)
  assert.equal(ambiguous.status, "ambiguous")
  assert.deepEqual(ambiguous.products, ["default", "preview"])
  assert.equal(ambiguous.apiVersion, undefined)
  assert.equal((await discoverWorkspaceSdk(root, { product: "missing" })).reason, "unknown-product")
  const selected = await discoverWorkspaceSdk(root, { product: "default" })
  assert.equal(selected.sdkVersion, "26.0.0")
  assert.equal(selected.product, "default")
  const fromModule = await discoverWorkspaceSdk(nested)
  assert.equal(fromModule.sdkVersion, "26.1.0")
  assert.equal(fromModule.product, "preview")
  const override = await discoverWorkspaceSdk(root, { apiVersion: "26.2.0" })
  assert.equal(override.source, "override")
  assert.equal(override.sdkVersion, "26.2.0")
  assert.equal(override.runtimeOS, "HarmonyOS")
})

test("SDK selection describes the target and minimum fallbacks", async t => {
  const root = await workspace(t, `{app: {products: [
    {name: 'targeted', targetSdkVersion: 21, compatibleSdkVersion: 18, runtimeOS: 'OpenHarmony'},
    {name: 'minimum', compatibleSdkVersion: '5.0.0(12)'},
  ]}}`)
  const target = await discoverWorkspaceSdk(root, { product: "targeted" })
  assert.equal(target.status, "resolved")
  assert.equal(target.source, "target")
  assert.equal(target.apiVersion, 21)
  assert.equal(target.compatibleApi, 18)
  assert.equal(target.runtimeOS, "OpenHarmony")
  const minimum = await discoverWorkspaceSdk(root, { product: "minimum" })
  assert.equal(minimum.apiVersion, 12)
  assert.equal(minimum.source, "compatible")
})

test("an explicit API works without a profile while an invalid or oversized profile remains unknown", async t => {
  const root = await workspace(t)
  assert.equal((await discoverWorkspaceSdk(root)).reason, "missing-profile")
  assert.equal((await discoverWorkspaceSdk(root, { apiVersion: "6.1.1" })).reason, "invalid-override")
  const explicit = await discoverWorkspaceSdk(root, { apiVersion: 18 })
  assert.equal(explicit.status, "resolved")
  assert.equal(explicit.source, "override")
  assert.equal(explicit.sdkVersion, "18")
  await writeFile(join(root, "build-profile.json5"), " ".repeat(300 * 1024))
  assert.equal((await discoverWorkspaceSdk(root)).reason, "invalid-profile")
  await writeFile(join(root, "build-profile.json5"), "{app: {products: [invalid expression]}}")
  assert.equal((await discoverWorkspaceSdk(root)).reason, "invalid-profile")
})
