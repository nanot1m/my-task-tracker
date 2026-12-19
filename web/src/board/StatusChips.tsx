import { Fragment, type HTMLAttributes, type ReactNode, useEffect, useState } from "react";
import { Ban, Bot, Check, Clock, Eye, GitPullRequest, Hourglass, Pencil, ThumbsUp, TriangleAlert, User, X, Zap } from "lucide-react";
import { post, task } from "../api/tasks";
import { usePending } from "./optimistic";
import { ago } from "../format";
import type { PrStatus, Task } from "../types";
import { ErrorBanner } from "../ui";
import { TaskLink } from "./CardMeta";
import { pickupHint } from "./tasks";

export function RunState({ session }: { session: NonNullable<Task["session"]> }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(session.started_at)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${seconds % 60}s`;
  return <span className={`session ${session.status}`} title={session.model ?? "default"}>
    {session.status === "running" ? "Running" : "Paused"} · {elapsed}
  </span>;
}

const PR_STATE: Record<PrStatus["state"], [string, string]> = { open: ["review", "Open"], draft: ["", "Draft"], merged: ["ok", "Merged"], closed: ["danger", "Closed"] };
const CHECKS: Record<PrStatus["checks"]["state"], string> = { none: "no checks", pending: "checks running", passing: "checks passing", failing: "checks failing" };
const REVIEW: Record<PrStatus["review"], string> = { none: "no review", approved: "approved", changes_requested: "changes requested", review_required: "review required" };
const MERGEABLE: Record<PrStatus["mergeability"], string> = { unknown: "mergeability unknown", clean: "no conflicts", conflicts: "merge conflicts", blocked: "blocked by branch protection" };

// Card chips truncate with an ellipsis, so the full text must live in the title.
export function Chip({ className, title, icon, action, children, ...rest }: { className: string; title?: string; icon?: ReactNode; action?: ReactNode; children: ReactNode } & Omit<HTMLAttributes<HTMLSpanElement>, "title" | "children">) {
  const text = typeof children === "string" ? children : undefined;
  return <span className={`chip ${className}`} title={title ?? text} {...rest}>{icon}<span className="chip-text">{children}</span>{action}</span>;
}

export function PrStatusChip({ pr, url, autoMerge }: { pr: PrStatus | null; url: string; autoMerge?: boolean }) {
  const am = autoMerge === undefined ? null : `auto-merge ${autoMerge ? "on" : "off"}`;
  if (!pr) return <span className="badge pr-status" title={["Waiting for GitHub status", am, url].filter(Boolean).join("\n")}><GitPullRequest /> …{autoMerge && <Zap aria-label="Auto-merge on" />}</span>;
  const [cls, label] = PR_STATE[pr.state];
  const open = pr.state === "open" || pr.state === "draft";
  const c = pr.checks;
  const checks = c.state === "failing" ? `${c.failed} of ${c.total} ${CHECKS.failing}` : c.state === "pending" ? `${c.pending} of ${c.total} ${CHECKS.pending}` : c.state === "passing" ? `${c.total} ${CHECKS.passing}` : CHECKS.none;
  const parts = open ? [checks, REVIEW[pr.review], MERGEABLE[pr.mergeability]] : [];
  const tone = !open ? cls
    : c.state === "failing" || pr.mergeability === "conflicts" || pr.review === "changes_requested" ? "danger"
    : c.state === "pending" || pr.mergeability === "unknown" ? "review"
    : pr.mergeability === "blocked" || pr.review === "review_required" ? "warn"
    : c.state !== "none" || pr.review === "approved" ? "ok" : cls;
  const icons = open && (<>
    {c.state === "failing" ? <><X aria-label="Failed" />{c.failed}</> : c.state === "pending" ? <Clock /> : c.state === "passing" ? <Check /> : null}
    {pr.review === "approved" ? <ThumbsUp /> : pr.review === "changes_requested" ? <Pencil /> : pr.review === "review_required" ? <Eye /> : null}
    {pr.mergeability === "conflicts" ? <TriangleAlert /> : pr.mergeability === "blocked" ? <Ban /> : null}
  </>);
  const tip = [label, ...parts, open ? am : null, pr.error ? `last refresh failed: ${pr.error}` : null, `updated ${ago(pr.fetched_at)}`, url].filter(Boolean).join("\n");
  return <Chip className={`badge pr-status ${tone} ${pr.error ? "stale" : ""}`} role="img" aria-label={tip} title={tip} icon={<GitPullRequest />}>{label}{icons}{open && autoMerge && <Zap aria-label="Auto-merge on" />}</Chip>;
}

export function AutoMergeToggle({ t }: { t: Task }) {
  const inherited = t.auto_merge === null;
  const busy = usePending(t.id);
  return (
    <label className="auto-merge" title={`Squash-merge this task's PR as soon as checks pass and there are no conflicts, without waiting for a review; only GitHub branch protection can hold it${inherited ? "\nCurrently following the project setting" : ""}`}>
      <input type="checkbox" checked={t.auto_merge_effective} disabled={busy} onChange={(e) => task(t.id, "auto-merge", { enabled: e.target.checked }, { auto_merge: e.target.checked, auto_merge_effective: e.target.checked })} /> Auto-merge
    </label>
  );
}

