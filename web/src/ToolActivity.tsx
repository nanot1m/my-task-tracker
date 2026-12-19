import { ChevronDown, ChevronRight, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePersistedState } from "./persist";
import "./ToolActivity.css";

export interface ToolCall { name: string; detail?: string }

const PAST: Record<string, [string, string]> = {
  create_task: ["created", "task"], move_task: ["moved", "task"], delete_task: ["deleted", "task"], get_task: ["read", "task"],
  list_tasks: ["listed", "tasks"], task_tree: ["read", "task tree"], set_dependencies: ["set", "dependencies"], set_status: ["set", "status"],
  post_update: ["posted", "update"], add_artifact: ["added", "artifact"], ask_human: ["asked", "question"], ask_poll: ["opened", "poll"],
  launch_agent: ["launched", "agent"], run_shell: ["ran", "command"], message_agent: ["messaged", "agent"], stop_agent: ["stopped", "agent"],
  read_canvas: ["read", "canvas"], write_canvas: ["wrote", "canvas"], list_projects: ["listed", "projects"], list_sessions: ["listed", "sessions"],
};

const plural = (noun: string, n: number) => n === 1 || /s$/.test(noun) ? noun : `${noun}s`;

export const toolName = (c: ToolCall) => c.name.trim() || "tool";

export const describeTools = (calls: ToolCall[]) => {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(toolName(c), (counts.get(toolName(c)) ?? 0) + 1);
  return [...counts].map(([name, n]) => {
    const known = PAST[name];
    if (known) return n > 1 && !/s$/.test(known[1]) ? `${known[0]} ${n} ${plural(known[1], n)}` : `${known[0]} ${known[1]}`;
    return n > 1 ? `${name} ×${n}` : name;
  });
};

export const splitToolText = (text: string): ToolCall => {
  const [name = "", ...rest] = text.trim().split(/\s+/);
  return { name, detail: rest.join(" ") || undefined };
};

export function ToolActivity({ id, calls, live, className = "" }: { id?: string; calls: ToolCall[]; live: boolean; className?: string }) {
  const [open, setOpen] = usePersistedState(`tt.tool.${id ?? ""}`, false, "session");
  const [local, setLocal] = useState(false);
  const [isOpen, toggle] = id ? [open, setOpen] : [local, setLocal];
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) toggle(false);
    wasLive.current = live;
  }, [live]);
  const summary = live ? ["Working…", ...describeTools(calls)].join(" · ") : `Used ${calls.length} ${calls.length === 1 ? "tool" : "tools"}`;
  return (
    <div className={`tool-activity ${live ? "live" : ""} ${className}`}>
      <button type="button" className="tool-summary" aria-expanded={isOpen} onClick={() => toggle((o) => !o)}>
        {isOpen ? <ChevronDown /> : <ChevronRight />}
        {live ? <i className="spin" aria-hidden /> : <Wrench />}
        <span className="tool-summary-text">{summary}</span>
      </button>
      {isOpen && (
        <ul className="tool-calls">
          {calls.map((c, i) => {
            const running = live && i === calls.length - 1;
            return (
              <li key={i} className={running ? "running" : "done"}>
                <span className="tool-name">{toolName(c)}</span>
                {c.detail && <span className="tool-detail" title={c.detail}>{c.detail}</span>}
                <span className="tool-status">{running ? <><i className="spin" aria-hidden /> running</> : "done"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
