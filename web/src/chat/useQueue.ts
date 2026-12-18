import { useState } from "react";
import type { ChatEvent, Queued } from "./useChatStream";

export function useQueue(base: string | null) {
  const [queue, setQueue] = useState<Queued[]>([]);
  const apply = (e: ChatEvent) => {
    if (e.type === "queued") setQueue((q) => [...q, e]);
    else if (e.type === "unqueued" || e.type === "user") setQueue((q) => q.filter((x) => x.id !== e.id));
  };
  const unqueue = (id: string) => fetch(`${base}/queue/${id}`, { method: "DELETE" });
  return { queue, setQueue, apply, unqueue };
}
