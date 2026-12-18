import { useEffect, useState } from "react";
import { ErrorBanner } from "./ui";

export interface ToolStatus { name: string; bin: string; path: string | null; required: boolean; purpose: string; install: string }

export function missingTools(tools: ToolStatus[]) {
  return tools.filter((t) => !t.path && t.required);
}

export function ToolsBanner() {
  const [missing, setMissing] = useState<ToolStatus[]>([]);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/tools", { signal: controller.signal }).then((r) => r.json())
      .then((d: { tools?: ToolStatus[] }) => setMissing(missingTools(d.tools ?? [])))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (dismissed || missing.length === 0) return null;
  return (
    <ErrorBanner onDismiss={() => setDismissed(true)}>
      Missing tools: {missing.map((t, i) => (
        <span key={t.name}>{i > 0 && "; "}<strong>{t.name}</strong> ({t.purpose}) · install: <code>{t.install}</code></span>
      ))}. Agents cannot start until they are on your PATH; restart the app after installing.
    </ErrorBanner>
  );
}
