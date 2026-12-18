import type { ChatEvent, QueuedMessage } from "../chat.js";
import type { LogLine } from "../log.js";
import type { ConversationItem } from "../sessions/index.js";
import type { Agent, Event, Poll, Project, Task } from "../store.js";
import type { UiTask } from "./board.js";

export interface Run { id: string; agent: Agent; status: string; started_at: string }

export type Mode = "connecting" | "live" | "polling";

export const parseSse = (buffer: string): { frames: string[]; rest: string } => {
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  const frames = parts
    .map((p) => p.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n"))
    .filter(Boolean);
  return { frames, rest };
};

export class Api {
  constructor(private server: string, private fetchImpl: typeof fetch = fetch) {}

  private async get<T>(path: string): Promise<T> {
    const r = await this.fetchImpl(`${this.server}${path}`);
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    return r.json() as Promise<T>;
  }

  board = () => this.get<UiTask[]>("/api/board");
  projects = () => this.get<Project[]>("/api/projects");
  task = (id: string) => this.get<Task & { events: Event[] }>(`/api/tasks/${encodeURIComponent(id)}`);

  private async post<T>(path: string, body: object = {}): Promise<T> {
    const r = await this.fetchImpl(`${this.server}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(data.error ?? `${path}: ${r.status}`);
    return data;
  }

  chatHistory = (projectId: string) => this.get<ChatEvent[]>(`/api/projects/${encodeURIComponent(projectId)}/chat`);
  chatQueue = (projectId: string) => this.get<QueuedMessage[]>(`/api/projects/${encodeURIComponent(projectId)}/chat/queue`);
  chatBusy = (projectId: string) => this.get<{ busy: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/chat/planner`);
  chatSend = (projectId: string, message: string) => this.post<{ queued: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/chat`, { message });
  chatStream = (projectId: string, onEvent: (e: ChatEvent) => void, signal: AbortSignal) =>
    this.sse(`/api/projects/${encodeURIComponent(projectId)}/chat/stream`, (f) => onEvent(JSON.parse(f) as ChatEvent), signal);

  conversation = (id: string) => this.get<ConversationItem[]>(`/api/tasks/${encodeURIComponent(id)}/conversation`);
  runs = (id: string) => this.get<{ runs: Run[] }>(`/api/tasks/${encodeURIComponent(id)}/activity`).then((a) => a.runs);
  message = (id: string, message: string) => this.post<{ queued: boolean }>(`/api/tasks/${encodeURIComponent(id)}/message`, { message });
  answer = (id: string, message: string) => this.post<Task>(`/api/tasks/${encodeURIComponent(id)}/answer`, { message });
  vote = (pollId: string, options: number[]) => this.post<Poll>(`/api/polls/${encodeURIComponent(pollId)}/vote`, { options });
  sessionLog = (id: string, after: number) => this.get<{ lines: LogLine[]; next: number }>(`/api/sessions/${encodeURIComponent(id)}/log?after=${after}`);

  // Resolves when the stream ends; returns whether any board payload arrived.
  stream = (onBoard: (tasks: UiTask[]) => void, signal: AbortSignal) => this.sse("/api/stream", (f) => onBoard(JSON.parse(f) as UiTask[]), signal);

  async sse(path: string, onFrame: (frame: string) => void, signal: AbortSignal): Promise<boolean> {
    const r = await this.fetchImpl(`${this.server}${path}`, { signal, headers: { accept: "text/event-stream" } });
    if (!r.ok || !r.body || !/text\/event-stream/.test(r.headers.get("content-type") ?? "")) return false;
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let got = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return got;
      const parsed = parseSse(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const f of parsed.frames) { onFrame(f); got = true; }
    }
  }
}

export interface SubscribeOptions {
  onBoard: (tasks: UiTask[]) => void;
  onMode: (mode: Mode) => void;
  onError?: (message: string) => void;
  pollMs?: number;
  retryMs?: number;
}

export const subscribe = (api: Api, o: SubscribeOptions): { close: () => void } => {
  const pollMs = o.pollMs ?? 3000;
  const retryMs = o.retryMs ?? 10_000;
  const controller = new AbortController();
  let poller: NodeJS.Timeout | null = null;
  let mode: Mode = "connecting";
  const setMode = (m: Mode) => { if (mode !== m) { mode = m; o.onMode(m); } };
  const fail = (e: unknown) => o.onError?.(e instanceof Error ? e.message : String(e));
  const poll = () => api.board().then(o.onBoard, fail);
  const startPolling = () => {
    if (poller) return;
    setMode("polling");
    void poll();
    poller = setInterval(poll, pollMs);
  };
  const stopPolling = () => { if (poller) { clearInterval(poller); poller = null; } };
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    controller.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
  void (async () => {
    while (!controller.signal.aborted) {
      let got = false;
      try {
        got = await api.stream((tasks) => { stopPolling(); setMode("live"); o.onBoard(tasks); }, controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) fail(e);
      }
      if (controller.signal.aborted) break;
      if (got) { setMode("connecting"); await sleep(1000); } else { startPolling(); await sleep(retryMs); }
    }
  })();
  return { close: () => { controller.abort(); stopPolling(); } };
};
