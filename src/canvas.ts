import type { CanvasDocument } from "./store.js";
import { describeStyle, resolveShapeStyle, resolveTextStyle, shapeProps, textProps, type CanvasStyle } from "./canvas-style.js";

// Excalidraw element fields the summary depends on; everything else is passed through in raw mode.
interface Element {
  id: string;
  type: string;
  isDeleted?: boolean;
  text?: string;
  containerId?: string | null;
  boundElements?: { id: string; type: string }[] | null;
  startBinding?: { elementId: string; focus?: number; gap?: number } | null;
  endBinding?: { elementId: string; focus?: number; gap?: number } | null;
  frameId?: string | null;
  groupIds?: string[];
  name?: string | null;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  customData?: { role?: string } | null;
}

export interface CanvasSummary {
  texts: { id: string; text: string; style?: string }[];
  shapes: { id: string; type: string; label?: string; frame?: string; style?: string }[];
  arrows: { id: string; from?: string; to?: string; label?: string; style?: string }[];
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
      if (!e.containerId && clean(e.text)) summary.texts.push({ id: e.id, text: clean(e.text), style: describeStyle(e) });
    } else if (SHAPES.has(e.type)) {
      summary.shapes.push({ id: e.id, type: e.type, label: labelOf.get(e.id), frame, style: describeStyle(e) });
    } else if (ARROWS.has(e.type)) {
      summary.arrows.push({ id: e.id, from: describe(e.startBinding?.elementId), to: describe(e.endBinding?.elementId), label: labelOf.get(e.id), style: describeStyle(e) });
    } else if (e.type === "frame" || e.type === "magicframe") {
      summary.frames.push({ id: e.id, name: clean(e.name) || undefined, children: els.filter((c) => c.frameId === e.id).map((c) => c.id) });
    } else if (e.type === "image") summary.images++;
    else if (e.type === "freedraw") summary.freedraw++;
  }
  summary.groups = [...groups].map(([id, members]) => ({ id, members })).filter((g) => g.members.length > 1);
  return summary;
}

export type CanvasOp =
  | { op: "add_text"; text: string; x?: number; y?: number; id?: string; style?: CanvasStyle }
  | { op: "add_shape"; shape: "rectangle" | "ellipse" | "diamond"; label?: string; x?: number; y?: number; width?: number; height?: number; id?: string; style?: CanvasStyle }
  | { op: "add_arrow"; from: string; to: string; label?: string; id?: string; style?: CanvasStyle }
  | { op: "update"; id: string; label?: string; x?: number; y?: number; style?: CanvasStyle }
  | { op: "delete"; id: string }
  | { op: "clear" };

export interface WriteResult { document: CanvasDocument; created: string[] }

type El = Element & Record<string, unknown>;

