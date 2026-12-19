import { Background, Controls, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type EdgeChangeset, type NodeChangeset, type OnDelete } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { History as HistoryIcon, Redo2, Star, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SkillMeta } from "../api/skills";
import { fetchWorkflow, fetchWorkflowVersions, saveWorkflow, type Workflow, type WorkflowVersion } from "../api/workflows";
import { ago } from "../format";
import { useTheme } from "../theme";
import { NODE_HINTS, NODE_LABELS, NODE_TYPES, addNode, connect, errorsById, history, moveNode, push, redo, removeEdges, removeNodes, sameDocument, setEntry, toGraph, undo, updateEdge, updateNode, updateSettings, workflowErrors, type GraphEdge, type GraphNode, type History, type NodeType, type WorkflowDocument } from "./graph";
import { EdgePanel, NodePanel } from "./NodePanel";
import { StepEdge, StepIcon, StepNode } from "./StepNode";

const nodeTypes = { step: StepNode };
const edgeTypes = { step: StepEdge };
const SAVE_DELAY = 800;
const DRAG_TYPE = "application/x-tt-step";
const FIT_VIEW = { padding: 0.15, minZoom: 0.5, maxZoom: 1 };
const REFIT_DELAY = 120;
type Selection = { kind: "node" | "edge"; id: string } | null;
type SaveState = "saved" | "dirty" | "saving" | "invalid" | "error";

interface Props { workflow: Workflow; skills: SkillMeta[]; isDefault: boolean; onSaved: (w: Workflow) => void; onSetDefault: () => void; onError: (message: string) => void }

export function WorkflowEditor(props: Props) {
  return <ReactFlowProvider><Editor key={props.workflow.id} {...props} /></ReactFlowProvider>;
}

function Palette() {
  return (
    <aside className="wf-palette" aria-label="Step palette">
      <h3>Steps</h3>
      {NODE_TYPES.map((type) => (
        <div key={type} className={`wf-palette-item ${type}`} draggable title={NODE_HINTS[type]} onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, type); e.dataTransfer.effectAllowed = "move"; }}>
          <StepIcon type={type} /> {NODE_LABELS[type]}
        </div>
      ))}
      <p className="muted">Drag a step onto the canvas. Drag from a step's right handle to another step to connect them.</p>
    </aside>
  );
}

