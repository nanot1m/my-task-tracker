import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

const OVERSCAN = 12;

export interface Window {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
  update: () => void;
  measure: (index: number) => (el: HTMLElement | null) => void;
}

// Renders only the rows near the viewport of `scroller`, keeping unrendered rows as spacers sized
// from measured heights (or `estimate` until a row has been seen). `list` is the element the rows live in.
export function useWindow(scroller: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, count: number, estimate: number): Window {
  const heights = useRef<number[]>([]);
  const gap = useRef(0);
  const [range, setRange] = useState({ start: 0, end: Math.min(count, OVERSCAN * 2) });
  const [, bump] = useState(0);
  if (heights.current.length > count) heights.current.length = count;

  const size = (i: number) => (heights.current[i] || estimate) + gap.current;
  const offset = (i: number) => { let y = 0; for (let k = 0; k < i; k++) y += size(k); return y; };
  const total = () => offset(count) - (count ? gap.current : 0);
  // Viewport y of the first row; the scroller's own rect does not move when it scrolls, so derive it from scrollTop.
  const rowsTop = (el: HTMLElement, ul: HTMLElement | null) => {
    if (!ul || ul === el) return el.getBoundingClientRect().top - el.scrollTop + (parseFloat(getComputedStyle(el).paddingTop) || 0);
    return ul.getBoundingClientRect().top;
  };

  const update = useCallback(() => {
    const el = scroller.current;
    const ul = list.current;
    if (!el) return;
    const from = el.getBoundingClientRect().top - rowsTop(el, ul);
    const to = from + el.clientHeight;
    let y = 0, start = 0;
    while (start < count && y + size(start) < from) y += size(start++);
    let end = start;
    while (end < count && y <= to) y += size(end++);
    start = Math.max(0, start - OVERSCAN);
    end = Math.min(count, end + OVERSCAN);
    setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
  }, [count, estimate, scroller, list]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (list.current) gap.current = parseFloat(getComputedStyle(list.current).rowGap) || 0;
    update();
    let frame = 0;
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", onScroll); ro?.disconnect(); cancelAnimationFrame(frame); };
  }, [update]);

  const refs = useRef<Array<(el: HTMLElement | null) => void>>([]);
  const indexOf = useRef(new Map<HTMLElement, number>());
  const observer = useRef<ResizeObserver | null>(null);
  const apply = (el: HTMLElement, index: number) => {
    const h = el.offsetHeight;
    if (!h || h === heights.current[index]) return;
    const sc = scroller.current;
    const above = sc && rowsTop(sc, list.current) + offset(index) < sc.getBoundingClientRect().top;
    const delta = h - (heights.current[index] || estimate);
    heights.current[index] = h;
    if (above && sc) sc.scrollTop += delta;
    bump((n) => n + 1);
  };
  const measure = useCallback((index: number) => refs.current[index] ??= (el) => {
    if (!el) {
      for (const [node, i] of indexOf.current) if (i === index) { observer.current?.unobserve(node); indexOf.current.delete(node); }
      return;
    }
    indexOf.current.set(el, index);
    apply(el, index);
    if (typeof ResizeObserver === "undefined") return;
    observer.current ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const i = indexOf.current.get(entry.target as HTMLElement);
        if (i !== undefined) apply(entry.target as HTMLElement, i);
      }
    });
    observer.current.observe(el);
  }, [estimate, scroller, list]);

  useLayoutEffect(() => () => observer.current?.disconnect(), []);

  let start = Math.min(range.start, count);
  const end = Math.min(range.end, count);
  if (start >= end && count) start = Math.max(0, end - OVERSCAN * 2);
  const padTop = start ? offset(start) - gap.current : 0;
  const padBottom = end < count ? total() - offset(end) : 0;
  return { start, end, padTop, padBottom, update, measure };
}
