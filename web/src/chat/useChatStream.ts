import { useLayoutEffect, useState } from "react";
import type { Agent } from "../AgentModelPicker";
import { openStream } from "../api/stream";
import { useQueue } from "./useQueue";

export type Planner = { agent: Agent; model: string; access?: string };

export type ChatEvent =
  | { type: "planner"; planner: Planner }
  | { type: "user"; id?: string; text: string; files?: string[] }
  | { type: "text"; text: string; planner?: Planner }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "shell"; command: string; cwd: string; code: number | null; timedOut: boolean; stdout: string; stderr: string }
  | { type: "queued"; id: string; text: string; files?: string[] }
  | { type: "unqueued"; id: string }
  | { type: "done" }
  | { type: "error"; text: string };

export type Queued = Extract<ChatEvent, { type: "queued" }>;
export type Message = Extract<ChatEvent, { type: "user" | "text" | "tool" | "shell" | "error" }>;
export const isMessage = (e: ChatEvent): e is Message => e.type === "user" || e.type === "text" || e.type === "tool" || e.type === "shell" || e.type === "error";

export interface Attachment { name: string; type: string; data: string }

export function useChatStream(base: string | null) {
  const [planner, setPlanner] = useState<Planner>();
  const [models, setModels] = useState<string[]>();
  const [saving, setSaving] = useState(false);
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState(0);
  const [arrival, setArrival] = useState(0);
  const { queue, setQueue, apply, unqueue } = useQueue(base);

  const showError = (error: Error) => setEvents((prev) => [...prev, { type: "error", text: error.message }]);

  const choose = async (agent: Agent, model: string, access?: string) => {
    setSaving(true);
    try {
      const r = await fetch(`${base}/planner`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, model, access }),
      });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error);
      setPlanner(result);
    } catch (error) { showError(error as Error); }
    finally { setSaving(false); }
  };

  useLayoutEffect(() => {
    setEvents([]);
    setQueue([]);
    setBusy(false);
    if (!base) return;
    let closed = false;
    fetch("/api/codex-models").then((r) => r.json()).then((data) => setModels(Array.isArray(data) ? data : [])).catch(() => setModels([]));
    fetch(`${base}/planner`).then((r) => r.json()).then((data) => {
      if (closed) return;
      if (data.error) throw new Error(data.error);
      setPlanner(data);
      setBusy(data.busy);
    }).catch((error) => { if (!closed) showError(error); });
    fetch(base).then((r) => r.json()).then((history: ChatEvent[]) => {
      if (closed) return;
      setEvents(history);
      setSnapshot((n) => n + 1);
    });
    fetch(`${base}/queue`).then((r) => r.json()).then((q: Queued[]) => {
      if (closed) return;
      setQueue(q);
      if (q.length) setBusy(true);
      setSnapshot((n) => n + 1);
    });
    const close = openStream(`${base}/stream`, { message: (data) => {
      const e = JSON.parse(data) as ChatEvent;
      if (e.type === "planner") return setPlanner(e.planner);
      if (e.type !== "done" && e.type !== "unqueued") setArrival((n) => n + 1);
      if (e.type === "done") setBusy(false);
      else if (e.type === "queued" || e.type === "unqueued") apply(e);
      else {
        if (e.type === "user") { setBusy(true); apply(e); }
        setEvents((prev) => [...prev, e]);
      }
    } });
    return () => { closed = true; close(); };
  }, [base]);

  const send = async (text: string, files: Attachment[]) => {
    const r = await fetch(base!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text, files }) });
    if (!r.ok) { const err = (await r.json()) as { error: string }; setArrival((n) => n + 1); setEvents((p) => [...p, { type: "error", text: err.error }]); }
  };

  const reset = async () => {
    await fetch(`${base}/reset`, { method: "POST" });
    setEvents([]);
  };

  return { planner, models, saving, events, busy, queue, snapshot, arrival, choose, send, reset, unqueue };
}
