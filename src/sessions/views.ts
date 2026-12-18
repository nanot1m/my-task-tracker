import { existsSync, statSync } from "node:fs";
import { Store, type AgentGraph, type Event, type Poll, type Session, type Task } from "../store.js";
import { readSessionLog, sessionLogPath } from "../log.js";
import { AGENT_NAMES } from "./prompts.js";

export interface AgentNode extends Session {
  project_id: string | null;
  project: string | null;
  task_title: string;
  task_status: Task["status"];
  question: string | null;
  poll: { question: string; options: string[] } | null;
  // null when the session has written nothing yet; the log, not the session, is what is missing.
  last_activity_at: string | null;
  last_activity: string | null;
}
export interface AgentGraphView { nodes: AgentNode[]; edges: AgentGraph["edges"] }

export interface ConversationItem { id?: string; kind?: string; role: "user" | "agent" | "tool" | "system" | "queued"; text: string; at: string; actor: string; poll?: Poll }

export interface QueuedChat { messages: { id: string; text: string }[]; nextInLine: boolean }

export const conversation = (store: Store, taskId: string, activity: boolean, queued: QueuedChat): ConversationItem[] => {
  const events = store.events(taskId).filter((e): e is Event => activity || e.kind === "message" || e.kind === "answer" || e.kind === "needs_human" || e.kind === "poll" || e.kind === "merge");
  const sessions = store.sessionsForTask(taskId);
  const items: ConversationItem[] = [];
  let ei = 0;
  const flush = (until: string | null) => {
    while (ei < events.length && (until === null || events[ei]!.created_at <= until)) {
      const e = events[ei++]!;
      if (e.kind === "poll") {
        const poll = store.getPoll(e.body.slice(0, e.body.indexOf(" ")));
        items.push({ role: "agent", text: poll.question, at: e.created_at, actor: e.actor, poll });
      } else if (activity) {
        items.push({ role: "system", kind: e.kind, text: e.body, at: e.created_at, actor: e.actor });
      } else items.push({ role: e.kind === "needs_human" ? "agent" : e.kind === "merge" ? "system" : "user", text: e.body, at: e.created_at, actor: e.actor });
    }
  };
  for (const s of sessions) {
    if (activity) {
      // Raw transcripts lack line timestamps. Group responses at the run boundary.
      const at = s.ended_at ?? s.started_at;
      flush(at);
      for (const l of readSessionLog(s.id).lines) {
        if (l.kind === "text") items.push({ role: "agent", kind: s.ended_at ? "session ended" : "session started", text: l.text, at, actor: s.actor });
      }
      continue;
    }
    flush(s.started_at);
    items.push({ role: "system", text: `${AGENT_NAMES[s.agent]} session ${s.id} ${s.status === "exited" ? `ended${s.exit_code !== null ? ` (exit ${s.exit_code})` : ""}` : s.status}`, at: s.started_at, actor: s.actor });
    for (const l of readSessionLog(s.id).lines) {
      if (l.kind === "text") items.push({ role: "agent", text: l.text, at: s.started_at, actor: s.actor });
      else if (l.kind === "tool") items.push({ role: "tool", text: l.text, at: s.started_at, actor: s.actor });
      else if (l.kind === "stderr") items.push({ role: "system", text: l.text, at: s.started_at, actor: s.actor });
    }
  }
  flush(null);
  if (activity) items.sort((a, b) => a.at.localeCompare(b.at));
  for (const m of queued.messages) items.push({ id: m.id, role: "queued", ...(queued.nextInLine ? { kind: "next_in_line" } : {}), text: m.text, at: "", actor: "" });
  return items;
};

const lastActivity = (id: string): Pick<AgentNode, "last_activity_at" | "last_activity"> => {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return { last_activity_at: null, last_activity: null };
  const at = statSync(path).mtime.toISOString();
  const line = readSessionLog(id).lines.findLast((l) => l.kind !== "stderr") ?? null;
  return { last_activity_at: at, last_activity: line?.text ?? null };
};

export const agentGraph = (store: Store): AgentGraphView => {
  const { nodes, edges } = store.agentGraph();
  const questions = new Map(store.openQuestions().map((q) => [q.task_id, q.body]));
  const polls = new Map(store.openPolls().map((p) => [p.task_id, p]));
  const projects = new Map(store.projects().map((p) => [p.id, p.name]));
  const tasks = new Map<string, Task>();
  const taskOf = (id: string) => { let t = tasks.get(id); if (!t) { t = store.get(id); tasks.set(id, t); } return t; };
  return {
    edges,
    nodes: nodes.map((s) => {
      const t = taskOf(s.task_id);
      const live = s.status !== "exited";
      const poll = live ? polls.get(s.task_id) : undefined;
      return {
        ...s,
        project_id: t.project_id, project: t.project_id ? projects.get(t.project_id) ?? null : null,
        task_title: t.title, task_status: t.status,
        question: live ? questions.get(s.task_id) ?? null : null,
        poll: poll ? { question: poll.question, options: poll.options } : null,
        ...lastActivity(s.id),
      };
    }),
  };
};
