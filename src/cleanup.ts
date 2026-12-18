import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeUrl, parseMerge, Store, StoreError, type Project } from "./store.js";

export interface CleanupConfig { patchDir: string }

export interface Worktree { path: string; branch: string | null; prunable: boolean; main: boolean }

export interface CleanupItem {
  kind: "worktree" | "branch" | "stale";
  name: string;
  path: string | null;
  size: number | null;
  task_id: string | null;
  reason: string;
}

export interface BranchCleanup { removed: string[]; patch: string | null; errors: string[] }
export interface SweepResult { items: CleanupItem[]; removed: string[]; patches: string[]; errors: string[]; summary: string }

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", maxBuffer: 64 << 20 }).toString().trim();
const tryGit = (cwd: string, args: string[]) => { try { return git(cwd, args); } catch { return null; } };
const errText = (e: unknown) => (e as { stderr?: Buffer }).stderr?.toString().trim() || (e instanceof Error ? e.message : String(e));

export const taskIdOf = (branch: string | null) => /^task\/([^/]+)$/.exec(branch ?? "")?.[1] ?? null;

export const isGitRepo = (dir: string) => existsSync(dir) && tryGit(dir, ["rev-parse", "--git-dir"]) !== null;

export const listWorktrees = (repo: string): Worktree[] => {
  const out = tryGit(repo, ["worktree", "list", "--porcelain"]);
  if (out === null) return [];
  return out.split("\n\n").filter(Boolean).map((block, i) => {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9) ?? "";
    const branch = lines.find((l) => l.startsWith("branch "))?.slice("branch refs/heads/".length) ?? null;
    return { path, branch, prunable: lines.some((l) => l.startsWith("prunable")), main: i === 0 };
  });
};

