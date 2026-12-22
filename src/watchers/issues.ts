import { linkPrToIssue } from "../issues.js";
import { Store, normalizeUrl } from "../store.js";

export const LINKED = (url: string) => `PR ${url} closes the source issue`;

// Adds "Closes #N" (GitHub) or the issue key (Jira) to the PR of an imported task once; each PR is tried a single time per process.
export class IssueLinker {
  private tried = new Set<string>();

  constructor(private store: Store, private onChange: () => void, private link = linkPrToIssue) {}

  async tick(): Promise<void> {
    for (const { url, task } of this.store.pullRequests()) {
      if ((task.type !== "issue" && task.type !== "jira") || !task.project_id) continue;
      const key = normalizeUrl(url);
      if (this.tried.has(key)) continue;
      this.tried.add(key);
      if (this.store.events(task.id).some((e) => e.kind === "update" && e.body === LINKED(url))) continue;
      try {
        if (await this.link(this.store.getProject(task.project_id).path, url, task)) { this.store.update("system", task.id, LINKED(url)); this.onChange(); }
      } catch { /* gh unavailable or PR gone; the agent is told to add the line itself */ }
    }
  }
}
