import type { Artifact } from "../types";
import { prNumber } from "./pr";

export type ArtifactKind = "pr" | "branch" | "commit" | "file" | "image" | "link" | "document";

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;
const DOCUMENT = /\.(md|markdown|txt|rst|pdf|rtf|docx?|odt|html?)$/i;
const DOC_HOSTS = /^(docs\.google\.com|(www\.)?notion\.so|[\w-]+\.notion\.site|[\w-]+\.atlassian\.net|(www\.)?figma\.com)$/i;
const FILE_EXT = /\.[a-z0-9]{1,8}$/i;
const DOWNLOAD = /\.(zip|tar|gz|tgz|bz2|xz|7z|dmg|pkg|exe|msi|apk|jar|csv|tsv|json|log|patch|diff|har)$/i;

export const isHttp = (url: string) => /^https?:\/\//i.test(url);
export const isLocalPath = (url: string) => /^(\/|~\/|~$|\.\.?\/)/.test(url);

const host = (url: string) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } };
const pathname = (url: string) => { try { return new URL(url).pathname; } catch { return url; } };

export function artifactKind(url: string): ArtifactKind {
  if (prNumber(url)) return "pr";
  if (isHttp(url)) {
    const p = pathname(url);
    if (/\/commit\/[0-9a-f]{7,40}\b/i.test(p)) return "commit";
    if (/\/(tree|branch|branches|src\/branch|-\/tree)\//i.test(p)) return "branch";
    if (IMAGE.test(p)) return "image";
    if (DOCUMENT.test(p) || DOC_HOSTS.test(host(url))) return "document";
    if (DOWNLOAD.test(p)) return "file";
    return "link";
  }
  if (/^[0-9a-f]{7,40}$/i.test(url)) return "commit";
  if (!isLocalPath(url) && !FILE_EXT.test(url) && !/\s/.test(url)) return "branch";
  if (IMAGE.test(url)) return "image";
  if (DOCUMENT.test(url)) return "document";
  return "file";
}

export const isFileArtifact = (url: string) => !isHttp(url) && artifactKind(url) !== "branch" && artifactKind(url) !== "commit";

export const fileName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

export function artifactLocation(url: string, o: { projectPath?: string; projectName?: string; taskId: string }): string {
  if (isHttp(url)) return host(url).replace(/^www\./, "");
  if (!isFileArtifact(url)) return "";
  if (o.projectPath && (url === o.projectPath || url.startsWith(o.projectPath + "/"))) return url.slice(o.projectPath.length + 1);
  const wt = o.projectName ? url.indexOf(`/worktrees/${o.projectName}-${o.taskId}/`) : -1;
  if (wt !== -1) return url.slice(url.indexOf("/", wt + "/worktrees/".length) + 1);
  return url.replace(/^\/Users\/[^/]+|^\/home\/[^/]+/, "~");
}

export const artifactTitle = (a: Pick<Artifact, "url" | "label">) => {
  const n = prNumber(a.url);
  if (n) return a.label && !/^PR\b|#\d+/.test(a.label) ? `#${n} · ${a.label}` : `#${n}`;
  if (a.label) return a.label;
  return isHttp(a.url) ? a.url.replace(/^https?:\/\/(www\.)?/i, "") : artifactKind(a.url) === "branch" || artifactKind(a.url) === "commit" ? a.url : fileName(a.url);
};

export type PreviewMode = "markdown" | "image" | "code" | "download";
const CODE = /\.(json|ya?ml|toml|ini|env|csv|tsv|xml|css|scss|[cm]?jsx?|tsx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|bash|sql|graphql|proto|diff|patch|lock|txt|log|gitignore|dockerfile)$/i;
export function previewMode(path: string): PreviewMode {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (IMAGE.test(path)) return "image";
  if (CODE.test(path) || !FILE_EXT.test(fileName(path))) return "code";
  return "download";
}
