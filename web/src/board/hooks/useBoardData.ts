import { useEffect, useState } from "react";
import { fetchProjects, updateProject } from "../../api/projects";
import { openTaskStream } from "../../api/sessions";
import { fetchLimits, updateLimits } from "../../api/settings";
import type { Project } from "../../Sidebar";
import type { Limits, Task } from "../../types";

export function useBoardData() {
  const [all, setAll] = useState<Task[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [limits, setLimits] = useState<Limits | null>(null);

  const addProject = (p: Project) => setProjects((ps) => [...ps, p].sort((a, b) => a.name.localeCompare(b.name)));

  const toggleAutoMerge = async (p: Project, enabled: boolean) => {
    const r = await updateProject(p.id, "auto-merge", { enabled });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleAutoResolve = async (p: Project, enabled: boolean) => {
    const r = await updateProject(p.id, "auto-resolve", { enabled });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleReserveChatSlot = async (p: Project, enabled: boolean) => {
    const r = await updateProject(p.id, "reserve-chat-slot", { enabled });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const toggleAutoUpdateMain = async (p: Project, enabled: boolean) => {
    const r = await updateProject(p.id, "auto-update-main", { enabled });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) return alert(body.error);
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const setUpdateCommand = async (p: Project, command: string) => {
    if ((command.trim() || null) === p.update_command) return;
    const r = await updateProject(p.id, "update-command", { command });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const setCodexModel = async (p: Project, model: string) => {
    if ((model.trim() || null) === p.codex_model) return;
    const r = await updateProject(p.id, "codex-model", { model });
    const body = (await r.json()) as Project & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setProjects((ps) => ps.map((x) => (x.id === p.id ? body : x)));
  };

  const loadProjects = () => fetchProjects().then((ps) => { setProjects(ps); setProjectsLoaded(true); });
  const loadLimits = () => fetchLimits().then(setLimits).catch(() => {});
  const saveLimits = async (patch: Partial<Limits>) => {
    const r = await updateLimits(patch);
    const body = (await r.json()) as Limits & { error?: string };
    if (!r.ok) throw new Error(body.error || "Try again.");
    setLimits(body);
  };

  useEffect(() => {
    loadProjects();
    const es = openTaskStream();
    es.onmessage = (e) => {
      setAll(JSON.parse(e.data));
      setConnected(true);
      loadProjects();
      loadLimits();
    };
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  return { all, projects, projectsLoaded, connected, limits, addProject, toggleAutoMerge, toggleAutoResolve, toggleReserveChatSlot, toggleAutoUpdateMain, setUpdateCommand, setCodexModel, saveLimits };
}

export type BoardData = ReturnType<typeof useBoardData>;
