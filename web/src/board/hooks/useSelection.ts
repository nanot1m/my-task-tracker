import { type RefObject, useEffect, useRef, useState } from "react";
import type { PickEvent } from "../../types";
import { INTERACTIVE } from "../Card";
import { boxFrom, extendByArrow, marqueeSelect, rangeSelect, toggleOne } from "../selection";

// Card order within the column that holds `id`, so range and arrow selection never cross columns.
const columnOrder = (id: string) => {
  const card = document.querySelector(`[data-task-id="${CSS.escape(id)}"]`);
  return [...(card?.closest(".column")?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [])].map(el => el.dataset.taskId!);
};

export function useSelection(boardEl: RefObject<HTMLDivElement | null>) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [marquee, setMarquee] = useState<{ left: number; top: number; right: number; bottom: number } | null>(null);
  useEffect(() => {
    if (!picked.size) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") setPicked(new Set()); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [picked.size]);
  const pick = (id: string, e: PickEvent) => {
    if (e.shiftKey) setPicked(rangeSelect(columnOrder(id), anchor.current, id, picked));
    else if (e.metaKey || e.ctrlKey) { setPicked(toggleOne(picked, id)); anchor.current = id; }
    else { setPicked(new Set([id])); anchor.current = id; }
  };
  const extend = (id: string, direction: -1 | 1) => {
    const next = extendByArrow(columnOrder(id), anchor.current, id, direction);
    if (!next) return;
    anchor.current ??= id;
    setPicked(next.selection);
    document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(next.focus)}"]`)?.focus();
  };
  const startMarquee = (e: React.PointerEvent) => {
    const target = e.target as Element;
    if (e.button !== 0 || target.closest(`[data-task-id], h2, h3, ${INTERACTIVE}`)) return;
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const base = e.shiftKey || e.metaKey || e.ctrlKey ? [...picked] : [];
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < 4) return;
      moved = true;
      document.body.classList.add("marquee-active");
      const box = boxFrom(origin, { x: ev.clientX, y: ev.clientY });
      setMarquee(box);
      const cards = [...(boardEl.current?.querySelectorAll<HTMLElement>("[data-task-id]") ?? [])]
        .map(el => ({ id: el.dataset.taskId!, rect: el.getBoundingClientRect() }));
      setPicked(marqueeSelect(cards, box, base));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("marquee-active");
      setMarquee(null);
      if (!moved && !base.length) setPicked(new Set());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  const clear = () => setPicked(new Set());
  return { picked, marquee, pick, extend, startMarquee, clear };
}

export type Selection = ReturnType<typeof useSelection>;
