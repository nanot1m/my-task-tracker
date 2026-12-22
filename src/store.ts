import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./store/schema.js";
import { ProjectStore } from "./store/projects.js";
import { CanvasStore } from "./store/canvas.js";
import { TaskStore } from "./store/tasks.js";
import { TaskTree } from "./store/tree.js";
import { SchedulingQueue } from "./store/scheduling.js";
import { PullRequestStore } from "./store/pull-requests.js";
import { PollStore } from "./store/polls.js";
import { SessionStore } from "./store/sessions.js";
import { WorkflowStore, type WorkflowInput } from "./store/workflows.js";
import { SkillStore, type SkillInput } from "./store/skills.js";
import { WorkflowRunStore } from "./store/runs.js";
import { board } from "./store/board.js";
import { HookStore, type HookTriggerRef } from "./store/hooks.js";
import type { TaskHook } from "./hooks.js";
import type {
  Agent, AgentGraph, BoardTask, CachedPrStatus, Canvas, CanvasDocument, ChatSession, CreateInput, Event, ExitReason, GitEvent,
  Limits, MergeDecision, Poll, Project, ProjectSkill, PrStatus, RunView, Session, SessionStatus, Status, StepResult, StepStatus, Task, Workflow, WorkflowRun, WorkflowStep, WorkflowVersion,
} from "./store/types.js";
import type { Artifact } from "./store/pull-requests.js";

export * from "./store/types.js";
export type { WorkflowInput } from "./store/workflows.js";
export { normalizeUrl, mergeBody, WAITING_REASON, isWaiting, parseMerge, isPullRequest } from "./store/pull-requests.js";

// One class fronts every concern so callers and tests keep a single Store API; each method delegates to its module.
export class Store {
  private db: DatabaseSync;
  private projectStore: ProjectStore;
  private canvasStore: CanvasStore;
  private tasks: TaskStore;
  private hierarchy: TaskTree;
  private queue: SchedulingQueue;
  private prs: PullRequestStore;
  private pollStore: PollStore;
  private sessionStore: SessionStore;
  private workflowStore: WorkflowStore;
  private skillStore: SkillStore;
  private runStore: WorkflowRunStore;
  private hookStore: HookStore;

  constructor(path: string) {
    this.db = openDatabase(path);
    this.projectStore = new ProjectStore(this.db, this);
    this.canvasStore = new CanvasStore(this.db, this);
    this.tasks = new TaskStore(this.db, this);
    this.hierarchy = new TaskTree(this.db, this);
    this.queue = new SchedulingQueue(this.db, this);
    this.prs = new PullRequestStore(this.db, this);
    this.pollStore = new PollStore(this.db, this);
    this.sessionStore = new SessionStore(this.db, this);
    this.workflowStore = new WorkflowStore(this.db, this);
    this.skillStore = new SkillStore(this.db, this);
    this.runStore = new WorkflowRunStore(this.db, this);
    this.hookStore = new HookStore(this.db, this);
  }

  close() {
    this.db.close();
  }

