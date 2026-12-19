import { Check, ChevronDown, Copy, ExternalLink, FolderGit2, FolderOpen } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createWorktree, fetchEditors, fetchWorktree, openPath, revealPath, type EditorInfo, type Worktree } from "../api/open";
import { usePersistedState } from "../persist";
import { Popover } from "../popover";
import { showToast } from "../toast";
import "./OpenIn.css";

const isMac = /Mac/i.test(navigator.platform);
export const REVEAL_LABEL = isMac ? "Reveal in Finder" : navigator.platform.startsWith("Win") ? "Reveal in Explorer" : "Reveal in file manager";

export function useEditors(active = true) {
  const [state, setState] = useState<{ editors: EditorInfo[]; platform: string }>();
  useEffect(() => { if (!active) return; let on = true; fetchEditors().then((e) => { if (on) setState(e); }); return () => { on = false; }; }, [active]);
  return state?.editors ?? [];
}

export const useEditorChoice = () => usePersistedState<string>("tt.editor", "");

export const pickEditor = (editors: EditorInfo[], choice: string) => editors.find((e) => e.id === choice) ?? editors[0];

export const copyPath = async (path: string) => {
  try { await navigator.clipboard.writeText(path); showToast({ text: "Path copied" }); }
  catch { showToast({ text: `Could not copy: ${path}` }); }
};

export const openIn = async (path: string, editor: EditorInfo | undefined) => {
  if (!editor && window.desktop?.openPath) { const err = await window.desktop.openPath(path); if (err) showToast({ text: err }); return; }
  const err = await openPath(path, editor?.id ?? "");
  if (err) showToast({ text: `Could not open: ${err}` });
};

export const reveal = async (path: string) => {
  const err = await revealPath(path);
  if (err) showToast({ text: `Could not reveal: ${err}` });
};

export function useWorktree(taskId: string, active: boolean, refreshKey = "") {
  const [wt, setWt] = useState<Worktree | null>();
  useEffect(() => {
    if (!active) return;
    let on = true;
    fetchWorktree(taskId).then((w) => { if (on) setWt(w); });
    return () => { on = false; };
  }, [taskId, active, refreshKey]);
  const create = async () => {
    const { error, data } = await createWorktree(taskId);
    if (error) { showToast({ text: `Could not create worktree: ${error}` }); return; }
    setWt(data as unknown as Worktree);
  };
  return { worktree: wt, create };
}

export const MISSING_HINT = "No worktree yet: it is created when the task is launched, or removed by clean-up";

// Menu rows shared by the card menu and the split button; `item` renders a row in the host's menu style.
export function OpenInItems({ path, missing, editors, choice, onChoose, onCreate, item }: {
  path: string | null; missing: boolean; editors: EditorInfo[]; choice: string; onChoose: (id: string) => void; onCreate?: () => void;
  item: (label: string, icon: ReactNode, onClick: () => void, opts?: { hint?: string; disabled?: boolean; title?: string; checked?: boolean }) => ReactNode;
}) {
  const disabled = missing || !path;
  const title = missing ? MISSING_HINT : undefined;
  return <>
    {editors.length === 0 && item("Open folder", <ExternalLink />, () => path && openIn(path, undefined), { hint: "no editor CLI on PATH", disabled, title })}
    {editors.map((e) => item(`Open in ${e.name}`, <ExternalLink />, () => { onChoose(e.id); if (path) openIn(path, e); }, { disabled, title, checked: e.id === choice }))}
    {item(REVEAL_LABEL, <FolderOpen />, () => path && reveal(path), { disabled, title })}
    {item("Copy path", <Copy />, () => path && copyPath(path), { disabled: !path })}
    {missing && onCreate && item("Create worktree", <FolderGit2 />, onCreate, { hint: "from the task branch" })}
  </>;
}

export function OpenIn({ path, missing = false, onCreate, label = "Open in" }: { path: string | null; missing?: boolean; onCreate?: () => void; label?: string }) {
  const editors = useEditors();
  const [choice, setChoice] = useEditorChoice();
  const editor = pickEditor(editors, choice);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const disabled = missing || !path;
  const name = editor?.name ?? "editor";
  return (
    <span className="open-in" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <button type="button" disabled={disabled} title={missing ? MISSING_HINT : path ? `${label} ${name}: ${path}` : undefined}
        onClick={() => path && openIn(path, editor)}><ExternalLink /> {label} {name}</button>
      <button ref={trigger} type="button" className="open-in-more" aria-label="More ways to open" aria-haspopup="menu" aria-expanded={open}
        onClick={(e) => { e.currentTarget.focus(); setOpen(!open); }}><ChevronDown /></button>
      {open && <Popover anchor={trigger} align="end" role="menu" className="card-options open-in-menu" ref={panel} onMouseDown={(e) => e.preventDefault()} onClick={close}>
        <OpenInItems path={path} missing={missing} editors={editors} choice={choice} onChoose={setChoice} onCreate={onCreate}
          item={(text, icon, onClick, o = {}) => <button key={text} type="button" role="menuitem" disabled={o.disabled} title={o.title} onClick={onClick}>
            <span className="icon">{o.checked ? <Check /> : icon}</span><span className="label">{text}</span><span className="hint">{o.hint ?? ""}</span></button>} />
      </Popover>}
    </span>
  );
}