const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const newId = () => Array.from({ length: 20 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join("");
const rand = () => Math.floor(Math.random() * 2 ** 31);
const FONT = 20;
const LINE = 1.25;

const base = (type: string, x: number, y: number, width: number, height: number, id?: string): El => ({
  id: id ?? newId(), type, x, y, width, height, angle: 0,
  strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
  groupIds: [], frameId: null, index: null, roundness: type === "rectangle" ? { type: 3 } : type === "text" || type === "diamond" ? null : { type: 2 },
  seed: rand(), version: 1, versionNonce: rand(), isDeleted: false, boundElements: null, updated: Date.now(), link: null, locked: false,
});

const measure = (text: string, font = FONT) => {
  const lines = text.split("\n");
  return { width: Math.max(...lines.map((l) => l.length)) * font * 0.6, height: lines.length * font * LINE };
};

const textEl = (text: string, x: number, y: number, container: El | null, id?: string, style: ReturnType<typeof resolveTextStyle> = {}): El => {
  const props = textProps(style);
  const { width, height } = measure(text, (props.fontSize as number | undefined) ?? FONT);
  const cx = container ? container.x! + (container.width! - width) / 2 : x;
  const cy = container ? container.y! + (container.height! - height) / 2 : y;
  return { ...base("text", cx, cy, width, height, id), text, originalText: text, fontSize: FONT, fontFamily: 5, textAlign: container ? "center" : "left",
    verticalAlign: container ? "middle" : "top", containerId: container?.id ?? null, autoResize: true, lineHeight: LINE, ...props };
};

const relabel = (t: El, text: string, host?: El) => {
  t.text = t.originalText = text;
  const m = measure(text, t.fontSize as number);
  Object.assign(t, m, host ? { x: host.x! + (host.width! - m.width) / 2, y: host.y! + (host.height! - m.height) / 2 } : {});
  bump(t);
};

const center = (e: El) => ({ x: e.x! + e.width! / 2, y: e.y! + e.height! / 2 });

// Where a ray from the element's center towards (tx, ty) leaves its bounding box, plus a small gap.
const edgePoint = (e: El, tx: number, ty: number) => {
  const c = center(e);
  const dx = tx - c.x, dy = ty - c.y;
  if (!dx && !dy) return c;
  const sx = (e.width! / 2 + 8) / Math.abs(dx || 1e-9), sy = (e.height! / 2 + 8) / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
};

const bump = (e: El) => { e.version = (e.version as number ?? 0) + 1; e.versionNonce = rand(); e.updated = Date.now(); };

export function applyCanvasOps(document: CanvasDocument, ops: CanvasOp[], defaults?: CanvasStyle): WriteResult {
  const all: El[] = Array.isArray(document.elements) ? (document.elements as El[]).filter((e) => e && typeof e === "object") : [];
  const created: string[] = [];
  const live = () => all.filter((e) => !e.isDeleted);
  const find = (ref: string): El => {
    const els = live();
    const byId = els.find((e) => e.id === ref);
    if (byId) return byId;
    const label = els.find((e) => e.type === "text" && clean(e.text) === clean(ref));
    const target = label?.containerId ? els.find((e) => e.id === label.containerId) : label;
    if (!target) throw new Error(`canvas element "${ref}" not found (by id or label)`);
    return target;
  };
  const labelOf = (e: El) => live().find((t) => t.type === "text" && t.containerId === e.id);
  const bind = (host: El, child: El) => { host.boundElements = [...((host.boundElements as { id: string; type: string }[] | null) ?? []), { id: child.id, type: child.type }]; };
  const place = (() => { let n = live().length; return () => ({ x: 100 + (n % 4) * 260, y: 100 + Math.floor(n++ / 4) * 160 }); })();
  const add = (e: El) => { all.push(e); created.push(e.id); return e; };
  const shapeStyle = (style?: CanvasStyle) => resolveShapeStyle(defaults, style);
  const textStyle = (style?: CanvasStyle) => resolveTextStyle(defaults, style);
  // A shape op's strokeColor is for the shape; its label keeps the default ink.
  const labelStyle = (style?: CanvasStyle) => { const t = textStyle(style); delete t.strokeColor; return t; };

  for (const op of ops) {
    switch (op.op) {
      case "add_text": {
        const p = place();
        add(textEl(op.text, op.x ?? p.x, op.y ?? p.y, null, op.id, textStyle(op.style)));
        break;
      }
      case "add_shape": {
        const p = place();
        const shape = add({ ...base(op.shape, op.x ?? p.x, op.y ?? p.y, op.width ?? 200, op.height ?? 100, op.id), ...shapeProps(op.shape, shapeStyle(op.style)) });
        if (op.label) bind(shape, add(textEl(op.label, 0, 0, shape, undefined, labelStyle(op.style))));
        break;
      }
      case "add_arrow": {
        const from = find(op.from), to = find(op.to);
        if (from.id === to.id) throw new Error("arrow must connect two different elements");
        const fc = center(from), tc = center(to);
        const start = edgePoint(from, tc.x, tc.y), end = edgePoint(to, fc.x, fc.y);
        const arrow = add({ ...base("arrow", start.x, start.y, Math.abs(end.x - start.x), Math.abs(end.y - start.y), op.id),
          points: [[0, 0], [end.x - start.x, end.y - start.y]], lastCommittedPoint: null,
          startBinding: { elementId: from.id, focus: 0, gap: 8 }, endBinding: { elementId: to.id, focus: 0, gap: 8 },
          startArrowhead: null, endArrowhead: "arrow", elbowed: false, roundness: { type: 2 }, ...shapeProps("arrow", shapeStyle(op.style)) });
        bind(from, arrow); bind(to, arrow); bump(from); bump(to);
        if (op.label) bind(arrow, add(textEl(op.label, 0, 0, arrow, undefined, labelStyle(op.style))));
        break;
      }
      case "update": {
        const e = find(op.id);
        if (op.x !== undefined || op.y !== undefined) {
          const dx = (op.x ?? e.x!) - e.x!, dy = (op.y ?? e.y!) - e.y!;
          for (const m of [e, ...live().filter((t) => t.containerId === e.id)]) { m.x = m.x! + dx; m.y = m.y! + dy; bump(m); }
        }
        if (op.style) {
          if (e.type === "text") { Object.assign(e, textProps(resolveTextStyle(op.style))); relabel(e, e.text as string); }
          else {
            Object.assign(e, shapeProps(e.type, resolveShapeStyle(op.style))); bump(e);
            const t = labelOf(e);
            if (t) { Object.assign(t, textProps(labelStyle(op.style))); relabel(t, t.text as string, e); }
          }
        }
        if (op.label !== undefined) {
          if (e.type === "text") relabel(e, op.label);
          else {
            const t = labelOf(e);
            if (t) relabel(t, op.label, e);
            else { bind(e, add(textEl(op.label, 0, 0, e, undefined, labelStyle(op.style)))); bump(e); }
          }
        }
        break;
      }
      case "delete": {
        const e = find(op.id);
        const victims = [e, ...live().filter((t) => t.containerId === e.id)];
        for (const v of victims) { v.isDeleted = true; bump(v); }
        for (const o of live()) {
          if (Array.isArray(o.boundElements) && o.boundElements.some((b) => b.id === e.id)) { o.boundElements = o.boundElements.filter((b) => b.id !== e.id); bump(o); }
          for (const side of ["startBinding", "endBinding"] as const) {
            if ((o[side] as { elementId: string } | null)?.elementId === e.id) { o[side] = null; bump(o); }
          }
        }
        break;
      }
      case "clear":
        for (const e of live()) { e.isDeleted = true; bump(e); }
        break;
    }
  }
  return { document: { type: "excalidraw", version: 2, ...document, elements: all }, created };
}
