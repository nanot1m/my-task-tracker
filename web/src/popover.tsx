import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./popover.css";

export type Align = "start" | "end" | "center";
export type Side = "top" | "bottom";
export interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
const GAP = 4;
const PAD = 8;

export interface PlaceOptions {
  viewport?: { width: number; height: number };
  side?: Side;
  // Extra rectangle the panel must also stay inside (e.g. the board), on top of the viewport.
  bounds?: Box | null;
}

export function place(anchor: Box, panel: { width: number; height: number }, align: Align, options: PlaceOptions = {}) {
  const { viewport = { width: window.innerWidth, height: window.innerHeight }, side: prefer = "bottom", bounds = null } = options;
  const minTop = Math.max(PAD, bounds ? bounds.top + PAD : PAD);
  const maxTop = Math.min(viewport.height - PAD, bounds ? bounds.bottom - PAD : Infinity) - panel.height;
  const minLeft = Math.max(PAD, bounds ? bounds.left + PAD : PAD);
  const maxLeft = Math.min(viewport.width - PAD, bounds ? bounds.right - PAD : Infinity) - panel.width;
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - panel.height;
  const fitsBelow = below <= maxTop;
  const fitsAbove = above >= minTop;
  const side: Side = prefer === "bottom" ? (fitsBelow || !fitsAbove ? "bottom" : "top") : (fitsAbove || !fitsBelow ? "top" : "bottom");
  const wantedTop = side === "bottom" ? below : above;
  const wantedLeft = align === "start" ? anchor.left : align === "end" ? anchor.right - panel.width : anchor.left + (anchor.width - panel.width) / 2;
  const top = Math.max(minTop, Math.min(wantedTop, maxTop));
  const left = Math.max(minLeft, Math.min(wantedLeft, maxLeft));
  return { top: Math.round(top), left: Math.round(left), placement: side } as const;
}

export type Anchor = RefObject<HTMLElement | null> | (() => Box | null);

export function Popover({ anchor, align = "start", side = "bottom", bounds, deps = [], className, style, children, ref, ...rest }: {
  anchor: Anchor;
  align?: Align;
  side?: Side;
  bounds?: RefObject<HTMLElement | null>;
  deps?: unknown[];
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "style" | "className" | "children">) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<ReturnType<typeof place> | null>(null);
  // Anchor getters are usually inline closures; reading them through a ref keeps a new identity from re-running the effect every render.
  const getAnchor = useRef(anchor);
  getAnchor.current = anchor;
  useLayoutEffect(() => {
    if (!el) return;
    const update = () => {
      const anchor = getAnchor.current;
      const a = typeof anchor === "function" ? anchor() : anchor.current?.getBoundingClientRect();
      if (!a) return;
      const limit = bounds?.current?.getBoundingClientRect() ?? null;
      setPos(place(a, { width: el.offsetWidth, height: el.offsetHeight }, align, { side, bounds: limit }));
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, [el, align, side, bounds, ...deps]);
  return createPortal(
    <div {...rest} className={`popover${className ? " " + className : ""}`} data-placement={pos?.placement}
      ref={node => {
        setEl(node);
        if (typeof ref === "function") ref(node); else if (ref) ref.current = node;
      }}
      style={{ ...style, position: "fixed", top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? undefined : "hidden" }}>
      {children}
    </div>,
    document.body);
}
