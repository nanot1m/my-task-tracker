import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectEditors, guardOpenPath, openInEditor, revealCommand, taskWorktreePath } from "../src/editors.js";

const dirWith = (...bins: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-editors-"));
  for (const b of bins) { writeFileSync(join(dir, b), "#!/bin/sh\n"); chmodSync(join(dir, b), 0o755); }
  return dir;
};

describe("detectEditors", () => {
  it("lists supported editors found on PATH in display order", () => {
    const a = dirWith("zed", "code");
    const b = dirWith("cursor", "vim");
    const found = detectEditors([a, b].join(delimiter));
    expect(found.map((e) => e.id)).toEqual(["code", "cursor", "zed"]);
    expect(found[0]).toMatchObject({ name: "VS Code", path: join(a, "code") });
  });

  it("returns nothing for an empty PATH and rejects unknown or missing editors", async () => {
    expect(detectEditors("")).toEqual([]);
    await expect(openInEditor("/tmp", "idea", [])).rejects.toThrow(/idea is not installed/);
    await expect(openInEditor("/tmp", undefined, [])).rejects.toThrow(/no supported editor/);
  });
});

describe("guardOpenPath", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tt-guard-")));
  const project = join(base, "repo");
  const worktreeDir = join(base, "worktrees");
  const other = join(base, "elsewhere");
  for (const d of [project, join(project, "src"), join(worktreeDir, "repo-abc"), other]) mkdirSync(d, { recursive: true });
  const roots = { projects: [{ path: project }], worktreeDir };

  it("allows the project checkout, directories inside it, and task worktrees", () => {
    expect(guardOpenPath(project, roots)).toBe(project);
    expect(guardOpenPath(join(project, "src"), roots)).toBe(join(project, "src"));
    expect(guardOpenPath(taskWorktreePath({ path: project, name: "repo" } as never, "abc", worktreeDir), roots)).toBe(join(worktreeDir, "repo-abc"));
  });

  it("rejects relative paths, outside directories, the worktree root itself, and traversal", () => {
    expect(() => guardOpenPath("repo", roots)).toThrow(/absolute/);
    expect(() => guardOpenPath(other, roots)).toThrow(/outside/);
    expect(() => guardOpenPath(worktreeDir, roots)).toThrow(/outside/);
    expect(() => guardOpenPath(join(worktreeDir, "repo-abc", "..", "..", "elsewhere"), roots)).toThrow(/outside/);
    expect(() => guardOpenPath(join(base, "repo-sibling"), roots)).toThrow(/outside/);
  });

  it("follows symlinks before deciding and requires an existing directory", () => {
    symlinkSync(other, join(worktreeDir, "repo-link"));
    expect(() => guardOpenPath(join(worktreeDir, "repo-link"), roots)).toThrow(/outside/);
    expect(() => guardOpenPath(join(worktreeDir, "repo-missing"), roots)).toThrow(/not a directory/);
    writeFileSync(join(project, "file.txt"), "");
    expect(() => guardOpenPath(join(project, "file.txt"), roots)).toThrow(/not a directory/);
  });
});

it("reveals with the platform file manager", () => {
  expect(revealCommand("/w/t", "darwin")).toEqual(["open", ["-R", "/w/t"]]);
  expect(revealCommand("C:\\w\\t", "win32")).toEqual(["explorer", ["/select,C:\\w\\t"]]);
  expect(revealCommand("/w/t", "linux")).toEqual(["xdg-open", ["/w"]]);
});
