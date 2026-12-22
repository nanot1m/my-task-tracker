import type { WorkflowDocument } from "../workflow.js";
import type { TaskHook } from "../hooks.js";

export const STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export const EVENT_KINDS = ["manual_done", "created", "claimed", "released", "status", "update", "artifact", "artifact_removed", "needs_human", "poll", "answer", "message", "merge", "conflict", "step", "hook"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const MAX_DEPTH = 4;

export const TASK_TYPES = ["task", "issue", "jira"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export interface Project {
  id: string;
  name: string;
  path: string;
  auto_merge: boolean;
  auto_resolve: boolean;
  reserve_chat_slot: boolean;
  auto_update_main: boolean;
  update_command: string | null;
  codex_model: string | null;
  default_workflow_id: string | null;
  created_at: string;
}

export interface Workflow {
  id: string;
  project_id: string;
  name: string;
  description: string;
  version: number;
  document: WorkflowDocument;
  created_at: string;
  updated_at: string;
}

export interface WorkflowVersion { workflow_id: string; version: number; actor: string; created_at: string }

export const RUN_STATUSES = ["running", "waiting", "done", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const STEP_STATUSES = ["running", "waiting", "done", "failed", "skipped"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

// ok is the step's own verdict (exit code, agent outcome); outcome is the agent- or runner-reported label edges branch on.
export interface StepResult { ok: boolean; outcome: string | null; exit_code: number | null; detail: string | null }

export interface RunOutputs { tests_passed?: boolean; answer?: string; pr_mergeable?: boolean; outcome?: string }

export interface WorkflowRun {
  id: string;
  task_id: string;
  workflow_id: string;
  workflow_name: string;
  version: number;
  document: WorkflowDocument;
  actor: string;
  options: { agent?: Agent; model?: string };
  status: RunStatus;
  current: string | null;
  iterations: Record<string, number>;
  outputs: RunOutputs;
  message: string | null;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
}

export interface WorkflowStep {
  id: number;
  run_id: string;
  task_id: string;
  node: string;
  type: string;
  label: string;
  attempt: number;
  session_id: string | null;
  status: StepStatus;
  outcome: string | null;
  detail: string | null;
  result: StepResult | null;
  started_at: string;
  ended_at: string | null;
}

export interface RunView extends WorkflowRun { steps: WorkflowStep[] }

export interface ProjectSkill {
  id: string;
  project_id: string;
  name: string;
  description: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export type CanvasDocument = Record<string, unknown>;

export interface Canvas {
  project_id: string;
  document: CanvasDocument;
  updated_at: string | null;
}

export const ACCESS_MODES = ["default", "read", "plan", "manage", "shell"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];
export interface Planner { agent: Agent; model: string; access?: AccessMode }
export interface ChatSession { session_id: string; started: boolean; planner?: Planner & { thread: string } }

export interface Task {
  id: string;
  title: string;
  description: string;
  type: TaskType;
  // Where an imported task came from; source_id (e.g. owner/repo#12) deduplicates re-imports.
  source_url: string | null;
  source_id: string | null;
  status: Status;
  project_id: string | null;
  parent_id: string | null;
  depth: number;
  created_by: string;
  assignee: string | null;
  last_update: string | null;
  position: number;
  // null inherits the project toggle; see Store.autoMerge.
  auto_merge: boolean | null;
  // null falls back to the project default workflow; see Store.workflowForTask.
  workflow_id: string | null;
  // null inherits the nearest ancestor's choice; see Store.agentModel.
  agent: Agent | null;
  model: string | null;
  hooks: TaskHook[];
  created_at: string;
  updated_at: string;
}

export interface Event {
  id: number;
  task_id: string;
  actor: string;
  kind: EventKind;
  body: string;
  created_at: string;
}

export interface GitEvent {
  id: number;
  project_id: string;
  actor: string;
  action: string;
  body: string;
  ok: boolean;
  created_at: string;
}

export type InitialStatus = "backlog" | "todo";

export interface CreateInput {
  depends_on?: string[];
  status?: InitialStatus;
  title: string;
  description?: string;
  type?: TaskType;
  source_url?: string;
  source_id?: string;
  project?: string | null;
  parent_id?: string | null;
  assignee?: string | null;
  auto_merge?: boolean;
  agent?: Agent;
  model?: string;
  hooks?: TaskHook[];
}

export const AGENTS = ["claude", "codex"] as const;
export type Agent = (typeof AGENTS)[number];

export const SESSION_STATUSES = ["running", "paused", "exited"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
// null on an exited session means the reason was never recorded, not that it failed.
export const EXIT_REASONS = ["completed", "failed", "startup_failed", "stopped", "killed", "lost"] as const;
export type ExitReason = (typeof EXIT_REASONS)[number];

export interface Session {
  id: string;
  task_id: string;
  parent_id: string | null;
  agent: Agent;
  model: string | null;
  conversation_id: string | null;
  actor: string;
  pid: number | null;
  status: SessionStatus;
  cwd: string;
  exit_code: number | null;
  exit_reason: ExitReason | null;
  started_at: string;
  ended_at: string | null;
  resolving: 0 | 1;
  log_path: string | null;
}

export interface AgentGraph {
  nodes: Session[];
  edges: { from: string; to: string }[];
}

export interface Poll {
  id: string;
  task_id: string;
  actor: string;
  question: string;
  options: string[];
  multi: boolean;
  status: "open" | "closed";
  votes: { voter: string; option: number }[];
  result: string | null;
  created_at: string;
  closed_at: string | null;
}

export type MergeOutcome = "merged" | "skipped" | "failed";
export interface MergeDecision { outcome: MergeOutcome; auto: boolean; reason: string | null; url: string }

export type PrState = "open" | "draft" | "merged" | "closed";
export type ChecksState = "none" | "pending" | "passing" | "failing";
export type ReviewState = "none" | "approved" | "changes_requested" | "review_required";
export type Mergeability = "unknown" | "clean" | "conflicts" | "blocked";
export interface PrStatus {
  state: PrState;
  checks: { state: ChecksState; total: number; pending: number; failed: number };
  review: ReviewState;
  mergeability: Mergeability;
  base_oid?: string | null;
  created_at?: string | null;
  error: string | null;
}
export interface CachedPrStatus extends PrStatus { fetched_at: string }

export interface BoardTask extends Task {
  depends_on: string[];
  blocked_by: string[];
  auto_merge_effective: boolean;
  // Nearest explicit selection up the parent chain; null when none is set.
  agent_effective: Agent | null;
  model_effective: string | null;
  artifacts: { label: string | null; url: string; actor: string; created_at: string; pr: CachedPrStatus | null; conflicts?: boolean }[];
  merge: MergeDecision | null;
  question: string | null;
  poll: Poll | null;
  session: Session | null;
  conflict_resolution: "resolving" | "manual" | null;
  workflow_run: RunView | null;
}

export const MAX_AUTO_RESOLVE_ATTEMPTS = 2;

export interface Limits { max_sessions: number; max_per_goal: number; max_resolvers: number }
export const LIMIT_KEYS: (keyof Limits)[] = ["max_sessions", "max_per_goal", "max_resolvers"];
export const LIMIT_RANGE = { min: 1, max: 20 };

export class StoreError extends Error {}
