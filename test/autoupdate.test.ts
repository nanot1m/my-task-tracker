import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MainUpdater, updateMain } from "../src/autoupdate.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const env = { ...process.env, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "a@x" };
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", env }).toString().trim();
const commit = (cwd: string, file: string, text: string) => { writeFileSync(join(cwd, file), text); sh(cwd, "add", file); sh(cwd, "commit", "-q", "-m", `${file}=${text}`); };

// origin (bare) <- local (the project's main checkout); `other` pushes new commits to origin.
const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tt-autoupdate-")));
  const origin = join(dir, "origin.git");
  sh(dir, "init", "-q", "--bare", "-b", "master", origin);
  const other = join(dir, "other");
  sh(dir, "clone", "-q", origin, other);
  sh(other, "checkout", "-q", "-b", "master");
  commit(other, "a.txt", "1");
  sh(other, "push", "-q", "-u", "origin", "master");
  const local = join(dir, "local");
  sh(dir, "clone", "-q", origin, local);
  return { local, other };
};
let n = 1;
const advanceOrigin = (other: string) => { commit(other, "a.txt", String(++n)); sh(other, "push", "-q"); return sh(other, "rev-parse", "HEAD"); };

describe("updateMain", () => {
  it("fast-forwards a clean master to origin/master", async () => {
    const { local, other } = setup();
    const head = advanceOrigin(other);
    const r = await updateMain(local);
    expect(r.outcome).toBe("updated");
    expect(r.message).toMatch(/^fast-forwarded master by 1 commit to /);
    expect(sh(local, "rev-parse", "HEAD")).toBe(head);
  });

  it("reports up to date without changing anything", async () => {
    const { local } = setup();
    expect((await updateMain(local)).outcome).toBe("up-to-date");
  });

  it("skips a dirty working tree and leaves it untouched", async () => {
    const { local, other } = setup();
    advanceOrigin(other);
    const before = sh(local, "rev-parse", "HEAD");
    writeFileSync(join(local, "a.txt"), "local edit");
    const r = await updateMain(local);
    expect(r).toMatchObject({ outcome: "skipped", message: "working tree has uncommitted changes" });
    expect(sh(local, "rev-parse", "HEAD")).toBe(before);
    expect(sh(local, "status", "--porcelain")).toMatch(/^\s?M a.txt$/);
  });

  it("skips a diverged master instead of rebasing or resetting", async () => {
    const { local, other } = setup();
    advanceOrigin(other);
    commit(local, "b.txt", "local");
    const before = sh(local, "rev-parse", "HEAD");
    const r = await updateMain(local);
    expect(r.outcome).toBe("skipped");
    expect(r.message).toMatch(/master has diverged from origin\/master \(1 ahead, 1 behind\)/);
    expect(sh(local, "rev-parse", "HEAD")).toBe(before);
  });

  it("skips when another branch is checked out", async () => {
    const { local, other } = setup();
    advanceOrigin(other);
    sh(local, "checkout", "-q", "-b", "feature");
    expect(await updateMain(local)).toMatchObject({ outcome: "skipped", message: "master is not checked out (on feature)" });
  });

  it("runs the update command after a fast-forward and captures its output", async () => {
    const { local, other } = setup();
    advanceOrigin(other);
    const ok = await updateMain(local, "echo built $(cat a.txt)");
    expect(ok.outcome).toBe("updated");
    expect(ok.output).toBe(`built ${n}`);
    advanceOrigin(other);
    const failed = await updateMain(local, "echo boom >&2; exit 3");
    expect(failed.outcome).toBe("failed");
    expect(failed.message).toMatch(/command failed/);
    expect(failed.output).toBe("boom");
  });
});

describe("MainUpdater", () => {
  it("records the outcome as a project git event and honours the project toggle", async () => {
    const { local, other } = setup();
    const s = new Store(":memory:");
    const p = s.addProject("p", local);
    expect(p.auto_update_main).toBe(true);
    const t = s.create("human:a", { title: "x", project_id: p.id });
    const done: string[] = [];
    const u = new MainUpdater(s, (id, r) => done.push(`${id}:${r.outcome}`));
    advanceOrigin(other);
    await u.afterMerge(t.id);
    expect(done).toEqual([`${p.id}:updated`]);
    expect(s.gitEvents(p.id)[0]).toMatchObject({ action: "update-main", actor: "system", ok: true });
    writeFileSync(join(local, "a.txt"), "dirty");
    advanceOrigin(other);
    await u.afterMerge(t.id);
    expect(s.gitEvents(p.id)[0]).toMatchObject({ ok: false, body: "working tree has uncommitted changes" });
    s.setAutoUpdateMain(p.id, false);
    await u.afterMerge(t.id);
    expect(done).toHaveLength(2);
    expect(s.setUpdateCommand(p.id, " npm ci ").update_command).toBe("npm ci");
    expect(s.setUpdateCommand(p.id, "").update_command).toBeNull();
  });
});
