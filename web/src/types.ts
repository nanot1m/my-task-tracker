import type { Agent } from "./AgentModelPicker";
import type { TaskHook } from "../../src/hooks";

export type Status = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "cancelled";
export type TaskType = "task" | "issue" | "jira";
export interface Task {
  id: string;
  title: string;
  description: string;
  type?: TaskType;
  source_url?: string | null;
  source_id?: string | null;
  status: Status;
  project_id: string | null;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  position: number;
  auto_merge: boolean | null;
  auto_merge_effective: boolean;
  agent: Agent | null;
  model: string | null;
  agent_effective: Agent | null;
  model_effective: string | null;
  workflow_id: string | null;
  hooks: TaskHook[];
  updated_at: string;
  artifacts: Artifact[];
  merge: { outcome: "merged" | "skipped" | "failed"; auto: boolean; reason: string | null; url: string } | null;
  question: string | null;
  poll: Poll | null;
  session: { started_at: string; ended_at: string | null; id: string; agent: Agent; model: string | null; status: "running" | "paused" | "exited"; exit_code: number | null; exit_reason: string | null; resolving: 0 | 1 } | null;
  waiting: boolean;
  next_in_line: boolean;
  slot: string | null;
  pickup: string | null;
  depends_on: string[];
  blocked_by: string[];
  conflict_resolution: "resolving" | "manual" | null;
  workflow_run?: WorkflowRun | null;
}
export interface WorkflowStep {
  id: number; node: string; type: string; label: string; attempt: number; session_id: string | null;
  status: "running" | "waiting" | "done" | "failed" | "skipped"; outcome: string | null; detail: string | null; started_at: string; ended_at: string | null;
}
export interface WorkflowRun {
  id: string; workflow_name: string; version: number; status: "running" | "waiting" | "done" | "failed" | "cancelled"; current: string | null; message: string | null;
  iterations: Record<string, number>; started_at: string; ended_at: string | null;
  document: { entry: string; nodes: { id: string; type: string; label?: string }[]; edges: { id: string; from: string; to: string; label?: string }[] };
  steps: WorkflowStep[];
}
export interface PrStatus {
  state: "open" | "draft" | "merged" | "closed";
  checks: { state: "none" | "pending" | "passing" | "failing"; total: number; pending: number; failed: number };
  review: "none" | "approved" | "changes_requested" | "review_required";
  mergeability: "unknown" | "clean" | "conflicts" | "blocked";
  error: string | null;
  fetched_at: string;
}
export interface Artifact { conflicts?: boolean; label: string | null; url: string; actor: string; created_at: string; pr: PrStatus | null }
export interface LogLine { kind: "text" | "tool" | "result" | "stderr"; text: string }
export interface ConversationItem { id?: string; kind?: string; role: "user" | "agent" | "tool" | "system" | "queued"; text: string; at: string; actor: string; poll?: Poll }
export interface Poll {
  id: string;
  task_id: string;
  question: string;
  options: string[];
  multi: boolean;
  status: "open" | "closed";
  votes: { voter: string; option: number }[];
  result: string | null;
}
export interface Run { id: string; agent: Agent; status: string; started_at: string }
export interface Changes { branch: string; url: string | null; base?: string; diff?: string; error?: string }
export interface Limits { max_sessions: number; max_per_goal: number; max_resolvers: number }
export interface DetailFocus { id: string; tab: "Activity" | "Logs"; run?: string }
export type PickEvent = Pick<React.MouseEvent, "shiftKey" | "metaKey" | "ctrlKey">;
export interface CleanupItem { kind: "worktree" | "branch" | "stale"; name: string; path: string | null; size: number | null; task_id: string | null; reason: string }
export interface Issue {
  number: number; title: string; body: string; state: "open" | "closed"; url: string; author: string;
  labels: string[]; assignees: string[]; milestone: string | null; created_at: string; updated_at: string; task_id: string | null;
}
export interface ImportResult { repo: string; created: { id: string }[]; skipped: { number: number; task_id: string }[] }
export interface JiraIssue {
  key: string; summary: string; description: string; type: string; type_icon: string | null; status: string; status_category: "new" | "indeterminate" | "done";
  priority: string | null; assignee: string | null; reporter: string | null; labels: string[]; sprint: string | null; url: string; created_at: string; updated_at: string; task_id: string | null;
}
export interface JiraImportResult { site: string; jql: string; created: { id: string }[]; skipped: { key: string; task_id: string }[] }
export interface SweepResult { removed: string[]; patches: string[]; errors: string[]; summary: string }