const defaultBranch = (repo: string) => {
  const head = tryGit(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head.replace(/^origin\//, "");
  return tryGit(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/main"]) !== null ? "main" : "master";
};

const branchExists = (repo: string, ref: string) => tryGit(repo, ["rev-parse", "--verify", "--quiet", ref]) !== null;

export const dirSize = (path: string): number => {
  let total = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += statSync(p).size;
    }
  };
  try { walk(path); } catch { /* vanished mid-walk */ }
  return total;
};

export const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(2)} GB`;

// Uncommitted work, including untracked files, as a binary patch applicable with `git apply`.
// Built from the working tree alone: `git add` refuses pathspecs that match ignored paths such as a node_modules symlink.
export const savePatch = (worktree: string, patchDir: string, label: string): string | null => {
  if (!tryGit(worktree, ["status", "--porcelain"])) return null;
  const parts: Uint8Array[] = [execFileSync("git", ["diff", "--binary", "HEAD", "--"], { cwd: worktree, stdio: "pipe", maxBuffer: 256 << 20 })];
  for (const file of git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean)) {
    try { execFileSync("git", ["diff", "--no-index", "--binary", "--", "/dev/null", file], { cwd: worktree, stdio: "pipe", maxBuffer: 256 << 20 }); }
    catch (e) { const out = (e as { status?: number; stdout?: Buffer }); if (out.status !== 1 || !out.stdout) throw e; parts.push(out.stdout); }
  }
  const diff = Buffer.concat(parts);
  if (!diff.length) return null;
  mkdirSync(patchDir, { recursive: true });
  const file = join(patchDir, `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.patch`);
  writeFileSync(file, diff);
  return file;
};

export const cleanupBranch = (repo: string, branch: string, o: { patchDir: string; remote: boolean }): BranchCleanup => {
  const r: BranchCleanup = { removed: [], patch: null, errors: [] };
  if (!taskIdOf(branch)) { r.errors.push(`${branch} is not a task branch`); return r; }
  const label = branch.replace("/", "-");
  for (const wt of listWorktrees(repo)) {
    if (wt.main || wt.branch !== branch) continue;
    if (existsSync(wt.path)) {
      try { r.patch = savePatch(wt.path, o.patchDir, label); } catch (e) { r.errors.push(`uncommitted changes in ${wt.path} not saved: ${errText(e)}`); }
    }
    try { git(repo, ["worktree", "remove", "--force", wt.path]); r.removed.push(`worktree ${wt.path}`); } catch (e) { r.errors.push(`worktree ${wt.path}: ${errText(e)}`); }
  }
  tryGit(repo, ["worktree", "prune"]);
  if (branchExists(repo, `refs/heads/${branch}`)) {
    if (listWorktrees(repo).some((w) => w.branch === branch)) r.errors.push(`branch ${branch} is still checked out`);
    else {
      try { git(repo, ["branch", "-D", branch]); r.removed.push(`branch ${branch}`); } catch (e) { r.errors.push(`branch ${branch}: ${errText(e)}`); }
    }
  }
  if (o.remote && branchExists(repo, `refs/remotes/origin/${branch}`)) {
    try { git(repo, ["push", "origin", "--delete", branch]); r.removed.push(`remote branch origin/${branch}`); } catch (e) { r.errors.push(`remote branch origin/${branch}: ${errText(e)}`); }
  }
  return r;
};

export interface FastForward { updated: boolean; detail: string }

// Brings the main checkout's default branch up to origin; refuses to touch a dirty tree or a different branch.
export const fastForwardDefault = (repo: string): FastForward => {
  const base = defaultBranch(repo);
  const main = listWorktrees(repo).find((w) => w.main);
  if (!main) return { updated: false, detail: `${base} not updated: no main checkout found` };
  if (main.branch !== base) return { updated: false, detail: `${base} not updated: main checkout is on ${main.branch ?? "a detached HEAD"}` };
  if (tryGit(main.path, ["status", "--porcelain"])) return { updated: false, detail: `${base} not updated: main checkout has uncommitted changes` };
  try { git(main.path, ["fetch", "--quiet", "origin", base]); } catch (e) { return { updated: false, detail: `${base} not updated: fetch failed: ${errText(e)}` }; }
  const before = git(main.path, ["rev-parse", "--short", "HEAD"]);
  try { git(main.path, ["merge", "--ff-only", "--quiet", `origin/${base}`]); } catch (e) { return { updated: false, detail: `${base} not updated: ${errText(e)}` }; }
  const after = git(main.path, ["rev-parse", "--short", "HEAD"]);
  return before === after ? { updated: false, detail: `${base} already up to date at ${after}` } : { updated: true, detail: `fast-forwarded ${base} ${before}..${after}` };
};

const prState = (store: Store, taskId: string): "merged" | "closed" | null => {
  const url = store.pullRequest(taskId);
  if (!url) return null;
  const state = store.prStatuses().get(normalizeUrl(url))?.state;
  if (state === "merged" || state === "closed") return state;
  const last = store.events(taskId).filter((e) => e.kind === "merge").at(-1);
  const decision = last && parseMerge(last.body);
  return decision && decision.outcome === "merged" && normalizeUrl(decision.url) === normalizeUrl(url) ? "merged" : null;
};

export const prMerged = (store: Store, taskId: string): boolean => prState(store, taskId) === "merged";

// The remote branch is only deleted once GitHub no longer needs it: PR merged or closed.
export const prFinished = (store: Store, taskId: string): boolean => prState(store, taskId) !== null;

const findTask = (store: Store, id: string) => { try { return store.get(id); } catch { return null; } };

export const cleanupTask = (store: Store, repo: string, taskId: string, cfg: CleanupConfig, actor = "system"): BranchCleanup => {
  const task = findTask(store, taskId);
  const r = cleanupBranch(repo, `task/${taskId}`, { patchDir: cfg.patchDir, remote: !!task && prFinished(store, taskId) });
  if (!task) return r;
  if (r.patch) store.update(actor, taskId, `saved uncommitted changes to ${r.patch}`);
  if (r.removed.length) store.update(actor, taskId, `cleaned up ${r.removed.join(", ")}`);
  if (r.errors.length) store.update(actor, taskId, `cleanup failed: ${r.errors.join("; ")}`);
  return r;
};

const finished = (status: string) => status === "done" || status === "cancelled";

export const planSweep = (store: Store, project: Project): CleanupItem[] => {
  if (!isGitRepo(project.path)) return [];
  const repo = realpathSync(project.path);
  const busy = new Set(store.activeSessions().map((s) => s.task_id));
  const items: CleanupItem[] = [];
  const worktrees = listWorktrees(repo);
  const covered = new Set<string>();
  for (const wt of worktrees) {
    if (wt.main) continue;
    const id = taskIdOf(wt.branch);
    if (wt.prunable) { items.push({ kind: "stale", name: wt.path, path: wt.path, size: null, task_id: id, reason: "stale worktree entry" }); continue; }
    if (!id || busy.has(id)) continue;
    const task = findTask(store, id);
    if (task && !finished(task.status)) continue;
    covered.add(wt.branch!);
    items.push({ kind: "worktree", name: wt.path, path: wt.path, size: dirSize(wt.path), task_id: id, reason: task ? `task ${task.status}` : "task no longer exists" });
  }
  const base = defaultBranch(repo);
  const merged = new Set((tryGit(repo, ["branch", "--merged", base, "--format=%(refname:short)"]) ?? "").split("\n"));
  const checkedOut = new Set(worktrees.filter((w) => !w.prunable).map((w) => w.branch));
  for (const branch of (tryGit(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/task/"]) ?? "").split("\n").filter(Boolean)) {
    const id = taskIdOf(branch)!;
    if (covered.has(branch) || checkedOut.has(branch) || busy.has(id)) continue;
    const task = findTask(store, id);
    if (task && !finished(task.status)) continue;
    const reason = !task ? "task no longer exists" : merged.has(branch) ? `merged into ${base}` : `task ${task.status}`;
    items.push({ kind: "branch", name: branch, path: null, size: null, task_id: id, reason });
  }
  return items;
};

export const runSweep = (store: Store, project: Project, cfg: CleanupConfig, actor = "system"): SweepResult => {
  const items = planSweep(store, project);
  const result: SweepResult = { items, removed: [], patches: [], errors: [], summary: "" };
  if (items.length) {
    const repo = realpathSync(project.path);
    if (items.some((i) => i.kind === "stale")) { tryGit(repo, ["worktree", "prune"]); result.removed.push(...items.filter((i) => i.kind === "stale").map((i) => `stale entry ${i.name}`)); }
    for (const branch of new Set(items.filter((i) => i.kind !== "stale").map((i) => `task/${i.task_id}`))) {
      const r = cleanupTask(store, repo, branch.slice(5), cfg, actor);
      result.removed.push(...r.removed);
      result.errors.push(...r.errors);
      if (r.patch) result.patches.push(r.patch);
    }
  }
  result.summary = [
    result.removed.length ? `removed ${result.removed.length} item${result.removed.length === 1 ? "" : "s"}` : "nothing to clean up",
    result.patches.length ? `saved ${result.patches.length} patch${result.patches.length === 1 ? "" : "es"}` : "",
    result.errors.length ? `${result.errors.length} failed` : "",
  ].filter(Boolean).join(", ");
  store.logGitAction(project.id, actor, "cleanup", [result.summary, ...result.removed, ...result.errors.map((e) => `failed: ${e}`)].join("\n"), !result.errors.length);
  return result;
};

export class Cleaner {
  private last: number;
  private pending = new Set<string>();

  constructor(private store: Store, private cfg: CleanupConfig, private onChange: () => void = () => {}) {
    this.last = store.lastEventId();
  }

  tick(): string[] {
    for (const e of this.store.eventsAfter(this.last)) {
      this.last = e.id;
      if ((e.kind === "status" || e.kind === "manual_done") && /^(done|cancelled)(:|$)/.test(e.body)) this.pending.add(e.task_id);
    }
    if (!this.pending.size) return [];
    const busy = new Set(this.store.activeSessions().map((s) => s.task_id));
    const cleaned: string[] = [];
    for (const id of [...this.pending]) {
      const task = findTask(this.store, id);
      if (!task || !finished(task.status)) { this.pending.delete(id); continue; }
      if (busy.has(id)) continue;
      this.pending.delete(id);
      if (!task.project_id) continue;
      const project = this.store.getProject(task.project_id);
      if (!isGitRepo(project.path)) continue;
      try {
        const repo = realpathSync(project.path);
        const r = cleanupTask(this.store, repo, id, this.cfg);
        const ff = prMerged(this.store, id) ? fastForwardDefault(repo) : null;
        if (ff) this.store.update("system", id, ff.detail);
        if (r.removed.length || r.errors.length || ff?.updated) cleaned.push(id);
      } catch (e) {
        this.store.update("system", id, `cleanup failed: ${e instanceof StoreError ? e.message : errText(e)}`);
      }
    }
    if (cleaned.length) this.onChange();
    return cleaned;
  }

  sweepAll(): SweepResult[] {
    const results = this.store.projects().map((p) => runSweep(this.store, p, this.cfg));
    if (results.some((r) => r.removed.length)) this.onChange();
    return results;
  }
}
