import { createContext, useContext, useState, useSyncExternalStore } from "react";
import type { Agent } from "../../AgentModelPicker";
import { post } from "../../api/tasks";
import { begin } from "../optimistic";
import type { Task } from "../../types";

export const CodexModels = createContext<string[]>([]);

export function subscribeAgent(refresh: () => void) {
  window.addEventListener("agent-change", refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener("agent-change", refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useProjectAgent(projectId?: string | null) {
  const key = projectId ? `tt.agent.${projectId}` : "tt.agent";
  const agent = useSyncExternalStore(subscribeAgent, () =>
    (localStorage.getItem(key) ?? localStorage.getItem("tt.agent")) === "codex" ? "codex" : "claude");
  return [agent, (value: Agent) => {
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event("agent-change"));
  }] as const;
}

export function useAgentModel(projectId?: string | null) {
  const [agent, pickAgent] = useProjectAgent(projectId);
  const models = useContext(CodexModels);
  const scope = projectId ?? "global";
  const model = useSyncExternalStore(subscribeAgent, () => localStorage.getItem(`tt.model.${scope}.${agent}`) ?? "");
  const pick = (next: Agent, id: string) => {
    localStorage.setItem(`tt.model.${scope}.${next}`, id);
    pickAgent(next);
  };
  return { agent, model, models, pick };
}

export function useLaunch(t: Task) {
  const choice = useAgentModel(t.project_id);
  const [error, setError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const launch = async (action = "launch") => {
    setError(null);
    setLaunching(true);
    const op = begin(t.id, action === "launch" ? { status: "in_progress" } : {});
    const err = await post(`/api/tasks/${t.id}/${action}`, { agent: choice.agent, model: choice.model || undefined });
    setLaunching(false);
    if (err) { op.rollback(); setError(`Launch failed: ${err}`); } else op.settle();
  };
  return { ...choice, error, setError, launching, launch };
}
