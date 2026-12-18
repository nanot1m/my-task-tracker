import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, vi } from "vitest";
import { checkTools, mergePath, missingToolMessage, resolveTool } from "../src/tools.js";
import { mcpCommand } from "../src/config.js";

const dirWith = (...bins: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-tools-"));
  for (const b of bins) { writeFileSync(join(dir, b), "#!/bin/sh\n"); chmodSync(join(dir, b), 0o755); }
  return dir;
};

it("resolves executables from PATH and reports missing ones", () => {
  const dir = dirWith("git", "claude");
  expect(resolveTool("git", dir)).toBe(join(dir, "git"));
  expect(resolveTool("gh", dir)).toBeNull();
  expect(resolveTool(join(dir, "claude"), "")).toBe(join(dir, "claude"));
  expect(resolveTool("/nope/claude", dir)).toBeNull();
});

it("lists every tool with install hints and honors TT_CLAUDE_BIN", () => {
  const dir = dirWith("git", "my-claude");
  vi.stubEnv("PATH", dir);
  vi.stubEnv("TT_CLAUDE_BIN", "my-claude");
  vi.stubEnv("TT_CODEX_BIN", "/missing/codex");
  try {
    const { tools } = checkTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.git.path).toBe(join(dir, "git"));
    expect(byName.claude).toMatchObject({ bin: "my-claude", path: join(dir, "my-claude"), required: true });
    expect(byName.gh).toMatchObject({ path: null, required: false });
    expect(byName.codex).toMatchObject({ bin: "/missing/codex", path: null });
    for (const t of tools) expect(t.install).not.toBe("");
    expect(missingToolMessage("my-claude")).toContain("npm install -g @anthropic-ai/claude-code");
    expect(missingToolMessage("gh")).toContain("brew install gh");
  } finally { vi.unstubAllEnvs(); }
});

it("prepends the login shell PATH without duplicates", () => {
  const merged = mergePath(["/usr/bin", "/bin"].join(delimiter), ["/opt/homebrew/bin", "/usr/bin"].join(delimiter));
  expect(merged.split(delimiter)).toEqual(["/opt/homebrew/bin", "/usr/bin", "/bin"]);
});

it("runs the MCP server as Node when embedded in Electron", () => {
  const versions = process.versions as Record<string, string | undefined>;
  versions.electron = "38.0.0";
  try { expect(mcpCommand()).toMatchObject({ command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } }); }
  finally { delete versions.electron; }
  expect(mcpCommand().env).toBeUndefined();
});
