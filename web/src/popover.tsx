import { useLayoutEffect, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";

export type Align = "start" | "end" | "center";
const GAP = 4;
const PAD = 8;

export function place(anchor: DOMRect, panel: { width: number; height: number }, align: Align,
  viewport = { width: window.innerWidth, height: window.innerHeight }) {
  const below = anchor.bottom + GAP;
  const fits = below + panel.height <= viewport.height - PAD;
  const roomAbove = anchor.top - GAP - panel.height >= PAD;
  const flip = !fits && roomAbove;
  const top = flip ? anchor.top - GAP - panel.height : below;
  const wanted = align === "start" ? anchor.left : align === "end" ? anchor.right - panel.width : anchor.left + (anchor.width - panel.width) / 2;
  const left = Math.max(PAD, Math.min(wanted, viewport.width - PAD - panel.width));
  return { top: Math.round(top), left: Math.round(left), placement: flip ? "top" : "bottom" } as const;
}

export function Popover({ anchor, align = "start", className, style, children, ref, ...rest }: {
  anchor: RefObject<HTMLElement | null>;
  align?: Align;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "style" | "className" | "children">) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<ReturnType<typeof place> | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const update = () => {
      const a = anchor.current;
      if (!a) return;
      setPos(place(a.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight }, align));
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
  }, [el, anchor, align]);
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
