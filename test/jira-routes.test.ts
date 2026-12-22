import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { JiraConnector } from "../src/jira/connector.js";
import { RESOURCES_URL, TOKEN_URL } from "../src/jira/oauth.js";
import { handleApi } from "../src/routes/index.js";
import { memorySecrets } from "../src/secrets.js";
import { Store } from "../src/store.js";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url === TOKEN_URL) return jsonRes({ access_token: "tok", refresh_token: "ref", expires_in: 3600 });
  if (url === RESOURCES_URL) return jsonRes([{ id: "c1", name: "One", url: "https://one.atlassian.net", scopes: ["read:jira-work"] }, { id: "c2", name: "Two", url: "https://two.atlassian.net", scopes: ["read:jira-work"] }]);
  if (url.endsWith("/me")) return jsonRes({ account_id: "a", name: "Ann" });
  if (new Headers(init?.headers).get("authorization") !== "Bearer tok") return jsonRes({}, 401);
  if (url.includes("/search/jql")) return jsonRes({ issues: [{ id: "1", key: "ONE-1", self: "", fields: {} }], isLast: true });
  if (url.endsWith("/comment")) return jsonRes({ id: "c" }, 201);
  if (url.endsWith("/transitions")) return init?.method === "POST" ? new Response(null, { status: 204 }) : jsonRes({ transitions: [] });
  return jsonRes({ id: "1", key: "ONE-1", self: "", fields: { summary: "S" } });
}) as typeof fetch;

const app = () => {
  const store = new Store(":memory:");
  const secrets = memorySecrets();
  const jira = new JiraConnector({ secrets, store, fetch: fakeFetch, env: { TT_JIRA_CLIENT_ID: "cid", TT_JIRA_CLIENT_SECRET: "sec" }, callbackPort: 0 });
  const ctx = { store, jira } as never;
  const server = createServer((req, res) => handleApi(ctx, req, res, new URL(req.url!, "http://x").pathname).catch((e) => { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }));
  return new Promise<{ url: string; store: Store; secrets: typeof secrets; close: () => void }>((ok) =>
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, store, secrets, close: () => { server.close(); jira.close(); } })));
};

const post = (url: string, body: object = {}, type = "application/json") =>
  fetch(url, { method: "POST", headers: { "content-type": type }, body: type === "application/json" ? JSON.stringify(body) : String(body) });

describe("jira routes", () => {
  it("runs the whole flow over HTTP: app status, connect, callback page with site choice, status, API calls, disconnect", async () => {
    const { url, store, secrets, close } = await app();
    try {
      const p = store.addProject("app", "/tmp/app");
      expect(await fetch(`${url}/api/jira/app`).then((r) => r.json())).toMatchObject({ client_id: "cid", has_secret: true, source: "env" });
      expect(await fetch(`${url}/api/projects/${p.id}/jira`).then((r) => r.json())).toMatchObject({ connected: false, pending: false });
      expect((await fetch(`${url}/api/projects/${p.id}/jira/search?jql=x`)).status).toBe(400);

      const started = await post(`${url}/api/projects/${p.id}/jira/connect`, { redirect_uri: "https://example.test/cb" }).then((r) => r.json()) as { url: string; state: string };
      expect(started.url).toMatch(/^https:\/\/auth\.atlassian\.com\/authorize\?/);
      const page = await fetch(`${url}/api/jira/callback?code=abc&state=${started.state}`);
      const html = await page.text();
      expect(page.headers.get("content-type")).toMatch(/text\/html/);
      expect(html).toContain("Choose a Jira site");
      expect(html).toContain('action="/api/jira/select"');
      const chosen = await post(`${url}/api/jira/select`, new URLSearchParams({ state: started.state, cloud_id: "c2" }), "application/x-www-form-urlencoded").then((r) => r.text());
      expect(chosen).toContain("Jira connected");
      expect(chosen).toContain("two.atlassian.net");
      expect(await fetch(`${url}/api/projects/${p.id}/jira`).then((r) => r.json())).toMatchObject({ connected: true, cloud_id: "c2", site_name: "Two", account: { name: "Ann" } });

      expect(await fetch(`${url}/api/projects/${p.id}/jira/search?jql=${encodeURIComponent("project = ONE")}`).then((r) => r.json())).toMatchObject({ issues: [{ key: "ONE-1" }] });
      expect(await fetch(`${url}/api/projects/${p.id}/jira/issues/ONE-1`).then((r) => r.json())).toMatchObject({ key: "ONE-1" });
      expect(await post(`${url}/api/projects/${p.id}/jira/issues/ONE-1/comments`, { text: "hello" }).then((r) => r.json())).toEqual({ id: "c" });
      expect((await post(`${url}/api/projects/${p.id}/jira/issues/ONE-1/comments`, {})).status).toBe(400);
      expect(await fetch(`${url}/api/projects/${p.id}/jira/issues/ONE-1/transitions`).then((r) => r.json())).toEqual([]);
      expect(await post(`${url}/api/projects/${p.id}/jira/issues/ONE-1/transitions`, { transition_id: "31" }).then((r) => r.json())).toEqual({ ok: true });

      expect(await post(`${url}/api/projects/${p.id}/jira/disconnect`).then((r) => r.json())).toMatchObject({ connected: false });
      expect(await secrets.get(`jira/connection/${p.id}`)).toBeNull();
      expect(await fetch(`${url}/api/jira/callback?code=abc&state=stale`).then((r) => r.text())).toContain("connection failed");
    } finally { close(); }
  });

  it("stores app credentials: id in settings, secret in the secret store, and never echoes the secret", async () => {
    const { url, store, secrets, close } = await app();
    try {
      const saved = await post(`${url}/api/jira/app`, { client_id: "other", client_secret: "topsecret" }).then((r) => r.json());
      expect(saved).toMatchObject({ source: "env", has_secret: true });
      expect(JSON.stringify(saved)).not.toContain("topsecret");
      expect(store.setting("jira_client_id")).toBe("other");
      expect(await secrets.get("jira/client_secret")).toBe("topsecret");
    } finally { close(); }
  });
});
