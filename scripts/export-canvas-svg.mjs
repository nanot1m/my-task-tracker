// Renders regions of a project canvas (raw Excalidraw elements) as plain SVG for the docs.
// Usage: node scripts/export-canvas-svg.mjs <elements.json> <out dir> name:x,y,w,h [name:x,y,w,h ...]
// elements.json is the `elements` array from `GET /api/projects/:ref/canvas` or read_canvas with raw=true.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [file, outDir, ...regions] = process.argv.slice(2);
if (!file || !outDir || !regions.length) throw new Error("usage: export-canvas-svg.mjs <elements.json> <out dir> name:x,y,w,h ...");
const parsed = JSON.parse(readFileSync(file, "utf8"));
const elements = (Array.isArray(parsed) ? parsed : parsed.elements).filter((e) => !e.isDeleted);

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const inside = (e, r) => e.x >= r.x && e.y >= r.y && e.x + e.width <= r.x + r.w && e.y + e.height <= r.y + r.h;

const text = (e) => {
  const size = e.fontSize ?? 20;
  const lh = size * (e.lineHeight ?? 1.25);
  const lines = e.text.split("\n");
  const anchor = e.textAlign === "center" ? "middle" : e.textAlign === "right" ? "end" : "start";
  const x = e.textAlign === "center" ? e.x + e.width / 2 : e.textAlign === "right" ? e.x + e.width : e.x;
  const top = e.verticalAlign === "middle" ? e.y + (e.height - lines.length * lh) / 2 : e.y;
  const weight = e.containerId ? 400 : 600;
  return lines.map((l, i) =>
    `<text x="${x}" y="${top + lh * i + size * 0.85}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${e.strokeColor}">${esc(l.replace(/\s{2,}/g, "  "))}</text>`).join("");
};

const shape = (e) => {
  const style = `fill="${e.backgroundColor === "transparent" ? "#fff" : e.backgroundColor}" stroke="${e.strokeColor}" stroke-width="${e.strokeWidth ?? 2}"`;
  if (e.type === "ellipse") return `<ellipse cx="${e.x + e.width / 2}" cy="${e.y + e.height / 2}" rx="${e.width / 2}" ry="${e.height / 2}" ${style}/>`;
  if (e.type === "diamond") {
    const cx = e.x + e.width / 2, cy = e.y + e.height / 2;
    return `<polygon points="${cx},${e.y} ${e.x + e.width},${cy} ${cx},${e.y + e.height} ${e.x},${cy}" ${style}/>`;
  }
  return `<rect x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" rx="${e.roundness ? 12 : 0}" ${style}/>`;
};

const arrow = (e) => {
  const pts = e.points.map(([px, py]) => `${e.x + px},${e.y + py}`).join(" ");
  const end = e.endArrowhead ? ' marker-end="url(#head)"' : "";
  const start = e.startArrowhead ? ' marker-start="url(#head)"' : "";
  return `<polyline points="${pts}" fill="none" stroke="${e.strokeColor}" stroke-width="${e.strokeWidth ?? 2}"${end}${start}/>`;
};

for (const spec of regions) {
  const [name, box] = spec.split(":");
  const [x, y, w, h] = box.split(",").map(Number);
  const r = { x, y, w, h };
  const pad = 24;
  const picked = elements.filter((e) => inside(e, r));
  const body = [
    ...picked.filter((e) => ["rectangle", "ellipse", "diamond"].includes(e.type)).map(shape),
    ...picked.filter((e) => e.type === "arrow").map(arrow),
    ...picked.filter((e) => e.type === "text").map(text),
  ].join("\n");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}" width="${w + pad * 2}" height="${h + pad * 2}" font-family="system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif">
<defs><marker id="head" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L10,5 L0,10 z" fill="#1e1e1e"/></marker></defs>
<rect x="${x - pad}" y="${y - pad}" width="${w + pad * 2}" height="${h + pad * 2}" fill="#fff"/>
${body}
</svg>
`;
  writeFileSync(join(outDir, `${name}.svg`), svg);
  console.log(`${name}.svg: ${picked.length} elements`);
}
