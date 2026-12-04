import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = new URL("../", import.meta.url)
const directory = new URL("test/", root)
const tests = readdirSync(directory)
  .filter(name => name.endsWith(".test.js"))
  .map(name => fileURLToPath(new URL(name, directory)))
const classifier = fileURLToPath(new URL("src/conflict.test.ts", root))
const result = spawnSync(process.execPath, ["--import", "tsx", "--test", classifier, ...tests], {
  cwd: fileURLToPath(root),
  env: { ...process.env, VERIKIT_DOCS_MODE: "offline", VERIKIT_API_VERSION: "", VERIKIT_SDK_PRODUCT: "" },
  stdio: "inherit",
})

if (result.error) throw result.error
process.exitCode = result.status ?? 1
