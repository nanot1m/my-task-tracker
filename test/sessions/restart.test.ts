import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { Store } from "../../src/store.js";
import { SessionManager } from "../../src/sessions/index.js";
import { RESTART_MESSAGE, alive } from "../../src/sessions/launch.js";
import { MainUpdater } from "../../src/autoupdate.js";
import { RESTART_ACTION, restartReason } from "../../src/shutdown.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await wait(25);
  expect(cond()).toBe(true);
};

const fakeClaude = (dir: string, body: string) => {
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
};

const config = (dir: string, claudeBin: string) => ({
  worktreeDir: join(dir, "wt"), fallbackCwd: tmpdir(), dbPath: join(dir, "t.db"), maxSessions: 3, maxPerGoal: 2,
  claudeBin, extraArgs: [], codexBin: claudeBin, codexArgs: [],
});

// Launches from a separate process that exits right away, the way a restarting server does.
const launchDetached = (cfg: ReturnType<typeof config>, taskId: string) => {
  const url = (...parts: string[]) => pathToFileURL(join(process.cwd(), "src", ...parts)).href;
  const script = `const { Store } = await import(${JSON.stringify(url("store.ts"))}); const { SessionManager } = await import(${JSON.stringify(url("sessions", "index.ts"))});
    const store = new Store(${JSON.stringify(cfg.dbPath)}); const mgr = new SessionManager(store, ${JSON.stringify(cfg)}, () => {});
    const s = mgr.launch(${JSON.stringify(taskId)}); console.log(s.id); store.close(); process.exit(0);`;
  return execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] }).toString().trim();
};

const setup = (body: string) => {
  const dir = mkdtempSync(join(tmpdir(), "tt-restart-"));
  const cfg = config(dir, fakeClaude(dir, body));
  const store = new Store(cfg.dbPath);
  return { dir, cfg, store, mgr: new SessionManager(store, cfg, () => {}) };
};

