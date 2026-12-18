import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { codexBinary } from "./codex.js";

export type ToolName = "git" | "gh" | "claude" | "codex";

export interface ToolStatus {
  name: ToolName;
  bin: string;
  path: string | null;
  required: boolean;
  purpose: string;
  install: string;
}

const TOOLS: { name: ToolName; required: boolean; purpose: string; install: string }[] = [
  { name: "git", required: true, purpose: "worktrees and branches for agent sessions", install: "xcode-select --install, or brew install git" },
  { name: "claude", required: true, purpose: "Claude Code agent sessions and the planner chat", install: "npm install -g @anthropic-ai/claude-code" },
  { name: "gh", required: false, purpose: "pull request status and merging", install: "brew install gh, then gh auth login" },
  { name: "codex", required: false, purpose: "OpenAI Codex agent sessions", install: "npm install -g @openai/codex, or install the ChatGPT desktop app" },
];

const win = process.platform === "win32";
const exts = win ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];

const executable = (file: string) => {
  try { accessSync(file, constants.X_OK); return true; } catch { return false; }
};

export function resolveTool(bin: string, path = process.env.PATH ?? ""): string | null {
  if (isAbsolute(bin) || bin.includes("/") || (win && bin.includes("\\"))) return executable(bin) ? bin : null;
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      if (executable(candidate)) return candidate;
    }
  }
  return null;
}

export function toolBinary(name: ToolName): string {
  if (name === "claude") return process.env.TT_CLAUDE_BIN ?? "claude";
  if (name === "codex") return codexBinary();
  return name;
}

export function checkTools(): { tools: ToolStatus[]; path: string } {
  return {
    tools: TOOLS.map((t) => { const bin = toolBinary(t.name); return { ...t, bin, path: resolveTool(bin) }; }),
    path: process.env.PATH ?? "",
  };
}

export function missingToolMessage(bin: string): string {
  const tool = TOOLS.find((t) => t.name === bin || toolBinary(t.name) === bin);
  const where = process.env.PATH ? ` (PATH: ${process.env.PATH})` : "";
  return tool
    ? `${tool.name} not found${where}. Install it with: ${tool.install}`
    : `${bin} not found${where}.`;
}

export const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export function mergePath(current: string, login: string): string {
  const seen = new Set<string>();
  return [...login.split(delimiter), ...current.split(delimiter)].filter((d) => d && !seen.has(d) && seen.add(d)).join(delimiter);
}

/** macOS apps launched from Finder or the Dock get the bare system PATH; read the user's login shell PATH instead. */
export function loginShellPath(shell = process.env.SHELL || "/bin/zsh"): string | null {
  try {
    return execFileSync(shell, ["-ilc", 'printf "%s" "$PATH"'], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

export function fixPath(): boolean {
  if (process.platform !== "darwin") return false;
  const current = process.env.PATH ?? "";
  const bare = current.split(delimiter).filter(Boolean).every((d) => SYSTEM_PATH.includes(d));
  if (!bare && !process.versions.electron) return false;
  const login = loginShellPath();
  if (!login) return false;
  process.env.PATH = mergePath(current, login);
  return true;
}
