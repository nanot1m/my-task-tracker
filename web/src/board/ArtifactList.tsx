import { useState, type FormEvent } from "react";
import { ArrowUpRight, Check, FileCode, FileText, GitBranch, GitCommitHorizontal, GitPullRequest, Image, Link, Paperclip, Pencil, Plus, Trash2, X } from "lucide-react";
import { addArtifact, removeArtifact } from "../api/tasks";
import { ago } from "../format";
import type { Project } from "../Sidebar";
import type { Artifact, Task } from "../types";
import { artifactKind, artifactLocation, artifactTitle, isFileArtifact, type ArtifactKind } from "./artifacts";
import { Actor } from "./CardMeta";
import { FilePreview } from "./FilePreview";
import { PrStatusChip } from "./StatusChips";
import "../artifacts.css";

const ICONS: Record<ArtifactKind, typeof Link> = { pr: GitPullRequest, branch: GitBranch, commit: GitCommitHorizontal, file: FileCode, image: Image, link: Link, document: FileText };
const KIND_LABEL: Record<ArtifactKind, string> = { pr: "Pull request", branch: "Branch", commit: "Commit", file: "File", image: "Image", link: "Link", document: "Document" };

function LabelEditor({ t, a, onDone }: { t: Task; a: Artifact; onDone: () => void }) {
  const [label, setLabel] = useState(a.label ?? "");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const error = label.trim() && label.trim() !== a.label ? await addArtifact(t.id, a.url, label.trim()) : null;
    if (error) alert(error); else onDone();
  };
  return <form className="artifact-edit" onSubmit={submit}>
    <input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" aria-label="Artifact label" onKeyDown={(e) => { if (e.key === "Escape") onDone(); }} />
    <button type="submit" className="quiet" aria-label="Save label"><Check /></button>
    <button type="button" className="quiet" aria-label="Cancel" onClick={onDone}><X /></button>
  </form>;
}

function Row({ t, a, project, branchUrl, onPreview }: { t: Task; a: Artifact; project?: Project; branchUrl?: string | null; onPreview: (path: string) => void }) {
  const [editing, setEditing] = useState(false);
  const kind = artifactKind(a.url);
  const Icon = ICONS[kind];
  const title = artifactTitle(a);
  const where = artifactLocation(a.url, { projectPath: project?.path, projectName: project?.name, taskId: t.id });
  const href = /^https?:\/\//i.test(a.url) ? a.url : kind === "branch" ? branchUrl ?? undefined : undefined;
  const remove = async () => {
    if (!confirm(`Remove ${title} from this task's artifacts?`)) return;
    const error = await removeArtifact(t.id, a.url);
    if (error) alert(error);
  };
  const name = href ? <a href={href} target="_blank" rel="noreferrer" className="name" title={a.url}>{title} <ArrowUpRight /></a>
    : isFileArtifact(a.url) ? <button type="button" className="name link" title={a.url} onClick={() => onPreview(a.url)}>{title}</button>
    : <code className="name" title={a.url}>{title}</code>;
  return <li className={`artifact ${kind}`}>
    <Icon className="kind" aria-label={KIND_LABEL[kind]} />
    <div className="main">
      {editing ? <LabelEditor t={t} a={a} onDone={() => setEditing(false)} /> : <div className="head">
        {name}
        {kind === "pr" && <PrStatusChip pr={a.pr} url={a.url} autoMerge={t.auto_merge_effective} />}
      </div>}
      <div className="sub">
        {where && <span className="where" title={a.url}>{where}</span>}
        <Actor id={a.actor} />
        <time dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>{ago(a.created_at)}</time>
      </div>
    </div>
    {!editing && <div className="row-actions">
      <button type="button" className="quiet" aria-label={`Edit label of ${title}`} title="Edit label" onClick={() => setEditing(true)}><Pencil /></button>
      <button type="button" className="quiet" aria-label={`Remove ${title}`} title="Remove" onClick={remove}><Trash2 /></button>
    </div>}
  </li>;
}

function AddForm({ t, onDone }: { t: Task; onDone: () => void }) {
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const err = await addArtifact(t.id, url.trim(), label.trim() || undefined);
    if (err) setError(err); else onDone();
  };
  return <form className="artifact-add" onSubmit={submit}>
    <input className="input" autoFocus required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="URL, branch, or file path" aria-label="Artifact URL or path" />
    <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (optional)" aria-label="Artifact label" />
    <div className="buttons">
      {error && <span role="alert">{error}</span>}
      <button type="button" className="quiet" onClick={onDone}>Cancel</button>
      <button type="submit" disabled={!url.trim()}>Add</button>
    </div>
  </form>;
}

export function ArtifactList({ t, project, branch, branchUrl, showBranch }: { t: Task; project?: Project; branch: string; branchUrl?: string | null; showBranch: boolean }) {
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const attached = t.artifacts.some((a) => a.url === branch);
  const rows = showBranch && !attached ? [{ url: branch, label: null, actor: t.assignee ?? t.created_by, created_at: t.updated_at, pr: null } as Artifact, ...t.artifacts] : t.artifacts;
  const ordered = [...rows].sort((a, b) => (a.url === branch ? -1 : b.url === branch ? 1 : 0));
  if (!ordered.length && !adding) return <div className="section artifacts-section"><h3><Paperclip /> Artifacts <button type="button" className="quiet add" onClick={() => setAdding(true)}><Plus /> Add</button></h3></div>;
  return <div className="section artifacts-section">
    <h3><Paperclip /> Artifacts <span className="n">{t.artifacts.length}</span>
      {!adding && <button type="button" className="quiet add" onClick={() => setAdding(true)} aria-label="Add artifact"><Plus /> Add</button>}
    </h3>
    {adding && <AddForm t={t} onDone={() => setAdding(false)} />}
    <ul className="artifact-list">
      {ordered.map((a) => <Row key={a.url} t={t} a={a} project={project} branchUrl={branchUrl} onPreview={setPreview} />)}
    </ul>
    {preview && <FilePreview taskId={t.id} path={preview} onClose={() => setPreview(null)} />}
  </div>;
}
