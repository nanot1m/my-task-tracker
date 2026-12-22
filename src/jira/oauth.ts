import { createHash, randomBytes } from "node:crypto";
import { StoreError } from "../store/types.js";

export const AUTH_URL = "https://auth.atlassian.com/authorize";
export const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
export const RESOURCES_URL = "https://api.atlassian.com/oauth/token/accessible-resources";
export const SCOPES = ["read:jira-work", "write:jira-work", "read:me", "offline_access"];

export type Fetch = typeof fetch;

export interface AppCredentials { clientId: string; clientSecret: string }
export interface TokenSet { access_token: string; refresh_token: string | null; expires_at: number; scope: string }
export interface JiraSite { id: string; name: string; url: string; scopes: string[] }

const b64url = (b: Buffer) => b.toString("base64url");

export const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};

export const newState = () => b64url(randomBytes(24));

export const authorizeUrl = (o: { clientId: string; redirectUri: string; state: string; challenge: string }) => {
  const u = new URL(AUTH_URL);
  u.searchParams.set("audience", "api.atlassian.com");
  u.searchParams.set("client_id", o.clientId);
  u.searchParams.set("scope", SCOPES.join(" "));
  u.searchParams.set("redirect_uri", o.redirectUri);
  u.searchParams.set("state", o.state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("code_challenge", o.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
};

// Error bodies are reduced to their code so a token never leaks through a thrown message.
const tokenRequest = async (f: Fetch, body: Record<string, string>): Promise<TokenSet> => {
  const r = await f(TOKEN_URL, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok || typeof data.access_token !== "string") {
    throw new StoreError(`Atlassian token endpoint answered ${r.status}${typeof data.error === "string" ? ` (${data.error})` : ""}`);
  }
  const ttl = typeof data.expires_in === "number" ? data.expires_in : 3600;
  return { access_token: data.access_token, refresh_token: typeof data.refresh_token === "string" ? data.refresh_token : null, expires_at: Date.now() + ttl * 1000, scope: typeof data.scope === "string" ? data.scope : "" };
};

export const exchangeCode = (f: Fetch, app: AppCredentials, o: { code: string; verifier: string; redirectUri: string }) =>
  tokenRequest(f, { grant_type: "authorization_code", client_id: app.clientId, client_secret: app.clientSecret, code: o.code, redirect_uri: o.redirectUri, code_verifier: o.verifier });

export const refreshTokens = async (f: Fetch, app: AppCredentials, refreshToken: string): Promise<TokenSet> => {
  const t = await tokenRequest(f, { grant_type: "refresh_token", client_id: app.clientId, client_secret: app.clientSecret, refresh_token: refreshToken });
  // Atlassian rotates refresh tokens; keep the old one when the response omits it.
  return { ...t, refresh_token: t.refresh_token ?? refreshToken };
};

export const accessibleResources = async (f: Fetch, accessToken: string): Promise<JiraSite[]> => {
  const r = await f(RESOURCES_URL, { headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } });
  if (!r.ok) throw new StoreError(`accessible-resources answered ${r.status}`);
  const list = (await r.json()) as Record<string, unknown>[];
  return list.map((s) => ({ id: String(s.id), name: String(s.name ?? s.url ?? s.id), url: String(s.url ?? ""), scopes: Array.isArray(s.scopes) ? s.scopes.map(String) : [] }));
};
