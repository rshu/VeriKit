/**
 * Sidecar contract loader.
 *
 * The v1 contract schema (docs/CONTRACT_SCHEMA.md) is normally embedded as
 * a `contract:` block in a SKILL.md's YAML frontmatter. That works for
 * skills we own, but the kernel is often run against large third-party
 * skill catalogs whose SKILL.md files we should not modify.
 *
 * The sidecar format is a JSON file alongside the SKILL.md tree, one file
 * per skill, with shape:
 *
 *   {
 *     "format": "skill-contract-sidecar/v1",
 *     "skill": "<skill-name>",
 *     "source_path": "skills/<skill-name>/SKILL.md",
 *     "extracted": { "tool": "...", "at": "...", "refinement": "auto" },
 *     "contract": { ...v1 contract block... }
 *   }
 *
 * The loader walks a contracts directory, parses every `*.json` it finds,
 * and attaches each contract onto the matching ParsedSkill (matched by
 * `skill` field against `ParsedSkill.name`). Skills with no sidecar are
 * left as-is (H1 baseline — name + description only).
 */

import { readdir, readFile } from "node:fs/promises"
import * as path from "node:path"
import type { Contract, ParsedSkill } from "./types.js"
import { validateContract } from "./parser.js"

export interface ContractSidecar {
  format: "skill-contract-sidecar/v1"
  skill: string
  source_path?: string
  extracted?: {
    tool?: string
    at?: string
    refinement?: "auto" | "auto+llm"
  }
  /** Raw contract block — validated/normalized via `validateContract` before use. */
  contract: unknown
}

export interface SidecarLoadStats {
  /** How many sidecar JSON files were parsed. */
  scanned: number
  /** How many were attached to a matching ParsedSkill. */
  attached: number
  /** Names of skills that had a sidecar but no matching ParsedSkill. */
  orphaned: string[]
  /** Per-file hard errors (unparseable JSON, wrong format, contract that fails validation). */
  errors: Array<{ path: string; error: string }>
  /** Per-file non-fatal validation warnings (the contract was still attached). */
  warnings: Array<{ path: string; warning: string }>
}

/**
 * Load all sidecar JSON files from `contractsDir` and merge them into the
 * supplied skills array (mutates each `ParsedSkill.contract` field in place
 * where a match is found). Returns stats so callers can log discoverable
 * problems.
 *
 * Does not throw on individual file failures — bad sidecars are reported
 * via `stats.errors` and skipped.
 *
 * **Layout assumption**: `contractsDir` must be **flat** — `*.json` files
 * directly inside it, no subdirectories. The current `extract-contracts.ts`
 * tool emits flat output, so this is satisfied. If you need to load
 * contracts from a hierarchical layout, scan and flatten the paths into a
 * temporary list before calling this function (or extend the loader with a
 * recursive option).
 *
 * **Mutation order**: this function mutates `ParsedSkill.contract` in
 * place. **Build any `SkillRanker` (or other consumer that indexes
 * `use_when` clauses) AFTER calling `loadSidecarContracts`**, not before —
 * otherwise the ranker's BM25 index will be built from the pre-sidecar
 * state and never see the contracts. The runtime bindings shipped with
 * this kernel are correctly ordered.
 */
export async function loadSidecarContracts(
  skills: ParsedSkill[],
  contractsDir: string,
): Promise<SidecarLoadStats> {
  const stats: SidecarLoadStats = {
    scanned: 0,
    attached: 0,
    orphaned: [],
    errors: [],
    warnings: [],
  }

  let entries: string[]
  try {
    entries = await readdir(contractsDir)
  } catch {
    // Missing directory is a soft failure — caller may pass a path that
    // doesn't exist yet.
    return stats
  }

  const skillByName = new Map<string, ParsedSkill>()
  for (const s of skills) skillByName.set(s.name, s)

  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue
    const filePath = path.join(contractsDir, entry)
    stats.scanned++
    let parsed: ContractSidecar
    try {
      const raw = await readFile(filePath, "utf-8")
      parsed = JSON.parse(raw) as ContractSidecar
    } catch (err) {
      stats.errors.push({ path: filePath, error: (err as Error).message })
      continue
    }
    if (parsed.format !== "skill-contract-sidecar/v1") {
      stats.errors.push({
        path: filePath,
        error: `unrecognized format: ${parsed.format ?? "<missing>"}`,
      })
      continue
    }
    if (!parsed.skill || !parsed.contract) {
      stats.errors.push({
        path: filePath,
        error: "missing 'skill' or 'contract' field",
      })
      continue
    }
    // Don't trust the sidecar's `contract` block — run it through the same
    // validator the inline-frontmatter path uses. This (a) coerces missing
    // arrays to `[]` so downstream code (the trigger matcher iterating
    // `use_when`, the verifier iterating `postconditions`) can't NPE on a
    // malformed sidecar, and (b) drops unknown keys, so a hostile
    // `{"__proto__": ...}` in the file never reaches anything but the parser.
    const validated = validateContract(parsed.contract)
    if (!validated.contract) {
      stats.errors.push({
        path: filePath,
        error: `contract failed validation: ${validated.warnings.join("; ") || "no usable fields"}`,
      })
      continue
    }
    for (const w of validated.warnings) stats.warnings.push({ path: filePath, warning: w })
    const target = skillByName.get(parsed.skill)
    if (!target) {
      stats.orphaned.push(parsed.skill)
      continue
    }
    target.contract = validated.contract
    stats.attached++
  }

  return stats
}
