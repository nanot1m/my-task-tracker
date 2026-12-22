import { useState } from "react";
import { Plus, X } from "lucide-react";
import { HOOK_ACTIONS, HOOK_TRIGGERS, describeHook, hookErrors, type HookAction, type HookTrigger, type TaskHook } from "../../../src/hooks";

export type { TaskHook };

export const ACTION_LABELS: Record<HookAction, string> = {
  move_task: "Move a task", message_agent: "Message a task's agent", launch_task: "Launch a task",
  run_shell: "Run a shell command", post_chat: "Post to the project chat", webhook: "Call a webhook", comment_issue: "Comment on the source issue", comment_jira: "Comment on the Jira issue",
};
const TRIGGER_LABELS: Record<HookTrigger, string> = { done: "done", cancelled: "cancelled", failed: "failed" };
const TASK_ACTIONS: HookAction[] = ["move_task", "message_agent", "launch_task"];

interface Props { hooks: TaskHook[]; onChange: (hooks: TaskHook[]) => void; tasks?: { id: string; title: string }[]; compact?: boolean }

export function HooksEditor({ hooks, onChange, tasks = [], compact }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TaskHook>({ on: "done", action: "move_task", args: { status: "todo" } });
  const [error, setError] = useState("");
  const arg = (k: string) => draft.args?.[k] ?? "";
  const setArg = (k: string, v: string) => setDraft((d) => { const args = { ...d.args }; if (v) args[k] = v; else delete args[k]; return { ...d, args }; });
  const setAction = (action: HookAction) => setDraft({ on: draft.on, action, args: action === "move_task" ? { status: "todo" } : {} });
  const add = () => {
    const errors = hookErrors([draft]);
    if (errors.length) return setError(errors.join("; ").replace(/^hooks\[0\]: /, ""));
    setError("");
    onChange([...hooks, draft]);
    setOpen(false);
  };
  const remove = (i: number) => onChange(hooks.filter((_, k) => k !== i));
  const targetInput = TASK_ACTIONS.includes(draft.action)
    ? tasks.length
      ? <select className="input" value={draft.target ?? ""} onChange={(e) => setDraft({ ...draft, target: e.target.value })}>
          <option value="">Pick a task…</option>
          {tasks.map((t) => <option key={t.id} value={t.id}>#{t.id} {t.title}</option>)}
        </select>
      : <input className="input mono" value={draft.target ?? ""} placeholder="task id" onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
    : draft.action === "webhook" ? <input className="input mono" type="url" value={draft.target ?? ""} placeholder="https://…" onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
    : draft.action === "run_shell" ? <input className="input mono" value={draft.target ?? ""} placeholder="cwd (default: main checkout)" onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
    : null;
  return <div className={`hooks${compact ? " compact" : ""}`}>
    {hooks.length > 0 && <ul className="hook-list">
      {hooks.map((h, i) => <li key={i}>
        <span className={`badge ${h.on}`}>{TRIGGER_LABELS[h.on]}</span>
        <span className="hook-text" title={JSON.stringify(h.args ?? {})}>{describeHook(h)}</span>
        <button type="button" className="x" aria-label={`Remove hook ${i + 1}`} title="Remove" onClick={() => remove(i)}><X /></button>
      </li>)}
    </ul>}
    {!open && <button type="button" className="quiet" onClick={() => setOpen(true)}><Plus /> {hooks.length ? "Add another" : "Add an action"}</button>}
    {open && <form className="hook-form" onSubmit={(e) => { e.preventDefault(); add(); }}>
      <div className="hook-row">
        <label>When <select className="input" value={draft.on} onChange={(e) => setDraft({ ...draft, on: e.target.value as HookTrigger })}>
          {HOOK_TRIGGERS.map((t) => <option key={t} value={t}>{TRIGGER_LABELS[t]}</option>)}
        </select></label>
        <label>Do <select className="input" value={draft.action} onChange={(e) => setAction(e.target.value as HookAction)}>
          {HOOK_ACTIONS.map((a) => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
        </select></label>
      </div>
      {targetInput && <label>{draft.action === "webhook" ? "URL" : draft.action === "run_shell" ? "Directory" : "Task"} {targetInput}</label>}
      {draft.action === "move_task" && <label>To <select className="input" value={arg("status") || "todo"} onChange={(e) => setArg("status", e.target.value)}><option value="todo">Todo</option><option value="in_progress">In progress (starts an agent)</option></select></label>}
      {draft.action === "comment_jira" && <div className="hook-row">
        <label>Message <input className="input" value={arg("message")} placeholder="Done in <PR link>" onChange={(e) => setArg("message", e.target.value)} /></label>
        <label>Transition to <input className="input" value={arg("transition")} placeholder="leave the status" onChange={(e) => setArg("transition", e.target.value)} /></label>
      </div>}
      {(draft.action === "message_agent" || draft.action === "post_chat") && <label>Message <textarea rows={2} value={arg("message")} onChange={(e) => setArg("message", e.target.value)} /></label>}
      {draft.action === "launch_task" && <div className="hook-row">
        <label>Agent <select className="input" value={arg("agent")} onChange={(e) => setArg("agent", e.target.value)}><option value="">default</option><option value="claude">Claude Code</option><option value="codex">Codex</option></select></label>
        <label>Model <input className="input mono" value={arg("model")} placeholder="default" onChange={(e) => setArg("model", e.target.value)} /></label>
      </div>}
      {draft.action === "run_shell" && <div className="hook-row">
        <label>Command <input className="input mono" value={arg("command")} placeholder="git pull && npm run build" onChange={(e) => setArg("command", e.target.value)} /></label>
        <label>Timeout (s) <input className="input" type="number" min={1} max={600} value={arg("timeout_seconds")} placeholder="60" onChange={(e) => setArg("timeout_seconds", e.target.value)} /></label>
      </div>}
      {draft.action === "webhook" && <div className="hook-row">
        <label>Method <select className="input" value={arg("method") || "POST"} onChange={(e) => setArg("method", e.target.value === "POST" ? "" : e.target.value)}>{["POST", "PUT", "PATCH", "GET"].map((m) => <option key={m}>{m}</option>)}</select></label>
        <label>Body <input className="input mono" value={arg("body")} placeholder="JSON with the task and trigger" onChange={(e) => setArg("body", e.target.value)} /></label>
      </div>}
      {error && <small className="hook-error" role="alert">{error}</small>}
      <div className="hook-actions">
        <button type="submit">Add</button>
        <button type="button" className="quiet" onClick={() => { setOpen(false); setError(""); }}>Cancel</button>
      </div>
    </form>}
  </div>;
}
