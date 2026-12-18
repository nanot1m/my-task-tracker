import type { ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".png": "image/png", ".webmanifest": "application/manifest+json",
};

export const serveStatic = async (webDir: string, res: ServerResponse, path: string) => {
  const rel = normalize(path === "/" ? "/index.html" : path).replace(/^(\.\.[/\\])+/, "");
  let file = join(webDir, rel);
  try {
    if (!(await stat(file)).isFile()) throw new Error();
  } catch {
    file = join(webDir, "index.html");
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("web/dist not built. Run: npm run build:web");
  }
};
