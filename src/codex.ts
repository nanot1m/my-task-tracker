import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { promisify } from "node:util";

export function codexBinary() {
  if (process.env.TT_CODEX_BIN) return process.env.TT_CODEX_BIN;
  if (process.platform === "darwin") {
    const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
    try {
      accessSync(bundled, constants.X_OK);
      return bundled;
    } catch { /* Fall back to PATH. */ }
  }
  return "codex";
}

export async function listCodexModels(bin: string): Promise<string[]> {
  try {
    const { stdout } = await promisify(execFile)(bin, ["debug", "models"], {
      timeout: 8000, maxBuffer: 8 * 1024 * 1024,
    });
    const { models } = JSON.parse(stdout);
    return models.flatMap((m: { visibility?: string; slug?: string }) =>
      m?.visibility === "list" && typeof m.slug === "string" && m.slug ? [m.slug] : []);
  } catch {
    // Older CLIs may lack model discovery. Manual IDs still work.
    return [];
  }
}
