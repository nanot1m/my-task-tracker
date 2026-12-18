import { useCallback, useEffect, useRef, useState } from "react";

export type Panel = "sidebar" | "right";
type Tab = "chat" | "detail";
interface Layout {
  sidebar: number;
  right: number;
  sidebarOpen: boolean;
  open: boolean;
  tab: Tab;
  pinned: boolean;
  selectedId: string | null;
}

const KEY = "tt.layout";
const BOARD_MIN = 320;
const LIMITS = {
  sidebar: { min: 160, max: 480, def: 200 },
  right: { min: 320, max: 800, def: 480 },
};
const isOverlay = (width: number) => width < BOARD_MIN + LIMITS.sidebar.min + LIMITS.right.min;
const clamp = (p: Panel, w: number) => Math.round(Math.min(LIMITS[p].max, Math.max(LIMITS[p].min, w)));

function load(): Layout {
  let s: Partial<Layout> & { chat?: number; hidden?: { sidebar?: boolean; chat?: boolean } } = {};
  try { s = JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {}; } catch { /* use defaults */ }
  const wide = !isOverlay(window.innerWidth);
  return {
    sidebar: clamp("sidebar", Number(s.sidebar) || LIMITS.sidebar.def),
    right: clamp("right", Number(s.right ?? s.chat) || LIMITS.right.def),
    sidebarOpen: s.sidebarOpen ?? (s.hidden ? !s.hidden.sidebar : wide),
    open: s.open ?? (s.hidden ? !s.hidden.chat : wide),
    tab: s.tab === "detail" ? "detail" : "chat",
    pinned: !!s.pinned,
    selectedId: s.selectedId ?? null,
  };
}

const useWindowWidth = () => {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
};

export function useLayout() {
  const [layout, setLayout] = useState<Layout>(load);
  const winW = useWindowWidth();
  const overlay = isOverlay(winW);
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(layout)); }, [layout]);

  const show = useCallback((tab: Tab, id?: string, toggle = false) => {
    setLayout(l => ({
      ...l, tab, selectedId: id ?? l.selectedId,
      open: !(toggle && l.open && (l.tab === tab || l.pinned)),
      sidebarOpen: !overlay && l.sidebarOpen,
    }));
  }, [overlay]);
  const toggleSidebar = useCallback(() => setLayout(l => ({
    ...l, sidebarOpen: !l.sidebarOpen || (overlay && l.open), open: !overlay && l.open,
  })), [overlay]);
  const dismiss = () => setLayout(l => ({ ...l, sidebarOpen: false, open: false }));
  const closeTask = useCallback(() => setLayout(l => ({
    ...l, selectedId: null, tab: "chat", pinned: false, open: l.pinned || !overlay,
  })), [overlay]);
  const selectTab = (tab: Tab) => setLayout(l => ({ ...l, tab, pinned: false }));
  const pin = () => setLayout(l => ({ ...l, pinned: !l.pinned }));
  // A desktop layout restored on mobile can have both drawers open.
  const sidebarOpen = layout.sidebarOpen && !(overlay && layout.open);
  const resize = useCallback((p: Panel, w: number) => setLayout((l) => ({ ...l, [p]: clamp(p, w) })), []);
  const reset = useCallback((p: Panel) => resize(p, LIMITS[p].def), [resize]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "b") { e.preventDefault(); toggleSidebar(); }
      else if (k === "j") { e.preventDefault(); show("chat", undefined, true); }
      else if (k === "i") { e.preventDefault(); show("detail", undefined, true); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [toggleSidebar, show]);

  const available = overlay ? winW - 48 : winW - BOARD_MIN;
  const sidebar = Math.min(layout.sidebar, available - (!overlay && layout.open ? LIMITS.right.min : 0));
  const right = Math.min(layout.right, available - (sidebarOpen && !overlay ? sidebar : 0));
  return { ...layout, sidebarOpen, widths: { sidebar, right }, overlay, show, selectTab, toggleSidebar, dismiss, closeTask, pin, resize, reset };
}

export function Divider({ panel, width, side, onResize, onReset }: {
  panel: Panel; width: number; side: "left" | "right";
  onResize: (p: Panel, w: number) => void; onReset: (p: Panel) => void;
}) {
  const drag = useRef<{ x: number; w: number; layout: HTMLElement | null } | null>(null);
  const frame = useRef(0);
  const live = useRef(width);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, w: width, layout: e.currentTarget.closest<HTMLElement>(".layout") };
    live.current = width;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
  };
  // Dragging only moves the CSS variable; React state is committed once on release so the app does not re-render per frame.
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.x;
    live.current = clamp(panel, drag.current.w + (side === "left" ? dx : -dx));
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      drag.current?.layout?.style.setProperty(`--${panel}-w`, `${live.current}px`);
    });
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    drag.current.layout?.style.setProperty(`--${panel}-w`, `${live.current}px`);
    drag.current = null;
    document.body.classList.remove("resizing");
    onResize(panel, live.current);
  };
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
