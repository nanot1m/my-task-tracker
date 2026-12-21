import type { PathInspection } from "./folders";
import type { Project } from "../Sidebar";

export interface GhStatus { ok: boolean; installed: boolean; loggedIn: boolean; user: string | null; protocol: "ssh" | "https"; fix: string | null }
export interface GhRepo { nameWithOwner: string; owner: string; name: string; description: string | null; private: boolean; fork: boolean; defaultBranch: string | null; pushedAt: string | null }
export interface Destination { dir: string; path: string; exists: boolean; inspection: PathInspection | null; error: string | null }
export interface InstallResult { ok: boolean; command: string; seconds: number; detail: string }
export type ImportEvent =
  | { type: "status"; message: string }
  | { type: "output"; line: string }
  | { type: "done"; path: string; branch: string | null; remote: string | null; manager: string | null }
  | { type: "registered"; project: Project }
  | { type: "install"; result: InstallResult }
  | { type: "error"; message: string; fix?: string };

const asJson = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({ error: r.statusText }))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};

export const fetchGhStatus = () => fetch("/api/github/status").then((r) => asJson<GhStatus>(r));
export const fetchRepos = () => fetch("/api/github/repos").then((r) => asJson<GhRepo[]>(r));
export const checkDestination = (repo: string, dir: string) => {
  const q = new URLSearchParams({ repo });
  if (dir) q.set("dir", dir);
  return fetch(`/api/github/destination?${q}`).then((r) => asJson<Destination>(r));
};

// The server answers with one JSON event per line until the clone finishes or fails.
export async function importProject(body: { repo: string; dir: string; name: string; install: boolean }, onEvent: (e: ImportEvent) => void, signal?: AbortSignal) {
  const r = await fetch("/api/projects/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({ error: r.statusText })) as { error?: string }).error || r.statusText);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += decoder.decode(value, { stream: !done });
    const lines = buf.split("\n");
    buf = done ? "" : lines.pop()!;
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as ImportEvent);
    if (done) return;
  }
}
