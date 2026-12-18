import { Asterisk, ChevronDown, SquareTerminal } from "lucide-react";
import { useId, useRef, useState } from "react";

export type Agent = "claude" | "codex";
export const AGENT_NAMES = { claude: "Claude Code", codex: "Codex" } as const;
export const claudeModels = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

export function AgentIcon({ agent }: { agent: Agent }) {
  return agent === "claude" ? <Asterisk /> : <SquareTerminal />;
}

export function shortLabel(agent: Agent, model: string) {
  const name = agent === "claude" ? "Claude" : "Codex";
  const short = model.replace(/^claude-/, "").replace(/-\d+(-\d+)*$/, "");
  return `${name} · ${short || "default"}`;
}

export function AgentModelPicker({ agent, model, codexModels, codexStatus, disabled, label, className, onChange }: {
  agent: Agent;
  model: string;
  codexModels: string[];
  codexStatus?: "loading" | "error";
  disabled?: boolean;
  label: string;
  className?: string;
  onChange: (agent: Agent, model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const groups = (["claude", "codex"] as const).map(a => {
    const ids = a === "claude" ? claudeModels : codexModels;
    return { agent: a, ids: a === agent && model && !ids.includes(model) ? [model, ...ids] : ids };
  });
  return (
    <span className={`agent-model${className ? " " + className : ""}`}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => {
        if (!open) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=option]"));
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = e.key === "ArrowDown" ? index + 1 : (index <= 0 ? items.length : index) - 1;
          items[next % items.length]?.focus();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}>
      <button ref={trigger} type="button" className="agent-model-trigger" aria-label={label} aria-haspopup="listbox"
        aria-expanded={open} aria-controls={open ? listId : undefined} disabled={disabled}
        title={`${AGENT_NAMES[agent]} · ${model || "default"}`}
        onClick={e => { e.currentTarget.focus(); setOpen(!open); }}>
        <AgentIcon agent={agent} /> {shortLabel(agent, model)} <ChevronDown />
      </button>
      {open && <div id={listId} role="listbox" aria-label={label} className="agent-model-options"
        ref={el => { el?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); el?.querySelector<HTMLButtonElement>("[aria-selected=true]")?.focus(); }}
        onMouseDown={e => e.preventDefault()}>
        {groups.map(group => <div key={group.agent} role="group" aria-labelledby={`${listId}-${group.agent}`}>
          <div id={`${listId}-${group.agent}`} className="agent-model-head">{AGENT_NAMES[group.agent]}</div>
          {["", ...group.ids].map(id => {
            const selected = group.agent === agent && id === model;
            return <button key={id} type="button" role="option" aria-selected={selected} data-value={`${group.agent}|${id}`}
              onClick={() => { onChange(group.agent, id); close(); }}>
              <AgentIcon agent={group.agent} /> {id || "Default"}
            </button>;
          })}
          {group.agent === "codex" && !codexModels.length && codexStatus &&
            <div className="agent-model-note">{codexStatus === "loading" ? "Loading models…" : "No models returned by Codex CLI"}</div>}
        </div>)}
      </div>}
    </span>
  );
}
