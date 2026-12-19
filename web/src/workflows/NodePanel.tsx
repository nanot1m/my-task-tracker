import { Flag, Trash2, X } from "lucide-react";
import { useContext } from "react";
import { AgentModelPicker, type Agent } from "../AgentModelPicker";
import type { SkillMeta } from "../api/skills";
import { CodexModels } from "../board/hooks/useLaunch";
import { HooksEditor } from "../board/HooksEditor";
import { AGENT_NODE_TYPES, CONDITION_LABELS, NODE_HINTS, NODE_LABELS, conditionsFor, type EdgeCondition, type NodeSettings, type WorkflowDocument, type WorkflowEdge, type WorkflowNode } from "./graph";

interface NodeProps { doc: WorkflowDocument; node: WorkflowNode; errors: string[]; skills: SkillMeta[]; onLabel: (label: string) => void; onSettings: (patch: Partial<NodeSettings>) => void; onEntry: () => void; onDelete: () => void; onClose: () => void }

const int = (v: string) => (v.trim() === "" ? undefined : Number(v));

export function NodePanel({ doc, node, errors, skills, onLabel, onSettings, onEntry, onDelete, onClose }: NodeProps) {
  const codexModels = useContext(CodexModels);
  const s = node.settings ?? {};
  const agentic = AGENT_NODE_TYPES.includes(node.type);
  const grouped = new Map<string, SkillMeta[]>();
  for (const sk of skills) { const g = sk.source === "project" ? "Project skills" : `Presets · ${sk.category ?? "other"}`; grouped.set(g, [...(grouped.get(g) ?? []), sk]); }
  const toggleSkill = (name: string, on: boolean) => onSettings({ skills: on ? [...(s.skills ?? []), name] : (s.skills ?? []).filter((x) => x !== name) });
  return (
    <aside className="wf-panel" aria-label="Step settings">
      <div className="wf-panel-head">
        <span className="badge">{NODE_LABELS[node.type]}</span>
        <span className="mono muted">{node.id}</span>
        <button className="quiet close" onClick={onClose} aria-label="Close panel"><X /></button>
      </div>
      <p className="muted">{NODE_HINTS[node.type]}</p>
      {errors.length > 0 && <ul className="wf-errors" role="alert">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      <label>Label <input className="input" value={node.label ?? ""} placeholder={NODE_LABELS[node.type]} onChange={(e) => onLabel(e.target.value)} /></label>
      {agentic && <>
        <div className="wf-field"><span>Agent and model</span>
          <AgentModelPicker agent={s.agent ?? "claude"} model={s.model ?? ""} codexModels={codexModels} label="Step agent and model" onChange={(agent: Agent, model: string) => onSettings({ agent, model: model || undefined })} />
          {!s.agent && <small className="muted">Not set: uses the launcher's choice.</small>}
          {s.agent && <button type="button" className="quiet" onClick={() => onSettings({ agent: undefined, model: undefined })}>Use launcher default</button>}
        </div>
        <label>Instructions <textarea value={s.instructions ?? ""} rows={6} spellCheck={false} placeholder={node.type === "custom_prompt" ? "What should the agent do in this step?" : "Extra instructions appended to this step's prompt"} onChange={(e) => onSettings({ instructions: e.target.value })} /></label>
        <div className="wf-field"><span>Skills {s.skills?.length ? <span className="badge accent">{s.skills.length}</span> : null}</span>
          {skills.length === 0 ? <small className="muted">No skills in the library yet.</small> : [...grouped].map(([g, items]) => <details key={g} open={items.some((x) => s.skills?.includes(x.name))}>
            <summary>{g}</summary>
            {items.map((sk) => <label key={sk.id} className="wf-check" title={sk.description}><input type="checkbox" checked={s.skills?.includes(sk.name) ?? false} onChange={(e) => toggleSkill(sk.name, e.target.checked)} /> <span className="mono">{sk.name}</span></label>)}
          </details>)}
        </div>
      </>}
      {node.type === "run_command" && <label>Command <input className="input mono" value={s.command ?? ""} placeholder="npm test" onChange={(e) => onSettings({ command: e.target.value })} /></label>}
      {node.type === "ask_human" && <>
        <label>Question <textarea value={s.question ?? ""} rows={3} onChange={(e) => onSettings({ question: e.target.value })} /></label>
        <label>Options (one per line) <textarea className="mono" value={(s.options ?? []).join("\n")} rows={3} onChange={(e) => onSettings({ options: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} /></label>
      </>}
      {node.type !== "condition" && <div className="wf-row">
        <label>Retries <input className="input" type="number" min={0} step={1} value={s.retries ?? ""} placeholder="0" onChange={(e) => onSettings({ retries: int(e.target.value) })} /></label>
        <label>Timeout (min) <input className="input" type="number" min={1} step={1} value={s.timeout_minutes ?? ""} placeholder="none" onChange={(e) => onSettings({ timeout_minutes: int(e.target.value) })} /></label>
      </div>}
      <div className="wf-field"><span>When this step finishes {s.hooks?.length ? <span className="badge accent">{s.hooks.length}</span> : null}</span>
        <HooksEditor compact hooks={s.hooks ?? []} onChange={(hooks) => onSettings({ hooks: hooks.length ? hooks : undefined })} />
      </div>
      <div className="wf-panel-actions">
        <button type="button" disabled={doc.entry === node.id} onClick={onEntry}><Flag /> {doc.entry === node.id ? "Entry node" : "Make entry"}</button>
        <button type="button" className="danger" onClick={onDelete}><Trash2 /> Delete</button>
      </div>
    </aside>
  );
}

interface EdgeProps { doc: WorkflowDocument; edge: WorkflowEdge; errors: string[]; onChange: (patch: Partial<Pick<WorkflowEdge, "condition" | "label">>) => void; onDelete: () => void; onClose: () => void }

export function EdgePanel({ doc, edge, errors, onChange, onDelete, onClose }: EdgeProps) {
  const from = doc.nodes.find((n) => n.id === edge.from);
  const kinds = conditionsFor(from?.type);
  const c: EdgeCondition = edge.condition ?? { kind: "always" };
  const setKind = (kind: string) => {
    if (kind === "always") return onChange({ condition: undefined });
    if (kind === "iterations_below") return onChange({ condition: { kind, max: 3 } });
    if (kind === "human_answer") return onChange({ condition: { kind, equals: from?.settings?.options?.[0] } });
    onChange({ condition: { kind } as EdgeCondition });
  };
  return (
    <aside className="wf-panel" aria-label="Edge settings">
      <div className="wf-panel-head">
        <span className="badge">Edge</span>
        <span className="mono muted">{edge.from} → {edge.to}</span>
        <button className="quiet close" onClick={onClose} aria-label="Close panel"><X /></button>
      </div>
      {errors.length > 0 && <ul className="wf-errors" role="alert">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
      <label>Condition
        <select className="input" value={c.kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k} value={k}>{CONDITION_LABELS[k]}</option>)}
        </select>
      </label>
      {kinds.length === 1 && <small className="muted">A {from ? NODE_LABELS[from.type] : ""} step has a single outcome, so its edges are always taken.</small>}
      {c.kind === "human_answer" && <>
        <label>Answer equals
          {from?.settings?.options?.length
            ? <select className="input" value={c.equals ?? ""} onChange={(e) => onChange({ condition: { kind: "human_answer", equals: e.target.value || undefined, matches: c.matches } })}><option value="">any</option>{from.settings.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            : <input className="input" value={c.equals ?? ""} onChange={(e) => onChange({ condition: { kind: "human_answer", equals: e.target.value || undefined, matches: c.matches } })} />}
        </label>
        <label>Or matches (regex) <input className="input mono" value={c.matches ?? ""} onChange={(e) => onChange({ condition: { kind: "human_answer", equals: c.equals, matches: e.target.value || undefined } })} /></label>
      </>}
      {c.kind === "iterations_below" && <label>Max iterations <input className="input" type="number" min={1} step={1} value={c.max} onChange={(e) => onChange({ condition: { kind: "iterations_below", max: Number(e.target.value) } })} /></label>}
      <label>Label <input className="input" value={edge.label ?? ""} placeholder="shown on the edge" onChange={(e) => onChange({ label: e.target.value || undefined })} /></label>
      <div className="wf-panel-actions"><button type="button" className="danger" onClick={onDelete}><Trash2 /> Delete edge</button></div>
    </aside>
  );
}
