import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { AGENT_NAMES } from "../AgentModelPicker";
import { activity } from "../activity";
import type { Limits, Task } from "../types";
import "../dialogs.css";

export function ActivityOverview({ tasks, limits, openTask }: { tasks: Task[]; limits: Limits | null; openTask: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const groups = (["Running", "Awaiting input", "Completed", "Failed"] as const).map(label =>
    tasks.filter(t => activity(t, now) === label));
  const [running, waiting, completed] = groups;
  const resolving = running.filter(t => t.session?.resolving).length;
  const working = running.length - resolving;
  return <>
    <button className="activity-counts" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      {working}{limits && ` of ${limits.max_sessions}`} running · {resolving}{limits && ` of ${limits.max_resolvers}`} resolving · {waiting.length} awaiting input · {completed.length} completed (24h)
    </button>
    <dialog className="activity" ref={dialog} aria-labelledby="activity-title" onKeyDown={e => e.stopPropagation()}>
      <button style={{ float: "right" }} aria-label="Close activity" onClick={() => dialog.current?.close()}><X /></button>
      <h2 id="activity-title">Agent activity</h2>
      <p>All projects · Latest run per task · Live status and runs ended in the last 24 hours</p>
      {groups.every(group => !group.length) && <p>No recent activity</p>}
      {groups.flat().map(t => {
        const s = t.session;
        const seconds = s && Math.max(0, Math.floor(((s.ended_at ? Date.parse(s.ended_at) : now) - Date.parse(s.started_at)) / 1000));
        return <button key={t.id} onClick={() => { dialog.current?.close(); openTask(t.id); }}>
          <span>{s ? AGENT_NAMES[s.agent] + " " + s.id : t.assignee ?? "Unassigned"} · {activity(t, now)}
            {seconds !== null && <> · {Math.floor(seconds / 60)}m {seconds % 60}s elapsed</>}</span>
          <strong>{t.title} <ArrowUpRight /></strong>
          <span>{t.question || t.poll?.question || t.last_update || "No update yet"}</span>
        </button>;
      })}
    </dialog>
  </>;
}
