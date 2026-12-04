import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const dist = new URL("../dist/", import.meta.url)
const output = new URL("verikit-cli.js", dist)
const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/verikit-cli.ts"],
  outfile: "dist/verikit-cli.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  write: false,
})
const bytes = Buffer.from(result.outputFiles[0].contents)

if (process.argv.includes("--check")) {
  const committed = await readFile(output).catch(error => {
    if (error.code !== "ENOENT") throw error
    return null
  })
  if (!committed?.equals(bytes)) {
    console.error("dist/verikit-cli.js is out of date. Run npm run build.")
    process.exitCode = 1
  }
} else {
  await mkdir(dist, { recursive: true })
  await writeFile(output, bytes)
  await chmod(output, 0o755)
}
