import type { CanvasDocument } from "./store.js";

// Excalidraw element fields the summary depends on; everything else is passed through in raw mode.
interface Element {
  id: string;
  type: string;
  isDeleted?: boolean;
  text?: string;
  containerId?: string | null;
  boundElements?: { id: string; type: string }[] | null;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
  frameId?: string | null;
  groupIds?: string[];
  name?: string | null;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface CanvasSummary {
  texts: { id: string; text: string }[];
  shapes: { id: string; type: string; label?: string; frame?: string }[];
  arrows: { id: string; from?: string; to?: string; label?: string }[];
  frames: { id: string; name?: string; children: string[] }[];
  groups: { id: string; members: string[] }[];
  images: number;
  freedraw: number;
}

const SHAPES = new Set(["rectangle", "ellipse", "diamond"]);
const ARROWS = new Set(["arrow", "line"]);

export function elementsOf(document: CanvasDocument): Element[] {
  const els = (document as { elements?: unknown }).elements;
  if (!Array.isArray(els)) return [];
  return (els as Element[]).filter((e) => e && typeof e === "object" && !e.isDeleted);
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

export function summarizeCanvas(document: CanvasDocument): CanvasSummary {
  const els = elementsOf(document);
  const byId = new Map(els.map((e) => [e.id, e]));
  const labelOf = new Map<string, string>();
  for (const e of els) {
    if (e.type === "text" && e.containerId && clean(e.text)) labelOf.set(e.containerId, clean(e.text));
  }
  const describe = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const label = labelOf.get(id);
    const target = byId.get(id);
    if (label) return label;
    if (target?.type === "text") return clean(target.text) || id;
    if (target?.type === "frame") return clean(target.name) || id;
    return id;
  };

  const summary: CanvasSummary = { texts: [], shapes: [], arrows: [], frames: [], groups: [], images: 0, freedraw: 0 };
  const groups = new Map<string, string[]>();
  for (const e of els) {
    for (const g of e.groupIds ?? []) groups.set(g, [...(groups.get(g) ?? []), e.id]);
    const frame = e.frameId ? describe(e.frameId) : undefined;
    if (e.type === "text") {
      if (!e.containerId && clean(e.text)) summary.texts.push({ id: e.id, text: clean(e.text) });
    } else if (SHAPES.has(e.type)) {
      summary.shapes.push({ id: e.id, type: e.type, label: labelOf.get(e.id), frame });
    } else if (ARROWS.has(e.type)) {
      summary.arrows.push({ id: e.id, from: describe(e.startBinding?.elementId), to: describe(e.endBinding?.elementId), label: labelOf.get(e.id) });
    } else if (e.type === "frame" || e.type === "magicframe") {
      summary.frames.push({ id: e.id, name: clean(e.name) || undefined, children: els.filter((c) => c.frameId === e.id).map((c) => c.id) });
    } else if (e.type === "image") summary.images++;
    else if (e.type === "freedraw") summary.freedraw++;
  }
  summary.groups = [...groups].map(([id, members]) => ({ id, members })).filter((g) => g.members.length > 1);
  return summary;
}