// Short "Queued · 3/3 running · #2" for the card; the server's long form stays in the tooltip.
export function queuedLabel(slot: string | null) {
  if (slot === "starting") return { short: "Starting…", long: "Starting the agent" };
  const long = `Queued, ${slot ?? "waiting for a slot"}`;
  if (!slot) return { short: "Queued", long };
  const running = /\((\d+\/\d+) running/.exec(slot)?.[1] ?? /(\d+) of (\d+) resolving/.exec(slot)?.slice(1, 3).join("/");
  const position = /position (\d+)$/.exec(slot)?.[1];
  const short = ["Queued", running && `${running} ${/resolving/.test(slot) ? "resolving" : "running"}`, position && `#${position}`].filter(Boolean).join(" · ");
  return { short, long };
}

function queuedReason(t: Task, all: Map<string, Task>, onOpen: (id: string) => void): React.ReactNode {
  if (t.blocked_by.length) return <>Queued · waiting for {t.blocked_by.map((id, i) => <Fragment key={id}>{i > 0 && ", "}<TaskLink id={id} onOpen={onOpen}>{all.get(id)?.title ?? "#" + id}</TaskLink></Fragment>)}</>;
  return queuedLabel(t.slot).short;
}

export function QueuedBadge({ t, all, onOpen }: { t: Task; all: Map<string, Task>; onOpen: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  if (!t.waiting) return null;
  const cancel = async () => { setError(null); setError(await post(`/api/tasks/${t.id}/cancel-queue`)); };
  return <>
    <Chip className="session waiting" title={`${queuedLabel(t.slot).long}\nAgent starts once its dependencies are done and a concurrency slot is free`} icon={<Hourglass />}
      action={t.slot === "starting" ? undefined : <button className="chip-action" title="Remove this task from the launch queue" aria-label="Cancel queue" onClick={cancel}><X /></button>}>{queuedReason(t, all, onOpen)}</Chip>
    {error && <ErrorBanner onDismiss={() => setError(null)}>{error}</ErrorBanner>}
  </>;
}

export function PickupBadge({ t }: { t: Task }) {
  const hint = pickupHint(t);
  if (!hint) return null;
  const icon = hint.tone === "human" ? <User /> : hint.tone === "ready" ? <Bot /> : <Hourglass />;
  const title = hint.tone === "human" ? "Assigned to a person; agents skip it. Unassign to let an agent pick it up."
    : hint.tone === "ready" ? "An agent starts on this card as soon as the scheduler runs. Drag it to Backlog to stop that."
    : "Pickup is queued. Drag the card to Backlog to cancel it.";
  return <Chip className={`session pickup ${hint.tone}`} title={`${hint.text}\n${title}`} icon={icon}>{hint.text}</Chip>;
}
