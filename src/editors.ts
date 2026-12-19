import { execFileSync, spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { loginPath } from "./shell.js";
import { StoreError, type Project } from "./store.js";
import { resolveTool } from "./tools.js";

export type EditorId = "code" | "cursor" | "idea" | "zed" | "subl" | "webstorm";
export interface Editor { id: EditorId; name: string; bin: string }
export interface DetectedEditor extends Editor { path: string }

export const EDITORS: Editor[] = [
  { id: "code", name: "VS Code", bin: "code" },
  { id: "cursor", name: "Cursor", bin: "cursor" },
  { id: "idea", name: "IntelliJ IDEA", bin: "idea" },
  { id: "webstorm", name: "WebStorm", bin: "webstorm" },
  { id: "zed", name: "Zed", bin: "zed" },
  { id: "subl", name: "Sublime Text", bin: "subl" },
];

export const detectEditors = (path = loginPath()): DetectedEditor[] =>
  EDITORS.flatMap((e) => { const found = resolveTool(e.bin, path); return found ? [{ ...e, path: found }] : []; });

export const taskWorktreePath = (project: Project, taskId: string, worktreeDir: string) => join(worktreeDir, `${project.name}-${taskId}`);

const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
const within = (root: string, path: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel)); };

// A directory may be opened only when it is a project checkout or sits under the tracker's worktree dir.
export const guardOpenPath = (requested: string, roots: { projects: Pick<Project, "path">[]; worktreeDir: string }): string => {
  if (!requested.trim() || !isAbsolute(requested)) throw new StoreError("path must be absolute");
  const path = real(requested);
  const worktrees = real(roots.worktreeDir);
  const allowed = (path !== worktrees && within(worktrees, path)) || roots.projects.some((p) => within(real(p.path), path));
  if (!allowed) throw new StoreError(`${requested} is outside the project checkouts and ${roots.worktreeDir}`);
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new StoreError(`${requested} is not a directory`);
  return path;
};

const launch = (bin: string, args: string[]) => {
  const child = spawn(bin, args, { detached: true, stdio: "ignore", env: { ...process.env, PATH: loginPath() } });
  return new Promise<void>((done, fail) => {
    child.once("error", (e) => fail(new StoreError(`could not start ${bin}: ${e.message}`)));
    child.once("spawn", () => { child.unref(); done(); });
  });
};

export const openInEditor = async (path: string, editorId: string | undefined, available = detectEditors()): Promise<DetectedEditor> => {
  const editor = editorId ? available.find((e) => e.id === editorId) : available[0];
  if (!editor) throw new StoreError(editorId ? `editor ${editorId} is not installed on PATH` : "no supported editor found on PATH (code, cursor, idea, zed, subl, webstorm)");
  await launch(editor.path, [path]);
  return editor;
};

export const revealCommand = (path: string, platform = process.platform): [string, string[]] => {
  if (platform === "darwin") return ["open", ["-R", path]];
  if (platform === "win32") return ["explorer", [`/select,${path}`]];
  return ["xdg-open", [join(path, "..")]];
};

export const revealPath = (path: string) => { const [bin, args] = revealCommand(path); return launch(bin, args); };

export const worktreeInfo = (project: Project, taskId: string, worktreeDir: string) => {
  const path = taskWorktreePath(project, taskId, worktreeDir);
  let branch: string | null = null;
  const exists = existsSync(join(path, ".git"));
  if (exists) { try { branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: path, stdio: "pipe" }).toString().trim(); } catch { /* detached or broken */ } }
  return { path, exists, branch };
};
