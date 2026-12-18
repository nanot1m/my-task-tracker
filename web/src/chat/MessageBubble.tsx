import { Paperclip } from "lucide-react";
import { QueuedMessage } from "../QueuedMessage";
import { memo } from "react";
import { AGENT_NAMES } from "../AgentModelPicker";
import { ToolActivity, type ToolCall } from "../ToolActivity";
import { Markdown } from "../markdown/Markdown";
import { isMessage, type ChatEvent, type Message, type Planner, type Queued } from "./useChatStream";
import "./attachments.css";
import "./MessageBubble.css";

const plannerLabel = ({ agent, model }: Planner) => `${AGENT_NAMES[agent]} · ${model || "Default"}`;

const toolCall = (e: Extract<ChatEvent, { type: "tool" }>): ToolCall => {
  const i = e.input ?? {};
  const id = typeof i.id === "string" ? i.id : "";
  const title = typeof i.title === "string" ? i.title : typeof i.question === "string" ? i.question : "";
  return { name: e.name, detail: [id, title].filter(Boolean).join(": ") || undefined };
};

export type Row = Exclude<Message, { type: "tool" }> | { type: "tools"; calls: ToolCall[] };

// Consecutive tool calls fold into one collapsible row so a working planner never shows a column of near-empty lines.
export const groupRows = (events: ChatEvent[]): Row[] => {
  const rows: Row[] = [];
  for (const e of events) {
    if (!isMessage(e)) continue;
    if (e.type !== "tool") { rows.push(e); continue; }
    const last = rows.at(-1);
    if (last?.type === "tools") last.calls.push(toolCall(e));
    else rows.push({ type: "tools", calls: [toolCall(e)] });
  }
  return rows;
};

const Files = ({ files }: { files?: string[] }) =>
  files ? <div className="files">{files.map((f) => <span key={f} className="file"><Paperclip /> {f}</span>)}</div> : null;

export const MessageBubble = memo(function MessageBubble({ id, e, live, measure }: { id: string; e: Row; live: boolean; measure: (el: HTMLElement | null) => void }) {
  return e.type === "user" ? (
    <div ref={measure} className="msg user">
      <Markdown text={e.text} />
      <Files files={e.files} />
    </div>
  )
  : e.type === "text" ? <div ref={measure} className="msg bot"><small className="planner-name">{e.planner ? plannerLabel(e.planner) : "Claude Code"}</small><Markdown text={e.text} /></div>
  : e.type === "tools" ? <div ref={measure} className="msg tool"><ToolActivity id={id} calls={e.calls} live={live} /></div>
  : <div ref={measure} className="msg error">{e.text}</div>;
});

export function QueuedBubble({ q, onRemove }: { q: Queued; onRemove: (id: string) => void }) {
  return (
    <QueuedMessage className="msg user" onRemove={() => onRemove(q.id)}>
      <Markdown text={q.text} />
      <Files files={q.files} />
      <span className="queue-meta"><i className="clock" aria-hidden />Queued</span>
    </QueuedMessage>
  );
}

export const Thinking = () => <div className="msg bot thinking" aria-label="Working"><i /><i /><i /></div>;
