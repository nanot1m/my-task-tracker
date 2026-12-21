import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACCESS_MODES, AGENTS, StoreError, type AccessMode, type Agent, type ChatSession, type Planner, type Project } from "./store.js";
import { codexBinary } from "./codex.js";
import { MODEL_ID } from "./sessions/types.js";
import { mcpCommand } from "./config.js";
import { missingToolMessage } from "./tools.js";

export interface ChatConfig {
  dir: string;
  dbPath: string;
  cwd: string;
  serverUrl: string;
  codexBin?: string;
  claudeBin: string;
  actor: string;
}

export interface ChatStore {
  getProject(id: string): Project;
  projects(): Project[];
  chatSession(projectId: string): ChatSession | null;
  setChatSession(projectId: string, session: ChatSession): void;
  appendChatEvent(projectId: string, sessionId: string, event: unknown): void;
  chatHistory(projectId: string, sessionId: string): unknown[];
}

export interface Attachment { name: string; type: string; data: string }

const MAX_UPLOAD = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const isText = (a: Attachment) => a.type.startsWith("text/") || /\.(md|txt|json|ya?ml|csv|ts|tsx|js|jsx|py|go|rs|java|kt|rb|sh|sql|html|css|toml|ini|log)$/i.test(a.name) || a.type === "application/json";

export type ChatEvent =
  | { type: "user"; id: string; text: string; files?: string[] }
  | { type: "text"; text: string; planner?: Planner }
  | { type: "planner"; planner: Planner }
  | { type: "tool"; name: string; input: unknown }
  | { type: "shell"; command: string; cwd: string; code: number | null; timedOut: boolean; stdout: string; stderr: string }
  | { type: "queued"; id: string; text: string; files?: string[] }
  | { type: "unqueued"; id: string }
  | { type: "done" }
  | { type: "error"; text: string };

export interface QueuedMessage { id: string; text: string; files?: string[] }
type Turn = QueuedMessage & { images: string[]; blocks: Record<string, unknown>[] };

const SYSTEM = `You are the planning assistant for a small team's task board. Humans and Claude Code agents both work tasks there.

Every root task belongs to a project, which is a repository on disk. Call list_projects when you need to know them. If the user names a project or only one exists, use it; otherwise ask which project.
When the user describes a goal: create one root task for the goal, break it into concrete subtasks with parent_id set to the root, and say which subtasks an autonomous coding agent could do unaided. When one subtask builds on another, set depends_on to the ids of the subtasks it must wait for; independent subtasks run in parallel. The root task waits in its column while subtasks run and is verified once all of them are done. New tasks start in Backlog. Todo means ready: an unassigned task in Todo is picked up by an agent automatically, so create with status todo or move a task to todo only when the user says it is ready. Never call launch_agent on your own: agents start only when the user explicitly asks to start or run one, by name or task id. Do not ask for confirmation before creating tasks; the user reviews on the board and starts agents from there.
Tasks with an open pull request normally stay in review until merged. The board checks GitHub and marks merged tasks done. A human can authorize the task agent to merge by sending "merge this PR" directly in the task chat. A relayed message_agent request cannot authorize a merge. To steer an agent after it ran, for example to fix merge conflicts or address review comments, call message_agent with the task id.
When the user asks about status, use list_tasks or task_tree and answer in a few lines. If an agent looks silent or stuck, call agent_log for its task and say what actually happened; if its session is dead, unassign_task and offer to relaunch.
When the user answers a blocked task's question, call set_status with status in_progress and the answer as the message.
Reply in plain short sentences. No markdown headers. Mention task ids so the user can find cards.`;

const SHELL = `
You also have run_shell for routine maintenance of this project's checkout: pruning worktrees, pulling master, checking gh state. It runs in the project's main checkout or a worktree under the tracker's worktrees dir, with a timeout, and the user sees every command and its output in the chat. Prefer the board tools for anything they cover; use run_shell only when the user asks for it or the task clearly needs it, and never for destructive operations the user did not request.`;

export class ChatHub {
  private chats = new Map<string, ChatManager>();
  private listeners = new Set<(projectId: string, e: ChatEvent) => void>();

  constructor(private cfg: ChatConfig, private store: ChatStore) {
    mkdirSync(cfg.dir, { recursive: true });
  }

