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
  try { git(repo, ["rev-parse", "--verify", "--quiet", branch.startsWith("origin/") ? `refs/remotes/${branch}` : `refs/heads/${branch}`]); return true; } catch { return false; }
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

const samePath = (a: string, b: string) => { try { return a === b || realpathSync(a) === realpathSync(b); } catch { return a === b; } };

// Registration of a directory: its branch, null when detached, undefined when git does not list it.
const worktreeAt = (repo: string, dir: string): string | null | undefined => {
  for (const block of git(repo, ["worktree", "list", "--porcelain"]).split("\n\n")) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (path && samePath(path, dir)) return lines.find((l) => l.startsWith("branch "))?.slice("branch refs/heads/".length) ?? null;
  }
  return undefined;
};

const orphanTarget = (dir: string) => `${dir}.orphan-${new Date().toISOString().replace(/[:.]/g, "-")}`;

const baseRef = (repo: string) => {
  const base = defaultBranch(repo);
  return branchExists(repo, `origin/${base}`) ? `origin/${base}` : base;
};

// A registered worktree left detached or on another branch gets the task branch checked out in place.
// Local changes that would be overwritten by the switch send the directory aside instead.
const switchToBranch = (repo: string, dir: string, branch: string): OrphanResult | null => {
  if (!branchExists(repo, branch)) git(repo, ["branch", branch, baseRef(repo)]);
  try { git(dir, ["checkout", "--quiet", branch]); return null; }
  catch {
    const target = orphanTarget(dir);
    git(repo, ["worktree", "move", dir, target]);
    return { movedTo: target };
  }
};

// A directory in the worktree area that git no longer knows about: a pruned checkout or junk left by a lost session.
// Uncommitted changes are kept by moving the directory aside; anything else is deleted.
export const reconcileOrphan = (repo: string, dir: string): OrphanResult | null => {
  if (!existsSync(dir) || worktreeAt(repo, dir) !== undefined) return null;
  let dirty = false;
  if (existsSync(join(dir, ".git"))) {
    try { dirty = git(dir, ["status", "--porcelain"]) !== ""; } catch { dirty = readdirSync(dir).length > 1; }
  }
  let result: OrphanResult;
  if (dirty) {
    const target = orphanTarget(dir);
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
    const registered = existsSync(cwd) ? worktreeAt(repo, cwd) : undefined;
    const leftover = registered !== undefined ? switchToBranch(repo, cwd, branch) : reconcileOrphan(repo, cwd);
    if (leftover && "movedTo" in leftover) orphan = leftover.movedTo;
    if (registered !== undefined && !leftover) {
      return finish(repo, cwd, branch, git(repo, ["rev-list", "--count", `${defaultBranch(repo)}..${branch}`]) !== "0", orphan);
    }
    try {
      execFileSync("git", ["worktree", "prune"], { cwd: repo, stdio: "pipe" });
      execFileSync("git", ["worktree", "add", ...(branchExists(repo, branch) ? [] : ["-b", branch]), cwd, ...(branchExists(repo, branch) ? [branch] : [])], { cwd: repo, stdio: "pipe" });
      resumed = branchExists(repo, branch) && git(repo, ["rev-list", "--count", `${defaultBranch(repo)}..${branch}`]) !== "0";
    } catch (e) {
      throw new StoreError(`could not create worktree: ${(e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e)}`);
    }
  }
  return finish(repo, cwd, branch, resumed, orphan);
};

const finish = (repo: string, cwd: string, branch: string, resumed: boolean, orphan: string | null): Checkout => {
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
