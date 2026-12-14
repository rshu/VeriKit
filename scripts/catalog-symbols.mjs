import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"

// Only a named import from the owning Kit establishes a symbol. Cross-Kit
// imports in an example and the author's local aliases do not establish it.
export function collectSymbols(catalog, kit, markdown) {
  const imports = /\bimport\s*\{([^{}]{1,1000})\}\s*from\s*['"]@kit\.(\w+)['"]/g
  for (const [, names, owner] of markdown.matchAll(imports)) {
    if (owner.toLowerCase() !== kit.replaceAll("-", "")) continue
    for (const part of names.split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0]
      // Exclude ordinary words like List, Button, window or connection.
      if (!/^[A-Za-z]\w{3,}$/.test(name) || !/[a-z][A-Z]/.test(name)) continue
      const previous = catalog.get(name)
      catalog.set(name, previous === undefined || previous === kit ? kit : null)
    }
  }
}

export async function catalogSymbols(root) {
  const catalog = new Map()
  for (const kit of await readdir(root)) {
    const dir = join(root, kit, "references")
    const files = await readdir(dir, { recursive: true }).catch(error => {
      if (error.code === "ENOENT") return []
      throw error
    })
    for (const file of files.filter(file => file.endsWith(".md"))) {
      collectSymbols(catalog, kit, await readFile(join(dir, file), "utf8"))
    }
  }
  return Object.fromEntries([...catalog].filter(([, owner]) => owner).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}
