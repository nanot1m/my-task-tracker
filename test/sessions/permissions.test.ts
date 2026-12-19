import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { permissionRules, sessionSettingsPath, writeSessionSettings } from "../../src/sessions/permissions.js";
import { Store } from "../../src/store.js";
import { SessionManager } from "../../src/sessions/index.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

describe("session permissions", () => {
  it("allows delete, move and worktree removal only under tracker-owned roots", () => {
    const rules = permissionRules({ worktreeDir: "/data/worktrees", cwd: "/data/worktrees/proj-ab12", repo: "/code/proj" });
    const roots = ["/data/worktrees", "/data/worktrees/proj-ab12", join(homedir(), ".my-task-tracker/orphans"), join(homedir(), ".my-task-tracker/sessions"), "~/.my-task-tracker/orphans"];
    for (const root of roots) {
      expect(rules).toContain(`Bash(rm -rf ${root}/:*)`);
      expect(rules).toContain(`Bash(mv ${root}/:*)`);
      expect(rules).toContain(`Bash(git worktree remove --force ${root}/:*)`);
      expect(rules).toContain(`Bash(git worktree remove ${root}/:*)`);
    }
    expect(rules).toContain("Bash(git worktree prune:*)");
    expect(rules).toContain("Bash(git branch -D task/:*)");
    expect(rules).toContain("Bash(git -C /code/proj branch -D task/:*)");
    expect(rules).toContain("Bash(git -C /code/proj worktree prune:*)");
    for (const r of rules) {
      expect(r).toMatch(/^Bash\(.*:\*\)$/);
      if (/^Bash\((rm|mv|git worktree remove)/.test(r)) expect(r).toMatch(/ (\/data\/worktrees(\/proj-ab12)?|~?\/.*\.my-task-tracker\/(orphans|patches|sessions))\/:\*\)$/);
    }
    expect(rules.some((r) => /^Bash\(rm[^/~]*:\*\)$/.test(r))).toBe(false);
    expect(permissionRules({ worktreeDir: "/w", cwd: "/w/x", repo: null })).not.toContain("Bash(git -C null branch -D task/:*)");
  });

  it("writes a settings file the Claude Code launch passes with --settings", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-perm-")));
    const argsFile = join(dir, "args.txt");
    const bin = join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsFile}\n`);
    chmodSync(bin, 0o755);
    const store = new Store(join(dir, "t.db"));
    const mgr = new SessionManager(store, { worktreeDir: join(dir, "wt"), fallbackCwd: dir, dbPath: join(dir, "t.db"), maxSessions: 1, maxPerGoal: 1, claudeBin: bin, extraArgs: [], codexBin: bin, codexArgs: [] }, () => {});
    const task = store.create("human:a", { title: "t" });
    mgr.run("human:a", task.id);
    await until(() => existsSync(argsFile) && readFileSync(argsFile, "utf8").includes("--settings"));
    const session = store.sessionsForTask(task.id)[0]!;
    const args = readFileSync(argsFile, "utf8").split("\n");
    const path = args[args.indexOf("--settings") + 1]!;
    expect(path).toBe(sessionSettingsPath(session.id));
    const allow: string[] = JSON.parse(readFileSync(path, "utf8")).permissions.allow;
    expect(allow).toContain(`Bash(rm -rf ${join(dir, "wt")}/:*)`);
    expect(allow).toContain("Bash(git worktree prune:*)");
    rmSync(path);
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips through writeSessionSettings", () => {
    const path = writeSessionSettings("perm-test", { worktreeDir: "/w", cwd: "/w/x", repo: null });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ permissions: { allow: permissionRules({ worktreeDir: "/w", cwd: "/w/x", repo: null }) } });
    rmSync(path);
  });
});
