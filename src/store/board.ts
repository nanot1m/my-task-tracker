import type { DatabaseSync } from "node:sqlite";
import { MAX_AUTO_RESOLVE_ATTEMPTS } from "./types.js";
import type { BoardTask, MergeDecision, Session, Status } from "./types.js";
import type { Store } from "../store.js";
import { ARTIFACT_KINDS, collectArtifacts, isPullRequest, normalizeUrl, parseMerge } from "./pull-requests.js";
import type { Artifact, ArtifactRow } from "./pull-requests.js";

export function board(db: DatabaseSync, store: Store): BoardTask[] {
  const tasks = store.list();
  const rows = db.prepare(`SELECT task_id, kind, body, actor, created_at FROM events WHERE ${ARTIFACT_KINDS} ORDER BY id`)
    .all() as unknown as (ArtifactRow & { task_id: string })[];
  const byTask = new Map<string, ArtifactRow[]>();
  for (const r of rows) byTask.set(r.task_id, [...(byTask.get(r.task_id) ?? []), r]);
  const prs = store.prStatuses();
  const merges = new Map<string, MergeDecision | null>();
  const mergeTimes = new Map<string, string>();
  for (const m of db.prepare("SELECT task_id, body, created_at FROM events WHERE kind = 'merge' ORDER BY id").all() as unknown as { task_id: string; body: string; created_at: string }[]) {
    merges.set(m.task_id, parseMerge(m.body));
    mergeTimes.set(m.task_id, m.created_at);
  }
  const withStatus = (id: string, a: Artifact) => {
    const url = normalizeUrl(a.url);
    const pr = prs.get(url) ?? null;
    const merge = merges.get(id);
    const same = merge && normalizeUrl(merge.url) === url;
    const conflictReason = same && /\bconflicts?\b|conflicting|cannot be cleanly created/i.test(merge.reason ?? "");
    const conflicts = pr?.state !== "merged" && pr?.state !== "closed" && !(same && merge.outcome === "merged") &&
      (pr?.mergeability === "conflicts" || !!(conflictReason && (!pr || pr.mergeability === "unknown" || pr.fetched_at <= mergeTimes.get(id)!)));
    return { ...a, pr, ...(conflicts ? { conflicts } : {}) };
  };
  const questions = new Map(store.openQuestions().map((q) => [q.task_id, q.body]));
  const polls = new Map(store.openPolls().map((p) => [p.task_id, p]));
  const dependsOn = new Map<string, string[]>();
  const blockedBy = new Map<string, string[]>();
  for (const d of db.prepare(`SELECT d.task_id, d.prerequisite, t.status FROM task_dependencies d JOIN tasks t ON t.id = d.prerequisite
    ORDER BY t.position, t.created_at`).all() as unknown as { task_id: string; prerequisite: string; status: Status }[]) {
    dependsOn.set(d.task_id, [...(dependsOn.get(d.task_id) ?? []), d.prerequisite]);
    if (d.status !== "done") blockedBy.set(d.task_id, [...(blockedBy.get(d.task_id) ?? []), d.prerequisite]);
  }
  const runs = store.runViews();
  const sessions = new Map<string, Session>();
  for (const s of db.prepare("SELECT * FROM sessions ORDER BY started_at").all() as unknown as Session[]) {
    const prev = sessions.get(s.task_id);
    if (!prev || prev.status === "exited") sessions.set(s.task_id, s);
  }
  return tasks.map((t) => {
    const arts = collectArtifacts(byTask.get(t.id) ?? []).map(a => withStatus(t.id, a));
    const session = sessions.get(t.id) ?? null;
    const conflicting = arts.find(a => a.conflicts && isPullRequest(a.url));
    const conflict_resolution = !conflicting ? null
      : session && session.status !== "exited" ? "resolving"
      : (({ count, retry }) => count >= MAX_AUTO_RESOLVE_ATTEMPTS && !retry)(store.autoResolveAttempts(t.id, conflicting.url, conflicting.pr?.base_oid ?? null)) ? "manual"
      : null;
    return {
      ...t, depends_on: dependsOn.get(t.id) ?? [], blocked_by: blockedBy.get(t.id) ?? [], auto_merge_effective: store.autoMerge(t), agent_effective: store.agentModel(t).agent, model_effective: store.agentModel(t).model, artifacts: arts, merge: merges.get(t.id) ?? null, question: questions.get(t.id) ?? null, poll: t.status === "blocked" ? polls.get(t.id) ?? null : null, session, conflict_resolution, workflow_run: runs.get(t.id) ?? null,
    };
  });
}
