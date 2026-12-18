import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { Store, StoreError, isPullRequest, isWaiting, type Task } from "./store.js";

const run = promisify(execFile);

export interface PrInfo {
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | "" | null;
  headRefName: string;
  baseRefName?: string;
  baseRefOid?: string;
  createdAt?: string;
  statusCheckRollup: { name?: string; context?: string; conclusion?: string | null; state?: string | null; status?: string | null }[] | null;
}

const PR_FIELDS = "state,isDraft,mergeable,mergeStateStatus,reviewDecision,headRefName,baseRefName,baseRefOid,createdAt,statusCheckRollup";

const gh = async (args: string[], cwd?: string) => {
  try {
    return (await run("gh", args, { cwd, timeout: 60_000, maxBuffer: 4 << 20 })).stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; code?: string | number };
    if (err.code === "ENOENT") throw new StoreError("gh is not installed");
    throw new StoreError((err.stderr?.trim() || err.stdout?.trim() || String(e)).split("\n").filter(Boolean).at(-1) ?? "gh failed");
  }
};

const git = async (cwd: string, args: string[]) => (await run("git", args, { cwd })).stdout.trim();

export const prInfo = async (url: string): Promise<PrInfo> => JSON.parse(await gh(["pr", "view", url, "--json", PR_FIELDS])) as PrInfo;

// Current head of the PR's base branch on GitHub; baseRefOid is pinned at the PR's last sync and does not follow the branch.
export const baseHead = async (url: string, ref: string): Promise<string> => {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\//.exec(url);
  if (!m) throw new StoreError(`not a GitHub pull request URL: ${url}`);
  return gh(["api", `repos/${m[1]}/${m[2]}/commits/${ref}`, "--jq", ".sha"]);
};

// Why a PR cannot be merged automatically, or null when it is ready.
export const blocker = (pr: PrInfo): string | null => {
  if (pr.state === "MERGED") return "already merged";
  if (pr.state !== "OPEN") return "PR is closed";
  if (pr.isDraft) return "PR is a draft";
  if (pr.mergeable === "CONFLICTING") return "PR has merge conflicts";
  if (pr.mergeable !== "MERGEABLE") return "GitHub has not computed mergeability yet";
  const checks = pr.statusCheckRollup ?? [];
  const pending = checks.filter((c) => c.status && c.status !== "COMPLETED" || (!c.conclusion && c.state === "PENDING"));
  if (pending.length) return `checks still running: ${pending.map((c) => c.name ?? c.context ?? "?").join(", ")}`;
  const failed = checks.filter((c) => {
    const r = c.conclusion ?? c.state ?? "";
    return r && !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(r);
  });
  if (failed.length) return `checks failed: ${failed.map((c) => c.name ?? c.context ?? "?").join(", ")}`;
  if (["BLOCKED", "BEHIND", "DIRTY", "UNSTABLE"].includes(pr.mergeStateStatus)) return `blocked by branch protection (GitHub reports ${pr.mergeStateStatus.toLowerCase()})`;
  return null;
};

