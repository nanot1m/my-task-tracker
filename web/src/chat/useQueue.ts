import { useState } from "react";
import type { ChatEvent, Queued } from "./useChatStream";

export function useQueue(base: string | null) {
  const [queue, setQueue] = useState<Queued[]>([]);
  const apply = (e: ChatEvent) => {
    if (e.type === "queued") setQueue((q) => [...q, e]);
    else if (e.type === "unqueued" || e.type === "user") setQueue((q) => q.filter((x) => x.id !== e.id));
  };
  const unqueue = async (id: string) => {
    setQueue((q) => q.filter((x) => x.id !== id));
    const r = await fetch(`${base}/queue/${id}`, { method: "DELETE" });
    if (!r.ok) setQueue(await (await fetch(`${base}/queue`)).json());
  };
  return { queue, setQueue, apply, unqueue };
}
