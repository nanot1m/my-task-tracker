import { Asterisk, ChevronDown, SquareTerminal } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { Popover } from "./popover";
import "./AgentModelPicker.css";

export type Agent = "claude" | "codex";
export const AGENT_NAMES = { claude: "Claude Code", codex: "Codex" } as const;
const claudeModels = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

export function AgentIcon({ agent }: { agent: Agent }) {
  return agent === "claude" ? <Asterisk /> : <SquareTerminal />;
}

export function shortLabel(agent: Agent, model: string) {
  const name = agent === "claude" ? "Claude" : "Codex";
  const short = model.replace(/^claude-/, "").replace(/-\d+(-\d+)*$/, "");
  return `${name} · ${short || "default"}`;
}

export function AgentModelPicker({ agent, model, codexModels, codexStatus, disabled, label, className, compact, footer, onChange }: {
  agent: Agent;
  model: string;
  codexModels: string[];
  codexStatus?: "loading" | "error";
  disabled?: boolean;
  label: string;
  className?: string;
  compact?: boolean;
  footer?: ReactNode;
  onChange: (agent: Agent, model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const ids = agent === "claude" ? claudeModels : codexModels;
  const prefix = label.replace(/\s*agent and model$/i, "");
  const name = (field: string) => prefix ? `${prefix} ${field.toLowerCase()}` : field;
  return (
    <span className={`agent-model${compact ? " compact" : ""}${className ? " " + className : ""}`}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
      <button ref={trigger} type="button" className="agent-model-trigger" aria-label={label} aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? panelId : undefined} disabled={disabled}
        title={`Choose agent and model · ${AGENT_NAMES[agent]} · ${model || "default"}`}
        onClick={e => { e.currentTarget.focus(); setOpen(!open); }}>
        <AgentIcon agent={agent} />{!compact && <> {shortLabel(agent, model)} <ChevronDown /></>}
      </button>
      {open && <Popover anchor={trigger} id={panelId} role="dialog" aria-label={label} className="agent-model-panel"
        ref={el => { panel.current = el; el?.querySelector("select")?.focus(); }}>
        <select className="input" aria-label={name("Agent")} value={agent} onChange={e => onChange(e.target.value as Agent, "")}>
          {(["claude", "codex"] as const).map(a => <option key={a} value={a}>{AGENT_NAMES[a]}</option>)}
        </select>
        <select className="input" aria-label={name("Model")} value={model} onChange={e => onChange(agent, e.target.value)}>
          <option value="">Default</option>
          {model && !ids.includes(model) && <option value={model}>{model}</option>}
          {ids.map(id => <option key={id} value={id}>{id}</option>)}
          {agent === "codex" && !codexModels.length && codexStatus &&
            <option disabled>{codexStatus === "loading" ? "Loading models…" : "No models returned by Codex CLI"}</option>}
        </select>
        {footer}
      </Popover>}
    </span>
  );
}
