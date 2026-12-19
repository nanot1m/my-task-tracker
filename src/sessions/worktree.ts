import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, lstatSync, readlinkSync, unlinkSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StoreError, type Project, type Store, type Task } from "../store.js";
import { cloneNodeModules } from "./clone.js";
import { depsFingerprint, depsStatus, detectDeps, writeInstalledFingerprint, type DepsStatus } from "./deps.js";

// deps is null for non-Node projects. orphan is where a leftover directory with uncommitted changes was moved.
export interface Checkout { cwd: string; branch: string | null; resumed: boolean; deps: DepsStatus | null; orphan: string | null }

export type OrphanResult = { removed: true } | { movedTo: string };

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

const registeredWorktrees = (repo: string) => {
  const paths = new Set<string>();
  for (const line of git(repo, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) { const p = line.slice(9); paths.add(p); try { paths.add(realpathSync(p)); } catch { /* missing */ } }
  }
  return paths;
};

// A directory in the worktree area that git no longer knows about: a pruned checkout or junk left by a lost session.
// Uncommitted changes are kept by moving the directory aside; anything else is deleted.
export const reconcileOrphan = (repo: string, dir: string): OrphanResult | null => {
  if (!existsSync(dir) || registeredWorktrees(repo).has(dir)) return null;
  let dirty = false;
  if (existsSync(join(dir, ".git"))) {
    try { dirty = git(dir, ["status", "--porcelain"]) !== ""; } catch { dirty = readdirSync(dir).length > 1; }
  }
  let result: OrphanResult;
  if (dirty) {
    const target = `${dir}.orphan-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(dir, target);
    result = { movedTo: target };
  } else {
    rmSync(dir, { recursive: true, force: true });
    result = { removed: true };
  }
  try { git(repo, ["worktree", "prune"]); } catch { /* nothing to prune */ }
  return result;
};

export const orphanMessage = (path: string) => `moved orphaned worktree directory with uncommitted changes to ${path}`;

// Startup pass over every task directory so stale leftovers never block a later launch.
export const reconcileOrphans = (store: Store, worktreeDir: string) => {
  if (!existsSync(worktreeDir)) return;
  const names = readdirSync(worktreeDir);
  for (const project of store.projects()) {
    if (!existsSync(project.path) || !isGitRepo(project.path)) continue;
    const repo = realpathSync(project.path);
    for (const name of names) {
      if (!name.startsWith(`${project.name}-`)) continue;
      const taskId = name.slice(project.name.length + 1);
      let task: Task;
      try { task = store.get(taskId); } catch { continue; }
      if (task.project_id !== project.id) continue;
      let r: OrphanResult | null;
      try { r = reconcileOrphan(repo, join(worktreeDir, name)); } catch (e) { store.update("system", taskId, `could not reconcile worktree directory ${name}: ${(e as Error).message}`); continue; }
      if (r && "movedTo" in r) store.update("system", taskId, orphanMessage(r.movedTo));
    }
  }
};

const isGitRepo = (dir: string) => {
  try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: dir, stdio: "pipe" }); return true; } catch { return false; }
};

export const prepareWorktree = (task: Task, project: Project | null, o: { worktreeDir: string; fallbackCwd: string }): Checkout => {
  const rawRepo = project?.path ?? o.fallbackCwd;
  if (!existsSync(rawRepo)) throw new StoreError(`project path ${rawRepo} does not exist`);
  const repo = realpathSync(rawRepo);
  const branch = isGitRepo(repo) ? `task/${task.id}` : null;
  if (!branch || !project) return { cwd: repo, branch, resumed: false, deps: null, orphan: null };
  let cwd: string;
  let resumed = false;
  let orphan: string | null = null;
  const existing = worktreeFor(repo, branch);
  if (existing && existsSync(existing)) {
    cwd = existing;
    resumed = true;
  } else {
    cwd = join(o.worktreeDir, `${project.name}-${task.id}`);
    const leftover = reconcileOrphan(repo, cwd);
    if (leftover && "movedTo" in leftover) orphan = leftover.movedTo;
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
  if (cloneNodeModules(repo, cwd)) {
    const spec = detectDeps(cwd);
    if (spec) writeInstalledFingerprint(cwd, depsFingerprint(cwd, spec));
  }
  return { cwd, branch, resumed, deps: depsStatus(cwd), orphan };
};
