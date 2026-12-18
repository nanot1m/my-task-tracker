import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./config.js";
import { sessionLogPath } from "./log.js";
import type { Store, Task } from "./store.js";

export const defaultWorktreeDir = () => join(dataDir(), "worktrees");

export interface Deletion { deleted: Task[]; cleanup: string[] }

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

const worktreeFor = (repo: string, branch: string): string | null => {
  let path: string | null = null;
  for (const line of git(repo, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && path && path !== repo) return path;
  }
  return null;
};

const within = (dir: string, path: string) => {
  try { return realpathSync(path).startsWith(realpathSync(dir) + "/"); } catch { return false; }
};

// Only tracker-owned worktrees are removed; a branch checked out elsewhere is kept. GitHub PRs are never touched.
const cleanupBranch = (repo: string, worktreeDir: string, task: Task): string[] => {
  const branch = `task/${task.id}`;
  const notes: string[] = [];
  try {
    git(repo, ["rev-parse", "--git-dir"]);
    const wt = worktreeFor(repo, branch);
    if (wt && within(worktreeDir, wt)) {
      git(repo, ["worktree", "remove", "--force", wt]);
      notes.push(`removed worktree ${wt}`);
    } else if (wt) notes.push(`kept worktree ${wt} (outside ${worktreeDir})`);
    git(repo, ["worktree", "prune"]);
    try { git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]); } catch { return notes; }
    if (worktreeFor(repo, branch)) { notes.push(`kept branch ${branch} (checked out elsewhere)`); return notes; }
    git(repo, ["branch", "-D", branch]);
    notes.push(`deleted branch ${branch}`);
  } catch (e) {
    notes.push(`git cleanup for ${branch} failed: ${(e as { stderr?: Buffer }).stderr?.toString().trim() || String(e)}`);
  }
  return notes;
};

export const deleteTask = (store: Store, actor: string, id: string, worktreeDir = defaultWorktreeDir()): Deletion => {
  const tasks = store.assertDeletable(id);
  const cleanup: string[] = [];
  for (const t of tasks) {
    if (t.project_id) cleanup.push(...cleanupBranch(store.getProject(t.project_id).path, worktreeDir, t));
    for (const s of store.sessionsForTask(t.id)) if (existsSync(sessionLogPath(s.id))) rmSync(sessionLogPath(s.id), { force: true });
  }
  return { deleted: store.deleteTask(actor, id, cleanup), cleanup };
};
