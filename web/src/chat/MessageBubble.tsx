import { Paperclip, Wrench, X } from "lucide-react";
import { memo } from "react";
import { AGENT_NAMES } from "../AgentModelPicker";
import type { ChatEvent, Message, Planner, Queued } from "./useChatStream";
import "./attachments.css";
import "./MessageBubble.css";

const plannerLabel = ({ agent, model }: Planner) => `${AGENT_NAMES[agent]} · ${model || "Default"}`;

const toolLabel = (e: Extract<ChatEvent, { type: "tool" }>) => {
  const i = e.input;
  const id = typeof i.id === "string" ? ` ${i.id}` : "";
  const title = typeof i.title === "string" ? `: ${i.title}` : typeof i.question === "string" ? `: ${i.question}` : "";
  return `${e.name}${id}${title}`;
};

const Files = ({ files }: { files?: string[] }) =>
  files ? <div className="files">{files.map((f) => <span key={f} className="file"><Paperclip /> {f}</span>)}</div> : null;

export const MessageBubble = memo(function MessageBubble({ e, measure }: { e: Message; measure: (el: HTMLElement | null) => void }) {
  return e.type === "user" ? (
    <div ref={measure} className="msg user">
      {e.text}
      <Files files={e.files} />
    </div>
  )
  : e.type === "text" ? <div ref={measure} className="msg bot"><small className="planner-name">{e.planner ? plannerLabel(e.planner) : "Claude Code"}</small>{e.text}</div>
  : e.type === "tool" ? <div ref={measure} className="msg tool" title={toolLabel(e)}><Wrench />{toolLabel(e)}</div>
  : <div ref={measure} className="msg error">{e.text}</div>;
});

export function QueuedBubble({ q, onRemove }: { q: Queued; onRemove: (id: string) => void }) {
  return (
    <div className="msg user queued">
      {q.text}
      <Files files={q.files} />
      <span className="queue-meta">
        <i className="clock" aria-hidden />
        Queued
        <button type="button" className="x" title="Remove from queue" aria-label="Remove from queue" onClick={() => onRemove(q.id)}><X /></button>
      </span>
    </div>
  );
}

export const Thinking = () => <div className="msg bot thinking" aria-label="Working"><i /><i /><i /></div>;
