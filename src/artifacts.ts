import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Project } from "./store.js";

export const MAX_ARTIFACT_BYTES = 50 << 20;

export const artifactRoots = (project: Project | null, taskId: string, worktreeDir: string): string[] =>
  project ? [project.path, join(worktreeDir, `${project.name}-${taskId}`)] : [];

const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
const inside = (root: string, file: string) => { const rel = relative(root, file); return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel); };

// The real path of `requested` when it is a regular file under one of `roots` after following symlinks; null otherwise.
export function resolveArtifactPath(requested: string, roots: string[]): string | null {
  const expanded = requested.trim().replace(/^~(?=\/|$)/, homedir());
  if (!expanded) return null;
  const realRoots = roots.map(real).filter((r): r is string => r !== null);
  const candidates = isAbsolute(expanded) ? [expanded] : realRoots.map((r) => resolve(r, expanded));
  for (const candidate of candidates) {
    const file = real(candidate);
    if (!file || !realRoots.some((root) => inside(root, file))) continue;
    try { if (statSync(file).isFile()) return file; } catch { /* vanished between realpath and stat */ }
  }
  return null;
}

const IMAGE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif", ".ico": "image/x-icon" };
const TEXT = new Set([".md", ".markdown", ".txt", ".log", ".json", ".yaml", ".yml", ".toml", ".ini", ".env", ".csv", ".tsv", ".xml", ".html", ".htm", ".css", ".scss", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".php", ".sh", ".zsh", ".bash", ".sql", ".graphql", ".proto", ".diff", ".patch", ".lock", ".gitignore", ".dockerfile"]);

// Everything that is not an image is served as text or an attachment, never as HTML, so a file cannot script against the board.
export const artifactContentType = (file: string): string => {
  const ext = extname(file).toLowerCase();
  if (IMAGE[ext]) return IMAGE[ext];
  if (TEXT.has(ext) || !ext) return "text/plain; charset=utf-8";
  return "application/octet-stream";
};
