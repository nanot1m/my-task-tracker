import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, lstatSync, readlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { StoreError, type Project, type Task } from "../store.js";
import { depsStatus, writeInstalledFingerprint, type DepsStatus } from "./deps.js";
import { cloneNodeModules } from "./clone.js";

// deps is null for non-Node projects.
export interface Checkout { cwd: string; branch: string | null; resumed: boolean; deps: DepsStatus | null }

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

const branchExists = (repo: string, branch: string) => {
  try { git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]); return true; } catch { return false; }
};

const defaultBranch = (repo: string) => {
  try { return git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).replace(/^origin\//, ""); } catch { /* no remote */ }
  return branchExists(repo, "main") ? "main" : "master";
};

const worktreeFor = (repo: string, branch: string): string | null => {
  const out = git(repo, ["worktree", "list", "--porcelain"]);
  let path: string | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && path && path !== repo) return path;
  }
  return null;
};

const isGitRepo = (dir: string) => {
  try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: dir, stdio: "pipe" }); return true; } catch { return false; }
};

export const prepareWorktree = (task: Task, project: Project | null, o: { worktreeDir: string; fallbackCwd: string }): Checkout => {
  const rawRepo = project?.path ?? o.fallbackCwd;
  if (!existsSync(rawRepo)) throw new StoreError(`project path ${rawRepo} does not exist`);
  const repo = realpathSync(rawRepo);
  const branch = isGitRepo(repo) ? `task/${task.id}` : null;
  if (!branch || !project) return { cwd: repo, branch, resumed: false, deps: null };
  let cwd: string;
  let resumed = false;
  const existing = worktreeFor(repo, branch);
  if (existing && existsSync(existing)) {
    cwd = existing;
    resumed = true;
  } else {
    cwd = join(o.worktreeDir, `${project.name}-${task.id}`);
    if (existsSync(cwd) && readdirSync(cwd).length) throw new StoreError(`worktree directory ${cwd} already exists but is not registered with git; move or delete it and relaunch`);
    try {
      execFileSync("git", ["worktree", "prune"], { cwd: repo, stdio: "pipe" });
      execFileSync("git", ["worktree", "add", ...(branchExists(repo, branch) ? [] : ["-b", branch]), cwd, ...(branchExists(repo, branch) ? [branch] : [])], { cwd: repo, stdio: "pipe" });
      resumed = branchExists(repo, branch) && git(repo, ["rev-list", "--count", `${defaultBranch(repo)}..${branch}`]) !== "0";
    } catch (e) {
      throw new StoreError(`could not create worktree: ${(e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e)}`);
    }
  }
  // npm ci clears the contents of a linked directory. Detach only the absolute
  // link created by older tracker versions, including when its target is missing.
  const mods = join(cwd, "node_modules");
  if (lstatSync(mods, { throwIfNoEntry: false })?.isSymbolicLink() &&
      readlinkSync(mods) === join(repo, "node_modules")) unlinkSync(mods);
  // A fresh clone carries the main checkout's install, which matched this worktree's inputs by construction.
  const cloned = cloneNodeModules(repo, cwd);
  let deps = depsStatus(cwd);
  if (cloned && deps) { writeInstalledFingerprint(cwd, deps.fingerprint); deps = depsStatus(cwd); }
  return { cwd, branch, resumed, deps };
};
