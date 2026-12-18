import type { PrStatus, Task } from "../types";

export const prNumber = (url: string) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i.exec(url)?.[1];

export const latestPr = (t: Task) => t.artifacts.findLast(a => prNumber(a.url));

export const unmergedPr = (t: Task) => {
  const pr = t.status === "in_review" ? latestPr(t) : undefined;
  return pr && pr.pr?.state !== "merged" && (pr.pr?.state !== "closed" || pr.pr.error) ? pr : undefined;
};

export function conflictLabel(pr: PrStatus | null) {
  if (pr?.mergeability !== "conflicts" || (pr.state !== "open" && pr.state !== "draft")) return null;
  return pr.error ? "Last known conflict" : "Merge conflict";
}
