import { createServer, type Server } from "node:http";
import type { SecretStore } from "../secrets.js";
import type { Store } from "../store.js";
import { StoreError } from "../store/types.js";
import { JiraClient, type JiraClientOptions } from "./client.js";
import { accessibleResources, authorizeUrl, exchangeCode, newState, pkce, refreshTokens, type AppCredentials, type Fetch, type JiraSite, type TokenSet } from "./oauth.js";
import { renderPage } from "./page.js";

export const ME_URL = "https://api.atlassian.com/me";
const PENDING_TTL_MS = 10 * 60_000;
const CLIENT_ID_SETTING = "jira_client_id";
const REDIRECT_SETTING = "jira_redirect_uri";
const SECRET_KEY = "jira/client_secret";
const connectionKey = (projectId: string) => `jira/connection/${projectId}`;

export interface JiraAccount { account_id: string; name: string; email: string | null }
interface Connection extends TokenSet { cloud_id: string; site_url: string; site_name: string; account: JiraAccount | null }
export interface JiraStatus { connected: boolean; pending: boolean; cloud_id: string | null; site_url: string | null; site_name: string | null; account: JiraAccount | null; expires_at: number | null }
export interface AppStatus { client_id: string | null; has_secret: boolean; source: "env" | "settings" | "none"; redirect_uri: string; secrets_backend: SecretStore["backend"] }
export type CallbackResult =
  | { kind: "error"; message: string }
  | { kind: "connected"; site: JiraSite }
  | { kind: "choose"; state: string; sites: JiraSite[] };

interface Pending { projectId: string; verifier: string; redirectUri: string; expires: number; tokens?: TokenSet; sites?: JiraSite[] }

export interface ConnectorOptions { secrets: SecretStore; store: Store; fetch?: Fetch; env?: NodeJS.ProcessEnv; callbackPort?: number; client?: JiraClientOptions }

export class JiraConnector {
  private pending = new Map<string, Pending>();
  private listener: Server | null = null;
  private f: Fetch;
  private env: NodeJS.ProcessEnv;
  private callbackPort: number;

  constructor(private o: ConnectorOptions) {
    this.f = o.fetch ?? fetch;
    this.env = o.env ?? process.env;
    this.callbackPort = o.callbackPort ?? Number(this.env.TT_JIRA_CALLBACK_PORT ?? 4748);
  }

  defaultRedirectUri() { return this.env.TT_JIRA_REDIRECT_URI ?? this.o.store.setting(REDIRECT_SETTING) ?? `http://localhost:${this.callbackPort}/jira/callback`; }

  async app(): Promise<AppStatus> {
    const envId = this.env.TT_JIRA_CLIENT_ID;
    const client_id = envId ?? this.o.store.setting(CLIENT_ID_SETTING);
    const has_secret = !!this.env.TT_JIRA_CLIENT_SECRET || !!(await this.o.secrets.get(SECRET_KEY));
    return { client_id, has_secret, source: envId ? "env" : client_id ? "settings" : "none", redirect_uri: this.defaultRedirectUri(), secrets_backend: this.o.secrets.backend };
  }

  async setApp(input: { client_id?: unknown; client_secret?: unknown; redirect_uri?: unknown }) {
    if (typeof input.client_id === "string") this.o.store.setSetting(CLIENT_ID_SETTING, input.client_id.trim() || null);
    if (typeof input.redirect_uri === "string") this.o.store.setSetting(REDIRECT_SETTING, input.redirect_uri.trim() || null);
    if (typeof input.client_secret === "string") {
      if (input.client_secret.trim()) await this.o.secrets.set(SECRET_KEY, input.client_secret.trim());
      else await this.o.secrets.delete(SECRET_KEY);
    }
    return this.app();
  }

  private async credentials(): Promise<AppCredentials> {
    const clientId = this.env.TT_JIRA_CLIENT_ID ?? this.o.store.setting(CLIENT_ID_SETTING);
    const clientSecret = this.env.TT_JIRA_CLIENT_SECRET ?? (await this.o.secrets.get(SECRET_KEY));
    if (!clientId || !clientSecret) throw new StoreError("Jira app is not configured: set the Atlassian client id and secret first (see docs/integrations/jira.md)");
    return { clientId, clientSecret };
  }

  private async load(projectId: string): Promise<Connection | null> {
    const raw = await this.o.secrets.get(connectionKey(projectId));
    if (!raw) return null;
    try { return JSON.parse(raw) as Connection; } catch { return null; }
  }

  async status(projectId: string): Promise<JiraStatus> {
    const c = await this.load(projectId);
    const pending = [...this.pending.values()].some((p) => p.projectId === projectId && p.expires > Date.now());
    if (!c) return { connected: false, pending, cloud_id: null, site_url: null, site_name: null, account: null, expires_at: null };
    return { connected: true, pending, cloud_id: c.cloud_id, site_url: c.site_url, site_name: c.site_name, account: c.account, expires_at: c.expires_at };
  }

