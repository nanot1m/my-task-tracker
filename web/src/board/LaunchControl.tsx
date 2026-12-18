import { AgentModelPicker, AGENT_NAMES, type Agent } from "../AgentModelPicker";

export function LaunchControl({ label, agent, model, models, launching, onLaunch, onChange }: {
  label: string; agent: Agent; model: string; models: string[]; launching: boolean; onLaunch: () => void; onChange: (agent: Agent, model: string) => void;
}) {
  return (
    <div className="launch">
      <button className="primary" title={`Run with ${AGENT_NAMES[agent]} · ${model || "default"}`} disabled={launching} onClick={onLaunch}>
        {launching ? "Starting…" : label}
      </button>
      <AgentModelPicker label="Agent and model" agent={agent} model={model} codexModels={models} disabled={launching} onChange={onChange} />
    </div>
  );
}
