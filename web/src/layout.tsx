import { useCallback, useEffect, useRef, useState } from "react";

export type Panel = "sidebar" | "chat" | "detail";
const PANELS: Panel[] = ["sidebar", "chat", "detail"];
interface Layout { sidebar: number; chat: number; detail: number; hidden: Record<Panel, boolean> }

const KEY = "tt.layout";
const BOARD_MIN = 320;
const LIMITS: Record<Panel, { min: number; max: number; def: number }> = {
  sidebar: { min: 160, max: 480, def: 232 },
  chat: { min: 280, max: 720, def: 360 },
  detail: { min: 320, max: 800, def: 420 },
};
const DEFAULT: Layout = { sidebar: LIMITS.sidebar.def, chat: LIMITS.chat.def, detail: LIMITS.detail.def, hidden: { sidebar: false, chat: false, detail: false } };

// Side panels overlay the board instead of squeezing it below this width.
const isOverlay = (winW: number) => winW < BOARD_MIN + LIMITS.sidebar.min + LIMITS.chat.min;

const clamp = (p: Panel, w: number) => Math.round(Math.min(LIMITS[p].max, Math.max(LIMITS[p].min, w)));

const load = (): Layout => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Layout> | null;
    if (!s) return isOverlay(window.innerWidth) ? { ...DEFAULT, hidden: { sidebar: true, chat: true, detail: false } } : DEFAULT;
    return {
      sidebar: clamp("sidebar", Number(s.sidebar) || DEFAULT.sidebar),
      chat: clamp("chat", Number(s.chat) || DEFAULT.chat),
      detail: clamp("detail", Number(s.detail) || DEFAULT.detail),
      hidden: { sidebar: !!s.hidden?.sidebar, chat: !!s.hidden?.chat, detail: !!s.hidden?.detail },
    };
  } catch { return DEFAULT; }
};

const useWindowWidth = () => {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
};

// `shown` lets a panel that is not hidden still be absent (e.g. detail with no task selected).
export function useLayout(shown: Partial<Record<Panel, boolean>> = {}) {
  const [layout, setLayout] = useState<Layout>(load);
  const winW = useWindowWidth();
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(layout)); }, [layout]);

  const toggle = useCallback((p: Panel) => setLayout((l) => ({ ...l, hidden: { ...l.hidden, [p]: !l.hidden[p] } })), []);
  const resize = useCallback((p: Panel, w: number) => setLayout((l) => ({ ...l, [p]: clamp(p, w) })), []);
  const reset = useCallback((p: Panel) => resize(p, LIMITS[p].def), [resize]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "b") { e.preventDefault(); toggle("sidebar"); }
      else if (k === "j") { e.preventDefault(); toggle("chat"); }
      else if (k === "i") { e.preventDefault(); toggle("detail"); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [toggle]);

  const overlay = isOverlay(winW);
  const visible = (p: Panel) => !layout.hidden[p] && shown[p] !== false;
  const widths = { sidebar: layout.sidebar, chat: layout.chat, detail: layout.detail };
  if (!overlay) {
    // Shrink panels (detail, then chat, then sidebar) so the board keeps BOARD_MIN; drop below a panel's min only if it is shown alone.
    let spare = winW - BOARD_MIN - PANELS.reduce((n, p) => n + (visible(p) ? widths[p] : 0), 0);
    for (const p of ["detail", "chat", "sidebar"] as Panel[]) {
      if (spare >= 0 || !visible(p)) continue;
      const next = Math.max(LIMITS[p].min, widths[p] + spare);
      spare += next - widths[p];
      widths[p] = next;
    }
  } else {
    widths.sidebar = Math.min(widths.sidebar, winW - 48);
    widths.chat = Math.min(widths.chat, winW - 48);
    widths.detail = Math.min(widths.detail, winW - 48);
  }

  return { hidden: layout.hidden, widths, overlay, toggle, resize, reset };
}

export function Divider({ panel, width, side, onResize, onReset }: {
  panel: Panel; width: number; side: "left" | "right";
  onResize: (p: Panel, w: number) => void; onReset: (p: Panel) => void;
}) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.x;
    onResize(panel, drag.current.w + (side === "left" ? dx : -dx));
  };
  const onPointerUp = () => { drag.current = null; document.body.classList.remove("resizing"); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10;
    const dir = side === "left" ? 1 : -1;
    if (e.key === "ArrowLeft") { e.preventDefault(); onResize(panel, width - step * dir); }
    else if (e.key === "ArrowRight") { e.preventDefault(); onResize(panel, width + step * dir); }
  };
  return (
    <div
      className={`divider ${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${panel}`}
      aria-valuenow={width}
      aria-valuemin={LIMITS[panel].min}
      aria-valuemax={LIMITS[panel].max}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => onReset(panel)}
      onKeyDown={onKeyDown}
    />
  );
}
