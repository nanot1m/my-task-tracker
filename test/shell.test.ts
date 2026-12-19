import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { destructiveTarget, resolveCwd, runShell } from "../src/shell.js";
import { handleApi } from "../src/routes/index.js";
import type { AppContext } from "../src/routes/context.js";
import { ChatHub } from "../src/chat.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const dirs = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tt-shell-")));
  const project = join(base, "repo"), worktrees = join(base, "worktrees");
  mkdirSync(join(project, "sub"), { recursive: true });
  mkdirSync(join(worktrees, "repo-abc"), { recursive: true });
  mkdirSync(join(base, "elsewhere"));
  return { base, project, worktrees };
};

// Strings only: destructiveTarget never executes its input.
const wipe = "rm -rf";

describe("scoping", () => {
  it("runs in the project checkout by default and accepts paths inside it or the worktrees dir", async () => {
    const { project, worktrees } = dirs();
    expect((await runShell(project, worktrees, { command: "pwd" })).stdout.trim()).toBe(project);
    expect((await runShell(project, worktrees, { command: "pwd", cwd: "sub" })).stdout.trim()).toBe(join(project, "sub"));
    expect((await runShell(project, worktrees, { command: "pwd", cwd: join(worktrees, "repo-abc") })).stdout.trim()).toBe(join(worktrees, "repo-abc"));
  });

  it("refuses cwd outside the project and worktrees dir, including through symlinks and ..", () => {
    const { base, project, worktrees } = dirs();
    symlinkSync(join(base, "elsewhere"), join(project, "link"));
    expect(() => resolveCwd(project, worktrees, join(base, "elsewhere"))).toThrow(/outside the project/);
    expect(() => resolveCwd(project, worktrees, "../elsewhere")).toThrow(/outside the project/);
    expect(() => resolveCwd(project, worktrees, "link")).toThrow(/outside the project/);
    expect(() => resolveCwd(project, worktrees, "missing")).toThrow(/does not exist/);
  });

  it("blocks obviously destructive commands aimed outside, and nothing else", () => {
    const { base, project, worktrees } = dirs();
    const check = (c: string) => destructiveTarget(c, project, worktrees);
    expect(check(`${wipe} /`)).toBe("/");
    expect(check(`${wipe} ~`)).toBe("~");
    expect(check(`${wipe} ~/Library`)).toBe("~/Library");
    expect(check(`${wipe} $HOME/x`)).toBe("$HOME/x");
    expect(check(`sudo ${wipe} /usr`)).toBe("/usr");
    expect(check("git status && rm -fr /etc")).toBe("/etc");
    expect(check(`${wipe} ${base}/elsewhere`)).toBe(`${base}/elsewhere`);
    expect(check(`${wipe} /tmp/*`)).toBe("/tmp/*");
    expect(check("chmod -R 777 /")).toBe("/");
    expect(check("> /dev/sda")).toBe("/dev/sda");
    expect(check(`${wipe} ${homedir()}/nope`)).toBe(`${homedir()}/nope`);
    expect(check(`${wipe} ${project}/node_modules`)).toBeNull();
    expect(check(`${wipe} ${worktrees}/repo-abc`)).toBeNull();
    expect(check(`${wipe} node_modules dist`)).toBeNull();
    expect(check("git worktree remove --force ../x && git worktree prune")).toBeNull();
    expect(check("gh pr list && git pull --ff-only")).toBeNull();
    expect(check("echo hi > out.txt")).toBeNull();
    expect(check("ls ~")).toBeNull();
    expect(() => runShell(project, worktrees, { command: `${wipe} /` })).toThrow(/refused: destructive/);
  });

  it("inherits the login shell PATH and reports exit codes and stderr", async () => {
    const { project, worktrees } = dirs();
    const r = await runShell(project, worktrees, { command: "echo out; echo err >&2; test -n \"$PATH\"; exit 3" });
    expect(r).toMatchObject({ code: 3, timedOut: false, stdout: "out\n", stderr: "err\n" });
  });
});

describe("timeout", () => {
  it("kills the command and its children after the timeout", async () => {
    const { project, worktrees } = dirs();
    const started = Date.now();
    const r = await runShell(project, worktrees, { command: "echo start; sleep 30; echo late", timeoutMs: 1000 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    expect(r.stdout).toBe("start\n");
    expect(r.stderr).toContain("killed after 1000 ms");
  });
});

describe("audit", () => {
  const app = () => {
    const { base, project, worktrees } = dirs();
    const store = new Store(":memory:");
    const p = store.addProject("repo", project);
    const chats = new ChatHub({ dir: join(base, "chat"), dbPath: ":memory:", cwd: base, serverUrl: "http://x", claudeBin: "claude", actor: "human:test" }, store);
    const invalidated: string[] = [];
    const ctx = { store, chats, worktreeDir: worktrees, actor: "human:test", gitCache: { invalidate: (r: string) => invalidated.push(r) } } as unknown as AppContext;
    const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
    return new Promise<{ url: string; store: Store; chats: ChatHub; p: typeof p; invalidated: string[]; close: () => void }>((ok) =>
      server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, store, chats, p, invalidated, close: () => server.close() })));
  };
  const post = (url: string, body: object) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("records every command with its exit code as a project git event and echoes it into the chat", async () => {
    const { url, store, chats, p, invalidated, close } = await app();
    try {
      const echoed: unknown[] = [];
      chats.for(p.id).subscribe((e) => echoed.push(e));
      const ok = await post(`${url}/api/projects/repo/shell`, { actor: "agent:planner", command: "echo hello" });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ code: 0, stdout: "hello\n", cwd: p.path });
      const failed = await post(`${url}/api/projects/${p.id}/shell`, { command: "exit 2", cwd: "sub" });
      expect(failed.status).toBe(200);
      const blocked = await post(`${url}/api/projects/${p.id}/shell`, { command: `${wipe} /` });
      expect(blocked.status).toBe(400);
      const events = store.gitEvents(p.id).reverse();
      expect(events.map((e) => [e.actor, e.action, e.body, e.ok])).toEqual([
        ["agent:planner", "shell", "echo hello (exit 0)", true],
        ["human:test", "shell", "[sub] exit 2 (exit 2)", false],
        ["human:test", "shell", expect.stringMatching(/^rm -rf \/ \(refused: destructive/), false],
      ]);
      expect(invalidated).toEqual([p.path, p.path]);
      expect(echoed).toEqual([
        { type: "shell", command: "echo hello", cwd: p.path, code: 0, timedOut: false, stdout: "hello\n", stderr: "" },
        { type: "shell", command: "exit 2", cwd: join(p.path, "sub"), code: 2, timedOut: false, stdout: "", stderr: "" },
      ]);
      expect(chats.for(p.id).history().filter((e) => e.type === "shell")).toHaveLength(2);
    } finally { close(); }
  });
});