describe("sessions across server restarts", () => {
  it("keeps a detached session running when the launching process exits, then reattaches to it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-restart-"));
    const cfg = config(dir, fakeClaude(dir, `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'; sleep 5; echo '{"type":"result","subtype":"success"}'`));
    const store = new Store(cfg.dbPath);
    const t = store.create("human:a", { title: "x" });
    store.close();
    const id = launchDetached(cfg, t.id);

    const reopened = new Store(cfg.dbPath);
    const s = reopened.getSession(id);
    expect(s.status).toBe("running");
    expect(s.pid).not.toBeNull();
    expect(alive(s.pid!)).toBe(true);
    expect(s.log_path).toBe(join(process.env.HOME!, ".my-task-tracker", "sessions", `${id}.jsonl`));
    expect(existsSync(s.log_path!)).toBe(true);

    const mgr = new SessionManager(reopened, cfg, () => {});
    expect(reopened.getSession(id).status).toBe("running");
    await until(() => mgr.log(id).lines.some((l) => l.text === "working"));
    expect(reopened.events(t.id).some((e) => e.body.includes("lost"))).toBe(false);
    await until(() => reopened.getSession(id).status === "exited", 8000);
    expect(reopened.getSession(id)).toMatchObject({ exit_code: 0, exit_reason: "completed" });
  }, 15_000);

  it("stops a reattached session together with its process group", async () => {
    const { store, cfg } = setup("sleep 20");
    const t = store.create("human:a", { title: "x" });
    store.close();
    const id = launchDetached(cfg, t.id);
    const reopened = new Store(cfg.dbPath);
    const again = new SessionManager(reopened, cfg, () => {});
    const pid = reopened.getSession(id).pid!;
    expect(alive(pid)).toBe(true);
    again.signal(id, "stop");
    await until(() => reopened.getSession(id).status === "exited");
    expect(reopened.getSession(id).exit_reason).toBe("stopped");
    await until(() => !alive(pid));
  });

  it("marks a session whose process died lost and resumes it once in the same worktree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-restart-"));
    const cfg = config(dir, fakeClaude(dir, `printf '%s\\n' "$@" > ${join(dir, "args.txt")}; sleep 5`));
    const store = new Store(cfg.dbPath);
    const t = store.create("human:a", { title: "x" });
    const gone = store.createSession(t.id, tmpdir(), { conversationId: "c-1" });
    store.setSessionPid(gone.id, 999999);
    store.claim(gone.actor, t.id);

    const mgr = new SessionManager(store, cfg, () => {});
    expect(store.getSession(gone.id)).toMatchObject({ status: "exited", exit_reason: "lost" });
    const sessions = store.sessionsForTask(t.id);
    expect(sessions).toHaveLength(2);
    const resumed = sessions[1]!;
    expect(resumed).toMatchObject({ status: "running", actor: gone.actor, conversation_id: "c-1" });
    expect(store.events(t.id).map((e) => e.body)).toContain(`resumed Claude Code as session ${resumed.id} after a server restart`);
    await until(() => existsSync(join(dir, "args.txt")));
    const args = readFileSync(join(dir, "args.txt"), "utf8");
    expect(args).toContain(RESTART_MESSAGE);
    expect(args).toContain("--resume\nc-1");

    // A second loss is not resumed again.
    mgr.stopAll();
    await until(() => store.getSession(resumed.id).status === "exited");
    store.setSessionStatus(resumed.id, "running");
    store.setSessionPid(resumed.id, 999999);
    new SessionManager(store, cfg, () => {});
    expect(store.getSession(resumed.id).exit_reason).toBe("lost");
    expect(store.sessionsForTask(t.id)).toHaveLength(2);
    expect(store.get(t.id)).toMatchObject({ assignee: null, last_update: "agent session was lost while the server was down" });
  });

  it("does not resume a dead session that already reported a result or no longer owns its task", () => {
    const { store, cfg } = setup("true");
    const finished = store.create("human:a", { title: "finished" });
    const done = store.createSession(finished.id, tmpdir());
    store.setSessionPid(done.id, 999999);
    store.claim(done.actor, finished.id);
    writeFileSync(join(process.env.HOME!, ".my-task-tracker", "sessions", `${done.id}.jsonl`), '{"type":"result","subtype":"success"}\n');
    const unowned = store.create("human:a", { title: "unowned" });
    const orphan = store.createSession(unowned.id, tmpdir());
    store.setSessionPid(orphan.id, 999999);

    new SessionManager(store, cfg, () => {});
    expect(store.getSession(done.id).exit_reason).toBe("completed");
    expect(store.getSession(orphan.id).exit_reason).toBe("lost");
    expect(store.sessionsForTask(finished.id)).toHaveLength(1);
    expect(store.sessionsForTask(unowned.id)).toHaveLength(1);
  });
});

describe("restart reason", () => {
  it("combines the supervisor's note with a recent auto-update of the server's own project", () => {
    const dir = mkdtempSync(join(tmpdir(), "tt-restart-"));
    const store = new Store(join(dir, "t.db"));
    const self = store.addProject("self", dir);
    store.addProject("other", tmpdir());
    const updater = new MainUpdater(store, () => {});
    (updater as unknown as { updated: Map<string, number> }).updated.set(self.id, Date.now());
    const file = join(dir, "reason");
    writeFileSync(file, "dev supervisor restarted the server because sources changed (store.ts)");
    process.env.TT_RESTART_REASON_FILE = file;
    try {
      const r = restartReason(store, updater, "SIGTERM", dir);
      expect(r.projects).toEqual([self.id]);
      expect(r.reason).toBe("dev supervisor restarted the server because sources changed (store.ts) after the post-merge auto-update of self changed the server's own sources");
      expect(existsSync(file)).toBe(false);
      expect(restartReason(store, updater, "SIGINT", "/nowhere").reason).toBe("received SIGINT");
    } finally {
      delete process.env.TT_RESTART_REASON_FILE;
    }
    store.logGitAction(self.id, "system", RESTART_ACTION, "x", true);
    expect(store.gitEvents(self.id)[0]!.action).toBe(RESTART_ACTION);
  });
});
