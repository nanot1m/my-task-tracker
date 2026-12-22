import { describe, expect, it } from "vitest";
import { JiraConnector, ME_URL } from "../src/jira/connector.js";
import { API_BASE, JiraClient, adfText } from "../src/jira/client.js";
import { RESOURCES_URL, TOKEN_URL, authorizeUrl, pkce } from "../src/jira/oauth.js";
import { memorySecrets } from "../src/secrets.js";
import { Store } from "../src/store.js";

type Call = { url: string; init?: RequestInit };
const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// A fake Atlassian: token endpoint, accessible-resources, /me and a Jira site that first rejects a stale token.
const atlassian = (o: { sites?: unknown[]; rateLimit?: boolean } = {}) => {
  const calls: Call[] = [];
  let issued = 0;
  let valid = "";
  let busy = o.rateLimit ?? false;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === TOKEN_URL) {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      if (body.client_secret !== "s3cret") return jsonRes({ error: "invalid_client" }, 401);
      if (body.grant_type === "authorization_code" && (body.code !== "good-code" || !body.code_verifier)) return jsonRes({ error: "invalid_grant" }, 403);
      if (body.grant_type === "refresh_token" && body.refresh_token !== `r${issued}`) return jsonRes({ error: "invalid_grant" }, 403);
      issued++;
      valid = `a${issued}`;
      return jsonRes({ access_token: valid, refresh_token: `r${issued}`, expires_in: 3600, scope: "read:jira-work" });
    }
    if (url === RESOURCES_URL) return jsonRes(o.sites ?? [{ id: "cloud-1", name: "Acme", url: "https://acme.atlassian.net", scopes: ["read:jira-work"] }]);
    if (url === ME_URL) return jsonRes({ account_id: "acc", name: "Ann", email: "ann@example.com" });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${valid}`) return jsonRes({ errorMessages: ["Unauthorized"] }, 401);
    if (busy) { busy = false; return jsonRes({}, 429, { "retry-after": "1" }); }
    const path = url.slice(`${API_BASE}/cloud-1/rest/api/3`.length);
    if (path === "/search/jql") return jsonRes({ issues: [{ id: "1", key: "ACME-1", self: "", fields: { summary: "Hello" } }], isLast: true });
    if (path === "/issue/ACME-1") return jsonRes({ id: "1", key: "ACME-1", self: "", fields: { summary: "Hello" } });
    if (path === "/issue/ACME-1/comment") return jsonRes({ id: "c1" }, 201);
    if (path === "/issue/ACME-1/transitions") return init?.method === "POST" ? new Response(null, { status: 204 }) : jsonRes({ transitions: [{ id: "31", name: "Done", to: { id: "3", name: "Done" } }] });
    return jsonRes({ errorMessages: ["no such thing"] }, 404);
  }) as typeof fetch;
  return { f, calls, expire: () => { valid = ""; } };
};

const setup = (o: { sites?: unknown[]; rateLimit?: boolean; env?: NodeJS.ProcessEnv } = {}) => {
  const store = new Store(":memory:");
  const project = store.addProject("app", "/tmp/app");
  const secrets = memorySecrets();
  const api = atlassian(o);
  const waits: number[] = [];
  const connector = new JiraConnector({ secrets, store, fetch: api.f, env: o.env ?? {}, callbackPort: 0, client: { sleep: async (ms) => { waits.push(ms); } } });
  return { store, project, secrets, api, connector, waits };
};

describe("jira oauth", () => {
  it("builds a PKCE authorize url with the required scopes", () => {
    const { verifier, challenge } = pkce();
    expect(verifier).not.toBe(challenge);
    const u = new URL(authorizeUrl({ clientId: "cid", redirectUri: "http://localhost:4748/jira/callback", state: "st", challenge }));
    expect(u.origin + u.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(u.searchParams.get("scope")!.split(" ").sort()).toEqual(["offline_access", "read:jira-work", "read:me", "write:jira-work"]);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("state")).toBe("st");
  });

  it("refuses to start without app credentials and reports where they come from", async () => {
    const { connector, project, secrets } = setup();
    await expect(connector.startConnect(project.id, "https://example.test/cb")).rejects.toThrow(/not configured/);
    expect(await connector.app()).toMatchObject({ client_id: null, has_secret: false, source: "none", secrets_backend: "memory" });
    await connector.setApp({ client_id: "cid", client_secret: "s3cret" });
    expect(await connector.app()).toMatchObject({ client_id: "cid", has_secret: true, source: "settings" });
    expect(await secrets.get("jira/client_secret")).toBe("s3cret");
    expect(JSON.stringify(await connector.app())).not.toContain("s3cret");
  });

  it("exchanges the code, picks the single site and stores everything in the secret store only", async () => {
    const { connector, project, secrets, store, api } = setup({ env: { TT_JIRA_CLIENT_ID: "cid", TT_JIRA_CLIENT_SECRET: "s3cret" } });
    const { url, state } = await connector.startConnect(project.id, "https://example.test/cb");
    expect(url).toContain(`state=${state}`);
    expect(await connector.status(project.id)).toMatchObject({ connected: false, pending: true });
    expect(await connector.handleCallback(new URLSearchParams({ code: "bad", state }))).toMatchObject({ kind: "error", message: expect.stringMatching(/403 \(invalid_grant\)/) });
    const again = await connector.startConnect(project.id, "https://example.test/cb");
    const result = await connector.handleCallback(new URLSearchParams({ code: "good-code", state: again.state }));
    expect(result).toMatchObject({ kind: "connected", site: { id: "cloud-1", url: "https://acme.atlassian.net" } });
    const exchange = api.calls.find((c) => c.url === TOKEN_URL && String(c.init?.body).includes("authorization_code"))!;
    expect(JSON.parse(String(exchange.init?.body))).toMatchObject({ redirect_uri: "https://example.test/cb", code_verifier: expect.any(String) });
    expect(await connector.status(project.id)).toMatchObject({ connected: true, pending: false, cloud_id: "cloud-1", site_url: "https://acme.atlassian.net", account: { name: "Ann" } });
    expect(await secrets.get(`jira/connection/${project.id}`)).toContain('"access_token":"a1"');
    const rows = (store as unknown as { db: { prepare(sql: string): { all(): unknown[] } } }).db.prepare("SELECT key, value FROM settings").all();
    expect(JSON.stringify(rows)).not.toMatch(/a1|r1|s3cret/);
    expect(await connector.handleCallback(new URLSearchParams({ code: "good-code", state: again.state }))).toMatchObject({ kind: "error", message: expect.stringMatching(/expired/) });
    await connector.disconnect(project.id);
    expect(await connector.status(project.id)).toMatchObject({ connected: false });
    expect(await secrets.get(`jira/connection/${project.id}`)).toBeNull();
  });

  it("asks to choose when several sites are accessible", async () => {
    const sites = [{ id: "c1", name: "One", url: "https://one.atlassian.net", scopes: ["read:jira-work"] }, { id: "c2", name: "Two", url: "https://two.atlassian.net", scopes: ["read:jira-work"] }];
    const { connector, project } = setup({ sites, env: { TT_JIRA_CLIENT_ID: "cid", TT_JIRA_CLIENT_SECRET: "s3cret" } });
    const { state } = await connector.startConnect(project.id, "https://example.test/cb");
    const r = await connector.handleCallback(new URLSearchParams({ code: "good-code", state }));
    expect(r).toMatchObject({ kind: "choose", state, sites: [{ id: "c1" }, { id: "c2" }] });
    await expect(connector.selectSite(state, "nope")).rejects.toThrow(/unknown Jira site/);
    expect(await connector.selectSite(state, "c2")).toMatchObject({ id: "c2" });
    expect(await connector.status(project.id)).toMatchObject({ connected: true, cloud_id: "c2", site_name: "Two" });
  });
});

describe("jira client", () => {
  const connected = async (o: { rateLimit?: boolean } = {}) => {
    const s = setup({ ...o, env: { TT_JIRA_CLIENT_ID: "cid", TT_JIRA_CLIENT_SECRET: "s3cret" } });
    const { state } = await s.connector.startConnect(s.project.id, "https://example.test/cb");
    await s.connector.handleCallback(new URLSearchParams({ code: "good-code", state }));
    return s;
  };

  it("searches, reads, comments and transitions issues", async () => {
    const { connector, project, api } = await connected();
    const client = await connector.client(project.id);
    expect(await client.search("project = ACME")).toMatchObject({ issues: [{ key: "ACME-1" }], isLast: true, nextPageToken: null });
    expect(JSON.parse(String(api.calls.at(-1)!.init?.body))).toMatchObject({ jql: "project = ACME", maxResults: 50 });
    expect(await client.getIssue("ACME-1")).toMatchObject({ key: "ACME-1" });
    expect(await client.addComment("ACME-1", "hi\n\nthere")).toEqual({ id: "c1" });
    expect(JSON.parse(String(api.calls.at(-1)!.init?.body))).toEqual({ body: adfText("hi\n\nthere") });
    expect(adfText("hi\n\nthere").content).toHaveLength(2);
    expect(await client.transitions("ACME-1")).toEqual([{ id: "31", name: "Done", to: { id: "3", name: "Done" } }]);
    await client.transition("ACME-1", "31");
    expect(api.calls.at(-1)).toMatchObject({ url: `${API_BASE}/cloud-1/rest/api/3/issue/ACME-1/transitions`, init: { method: "POST" } });
    await expect(client.getIssue("NOPE-1")).rejects.toThrow(/404: no such thing/);
  });

  it("refreshes the token once on 401 and persists the rotated refresh token", async () => {
    const { connector, project, api, secrets } = await connected();
    const client = await connector.client(project.id);
    api.expire();
    expect(await client.getIssue("ACME-1")).toMatchObject({ key: "ACME-1" });
    const refresh = api.calls.filter((c) => c.url === TOKEN_URL && String(c.init?.body).includes("refresh_token"));
    expect(refresh).toHaveLength(1);
    expect(JSON.parse(String(refresh[0]!.init?.body))).toMatchObject({ refresh_token: "r1" });
    expect(await secrets.get(`jira/connection/${project.id}`)).toContain('"refresh_token":"r2"');
    api.expire();
    await expect(client.getIssue("ACME-1")).resolves.toMatchObject({ key: "ACME-1" });
  });

  it("refreshes proactively when the stored token is about to expire", async () => {
    const { connector, project, secrets, api } = await connected();
    const key = `jira/connection/${project.id}`;
    await secrets.set(key, JSON.stringify({ ...JSON.parse((await secrets.get(key))!), expires_at: Date.now() + 1000 }));
    const client = await connector.client(project.id);
    await client.getIssue("ACME-1");
    expect(api.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  it("waits for Retry-After on 429 and gives up after the retry budget", async () => {
    const { connector, project, waits } = await connected({ rateLimit: true });
    const client = await connector.client(project.id);
    expect(await client.getIssue("ACME-1")).toMatchObject({ key: "ACME-1" });
    expect(waits).toEqual([1000]);
    let n = 0;
    const flaky = new JiraClient({ cloudId: "x", token: async () => "t", refresh: async () => "t" }, { maxRetries: 2, sleep: async (ms) => { waits.push(ms); }, fetch: (async () => { n++; return jsonRes({}, 503, { "retry-after": "90" }); }) as typeof fetch });
    await expect(flaky.getIssue("A-1")).rejects.toThrow(/503/);
    expect(n).toBe(3);
    expect(waits.slice(1)).toEqual([30_000, 30_000]);
  });
});
