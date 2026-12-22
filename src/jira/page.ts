import type { CallbackResult } from "./connector.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const renderPage = (r: CallbackResult, selectPath: string) => {
  const body = r.kind === "error" ? `<h1>Jira connection failed</h1><p>${esc(r.message)}</p><p>Close this tab and try again from the tracker.</p>`
    : r.kind === "connected" ? `<h1>Jira connected</h1><p>${esc(r.site.name)} (${esc(r.site.url)}) is linked. You can close this tab.</p>`
    : `<h1>Choose a Jira site</h1>${r.sites.map((s) => `<form method="post" action="${esc(selectPath)}"><input type="hidden" name="state" value="${esc(r.state)}"><input type="hidden" name="cloud_id" value="${esc(s.id)}"><button>${esc(s.name)} <small>${esc(s.url)}</small></button></form>`).join("")}`;
  return `<!doctype html><meta charset="utf-8"><title>Jira · my-task-tracker</title><style>body{font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem}button{display:block;width:100%;margin:.5rem 0;padding:.75rem;font:inherit;text-align:left;cursor:pointer}small{color:#666;margin-left:.5rem}</style>${body}`;
};
