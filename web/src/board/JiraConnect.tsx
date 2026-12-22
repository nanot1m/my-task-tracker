import { useEffect, useState } from "react";
import { connectJira, disconnectJira, fetchJiraApp, fetchJiraStatus, saveJiraApp, type JiraApp, type JiraStatus } from "../api/jira";
import type { Project } from "../Sidebar";

const POLL_MS = 2000;
const POLL_LIMIT_MS = 10 * 60_000;

export function JiraConnect({ project }: { project: Project }) {
  const [app, setApp] = useState<JiraApp | null>(null);
  const [status, setStatus] = useState<JiraStatus | null>(null);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const refresh = () => Promise.all([fetchJiraApp().then(setApp), fetchJiraStatus(project.id).then(setStatus)]).catch((e: Error) => setError(e.message));
  useEffect(() => { void refresh(); }, [project.id]);
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const timer = setInterval(() => {
      fetchJiraStatus(project.id).then((s) => { setStatus(s); if (s.connected || (!s.pending && Date.now() - started > POLL_MS * 2) || Date.now() - started > POLL_LIMIT_MS) setWaiting(false); }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, project.id]);

  const connect = async () => {
    setError("");
    try { const { url } = await connectJira(project.id); window.open(url, "_blank", "noopener"); setWaiting(true); }
    catch (e) { setError((e as Error).message); }
  };
  const disconnect = () => disconnectJira(project.id).then(setStatus, (e: Error) => setError(e.message));

  const configured = !!app?.client_id && !!app?.has_secret;
  return (
    <div className="update-command jira-connect" title="Link this project to a Jira Cloud site over Atlassian OAuth 2.0; tokens stay in the OS keychain">
      Jira
      {status?.connected
        ? <span className="jira-status">
            <span className="badge auto-merge-state ok">Connected</span>
            <a href={status.site_url ?? "#"} target="_blank" rel="noopener noreferrer">{status.site_name}</a>
            {status.account && <small>as {status.account.name}</small>}
            <button type="button" onClick={disconnect}>Disconnect</button>
          </span>
        : <span className="jira-status">
            <span className="badge auto-merge-state">Not connected</span>
            <button type="button" disabled={!configured || waiting} onClick={connect}>{waiting ? "Waiting for Atlassian…" : "Connect Jira"}</button>
            {waiting && <button type="button" onClick={() => setWaiting(false)}>Cancel</button>}
          </span>}
      {app && !configured && app.source !== "env" && <AppForm app={app} onSaved={setApp} />}
      {app && !configured && app.source === "env" && <small>Set TT_JIRA_CLIENT_SECRET next to TT_JIRA_CLIENT_ID.</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

function AppForm({ app, onSaved }: { app: JiraApp; onSaved: (a: JiraApp) => void }) {
  const [clientId, setClientId] = useState(app.client_id ?? "");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const save = () => saveJiraApp({ client_id: clientId, ...(secret ? { client_secret: secret } : {}) }).then((a) => { onSaved(a); setSecret(""); setError(""); }, (e: Error) => setError(e.message));
  return (
    <span className="jira-app">
      <small>Atlassian app (callback URL <code>{app.redirect_uri}</code>, see docs/integrations/jira.md)</small>
      <input className="input" value={clientId} placeholder="Client ID" aria-label="Atlassian client id" onChange={(e) => setClientId(e.target.value)} />
      <input className="input" type="password" value={secret} placeholder={app.has_secret ? "Secret stored in keychain" : "Client secret"} aria-label="Atlassian client secret" autoComplete="off" onChange={(e) => setSecret(e.target.value)} />
      <button type="button" onClick={save} disabled={!clientId.trim() || (!secret && !app.has_secret)}>Save</button>
      {error && <small role="alert">{error}</small>}
    </span>
  );
}
