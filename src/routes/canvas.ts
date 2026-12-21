import { StoreError } from "../store.js";
import { applyCanvasOps, summarizeCanvas, type CanvasOp } from "../canvas.js";
import type { CanvasStyle } from "../canvas-style.js";
import { json, notAllowed, push, readBody, sse, type Resource } from "./context.js";

export const canvas: Resource = async ({ req, res, method, path, ctx }) => {
  const { store } = ctx;
  const cm = /^\/api\/projects\/([^/]+)\/canvas(\/summary|\/stream)?$/.exec(path);
  if (!cm) return false;
  const project = store.resolveProject(decodeURIComponent(cm[1] ?? ""));
  if (method === "GET" && cm[2] === "/summary") { const c = store.getCanvas(project.id); return json(res, 200, { project_id: c.project_id, updated_at: c.updated_at, summary: summarizeCanvas(c.document) }); }
  if (method === "GET" && cm[2] === "/stream") return sse(req, res, ctx.canvasPool(project.id), ": ok\n\n");
  if (cm[2]) return notAllowed(res);
  if (method === "GET") return json(res, 200, store.getCanvas(project.id));
  if (method === "PUT") return json(res, 200, store.putCanvas(project.id, await readBody(req, 30 << 20)));
  if (method === "PATCH") {
    const body = await readBody(req);
    if (!Array.isArray(body.ops) || body.ops.length === 0) throw new StoreError("ops must be a non-empty array");
    let result;
    const style = body.style && typeof body.style === "object" ? (body.style as CanvasStyle) : undefined;
    try { result = applyCanvasOps(store.getCanvas(project.id).document, body.ops as CanvasOp[], style); } catch (e) { throw new StoreError(e instanceof Error ? e.message : String(e)); }
    const doc = store.putCanvas(project.id, result.document);
    push(ctx.canvasPool(project.id), doc);
    return json(res, 200, { project_id: doc.project_id, updated_at: doc.updated_at, created: result.created });
  }
  return notAllowed(res);
};
