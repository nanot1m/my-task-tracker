import { BaseEdge, EdgeLabelRenderer, Handle, Position, getBezierPath, type EdgeProps, type NodeProps } from "@xyflow/react";
import { Bot, CircleAlert, CircleHelp, Flag, GitBranch, GitPullRequest, ListChecks, MessageCircleQuestion, Repeat, Search, SquareTerminal, TestTube, Wrench } from "lucide-react";
import { memo } from "react";
import { AGENT_NAMES } from "../AgentModelPicker";
import { AGENT_NODE_TYPES, NODE_LABELS, type GraphEdge, type GraphNode, type NodeType } from "./graph";

const ICONS: Record<NodeType, React.ComponentType> = {
  plan: ListChecks, implement: Wrench, test: TestTube, review: Search, resolve_conflicts: GitBranch, ask_human: MessageCircleQuestion,
  open_pr: GitPullRequest, run_command: SquareTerminal, custom_prompt: Bot, condition: CircleHelp, loop: Repeat,
};

export function StepIcon({ type }: { type: NodeType }) {
  const Icon = ICONS[type];
  return <Icon />;
}

function subtitle(data: GraphNode["data"]): string {
  const s = data.settings;
  if (data.type === "run_command") return s.command ?? "";
  if (data.type === "ask_human") return s.question ?? "";
  if (AGENT_NODE_TYPES.includes(data.type)) return [s.agent && AGENT_NAMES[s.agent], s.model, s.skills?.length ? `${s.skills.length} skill${s.skills.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  return "";
}

export const StepNode = memo(function StepNode({ data, selected }: NodeProps<GraphNode>) {
  const sub = subtitle(data);
  const invalid = data.errors.length > 0;
  return (
    <div className={`wf-node ${data.type} ${selected ? "selected" : ""} ${invalid ? "invalid" : ""}`} title={invalid ? data.errors.join("\n") : undefined}>
      <Handle type="target" position={Position.Left} />
      <div className="wf-node-head">
        <span className="wf-node-icon"><StepIcon type={data.type} /></span>
        <span className="wf-node-label">{data.label}</span>
        {data.entry && <span className="wf-node-entry" title="Entry node"><Flag /></span>}
        {invalid && <span className="wf-node-alert" aria-label={`${data.errors.length} validation error${data.errors.length === 1 ? "" : "s"}`}><CircleAlert /></span>}
      </div>
      {data.label !== NODE_LABELS[data.type] && <div className="wf-node-type">{NODE_LABELS[data.type]}</div>}
      {sub && <div className="wf-node-sub">{sub}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
});

export const StepEdge = memo(function StepEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, selected, data, markerEnd }: EdgeProps<GraphEdge>) {
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const invalid = (data?.errors.length ?? 0) > 0;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`wf-edge ${selected ? "selected" : ""} ${invalid ? "invalid" : ""}`} />
      {(label || invalid) && <EdgeLabelRenderer>
        <div className={`wf-edge-label ${selected ? "selected" : ""} ${invalid ? "invalid" : ""}`} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} title={data?.errors.join("\n")}>
          {invalid && <CircleAlert />}{label}
        </div>
      </EdgeLabelRenderer>}
    </>
  );
});
