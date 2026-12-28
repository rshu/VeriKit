import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { routingIndex } from "./routing-index.mjs"
import { catalogSymbols } from "./catalog-symbols.mjs"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const dist = new URL("../dist/", import.meta.url)
const output = new URL("verikit-cli.js", dist)
const routerOutput = new URL("verikit-router.js", dist)
const index = new URL("routing-index.json", dist)
const data = Buffer.from(JSON.stringify(await routingIndex(root)) + "\n")
const symbols = JSON.stringify(await catalogSymbols(fileURLToPath(new URL("../skills/", import.meta.url))))
const common = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  write: false,
}
const [cliResult, routerResult] = await Promise.all([
  build({
    ...common,
    define: { VERIKIT_SYMBOLS: symbols, VERIKIT_LIBRARY: "false" },
    entryPoints: ["src/verikit-cli.ts"],
    outfile: "dist/verikit-cli.js",
  }),
  build({
    ...common,
    define: { VERIKIT_SYMBOLS: symbols, VERIKIT_LIBRARY: "true" },
    entryPoints: ["src/router-api.ts"],
    outfile: "dist/verikit-router.js",
  }),
])
const bytes = Buffer.from(cliResult.outputFiles[0].contents)
const routerBytes = Buffer.from(routerResult.outputFiles[0].contents)

if (process.argv.includes("--check")) {
  const read = file => readFile(file).catch(error => {
    if (error.code !== "ENOENT") throw error
    return null
  })
  const [committed, committedRouter, currentIndex] = await Promise.all([read(output), read(routerOutput), read(index)])
  if (!committed?.equals(bytes) || !committedRouter?.equals(routerBytes) || !currentIndex?.equals(data)) {
    console.error("VeriKit distribution is out of date. Run npm run build.")
    process.exitCode = 1
  }
} else {
  await mkdir(dist, { recursive: true })
  await writeFile(index, data)
  await writeFile(output, bytes)
  await writeFile(routerOutput, routerBytes)
  await chmod(output, 0o755)
}
