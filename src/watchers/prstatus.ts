import { baseHead, prInfo, type PrInfo } from "../merge.js";
import { Store, normalizeUrl, type PrStatus } from "../store.js";

const checkResult = (c: NonNullable<PrInfo["statusCheckRollup"]>[number]) => c.conclusion ?? c.state ?? "";
const isPending = (c: NonNullable<PrInfo["statusCheckRollup"]>[number]) => (c.status && c.status !== "COMPLETED") || (!c.conclusion && c.state === "PENDING");
const isFailed = (c: NonNullable<PrInfo["statusCheckRollup"]>[number]) => { const r = checkResult(c); return Boolean(r) && !isPending(c) && !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(r); };

export const summarizePr = (pr: PrInfo, base: string | null = null): PrStatus => {
  const checks = pr.statusCheckRollup ?? [];
  const pending = checks.filter(isPending).length;
  const failed = checks.filter(isFailed).length;
  const review: PrStatus["review"] =
    pr.reviewDecision === "APPROVED" ? "approved"
    : pr.reviewDecision === "CHANGES_REQUESTED" ? "changes_requested"
    : pr.reviewDecision === "REVIEW_REQUIRED" ? "review_required"
    : "none";
  const mergeability: PrStatus["mergeability"] =
    pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY" ? "conflicts"
    : pr.mergeable !== "MERGEABLE" ? "unknown"
    : pr.mergeStateStatus === "BLOCKED" || pr.mergeStateStatus === "BEHIND" ? "blocked"
    : "clean";
  return {
    state: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open",
    checks: { state: !checks.length ? "none" : failed ? "failing" : pending ? "pending" : "passing", total: checks.length, pending, failed },
    review,
    mergeability,
    base_oid: base ?? pr.baseRefOid ?? null,
    created_at: pr.createdAt ?? null,
    error: null,
  };
};

const FINAL = new Set(["merged", "closed"]);

// Refreshes cached PR status for PR artifacts; merged/closed PRs on finished tasks are left alone.
export class PrStatusPoller {
  private queued = new Set<string>();
  private busy = new Set<string>();

  constructor(private store: Store, private onChange: () => void) {}

  tick() {
    const cached = this.store.prStatuses();
    const stale = this.store.pullRequests().filter(({ url, task }) => {
      const c = cached.get(normalizeUrl(url));
      return !(c && FINAL.has(c.state) && (task.status === "done" || task.status === "cancelled"));
    });
    return Promise.all(stale.map(({ url }) => this.refresh(url)));
  }

  refreshTask(taskId: string) {
    return Promise.all(this.store.pullRequests().filter((p) => p.task.id === taskId).map((p) => this.refresh(p.url, true)));
  }

  async refresh(url: string, explicit = false) {
    if (this.busy.has(url)) {
      if (explicit) this.queued.add(url);
      return;
    }
    this.busy.add(url);
    try {
      const status = await prInfo(url).then(
        async (pr) => summarizePr(pr, await baseHead(url, pr.baseRefName ?? "master").catch(() => this.store.prStatuses().get(normalizeUrl(url))?.base_oid ?? null)),
        (e: unknown) => this.errored(url, e instanceof Error ? e.message : String(e)));
      if (status) { this.store.putPrStatus(url, status); this.onChange(); }
    } finally {
      this.busy.delete(url);
      if (this.queued.delete(url)) void this.refresh(url);
    }
  }

  private errored(url: string, error: string): PrStatus | null {
    const prev = this.store.prStatuses().get(normalizeUrl(url));
    if (prev) return { ...prev, error };
    return { state: "open", checks: { state: "none", total: 0, pending: 0, failed: 0 }, review: "none", mergeability: "unknown", base_oid: null, error };
  }
}
