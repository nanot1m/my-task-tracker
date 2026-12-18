import { X } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Popover } from "./popover";
import "./QueuedMessage.css";

export function QueuedMessage({ className, onRemove, children }: { className: string; onRemove: () => void; children: ReactNode }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); onRemove(); }
    if (e.key === "Escape" && menu) { e.stopPropagation(); setMenu(null); }
  };
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  return (
    <div className={`${className} queued`} tabIndex={0} aria-label="Queued message" onKeyDown={onKeyDown} onContextMenu={onContextMenu}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(null); }}>
      {children}
      <button type="button" className="x" title="Remove from queue" aria-label="Remove from queue" onClick={onRemove}><X /></button>
      {menu && (
        <Popover anchor={() => ({ left: menu.x, top: menu.y, right: menu.x, bottom: menu.y, width: 0, height: 0 })} className="card-options" role="menu"
          onMouseDown={(e) => e.preventDefault()} onClick={() => setMenu(null)}>
          <div className="group"><button type="button" className="danger" role="menuitem" onClick={onRemove}><span className="icon"><X /></span><span className="label">Remove from queue</span></button></div>
        </Popover>
      )}
    </div>
  );
}