const worktreeFor = async (repo: string, branch: string): Promise<string | null> => {
  let path: string | null = null;
  for (const line of (await git(repo, ["worktree", "list", "--porcelain"])).split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}` && path && path !== repo) return path;
  }
  return null;
};

export const cleanupBranch = async (repo: string, branch: string): Promise<string[]> => {
  const done: string[] = [];
  const wt = await worktreeFor(repo, branch);
  if (wt && existsSync(wt)) { await git(repo, ["worktree", "remove", "--force", wt]); done.push(`worktree ${wt}`); }
  await git(repo, ["worktree", "prune"]);
  const exists = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
  if (exists) { await git(repo, ["branch", "-D", branch]); done.push(`branch ${branch}`); }
  return done;
};

export interface MergeOptions { auto?: boolean; retry?: boolean }

// Branch protection is left to GitHub: a manual merge is attempted and its rejection reported; auto-merge pre-checks and skips.
export const mergeTaskPr = async (store: Store, actor: string, taskId: string, opts: MergeOptions = {}): Promise<Task> => {
  const task = store.get(taskId);
  const url = store.pullRequest(taskId);
  if (!url) throw new StoreError(`task ${taskId} has no pull request artifact`);
  if (opts.auto && store.manuallyDone(taskId)) return task;
  const pr = await prInfo(url);
  if (opts.auto && store.manuallyDone(taskId)) return store.get(taskId);
  const why = blocker(pr);
  const auto = opts.auto === true;
  if (why === "already merged") {
    store.recordMerge(actor, taskId, { outcome: "merged", auto, reason: null, url });
    return store.setStatus(actor, taskId, "done", `PR already merged: ${url}`, "merge");
  }
  if (why && (auto || pr.state !== "OPEN" || pr.mergeable === "CONFLICTING")) {
    const decision = { outcome: "skipped" as const, auto, reason: why, url };
    const repeat = opts.retry && (isWaiting(decision) || store.lastMerge(taskId)?.reason === why);
    return repeat ? task : store.recordMerge(actor, taskId, decision);
  }
  const repo = task.project_id ? store.getProject(task.project_id).path : undefined;
  try {
    await gh(["pr", "merge", url, "--squash", "--delete-branch"], repo && existsSync(repo) ? repo : undefined);
  } catch (e) {
    return store.recordMerge(actor, taskId, { outcome: "failed", auto, reason: e instanceof Error ? e.message : String(e), url });
  }
  store.recordMerge(actor, taskId, { outcome: "merged", auto, reason: null, url });
  store.setStatus(actor, taskId, "done", `PR merged (squash): ${url}`, "merge");
  if (repo && existsSync(repo)) {
    try {
      const cleaned = await cleanupBranch(repo, pr.headRefName);
      if (cleaned.length) store.update(actor, taskId, `cleaned up ${cleaned.join(" and ")}`);
    } catch (e) {
      store.update(actor, taskId, `merged, but cleanup failed: ${(e as { stderr?: string }).stderr?.trim() || (e instanceof Error ? e.message : String(e))}`);
    }
  }
  return store.get(taskId);
};

// Auto-merge needs no human event: it fires as soon as a PR is attached, an agent posts "done" or the checkbox
// is turned on, and poll() keeps retrying every open auto-merge PR until GitHub lets it merge.
export class AutoMerger {
  private last: number;
  private busy = new Set<string>();

  constructor(private store: Store, private onChange: (taskId: string) => void) {
    this.last = store.lastEventId();
  }

  tick() {
    const events = this.store.eventsAfter(this.last);
    if (!events.length) return;
    this.last = events.at(-1)!.id;
    for (const e of events) {
      const agentDone = e.kind === "status" && e.body.startsWith("done") && e.actor.startsWith("agent:");
      const enabled = e.kind === "update" && e.body === "auto-merge on";
      const prAdded = e.kind === "artifact" && isPullRequest(e.body.slice(e.body.lastIndexOf(" ") + 1));
      if (!(agentDone || enabled || prAdded) || this.busy.has(e.task_id)) continue;
      const task = this.store.get(e.task_id);
      const url = this.store.pullRequest(task.id);
      if ((enabled && task.status !== "done") || this.store.manuallyDone(task.id) || !this.store.autoMerge(task) || !url) continue;
      this.start(task.id, url);
    }
  }

  poll() {
    for (const { task, url } of this.store.autoMergeCandidates()) {
      if (!this.busy.has(task.id)) this.start(task.id, url, true);
    }
  }

  private start(taskId: string, url: string, retry = false) {
    this.busy.add(taskId);
    mergeTaskPr(this.store, "system", taskId, { auto: true, retry })
      .catch((err) => !this.store.manuallyDone(taskId) && this.store.recordMerge("system", taskId, { outcome: "failed", auto: true, reason: err instanceof Error ? err.message : String(err), url }))
      .finally(() => { this.busy.delete(taskId); this.onChange(taskId); });
  }
}
