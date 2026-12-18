import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.js";

const run = promisify(execFile);

export type UpdateOutcome = "updated" | "up-to-date" | "skipped" | "failed";
export interface UpdateResult { outcome: UpdateOutcome; message: string; output: string }

const OUTPUT_LIMIT = 4000;
const tail = (s: string) => (s.length > OUTPUT_LIMIT ? `…${s.slice(-OUTPUT_LIMIT)}` : s);

const git = async (repo: string, args: string[]) => {
  try {
    const r = await run("git", args, { cwd: repo, timeout: 120_000, maxBuffer: 4 << 20 });
    return `${r.stdout}${r.stderr}`.trim();
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string };
    throw new Error(`git ${args[0]} failed: ${(err.stderr || err.stdout || String(e)).trim()}`);
  }
};

const defaultBranch = async (repo: string) =>
  git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).then((r) => r.replace(/^origin\//, ""), () => "master");

export const updateMain = async (repo: string, command: string | null = null): Promise<UpdateResult> => {
  const skip = (message: string): UpdateResult => ({ outcome: "skipped", message, output: "" });
  try {
    const main = await defaultBranch(repo);
    const head = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (head !== main) return skip(`${main} is not checked out (on ${head})`);
    if (await git(repo, ["status", "--porcelain", "--untracked-files=no"])) return skip("working tree has uncommitted changes");
    await git(repo, ["fetch", "origin"]);
    const [ahead, behind] = (await git(repo, ["rev-list", "--left-right", "--count", `${main}...origin/${main}`])).split(/\s+/).map(Number);
    if (ahead) return skip(`${main} has diverged from origin/${main} (${ahead} ahead, ${behind} behind); fast-forward is not possible`);
    if (!behind) return { outcome: "up-to-date", message: `${main} is up to date with origin/${main}`, output: "" };
    const merged = await git(repo, ["merge", "--ff-only", `origin/${main}`]);
    const message = `fast-forwarded ${main} by ${behind} commit${behind === 1 ? "" : "s"} to ${await git(repo, ["rev-parse", "--short", "HEAD"])}`;
    if (!command?.trim()) return { outcome: "updated", message, output: merged };
    try {
      const r = await run("/bin/sh", ["-c", command], { cwd: repo, timeout: 10 * 60_000, maxBuffer: 16 << 20 });
      return { outcome: "updated", message: `${message}; ran: ${command}`, output: tail(`${r.stdout}${r.stderr}`.trim()) };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string };
      return { outcome: "failed", message: `${message}; command failed: ${command}`, output: tail(`${err.stdout ?? ""}${err.stderr ?? ""}`.trim() || err.message || String(e)) };
    }
  } catch (e) {
    return { outcome: "failed", message: e instanceof Error ? e.message : String(e), output: "" };
  }
};

export const UPDATE_ACTION = "update-main";

// One run per project at a time; a merge landing mid-update queues one more pass.
export class MainUpdater {
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private updated = new Map<string, number>();

  constructor(private store: Store, private onDone: (projectId: string, result: UpdateResult) => void) {}

  // Projects fast-forwarded within the window; a source change there is the likely cause of a watcher restart.
  recentlyUpdated(withinMs: number): string[] {
    return [...this.updated].filter(([, at]) => Date.now() - at < withinMs).map(([id]) => id);
  }

  afterMerge(taskId: string): Promise<void> {
    const task = this.store.get(taskId);
    if (!task.project_id) return Promise.resolve();
    const project = this.store.getProject(task.project_id);
    if (!project.auto_update_main) return Promise.resolve();
    return this.start(project.id, "system");
  }

  start(projectId: string, actor: string): Promise<void> {
    const current = this.running.get(projectId);
    if (current) { this.again.add(projectId); return current; }
    const p = (async () => {
      const project = this.store.getProject(projectId);
      const result = await updateMain(project.path, project.update_command);
      const ok = result.outcome !== "skipped" && result.outcome !== "failed";
      if (result.outcome === "updated") this.updated.set(projectId, Date.now());
      this.store.logGitAction(projectId, actor, UPDATE_ACTION, [result.message, result.output].filter(Boolean).join("\n"), ok);
      this.onDone(projectId, result);
    })().finally(() => {
      this.running.delete(projectId);
      if (this.again.delete(projectId)) void this.start(projectId, actor);
    });
    this.running.set(projectId, p);
    return p;
  }
}
