import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApi } from "../src/routes/index.js";
import { Store } from "../src/store.js";

vi.setConfig({ testTimeout: 30_000 });

const originalPath = process.env.PATH;
afterEach(() => { process.env.PATH = originalPath; });

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tt-gh-routes-")));

const fakeGh = () => {
  const bins = tmp();
  const body = [
    'case "$1 $2" in',
    '  "api user") echo me;;',
    '  "api user/orgs") echo "";;',
    '  "config get") echo https;;',
    '  "repo clone") git init -q "$4" && git -C "$4" remote add origin "$3" && echo "Cloning into $4" >&2;;',
    '  *) echo "unknown: $*" >&2; exit 1;;',
    "esac",
  ].join("\n");
  writeFileSync(join(bins, "gh"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bins, "gh"), 0o755);
  process.env.PATH = `${bins}${delimiter}/usr/bin${delimiter}/bin`;
};

const app = () => {
  const store = new Store(":memory:");
  const ctx = { store, gitCache: { invalidate: () => {} } } as never;
  const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
  return new Promise<{ url: string; store: Store; close: () => void }>((ok) =>
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, store, close: () => server.close() })));
};

const lines = async (r: Response) => (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

describe("github routes", () => {
  it("checks destinations, streams clone events and registers the project, or ends with an error event naming the fix", async () => {
    const h = tmp();
    mkdirSync(join(h, "dev"));
    const { url, store, close } = await app();
    try {
      process.env.PATH = tmp();
      const dir = encodeURIComponent(join(h, "dev"));
      expect(await fetch(`${url}/api/github/destination?repo=octo/repo&dir=${dir}`).then((r) => r.json())).toMatchObject({ path: join(h, "dev", "repo"), exists: false, error: null });
      expect(await fetch(`${url}/api/github/destination?repo=nope&dir=${dir}`).then((r) => r.json())).toMatchObject({ error: expect.stringMatching(/expected owner\/name/) });
      const post = (body: object) => fetch(`${url}/api/projects/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await lines(await post({ repo: "octo/repo", dir: join(h, "dev") }))).at(-1)).toEqual({ type: "error", message: "gh is not installed", fix: "brew install gh" });
      fakeGh();
      const events = await lines(await post({ repo: "octo/repo", dir: join(h, "dev") }));
      expect(events.map((e) => e.type)).toEqual(["status", "output", "done", "registered"]);
      expect(store.projects()).toMatchObject([{ name: "repo", path: join(h, "dev", "repo") }]);
      expect((await post({ repo: "octo/repo", dir: join(h, "dev") })).status).toBe(400);
    } finally { close(); }
  });
});