function Editor({ workflow, skills, isDefault, onSaved, onSetDefault, onError }: Props) {
  const [h, setH] = useState<History>(() => history(workflow.document));
  const [sel, setSel] = useState<Selection>(null);
  const [save, setSave] = useState<SaveState>("saved");
  const [versions, setVersions] = useState<WorkflowVersion[] | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [preview, setPreview] = useState<Workflow | null>(null);
  const saved = useRef(workflow.document);
  const flow = useReactFlow();
  const canvasRef = useRef<HTMLDivElement>(null);
  // Side panels and the chat pane resize the canvas; fitView otherwise runs only on mount and leaves the graph clipped.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) { first = false; return; }
      clearTimeout(timer);
      timer = setTimeout(() => { void flow.fitView(FIT_VIEW); }, REFIT_DELAY);
    });
    observer.observe(el);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [flow]);
  const theme = useTheme();
  const doc = preview?.document ?? h.present;
  const errors = useMemo(() => workflowErrors(doc), [doc]);
  const byId = useMemo(() => errorsById(errors), [errors]);
  const graph = useMemo(() => toGraph(doc), [doc]);
  const nodes = useMemo(() => graph.nodes.map((n) => ({ ...n, selected: sel?.kind === "node" && sel.id === n.id })), [graph, sel]);
  const edges = useMemo(() => graph.edges.map((e) => ({ ...e, selected: sel?.kind === "edge" && sel.id === e.id })), [graph, sel]);

  const apply = useCallback((fn: (d: WorkflowDocument) => WorkflowDocument, moving?: string) => setH((prev) => push(prev, fn(prev.present), moving)), []);

  useEffect(() => {
    if (preview) return;
    if (sameDocument(h.present, saved.current)) { setSave("saved"); return; }
    if (errors.length) { setSave("invalid"); return; }
    setSave("dirty");
    const target = h.present;
    const timer = setTimeout(async () => {
      setSave("saving");
      try {
        const w = await saveWorkflow(workflow.id, { document: target });
        saved.current = target;
        onSaved(w);
        setVersions(null);
        setSave((s) => (s === "saving" ? "saved" : s));
      } catch (e) {
        setSave("error");
        onError(e instanceof Error ? e.message : String(e));
      }
    }, SAVE_DELAY);
    return () => clearTimeout(timer);
  }, [h.present, errors.length, preview, workflow.id]);

  useEffect(() => {
    if (!showVersions || versions) return;
    fetchWorkflowVersions(workflow.id).then(setVersions, (e: Error) => onError(e.message));
  }, [showVersions, versions, workflow.id]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (typing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || preview) return;
      e.preventDefault();
      setH(e.shiftKey ? redo : undo);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [preview]);

  const onNodesChange = useCallback((changes: NodeChangeset<GraphNode>) => {
    for (const c of changes) {
      if (c.type === "position" && c.position) apply((d) => moveNode(d, c.id, c.position!), c.dragging ? c.id : undefined);
      else if (c.type === "select" && c.selected) setSel({ kind: "node", id: c.id });
      else if (c.type === "select") setSel((s) => (s?.kind === "node" && s.id === c.id ? null : s));
    }
  }, [apply]);
  const onEdgesChange = useCallback((changes: EdgeChangeset<GraphEdge>) => {
    for (const c of changes) {
      if (c.type === "select" && c.selected) setSel({ kind: "edge", id: c.id });
      else if (c.type === "select") setSel((s) => (s?.kind === "edge" && s.id === c.id ? null : s));
    }
  }, [apply]);
  // Backspace on a node emits separate node and edge removals; folding them here keeps the deletion a single undo step.
  const onDelete = useCallback<OnDelete<GraphNode, GraphEdge>>(({ nodes, edges }) => {
    const gone = new Set([...nodes, ...edges].map((x) => x.id));
    apply((d) => removeEdges(removeNodes(d, nodes.map((n) => n.id)), edges.map((e) => e.id)));
    setSel((s) => (s && gone.has(s.id) ? null : s));
  }, [apply]);
  const onConnect = useCallback((c: Connection) => { if (c.source && c.target) apply((d) => connect(d, c.source, c.target)); }, [apply]);
  const onDrop = useCallback((e: React.DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_TYPE) as NodeType;
    if (!NODE_TYPES.includes(type)) return;
    e.preventDefault();
    const position = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    apply((d) => addNode(d, type, { x: position.x - 80, y: position.y - 20 }));
  }, [apply, flow]);

  const restore = () => {
    if (!preview) return;
    apply(() => preview.document);
    setPreview(null);
    setSel(null);
  };
  const viewVersion = (v: number) => {
    if (v === workflow.version) return setPreview(null);
    fetchWorkflow(workflow.id, v).then((w) => { setPreview(w); setSel(null); }, (e: Error) => onError(e.message));
  };
  const node = sel?.kind === "node" ? doc.nodes.find((n) => n.id === sel.id) : undefined;
  const edge = sel?.kind === "edge" ? doc.edges.find((e) => e.id === sel.id) : undefined;
  const status = { saved: `Saved · v${workflow.version}`, dirty: "Unsaved changes", saving: "Saving…", invalid: `Not saved: ${errors.length} error${errors.length === 1 ? "" : "s"}`, error: "Save failed" }[save];

  return (
    <div className="wf-editor">
      <div className="wf-toolbar">
        <button className="quiet" onClick={() => setH(undo)} disabled={!h.past.length || !!preview} title="Undo (⌘Z)" aria-label="Undo"><Undo2 /></button>
        <button className="quiet" onClick={() => setH(redo)} disabled={!h.future.length || !!preview} title="Redo (⇧⌘Z)" aria-label="Redo"><Redo2 /></button>
        <span className={`wf-save ${save}`} role="status">{preview ? `Viewing v${preview.version} (read-only)` : status}</span>
        {byId.general.length > 0 && <span className="wf-general-errors" role="alert">{byId.general.join(" · ")}</span>}
        <span className="wf-toolbar-right">
          <button className={showVersions ? "on" : "quiet"} aria-pressed={showVersions} onClick={() => setShowVersions((v) => !v)}><HistoryIcon /> History</button>
          <button className={isDefault ? "on" : ""} disabled={isDefault} onClick={onSetDefault} title={isDefault ? "New tasks in this project use this workflow" : "Use this workflow for new tasks in this project"}><Star /> {isDefault ? "Project default" : "Set as project default"}</button>
        </span>
      </div>
      <div className="wf-body">
        <Palette />
        <div className="wf-canvas" ref={canvasRef} onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }} onDrop={onDrop}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} forceColorMode={theme} fitView fitViewOptions={FIT_VIEW} proOptions={{ hideAttribution: true }}
            nodesDraggable={!preview} nodesConnectable={!preview} elementsSelectable deleteKeyCode={preview ? null : ["Backspace", "Delete"]}
            onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onDelete={onDelete} onPaneClick={() => setSel(null)} minZoom={0.2} maxZoom={2}>
            <Background gap={20} />
            <Controls showInteractive={false} />
          </ReactFlow>
          {preview && <div className="wf-preview-bar">Version {preview.version} · saved {ago(preview.updated_at)}. <button className="primary" onClick={restore}>Restore as new version</button> <button onClick={() => setPreview(null)}>Back to latest</button></div>}
        </div>
        {showVersions && <aside className="wf-versions" aria-label="Version history">
          <h3>Versions</h3>
          {!versions ? <p className="muted">Loading…</p> : versions.map((v) => (
            <button key={v.version} className={`quiet ${(preview?.version ?? workflow.version) === v.version ? "on" : ""}`} onClick={() => viewVersion(v.version)}>
              <strong>v{v.version}</strong> <span className="muted">{v.actor.replace(/^[^:]+:/, "")} · {ago(v.created_at)}</span>
            </button>
          ))}
        </aside>}
        {!preview && node && <NodePanel doc={doc} node={node} errors={byId.nodes.get(node.id) ?? []} skills={skills}
          onLabel={(label) => apply((d) => updateNode(d, node.id, { label: label || undefined }))} onSettings={(patch) => apply((d) => updateSettings(d, node.id, patch))}
          onEntry={() => apply((d) => setEntry(d, node.id))} onDelete={() => { apply((d) => removeNodes(d, [node.id])); setSel(null); }} onClose={() => setSel(null)} />}
        {!preview && edge && <EdgePanel doc={doc} edge={edge} errors={byId.edges.get(edge.id) ?? []}
          onChange={(patch) => apply((d) => updateEdge(d, edge.id, patch))} onDelete={() => { apply((d) => removeEdges(d, [edge.id])); setSel(null); }} onClose={() => setSel(null)} />}
      </div>
    </div>
  );
}
