import type { Limits } from "../types";

export const fetchLimits = () => fetch("/api/settings").then((r) => r.json() as Promise<Limits>);

export const updateLimits = (patch: Partial<Limits>) =>
  fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
