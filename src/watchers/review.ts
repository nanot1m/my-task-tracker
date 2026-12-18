import { execFile } from "node:child_process";
import { Store } from "../store.js";

export const checkReviews = (store: Store, onChange: () => void, onMerged?: (taskId: string) => void) => {
  for (const t of store.list({ status: "in_review" })) {
    const url = store.pullRequest(t.id);
    if (!url) continue;
    execFile("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"], { timeout: 20_000 }, (err, out) => {
      if (err || store.get(t.id).status !== "in_review" || store.pullRequest(t.id) !== url) return;
      const state = out.trim();
      if (state === "MERGED") { store.setStatus("system", t.id, "done", `PR merged: ${url}`); onMerged?.(t.id); onChange(); }
      else if (state === "CLOSED" && !t.last_update?.startsWith("PR closed")) { store.update("system", t.id, `PR closed without merge: ${url}`); onChange(); }
    });
  }
};
