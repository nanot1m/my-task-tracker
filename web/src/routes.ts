import type { DetailFocus } from "./types";

export const taskPath = (id: string) => "/tasks/" + id;
export const taskIdFromPath = (pathname: string) => /^\/tasks\/([^/]+)$/.exec(pathname)?.[1] ?? null;

export const taskLink = (id: string, run?: string) => run ? `/#/task/${id}/logs/${run}` : `/#/task/${id}`;

export function parseTaskLink(hash: string): DetailFocus | null {
  const m = /^#\/task\/([^/]+)(?:\/logs(?:\/([^/]+))?)?$/.exec(hash);
  if (!m) return null;
  return { id: m[1]!, tab: m[0].includes("/logs") ? "Logs" : "Activity", run: m[2] };
}
