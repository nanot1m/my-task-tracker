import { ChevronDown, Shield } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Popover } from "./popover";
import { Tooltip, useTooltip } from "./ui";
import "./BoardAccessPicker.css";

export type Access = "default" | "read" | "plan" | "manage" | "shell";

export const ACCESS_MODES: { value: Access; label: string; description: string }[] = [
  { value: "default", label: "Agent default", description: "Follows the agent's own permission settings." },
  { value: "read", label: "Read only", description: "Can read the board but not change it." },
  { value: "plan", label: "Plan tasks", description: "Can create tasks, post updates and edit canvases." },
  { value: "manage", label: "Manage board & agents", description: "Default. Can create and move tasks and run or stop agents without further prompts." },
  { value: "shell", label: "Manage board, agents & shell", description: "Everything above, plus shell commands in the project checkout and its worktrees. Each command and its output is shown here and logged in the project's git events." },
];

export function BoardAccessPicker({ value, disabled, onChange }: { value: Access; disabled?: boolean; onChange: (access: Access) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const tipId = useId();
  const tip = useTooltip();
  const mode = ACCESS_MODES.find(m => m.value === value) ?? ACCESS_MODES[0]!;
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const move = (from: HTMLElement, by: number) => {
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? []);
    items[(items.indexOf(from) + by + items.length) % items.length]?.focus();
  };
  return (
    <span className="agent-model board-access"
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => { if (open && e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <button ref={trigger} type="button" className="agent-model-trigger" aria-label="Board access" aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? panelId : undefined} aria-describedby={tip.shown ? tipId : undefined}
        disabled={disabled} {...tip.handlers}
        onClick={e => { e.currentTarget.focus(); tip.hide(); setOpen(!open); }}>
        <Shield /> {mode.label} <ChevronDown />
      </button>
      {tip.shown && !open && <Tooltip anchor={trigger} id={tipId}>Board access · {mode.label}. {mode.description}</Tooltip>}
      {open && <Popover anchor={trigger} id={panelId} role="menu" aria-label="Board access" className="card-options access-menu"
        ref={el => { panel.current = el; el?.querySelector<HTMLElement>("[aria-checked=true]")?.focus(); }}>
        {ACCESS_MODES.map(m => (
          <button key={m.value} type="button" role="menuitemradio" aria-checked={m.value === value}
            onClick={() => { onChange(m.value); close(); }}
            onKeyDown={e => {
              if (e.key === "ArrowDown") { e.preventDefault(); move(e.currentTarget, 1); }
              if (e.key === "ArrowUp") { e.preventDefault(); move(e.currentTarget, -1); }
            }}>
            <span className="label">{m.label}</span>
            <span className="description">{m.description}</span>
          </button>
        ))}
      </Popover>}
    </span>
  );
}
