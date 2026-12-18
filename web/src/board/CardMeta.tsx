import { useEffect, useSyncExternalStore } from "react";
import { Bot, MessageCircle, Paperclip, User } from "lucide-react";
import { ago } from "../format";
import { taskPath } from "../routes";
import type { Artifact, Task } from "../types";
import { subscribeAgent } from "./hooks/useLaunch";
import { prNumber } from "./pr";
import { PrStatusChip } from "./StatusChips";

export function TaskLink({ id, onOpen, className, children }: { id: string; onOpen: (id: string) => void; className?: string; children: React.ReactNode }) {
  return <a href={taskPath(id)} className={className} onClick={(e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(id);
  }}>{children}</a>;
}

export function Actor({ id }: { id: string | null }) {
  if (!id) return <span className="actor unassigned">unassigned</span>;
  const [kind, name] = id.split(":", 2);
  return <span className={`actor ${kind}`}>{kind === "agent" ? <Bot /> : <User />} {name ?? id}</span>;
}

export function Avatar({ id }: { id: string | null }) {
  if (!id) return null;
  const [kind, name = id] = id.split(":", 2);
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return <span className={`avatar ${kind}`} title={id} style={{ "--hue": hue } as React.CSSProperties}>{kind === "agent" ? <Bot /> : name.slice(0, 2).toUpperCase()}</span>;
}

export function ChatButton({ t, open, toggle }: { t: Task; open: boolean; toggle: () => void }) {
  const key = `tt.chatSeen.${t.id}`;
  const seen = useSyncExternalStore(subscribeAgent, () => localStorage.getItem(key));
  const pending = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const unread = !open && (pending || (t.last_update !== null && seen !== t.last_update));
  useEffect(() => {
    if (!open || t.last_update === null || seen === t.last_update) return;
    localStorage.setItem(key, t.last_update);
    window.dispatchEvent(new Event("agent-change"));
  }, [open, key, seen, t.last_update]);
  const tip = pending ? "Chat · the agent is waiting for an answer" : unread ? "Chat · new activity" : open ? "Hide chat" : "Chat with the task agent";
  return (
    <button className={`quiet chat-toggle ${open ? "on" : ""}`} title={tip} aria-pressed={open} onClick={toggle}>
      <MessageCircle /> Chat{unread && <span className={`dot ${pending ? "pending" : ""}`} aria-label={pending ? "waiting for your answer" : "new activity"} />}
    </button>
  );
}

export function CardMeta({ t, chips, showChat, toggleChat }: { t: Task; chips: Artifact[]; showChat: boolean; toggleChat: () => void }) {
  return (
    <div className="card-foot">
      {t.status !== "cancelled" && <ChatButton t={t} open={showChat} toggle={toggleChat} />}
      <div className="artifacts">
        {t.artifacts.length > 0 && <span className="badge artifact-count" title={`${t.artifacts.length} artifact${t.artifacts.length === 1 ? "" : "s"}`}><Paperclip />{t.artifacts.length}</span>}
        {chips.map((a) => prNumber(a.url)
          ? <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="pr-artifact" title={a.url}><PrStatusChip pr={a.pr} url={a.url} /><span>#{prNumber(a.url)}</span></a>
          : <a key={a.url} href={a.url} target="_blank" rel="noreferrer">{a.label ?? a.url.replace(/^https?:\/\//, "")}</a>)}
      </div>
      <span className="time" title={new Date(t.updated_at).toLocaleString()}>{ago(t.updated_at)}</span>
    </div>
  );
}
