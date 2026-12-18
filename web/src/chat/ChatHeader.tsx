import { SquarePen } from "lucide-react";
import { useRef } from "react";
import { AgentModelPicker, type Agent } from "../AgentModelPicker";
import { BoardAccessPicker, type Access } from "../BoardAccessPicker";
import { Tooltip, useTooltip } from "../ui";
import type { Planner } from "./useChatStream";
import "./ChatHeader.css";

function NewChatButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  const { shown, handlers } = useTooltip();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="quiet icon-btn" aria-label="New chat" onClick={onClick} disabled={disabled} {...handlers}><SquarePen /></button>
      {shown && <Tooltip anchor={button}>New chat</Tooltip>}
    </>
  );
}

interface Props {
  project: { id: string; name: string } | null;
  planner: Planner | undefined;
  models: string[] | undefined;
  busy: boolean;
  saving: boolean;
  onChoose: (agent: Agent, model: string, access?: string) => void;
  onReset: () => void;
}

export function ChatHeader({ project, planner, models, busy, saving, onChoose, onReset }: Props) {
  return (
    <div className="chat-head">
      <span>Chat{project && <span className="scope"> · {project.name}</span>}</span>
      <NewChatButton onClick={onReset} disabled={!project || busy || saving} />
      {project && <div className="chat-controls">
        <AgentModelPicker label="Planner agent and model" className="planner-picker" agent={planner?.agent ?? "claude"}
          model={planner?.model ?? ""} codexModels={models ?? []} codexStatus={models ? "error" : "loading"}
          disabled={!planner || busy || saving} onChange={(agent, model) => onChoose(agent, model)} />
        <BoardAccessPicker value={(planner?.access ?? "default") as Access} disabled={!planner || busy || saving}
          onChange={(access) => { if (planner) void onChoose(planner.agent, planner.model, access); }} />
      </div>}
    </div>
  );
}
