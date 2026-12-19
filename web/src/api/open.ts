import { request } from "./tasks";

export interface EditorInfo { id: string; name: string; bin: string; path: string }
export interface Worktree { path: string; exists: boolean; branch: string | null }

let editors: Promise<{ editors: EditorInfo[]; platform: string }> | undefined;
export const fetchEditors = () => (editors ??= fetch("/api/editors").then((r) => r.ok ? r.json() : { editors: [], platform: "" }).catch(() => { editors = undefined; return { editors: [], platform: "" }; }));

export const fetchWorktree = (taskId: string): Promise<Worktree | null> => fetch(`/api/tasks/${taskId}/worktree`).then((r) => r.ok ? r.json() : null).catch(() => null);
export const createWorktree = (taskId: string) => request(`/api/tasks/${taskId}/worktree`);
export const openPath = (path: string, editor: string) => post("/api/open", { path, editor: editor || undefined });
export const revealPath = (path: string) => window.desktop?.revealPath ? window.desktop.revealPath(path).then(() => null) : post("/api/open", { path, reveal: true });

const post = (path: string, body: object) => request(path, body).then((r) => r.error);