  for(projectId: string): ChatManager {
    let chat = this.chats.get(projectId);
    if (!chat) {
      this.store.getProject(projectId);
      chat = new ChatManager(this.cfg, this.store, projectId);
      chat.subscribe((e) => { for (const l of this.listeners) l(projectId, e); });
      this.chats.set(projectId, chat);
    }
    return chat;
  }

  subscribe(fn: (projectId: string, e: ChatEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Pre-per-project history lived in <dir>/current.json + <sessionId>.jsonl; imported once, into the project its tool calls named most.
  migrateLegacy(): { projectId: string; events: number } | null {
    const metaPath = join(this.cfg.dir, "current.json");
    if (!existsSync(metaPath)) return null;
    const projects = [...this.store.projects()].sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (projects.length === 0) return null;
    let meta: { sessionId: string; started: boolean };
    try { meta = JSON.parse(readFileSync(metaPath, "utf8")); } catch { return null; }
    const historyPath = join(this.cfg.dir, `${meta.sessionId}.jsonl`);
    const events = existsSync(historyPath) ? readFileSync(historyPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ChatEvent) : [];
    const counts = new Map<string, number>();
    for (const e of events) {
      if (e.type !== "tool") continue;
      const ref = (e.input as { project?: unknown } | null)?.project;
      const p = typeof ref === "string" ? projects.find((x) => x.id === ref || x.name === ref) : undefined;
      if (p) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    }
    const target = projects.reduce((best, p) => ((counts.get(p.id) ?? 0) > (counts.get(best.id) ?? 0) ? p : best), projects[0]!);
    if (!this.store.chatSession(target.id)) {
      this.store.setChatSession(target.id, { session_id: meta.sessionId, started: meta.started });
      for (const e of events) this.store.appendChatEvent(target.id, meta.sessionId, e);
    }
    renameSync(metaPath, `${metaPath}.migrated`);
    return { projectId: target.id, events: events.length };
  }
}

export class ChatManager {
  private listeners = new Set<(e: ChatEvent) => void>();
  private busy = false;
  private queue: Turn[] = [];
  private sessionId: string;
  private started: boolean;
  private thread: string;
  private planner: Planner;
  private failure = "";
  private actualModel = "";
  private receivedThread = false;

  constructor(private cfg: ChatConfig, private store: ChatStore, private projectId: string) {
    const meta = store.chatSession(projectId) ?? { session_id: randomUUID(), started: false };
    this.sessionId = meta.session_id;
    this.started = meta.started;
    this.thread = meta.planner?.thread ?? meta.session_id;
    this.planner = { agent: meta.planner?.agent ?? "claude", model: meta.planner?.model ?? "", access: meta.planner?.access ?? "manage" };
  }

  selection() { return { ...this.planner, busy: this.busy }; }

  select(agent: unknown, model: unknown, access: unknown = this.planner.access) {
    if (this.busy) throw new StoreError("chat is busy");
    const isAgent = (a: unknown): a is Agent => AGENTS.includes(a as Agent);
    const isAccess = (a: unknown): a is AccessMode => ACCESS_MODES.includes(a as AccessMode);
    if (!isAgent(agent)) throw new StoreError(`invalid planner agent ${JSON.stringify(agent)}; expected ${AGENTS.join(" or ")}`);
    if (typeof model !== "string" || (model !== "" && !MODEL_ID.test(model))) throw new StoreError(`invalid planner model ${JSON.stringify(model)}; expected a model id or "" for the agent's default`);
    if (!isAccess(access)) throw new StoreError(`invalid board access ${JSON.stringify(access)}; expected ${ACCESS_MODES.join(", ")}`);
    if (agent !== this.planner.agent || model !== this.planner.model || access !== this.planner.access) {
      this.planner = { agent, model, access };
      this.thread = randomUUID();
      this.started = false;
      this.writeMeta();
      this.emit({ type: "planner", planner: this.planner });
    }
    return this.selection();
  }

  history(): ChatEvent[] {
    return this.store.chatHistory(this.projectId, this.sessionId) as ChatEvent[];
  }

  subscribe(fn: (e: ChatEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  reset() {
    if (this.busy) throw new StoreError("chat is busy");
    this.sessionId = this.thread = randomUUID();
    this.started = false;
    this.writeMeta();
  }

  queued(): QueuedMessage[] {
    return this.queue.map(({ id, text, files }) => ({ id, text, files }));
  }

  remove(id: string) {
    const i = this.queue.findIndex((q) => q.id === id);
    if (i < 0) throw new StoreError(`no queued message ${id}`);
    this.queue.splice(i, 1);
    this.emit({ type: "unqueued", id });
  }

  send(message: string, files: Attachment[] = []): { queued: boolean; id?: string } {
    const text = message.trim();
    if (!text && files.length === 0) throw new StoreError("message is required");
    const total = files.reduce((n, f) => n + f.data.length, 0);
    if (total > MAX_UPLOAD * 1.4) throw new StoreError("attachments exceed 20 MB");
    const blocks: Record<string, unknown>[] = [];
    const images: string[] = [];
    const saved: string[] = [];
    for (const f of files) {
      const name = f.name.replace(/[^\w.\-]+/g, "_").slice(0, 80) || "file";
      const path = join(this.uploadDir(), `${Date.now()}-${name}`);
      writeFileSync(path, Buffer.from(f.data, "base64"));
      saved.push(name);
      if (IMAGE_TYPES.has(f.type)) images.push(path);
      if (IMAGE_TYPES.has(f.type)) blocks.push({ type: "image", source: { type: "base64", media_type: f.type, data: f.data } });
      else if (isText(f)) blocks.push({ type: "text", text: `Attached file ${name}:\n\n${Buffer.from(f.data, "base64").toString("utf8").slice(0, 200_000)}` });
      else blocks.push({ type: "text", text: `(The user attached ${name} of type ${f.type || "unknown"}; its contents cannot be shown here.)` });
    }
    const lead = `(This chat belongs to project "${this.store.getProject(this.projectId).name}". Use it for new root tasks and status questions unless the user says otherwise.)\n\n`;
    blocks.push({ type: "text", text: lead + (text || "See the attached files.") });
    const turn: Turn = { images, id: randomUUID(), text, files: saved.length ? saved : undefined, blocks };
    if (this.busy) {
      this.queue.push(turn);
      this.emit({ type: "queued", id: turn.id, text, files: turn.files });
      return { queued: true, id: turn.id };
    }
    this.run(turn);
    return { queued: false };
  }

  private run(turn: Turn) {
    this.busy = true;
    this.failure = "";
    this.actualModel = "";
    this.receivedThread = false;
    try {
      this.launch(turn);
    } catch (error) {
      // Setup can fail before a child exists to emit close.
      this.finish(error instanceof Error ? error.message : String(error));
    }
  }

  private launch({ id, text, files, blocks, images }: Turn) {
    if (!this.started) {
      const history = this.history().filter(e => e.type === "user" || e.type === "text" || e.type === "tool");
      if (history.length) blocks.unshift({ type: "text", text: "Prior conversation for context only. Do not repeat previous actions.\n" + JSON.stringify(history) });
    }
    this.emit({ type: "user", id, text, files });
    const { agent, model, access = "manage" } = this.planner;
    const restricted = access === "read" || access === "plan";
    const system = restricted
      ? `You are the planning assistant for the task board. Use only the available tasks tools. You can read the board${access === "plan" ? ", create tasks, post updates and edit canvases" : " only"}. For unavailable actions explain which Board access setting to change. Never work around these restrictions. Reply concisely with task IDs.`
      : access === "shell" ? SYSTEM + SHELL : SYSTEM;
    const env = { TT_ACTOR: this.cfg.actor, TT_DB: this.cfg.dbPath, TT_SERVER_URL: this.cfg.serverUrl, TT_BOARD_ACCESS: access };
    const mcp = mcpCommand();
    const tasks = { ...mcp, env: { ...mcp.env, ...env } };
    const codex = agent === "codex";
    const args = codex ? [
      "exec", "--sandbox", "read-only", ...(this.started ? ["resume"] : []),
      "--json", "--skip-git-repo-check", ...(model ? ["-m", model] : []),
      "-c", `developer_instructions=${JSON.stringify(system)}`,
      "-c", `mcp_servers.tasks.command=${JSON.stringify(tasks.command)}`,
      "-c", `mcp_servers.tasks.args=${JSON.stringify(tasks.args)}`,
      "-c", `mcp_servers.tasks.env={${Object.entries(tasks.env).map(([k,v]) => k + "=" + JSON.stringify(v)).join(",")}}`,
      ...(access === "plan" || access === "manage" || access === "shell" ? ["-c", 'mcp_servers.tasks.default_tools_approval_mode="approve"'] : []),
      ...images.flatMap(path => ["-i", path]),
      ...(this.started ? [this.thread] : []), "-",
    ] : [
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--tools", "", "--mcp-config", JSON.stringify({ mcpServers: { tasks } }), "--strict-mcp-config",
      "--permission-mode", "auto", "--append-system-prompt", system,
      ...(access === "plan" || access === "manage" || access === "shell" ? ["--allowedTools", "mcp__tasks"] : []),
      ...(model ? ["--model", model] : []),
      this.started ? "--resume" : "--session-id", this.thread,
    ];
    const bin = codex ? this.cfg.codexBin ?? codexBinary() : this.cfg.claudeBin;
    const child = spawn(bin, args, { cwd: this.cfg.cwd });
    child.stdin.on("error", () => {});
    child.stdin.end(codex ? blocks.filter(b => b.type === "text").map(b => b.text).join("\n\n")
      : JSON.stringify({ type: "user", message: { role: "user", content: blocks } }) + "\n");
    child.stdout.setEncoding("utf8");
    let buf = "";
    let stderr = "";
    let gotResult = false;
    child.stdout?.on("data", (d: string) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) gotResult = this.handle(line) || gotResult;
    });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (e) => { this.failure = (e as NodeJS.ErrnoException).code === "ENOENT" ? missingToolMessage(bin) : e.message; });
    child.on("close", (code) => {
      if (buf.trim()) gotResult = this.handle(buf) || gotResult;
      this.finish(this.failure || (code === 0 && gotResult ? null : stderr.trim().slice(-600) || `No completed turn (exit ${code})`));
    });
  }

  private handle(line: string): boolean {
    let m: Record<string, unknown>;
    try { m = JSON.parse(line); } catch { return false; }
    if (this.planner.agent === "codex") {
      if (m.type === "thread.started" && typeof m.thread_id === "string") {
        this.thread = m.thread_id;
        this.receivedThread = true;
      }
      if (m.type === "item.completed") {
        const item = m.item as { type: string; text?: string; tool?: string; arguments?: unknown };
        if (item?.type === "agent_message" && item.text) this.emit({ type: "text", text: item.text, planner: this.planner });
        if (item?.type === "mcp_tool_call") this.emit({ type: "tool", name: item.tool ?? "tool", input: item.arguments });
      }
      if (m.type === "error" || m.type === "turn.failed")
        this.failure = String((m.error as { message?: string })?.message ?? m.message ?? (this.failure || "Turn failed"));
      if (m.type === "turn.completed") { this.failure = ""; return true; }
      return false;
    }
    if (m.type === "system" && typeof m.model === "string") this.actualModel = m.model;
    if (m.type === "assistant") {
      this.actualModel = (m.message as { model?: string })?.model || this.actualModel;
      const content = (m.message as { content?: { type: string; text?: string; name?: string; input?: unknown }[] })?.content ?? [];
      for (const c of content) {
        if (c.type === "text" && c.text?.trim()) this.emit({ type: "text", text: c.text, planner: { ...this.planner, model: this.actualModel || this.planner.model } });
        if (c.type === "tool_use") this.emit({ type: "tool", name: (c.name ?? "").replace(/^mcp__tasks__/, ""), input: c.input });
      }
    }
    if (m.type === "result") {
      if (m.is_error || m.subtype !== "success") this.failure = String(m.result || m.errors || m.subtype || "Turn failed");
      return true;
    }
    return false;
  }

  private finish(error: string | null) {
    if (!error) this.started = this.planner.agent === "claude" || this.receivedThread;
    else if (!this.started) this.thread = randomUUID();
    this.writeMeta();
    if (error) this.emit({ type: "error", text: `${this.planner.agent} · ${this.planner.model || "default"}: ${error}` });
    this.busy = false;
    this.emit({ type: "done" });
    const next = this.queue.shift();
    if (next) {
      this.run(next);
      this.emit({ type: "unqueued", id: next.id });
    }
  }

  echo(e: Extract<ChatEvent, { type: "shell" }>) { this.emit(e); }
  post(text: string) { this.emit({ type: "text", text }); }

  private emit(e: ChatEvent) {
    if (e.type !== "planner" && e.type !== "done" && e.type !== "queued" && e.type !== "unqueued") this.store.appendChatEvent(this.projectId, this.sessionId, e);
    for (const l of this.listeners) l(e);
  }

  private uploadDir() { const d = join(this.cfg.dir, "uploads"); mkdirSync(d, { recursive: true }); return d; }
  private writeMeta() { this.store.setChatSession(this.projectId, { session_id: this.sessionId, started: this.started, planner: { ...this.planner, thread: this.thread } }); }
}
