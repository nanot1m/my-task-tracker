export interface FolderEntry { name: string; path: string; git: boolean; hidden: boolean; registered: boolean }
export interface FolderShortcut { name: string; path: string; kind: "home" | "folder" | "recent" | "volume" }
export interface FolderListing {
  path: string; parent: string | null; git: boolean; registered: boolean;
  crumbs: { name: string; path: string }[]; entries: FolderEntry[]; shortcuts: FolderShortcut[];
}
export interface PathInspection {
  path: string; exists: boolean; directory: boolean; git: boolean;
  registered: { id: string; name: string } | null; branch: string | null; remote: string | null; error: string | null;
}

const asJson = async <T>(r: Response): Promise<T> => {
  const body = (await r.json().catch(() => ({ error: r.statusText }))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
};

export const fetchFolders = (path: string | null, opts: { hidden: boolean; query: string }) => {
  const q = new URLSearchParams();
  if (path) q.set("path", path);
  if (opts.hidden) q.set("hidden", "1");
  if (opts.query) q.set("q", opts.query);
  return fetch(`/api/folders?${q}`).then((r) => asJson<FolderListing>(r));
};

export const inspectPath = (path: string) => fetch(`/api/projects/inspect?path=${encodeURIComponent(path)}`).then((r) => asJson<PathInspection>(r));

export const gitInitPath = (path: string) =>
  fetch("/api/projects/init", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) }).then((r) => asJson<PathInspection>(r));
