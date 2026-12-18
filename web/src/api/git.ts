export const fetchTaskChanges = (taskId: string) => fetch("/api/tasks/" + taskId + "/changes");

export const fetchGit = (projectId: string, refresh = false) => fetch(`/api/projects/${projectId}/git${refresh ? "?refresh" : ""}`);
export const fetchGitEvents = (projectId: string) => fetch(`/api/projects/${projectId}/git/events`);
export const fetchGitLog = (projectId: string, skip: number, limit: number) => fetch(`/api/projects/${projectId}/git/log?skip=${skip}&limit=${limit}`);
export const runGitAction = (projectId: string, action: string, input: Record<string, string>) =>
  fetch(`/api/projects/${projectId}/git/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
