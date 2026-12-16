import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StoreError } from "./store.js";
import { mcpCommand } from "./config.js";

export interface ChatConfig {
  dir: string;
  dbPath: string;
  cwd: string;
  serverUrl: string;
  claudeBin: string;
  actor: string;
}

export type ChatEvent =
  | { type: "user"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown }
  | { type: "done" }
  | { type: "error"; text: string };

const SYSTEM = `You are the planning assistant for a small team's task board. Humans and Claude Code agents both work tasks there.

Every root task belongs to a project, which is a repository on disk. Call list_projects when you need to know them. If the user names a project or only one exists, use it; otherwise ask which project.
When the user describes a goal: create one root task for the goal, break it into concrete subtasks with parent_id set to the root, then call launch_agent on each subtask that an autonomous coding agent can do unaided in the repository. Leave tasks that need a human unassigned. Do not ask for confirmation first; the user reviews on the board afterwards.
When the user asks about status, use list_tasks or task_tree and answer in a few lines.
When the user answers a blocked task's question, call set_status with status in_progress and the answer as the message.
Reply in plain short sentences. No markdown headers. Mention task ids so the user can find cards.`;

export class ChatManager {
  private listeners = new Set<(e: ChatEvent) => void>();
  private busy = false;
  private sessionId: string;
  private started: boolean;

  constructor(private cfg: ChatConfig) {
    mkdirSync(cfg.dir, { recursive: true });
    const meta = this.readMeta();
    this.sessionId = meta.sessionId;
    this.started = meta.started;
  }

  history(): ChatEvent[] {
    const p = this.historyPath();
    if (!existsSync(p)) return [];
    return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ChatEvent);
  }

  subscribe(fn: (e: ChatEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  reset() {
    if (this.busy) throw new StoreError("chat is busy");
    this.sessionId = randomUUID();
    this.started = false;
    this.writeMeta();
    writeFileSync(this.historyPath(), "");
  }

  send(message: string, project?: string) {
    if (this.busy) throw new StoreError("chat is busy, wait for the current reply");
    const text = message.trim();
    if (!text) throw new StoreError("message is required");
    this.busy = true;
    this.emit({ type: "user", text });
    const prompt = project ? `(The user has project "${project}" selected on the board. Use it for new root tasks and status questions unless they say otherwise.)\n\n${text}` : text;
    const mcp = JSON.stringify({ mcpServers: { tasks: { ...mcpCommand(), env: { TT_ACTOR: this.cfg.actor, TT_DB: this.cfg.dbPath, TT_SERVER_URL: this.cfg.serverUrl } } } });
    const args = [
      "-p", prompt, "--output-format", "stream-json", "--verbose",
      "--tools", "", "--mcp-config", mcp, "--strict-mcp-config",
      "--permission-mode", "auto", "--append-system-prompt", SYSTEM,
      ...(this.started ? ["--resume", this.sessionId] : ["--session-id", this.sessionId]),
    ];
    const child = spawn(this.cfg.claudeBin, args, { cwd: this.cfg.cwd, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let buf = "";
    let stderr = "";
    let gotResult = false;
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) gotResult = this.handle(line) || gotResult;
    });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (e) => this.finish(`could not start claude: ${e.message}`));
    child.on("exit", (code) => {
      if (buf.trim()) gotResult = this.handle(buf) || gotResult;
      this.finish(code === 0 || gotResult ? null : `claude exited with code ${code}: ${stderr.trim().slice(-400)}`);
    });
  }

  private handle(line: string): boolean {
    let m: Record<string, unknown>;
    try { m = JSON.parse(line); } catch { return false; }
    if (m.type === "assistant") {
      const content = (m.message as { content?: { type: string; text?: string; name?: string; input?: unknown }[] })?.content ?? [];
      for (const c of content) {
        if (c.type === "text" && c.text?.trim()) this.emit({ type: "text", text: c.text });
        if (c.type === "tool_use") this.emit({ type: "tool", name: (c.name ?? "").replace(/^mcp__tasks__/, ""), input: c.input });
      }
    }
    if (m.type === "result") {
      if (m.is_error) this.emit({ type: "error", text: String(m.result ?? m.subtype) });
      return true;
    }
    return false;
  }

  private finish(error: string | null) {
    this.started = true;
    this.writeMeta();
    if (error) this.emit({ type: "error", text: error });
    this.busy = false;
    this.emit({ type: "done" });
  }

  private emit(e: ChatEvent) {
    if (e.type !== "done") appendFileSync(this.historyPath(), JSON.stringify(e) + "\n");
    for (const l of this.listeners) l(e);
  }

  private historyPath() { return join(this.cfg.dir, `${this.sessionId}.jsonl`); }
  private metaPath() { return join(this.cfg.dir, "current.json"); }
  private readMeta(): { sessionId: string; started: boolean } {
    try { return JSON.parse(readFileSync(this.metaPath(), "utf8")); } catch { return { sessionId: randomUUID(), started: false }; }
  }
  private writeMeta() { writeFileSync(this.metaPath(), JSON.stringify({ sessionId: this.sessionId, started: this.started })); }
}
