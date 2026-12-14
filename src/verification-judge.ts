import { execFileSync } from "node:child_process"
import { resolve } from "node:path"

const BUDGET_MS = 30_000
const MAX_INPUT_BYTES = 2 * 1024 * 1024
const MAX_OUTPUT_BYTES = 16 * 1024

export function localJudge(script: string, skill: string) {
  const scriptPath = resolve(script)
  const deadline = performance.now() + BUDGET_MS

  return async (prompt: string, { text }: { text: string }) => {
    const timeout = Math.floor(deadline - performance.now())
    if (timeout < 1) throw new Error("Local judge time budget exhausted")

    const input = JSON.stringify({ skill, prompt, text })
    if (Buffer.byteLength(input) > MAX_INPUT_BYTES) throw new Error("Local judge input exceeds 2 MiB")

    let response: unknown
    try {
      const stdout = execFileSync(process.execPath, [scriptPath], {
        input,
        encoding: "utf8",
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      })
      response = JSON.parse(stdout)
    } catch {
      throw new Error("Local judge failed, returned invalid JSON, or exceeded its limits")
    }

    if (typeof response === "object" && response !== null && "verdict" in response) {
      const { verdict } = response
      if (verdict === "pass" || verdict === "fail" || verdict === "uncertain") return verdict
    }
    throw new Error("Local judge must return a pass, fail, or uncertain verdict")
  }
}