  dataVersion(): number {
    return Number((this.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version);
  }

  board(): BoardTask[] { return board(this.db, this); }

  addProject(name: string, path: string): Project { return this.projectStore.addProject(name, path); }
  projects(): Project[] { return this.projectStore.projects(); }
  getProject(id: string): Project { return this.projectStore.getProject(id); }
  findProject(ref: string): Project | null { return this.projectStore.findProject(ref); }
  setAutoMerge(id: string, on: boolean): Project { return this.projectStore.setAutoMerge(id, on); }
  setAutoResolve(id: string, on: boolean): Project { return this.projectStore.setAutoResolve(id, on); }
  setReserveChatSlot(id: string, on: boolean): Project { return this.projectStore.setReserveChatSlot(id, on); }
  setAutoUpdateMain(id: string, on: boolean): Project { return this.projectStore.setAutoUpdateMain(id, on); }
  setPath(id: string, path: string): Project { return this.projectStore.setPath(id, path); }
  setUpdateCommand(id: string, command: string | null): Project { return this.projectStore.setUpdateCommand(id, command); }
  setCodexModel(id: string, model: string | null): Project { return this.projectStore.setCodexModel(id, model); }
  limits(defaults: Limits): Limits { return this.projectStore.limits(defaults); }
  setLimits(patch: Partial<Record<keyof Limits, unknown>>, defaults: Limits): Limits { return this.projectStore.setLimits(patch, defaults); }
  setting(key: string): string | null { return this.projectStore.setting(key); }
  setSetting(key: string, value: string | null) { this.projectStore.setSetting(key, value); }
  resolveProject(ref: string): Project { return this.projectStore.resolveProject(ref); }
  logGitAction(projectId: string, actor: string, action: string, body: string, ok: boolean): void { return this.projectStore.logGitAction(projectId, actor, action, body, ok); }
  gitEvents(projectId: string, limit = 50): GitEvent[] { return this.projectStore.gitEvents(projectId, limit); }
  projectSkills(projectId: string): ProjectSkill[] { return this.skillStore.projectSkills(projectId); }
  getProjectSkill(id: string): ProjectSkill { return this.skillStore.getProjectSkill(id); }
  createSkill(projectId: string, input: SkillInput): ProjectSkill { return this.skillStore.createSkill(projectId, input); }
  updateSkill(id: string, input: SkillInput): ProjectSkill { return this.skillStore.updateSkill(id, input); }
  deleteSkill(id: string): void { return this.skillStore.deleteSkill(id); }
  enabledSkills(projectId: string): string[] { return this.skillStore.enabledSkills(projectId); }
  setSkillEnabled(projectId: string, skillId: string, on: boolean): string[] { return this.skillStore.setSkillEnabled(projectId, skillId, on); }
  getCanvas(projectId: string): Canvas { return this.canvasStore.getCanvas(projectId); }
  putCanvas(projectId: string, document: CanvasDocument): Canvas { return this.canvasStore.putCanvas(projectId, document); }
  chatSession(projectId: string): ChatSession | null { return this.canvasStore.chatSession(projectId); }
  setChatSession(projectId: string, session: ChatSession) { return this.canvasStore.setChatSession(projectId, session); }
  appendChatEvent(projectId: string, sessionId: string, event: unknown) { return this.canvasStore.appendChatEvent(projectId, sessionId, event); }
  chatHistory(projectId: string, sessionId: string): unknown[] { return this.canvasStore.chatHistory(projectId, sessionId); }
  get(id: string): Task { return this.tasks.get(id); }
  autoMerge(task: Task): boolean { return this.tasks.autoMerge(task); }
  setTaskAutoMerge(actor: string, id: string, on: boolean): Task { return this.tasks.setTaskAutoMerge(actor, id, on); }
  agentModel(task: Task): { agent: Agent | null; model: string | null } { return this.tasks.agentModel(task); }
  setAgentModel(actor: string, id: string, agent: Agent | null, model: string | null, subtasks = false): Task { return this.tasks.setAgentModel(actor, id, agent, model, subtasks); }
  list(filter: { status?: Status; assignee?: string; parent_id?: string | null; project_id?: string } = {}): Task[] { return this.tasks.list(filter); }
  bySource(projectId: string, sourceIds?: string[]): Map<string, Task> { return this.tasks.bySource(projectId, sourceIds); }
  events(taskId: string): Event[] { return this.tasks.events(taskId); }
  eventsAfter(id: number): Event[] { return this.tasks.eventsAfter(id); }
  lastEventId(): number { return this.tasks.lastEventId(); }
  create(actor: string, input: CreateInput): Task { return this.tasks.create(actor, input); }
  claim(actor: string, id: string): Task { return this.tasks.claim(actor, id); }
  release(actor: string, id: string): Task { return this.tasks.release(actor, id); }
  unassign(actor: string, id: string): Task { return this.tasks.unassign(actor, id); }
  update(actor: string, id: string, message: string): Task { return this.tasks.update(actor, id, message); }
  setStatus(actor: string, id: string, status: Status, message?: string, source?: "merge", cascade = true): Task & { moved?: string[] } { return this.tasks.setStatus(actor, id, status, message, source, cascade); }
  move(actor: string, id: string, target: { status?: Status; before?: string | null }, cascade = true): Task & { moved?: string[] } { return this.tasks.move(actor, id, target, cascade); }
  message(actor: string, id: string, text: string): number { return this.tasks.message(actor, id, text); }
  deleteMessage(taskId: string, eventId: number): void { return this.tasks.deleteMessage(taskId, eventId); }
  needsHuman(actor: string, id: string, question: string): Task { return this.tasks.needsHuman(actor, id, question); }
  answer(actor: string, id: string, message: string): Task { return this.tasks.answer(actor, id, message); }
  openQuestions(): Event[] { return this.tasks.openQuestions(); }
  ready(id: string): boolean { return this.hierarchy.ready(id); }
  unmetDependencies(id: string): string[] { return this.hierarchy.unmetDependencies(id); }
  dependencies(id: string): string[] { return this.hierarchy.dependencies(id); }
  setDependencies(actor: string, id: string, dependsOn: string[]): Task { return this.hierarchy.setDependencies(actor, id, dependsOn); }
  unfinishedChildren(id: string): Task[] { return this.hierarchy.unfinishedChildren(id); }
  rootOf(id: string): string { return this.hierarchy.rootOf(id); }
  subtree(id: string): Task[] { return this.hierarchy.subtree(id); }
  assertDeletable(id: string): Task[] { return this.hierarchy.assertDeletable(id); }
  delete(actor: string, id: string, notes: string[] = []): { deleted: string[] } { return this.hierarchy.delete(actor, id, notes); }
  tree(rootId?: string): (Task & { children: Task[] })[] { return this.hierarchy.tree(rootId); }
  queued(): Task[] { return this.queue.queued(); }
  scheduling(id: string) { return this.queue.scheduling(id); }
  enqueue(actor: string, id: string, automatic: boolean, options: { agent?: Agent; model?: string; parent?: string | null }) { return this.queue.enqueue(actor, id, automatic, options); }
  dequeue(actor: string, id: string): Task { return this.queue.dequeue(actor, id); }
  humanReady(id: string): boolean { return this.queue.humanReady(id); }
  pickup(id: string): boolean { return this.queue.pickup(id); }
  reserveLaunch(id: string, options: object = {}): boolean { return this.queue.reserveLaunch(id, options); }
  recordMerge(actor: string, id: string, decision: MergeDecision): Task { return this.prs.recordMerge(actor, id, decision); }
  recordConflict(actor: string, id: string, body: string): Task { return this.prs.recordConflict(actor, id, body); }
  lastConflictEvent(id: string): Event | null { return this.prs.lastConflictEvent(id); }
  autoResolveAttempts(id: string, url: string, base: string | null = null): { count: number; lastBase: string | null; triggered: boolean; retry: boolean } { return this.prs.autoResolveAttempts(id, url, base); }
  requestResolveRetry(actor: string, id: string): Task { return this.prs.requestResolveRetry(actor, id); }
  autoMergeCandidates(): { task: Task; url: string }[] { return this.prs.autoMergeCandidates(); }
  lastMerge(id: string): MergeDecision | null { return this.prs.lastMerge(id); }
  manuallyDone(id: string): boolean { return this.prs.manuallyDone(id); }
  addArtifact(actor: string, id: string, url: string, label?: string): Task { return this.prs.addArtifact(actor, id, url, label); }
  removeArtifact(actor: string, id: string, url: string): Task { return this.prs.removeArtifact(actor, id, url); }
  artifactAddedAt(id: string, url: string): string { return this.prs.artifactAddedAt(id, url); }
  artifacts(id: string): Artifact[] { return this.prs.artifacts(id); }
  putPrStatus(url: string, status: PrStatus): CachedPrStatus { return this.prs.putPrStatus(url, status); }
  prStatuses(): Map<string, CachedPrStatus> { return this.prs.prStatuses(); }
  pullRequests(): { url: string; task: Task }[] { return this.prs.pullRequests(); }
  awaitingMerge(id: string): boolean { return this.prs.awaitingMerge(id); }
  pullRequest(id: string): string | null { return this.prs.pullRequest(id); }
  createPoll(actor: string, taskId: string, question: string, options: string[], multi = false): Poll { return this.pollStore.createPoll(actor, taskId, question, options, multi); }
  getPoll(id: string): Poll { return this.pollStore.getPoll(id); }
  polls(taskId: string): Poll[] { return this.pollStore.polls(taskId); }
  openPoll(taskId: string): Poll | null { return this.pollStore.openPoll(taskId); }
  vote(voter: string, pollId: string, options: number[]): Poll { return this.pollStore.vote(voter, pollId, options); }
  closePoll(actor: string, pollId: string): Poll { return this.pollStore.closePoll(actor, pollId); }
  openPolls(): Poll[] { return this.pollStore.openPolls(); }
  sessionsForTask(taskId: string): Session[] { return this.sessionStore.sessionsForTask(taskId); }
  createSession(taskId: string, cwd: string, opts: { parentId?: string | null; agent?: Agent; model?: string | null; conversationId?: string | null; actor?: string; resolving?: boolean } = {}): Session { return this.sessionStore.createSession(taskId, cwd, opts); }
  agentGraph(): AgentGraph { return this.sessionStore.agentGraph(); }
  getSession(id: string): Session { return this.sessionStore.getSession(id); }
  findSession(id: string): Session | null { return this.sessionStore.findSession(id); }
  activeSessions(): Session[] { return this.sessionStore.activeSessions(); }
  setSessionCwd(id: string, cwd: string) { return this.sessionStore.setSessionCwd(id, cwd); }
  setSessionPid(id: string, pid: number, logPath: string | null = null) { return this.sessionStore.setSessionPid(id, pid, logPath); }
  setSessionStatus(id: string, status: SessionStatus, exitCode?: number | null, reason?: ExitReason): Session { return this.sessionStore.setSessionStatus(id, status, exitCode, reason); }
  workflows(projectId: string): Workflow[] { return this.workflowStore.workflows(projectId); }
  getWorkflow(id: string, version?: number): Workflow { return this.workflowStore.getWorkflow(id, version); }
  workflowVersions(id: string): WorkflowVersion[] { return this.workflowStore.workflowVersions(id); }
  createWorkflow(actor: string, projectId: string, input: WorkflowInput): Workflow { return this.workflowStore.createWorkflow(actor, projectId, input); }
  saveWorkflow(actor: string, id: string, input: WorkflowInput): Workflow { return this.workflowStore.saveWorkflow(actor, id, input); }
  duplicateWorkflow(actor: string, id: string, name?: string): Workflow { return this.workflowStore.duplicateWorkflow(actor, id, name); }
  deleteWorkflow(id: string): { deleted: string; detached_tasks: number } { return this.workflowStore.deleteWorkflow(id); }
  setDefaultWorkflow(projectId: string, workflowId: string | null): Project { return this.workflowStore.setDefaultWorkflow(projectId, workflowId); }
  setTaskWorkflow(actor: string, taskId: string, workflowId: string | null): Task { return this.workflowStore.setTaskWorkflow(actor, taskId, workflowId); }
  workflowForTask(task: Task): Workflow | null { return this.workflowStore.workflowForTask(task); }
  createRun(actor: string, taskId: string, workflow: Workflow, options: WorkflowRun["options"] = {}): WorkflowRun { return this.runStore.createRun(actor, taskId, workflow, options); }
  getRun(id: string): WorkflowRun { return this.runStore.getRun(id); }
  activeRun(taskId: string): WorkflowRun | null { return this.runStore.activeRun(taskId); }
  latestRun(taskId: string): WorkflowRun | null { return this.runStore.latestRun(taskId); }
  activeRuns(): WorkflowRun[] { return this.runStore.activeRuns(); }
  runViews(): Map<string, RunView> { return this.runStore.runViews(); }
  runView(id: string): RunView { return this.runStore.runView(id); }
  updateRun(id: string, patch: Partial<Pick<WorkflowRun, "status" | "current" | "iterations" | "outputs" | "message">>): WorkflowRun { return this.runStore.updateRun(id, patch); }
  steps(runId: string): WorkflowStep[] { return this.runStore.steps(runId); }
  openStep(runId: string): WorkflowStep | null { return this.runStore.openStep(runId); }
  getStep(id: number): WorkflowStep { return this.runStore.getStep(id); }
  startStep(run: WorkflowRun, node: { id: string; type: string; label?: string }, status: StepStatus, sessionId: string | null = null): WorkflowStep { return this.runStore.startStep(run, node, status, sessionId); }
  updateStep(id: number, patch: Partial<Pick<WorkflowStep, "status" | "session_id" | "outcome" | "detail">>): WorkflowStep { return this.runStore.updateStep(id, patch); }
  finishStep(id: number, status: Extract<StepStatus, "done" | "failed" | "skipped">, result: StepResult): WorkflowStep { return this.runStore.finishStep(id, status, result); }
  reportStepOutcome(actor: string, taskId: string, outcome: string, summary?: string): WorkflowStep { return this.runStore.reportStepOutcome(actor, taskId, outcome, summary); }
  logStep(actor: string, taskId: string, body: string): void { return this.runStore.logStep(actor, taskId, body); }
  setHooks(actor: string, id: string, hooks: TaskHook[]): Task { return this.hookStore.setHooks(actor, id, hooks); }
  pendingHookTriggers(taskId?: string): HookTriggerRef[] { return this.hookStore.pendingHookTriggers(taskId); }
  claimHookRun(key: string): boolean { return this.hookStore.claimHookRun(key); }
  logHook(taskId: string, body: string): void { return this.hookStore.logHook(taskId, body); }
}
