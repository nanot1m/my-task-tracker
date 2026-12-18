import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Store, StoreError, isWaiting, type Task } from "./store.js";
import { cleanupBranch, isGitRepo, listWorktrees } from "./sessions/cleanup.js";
import { dataDir } from "./config.js";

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

export const prInfo = async (url: string): Promise<PrInfo> => JSON.parse(await gh(["pr", "view", url, "--json", PR_FIELDS])) as PrInfo;

// Current head of the PR's base branch on GitHub; baseRefOid is pinned at the PR's last sync and does not follow the branch.
export const baseHead = async (url: string, ref: string): Promise<string> => {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\//.exec(url);
  if (!m) throw new StoreError(`not a GitHub pull request URL: ${url}`);
  return gh(["api", `repos/${m[1]}/${m[2]}/commits/${ref}`, "--jq", ".sha"]);
};

// GitHub reports an empty rollup until the first workflow run registers, which can take minutes after the PR opens.
export const CHECKS_GRACE_MS = 10 * 60_000;

// Why a PR cannot be merged automatically, or null when it is ready.
export const blocker = (pr: PrInfo, now = Date.now()): string | null => {
  if (pr.state === "MERGED") return "already merged";
  if (pr.state !== "OPEN") return "PR is closed";
  if (pr.isDraft) return "PR is a draft";
  if (pr.mergeable === "CONFLICTING") return "PR has merge conflicts";
  if (pr.mergeable !== "MERGEABLE") return "GitHub has not computed mergeability yet";
  const checks = pr.statusCheckRollup ?? [];
  if (!checks.length && pr.createdAt && now - Date.parse(pr.createdAt) < CHECKS_GRACE_MS) return "checks not reported yet";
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

export interface MergeOptions { auto?: boolean; retry?: boolean; onMerged?: (taskId: string) => void }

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
    opts.onMerged?.(taskId);
    return store.setStatus(actor, taskId, "done", `PR already merged: ${url}`, "merge");
  }
  if (why && (auto || pr.state !== "OPEN" || pr.mergeable === "CONFLICTING")) {
    const decision = { outcome: "skipped" as const, auto, reason: why, url };
    const repeat = opts.retry && (isWaiting(decision) || store.lastMerge(taskId)?.reason === why);
    return repeat ? task : store.recordMerge(actor, taskId, decision);
  }
  const repo = task.project_id ? store.getProject(task.project_id).path : undefined;
  const branch = `task/${taskId}`;
  // gh's --delete-branch fails on a branch still checked out in the task's worktree; an idle one is removed up front.
  if (repo && isGitRepo(repo) && listWorktrees(repo).some((w) => !w.main && w.branch === branch) && !store.activeSessions().some((s) => s.task_id === taskId)) {
    const r = cleanupBranch(repo, branch, { patchDir: join(dataDir(), "patches"), remote: false });
    if (r.patch) store.update(actor, taskId, `saved uncommitted changes to ${r.patch}`);
    if (r.removed.length) store.update(actor, taskId, `cleaned up ${r.removed.join(", ")}`);
  }
  const checkedOut = !!repo && isGitRepo(repo) && listWorktrees(repo).some((w) => w.branch === branch);
  try {
    await gh(["pr", "merge", url, "--squash", ...(checkedOut ? [] : ["--delete-branch"])], repo && existsSync(repo) ? repo : undefined);
  } catch (e) {
    return store.recordMerge(actor, taskId, { outcome: "failed", auto, reason: e instanceof Error ? e.message : String(e), url });
  }
  store.recordMerge(actor, taskId, { outcome: "merged", auto, reason: null, url });
  opts.onMerged?.(taskId);
  return store.setStatus(actor, taskId, "done", `PR merged (squash): ${url}`, "merge");
};
