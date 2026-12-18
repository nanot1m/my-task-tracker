import { useEffect, useState } from "react";
import { fetchSessionLog } from "../api/sessions";
import type { LogLine } from "../types";

export function useSessionLog(id: string, live: boolean) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    setLines([]);
    setStale(false);
    let next = 0;
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetchSessionLog(id, next);
        if (!r.ok) throw new Error(r.statusText);
        const d = (await r.json()) as { lines: LogLine[]; next: number };
        if (stop) return;
        next = d.next;
        setStale(false);
        if (d.lines.length) setLines((l) => [...l, ...d.lines].slice(-200));
      } catch {
        if (!stop) setStale(true);
      }
    };
    tick();
    const h = setInterval(tick, live ? 2000 : 8000);
    return () => { stop = true; clearInterval(h); };
  }, [id, live]);
  return { lines, stale };
}

export function Log({ id, live }: { id: string; live: boolean }) {
  const { lines, stale } = useSessionLog(id, live);
  return (
    <pre className="log" aria-live={live ? "polite" : undefined}>
      {stale && <div className="stderr">log unavailable · retrying…</div>}
      {lines.length ? lines.map((l, i) => <div key={i} className={l.kind}>{l.text}</div>) : !stale && "no output yet"}
    </pre>
  );
}
