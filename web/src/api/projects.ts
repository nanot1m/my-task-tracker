import type { Project } from "../Sidebar";

export const fetchProjects = () => fetch("/api/projects").then((r) => r.json() as Promise<Project[]>);

export const updateProject = (id: string, setting: string, body: object) =>
  fetch(`/api/projects/${id}/${setting}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const fetchCleanup = (id: string) => fetch(`/api/projects/${id}/cleanup`);
export const runCleanup = (id: string) => fetch(`/api/projects/${id}/cleanup`, { method: "POST" });
