import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { filterCommands, type Command } from "./keys";
import "./CommandPalette.css";

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const shown = filterCommands(commands, query).slice(0, 40);
  const active = shown[Math.min(cursor, shown.length - 1)];

  useEffect(() => {
    const opener = document.activeElement;
    dialog.current?.showModal();
    input.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    // Let the dialog unmount and focus return to the opener before the command moves focus elsewhere.
    queueMicrotask(c.run);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) { e.preventDefault(); setCursor(c => Math.min(shown.length - 1, c + 1)); }
    else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) { e.preventDefault(); setCursor(c => Math.max(0, c - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); run(active); }
  };

  return (
    <dialog className="palette" ref={dialog} aria-label="Command palette" onCancel={e => { e.preventDefault(); onClose(); }}
      onClose={onClose} onClick={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={onKeyDown}>
      <div className="palette-input">
        <Search aria-hidden />
        <input ref={input} className="input" placeholder="Type a command or task…" aria-label="Command" role="combobox" aria-expanded
          aria-controls="palette-list" aria-activedescendant={active ? `palette-${active.id}` : undefined}
          value={query} onChange={e => { setQuery(e.target.value); setCursor(0); }} />
      </div>
      <ul id="palette-list" role="listbox" className="palette-list">
        {shown.length === 0 && <li className="palette-empty">No matching commands</li>}
        {shown.map((c, i) => {
          const heading = c.group && shown[i - 1]?.group !== c.group;
          return (
            <li key={c.id} id={`palette-${c.id}`} role="option" aria-selected={c === active}
              className={c === active ? "on" : undefined}
              onPointerMove={() => setCursor(i)} onClick={() => run(c)}>
              {heading && <span className="palette-group">{c.group}</span>}
              <span className="palette-label">{c.label}</span>
              {c.hint && <kbd>{c.hint}</kbd>}
            </li>
          );
        })}
      </ul>
    </dialog>
  );
}