  async startConnect(projectId: string, redirectUri = this.defaultRedirectUri()) {
    const app = await this.credentials();
    this.sweep();
    const { verifier, challenge } = pkce();
    const state = newState();
    this.pending.set(state, { projectId, verifier, redirectUri, expires: Date.now() + PENDING_TTL_MS });
    if (/^http:\/\/(localhost|127\.0\.0\.1):(\d+)\//.test(redirectUri)) await this.listen(Number(/:(\d+)\//.exec(redirectUri)![1]));
    return { url: authorizeUrl({ clientId: app.clientId, redirectUri, state, challenge }), state };
  }

  async handleCallback(params: URLSearchParams): Promise<CallbackResult> {
    this.sweep();
    const state = params.get("state") ?? "";
    const p = this.pending.get(state);
    if (!p) return { kind: "error", message: "unknown or expired state; start again from the tracker" };
    if (params.get("error")) { this.pending.delete(state); return { kind: "error", message: `Atlassian returned ${params.get("error")}: ${params.get("error_description") ?? ""}`.trim() }; }
    const code = params.get("code");
    if (!code) return { kind: "error", message: "missing code" };
    try {
      p.tokens = await exchangeCode(this.f, await this.credentials(), { code, verifier: p.verifier, redirectUri: p.redirectUri });
      p.sites = (await accessibleResources(this.f, p.tokens.access_token)).filter((s) => s.scopes.some((x) => x.includes("jira")) || !s.scopes.length);
    } catch (e) { this.pending.delete(state); return { kind: "error", message: e instanceof Error ? e.message : String(e) }; }
    if (!p.sites.length) { this.pending.delete(state); return { kind: "error", message: "this Atlassian account has no Jira sites the app can access" }; }
    if (p.sites.length > 1) return { kind: "choose", state, sites: p.sites };
    return { kind: "connected", site: await this.selectSite(state, p.sites[0]!.id) };
  }

  async selectSite(state: string, cloudId: string): Promise<JiraSite> {
    const p = this.pending.get(state);
    if (!p?.tokens || !p.sites) throw new StoreError("no pending Jira authorization for this state");
    const site = p.sites.find((s) => s.id === cloudId);
    if (!site) throw new StoreError(`unknown Jira site ${cloudId}`);
    const account = await this.me(p.tokens.access_token).catch(() => null);
    await this.save(p.projectId, { ...p.tokens, cloud_id: site.id, site_url: site.url, site_name: site.name, account });
    this.pending.delete(state);
    this.sweep();
    return site;
  }

  async disconnect(projectId: string) {
    await this.o.secrets.delete(connectionKey(projectId));
    for (const [k, p] of this.pending) if (p.projectId === projectId) this.pending.delete(k);
    this.sweep();
  }

  async client(projectId: string): Promise<JiraClient> {
    const c = await this.load(projectId);
    if (!c) throw new StoreError("Jira is not connected for this project");
    const refresh = async () => {
      const current = (await this.load(projectId)) ?? c;
      if (!current.refresh_token) throw new StoreError("Jira session expired and no refresh token is stored; reconnect");
      const t = await refreshTokens(this.f, await this.credentials(), current.refresh_token);
      await this.save(projectId, { ...current, ...t });
      return t.access_token;
    };
    const token = async () => {
      const current = (await this.load(projectId)) ?? c;
      return current.expires_at - 60_000 > Date.now() ? current.access_token : refresh();
    };
    return new JiraClient({ cloudId: c.cloud_id, token, refresh }, { fetch: this.f, ...this.o.client });
  }

  private save(projectId: string, c: Connection) { return this.o.secrets.set(connectionKey(projectId), JSON.stringify(c)); }

  private async me(token: string): Promise<JiraAccount | null> {
    const r = await this.f(ME_URL, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    if (!r.ok) return null;
    const d = (await r.json()) as Record<string, unknown>;
    return { account_id: String(d.account_id ?? ""), name: String(d.name ?? d.nickname ?? ""), email: typeof d.email === "string" ? d.email : null };
  }

  private sweep() {
    for (const [k, p] of this.pending) if (p.expires <= Date.now()) this.pending.delete(k);
    if (!this.pending.size) this.close();
  }

  // A fixed-port listener keeps the registered callback URL stable while the board itself runs on a random port.
  private listen(port: number) {
    if (this.listener) return Promise.resolve();
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      let result: CallbackResult;
      if (url.pathname === "/jira/callback") result = await this.handleCallback(url.searchParams);
      else if (url.pathname === "/jira/select" && req.method === "POST") result = await this.selectFromForm(req);
      else { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(renderPage(result, "/jira/select"));
    });
    this.listener = server;
    return new Promise<void>((ok, no) => {
      server.once("error", (e) => { this.listener = null; no(new StoreError(`cannot listen on the Jira callback port ${port}: ${(e as Error).message}`)); });
      server.listen(port, "127.0.0.1", () => { server.unref(); ok(); });
    });
  }

  async selectFromForm(req: import("node:http").IncomingMessage): Promise<CallbackResult> {
    let raw = "";
    for await (const chunk of req as AsyncIterable<Buffer>) raw += chunk;
    const form = new URLSearchParams(raw);
    try { return { kind: "connected", site: await this.selectSite(form.get("state") ?? "", form.get("cloud_id") ?? "") }; }
    catch (e) { return { kind: "error", message: e instanceof Error ? e.message : String(e) }; }
  }

  close() { this.listener?.close(); this.listener = null; }
}
