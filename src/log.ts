import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./config.js";

export interface LogLine { kind: "text" | "tool" | "result" | "stderr"; text: string }

export const sessionLogPath = (id: string) => join(sessionsDir(), `${id}.jsonl`);

export const readSessionLog = (id: string, after = 0): { lines: LogLine[]; next: number } => {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return { lines: [], next: 0 };
  const raw = readFileSync(path, "utf8").split("\n").filter(Boolean);
  return { lines: raw.slice(after).map(parseLine).filter((l): l is LogLine => l !== null), next: raw.length };
};

const parseLine = (raw: string): LogLine | null => {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw); } catch { return { kind: "stderr", text: raw }; }
  if (m.type === "stderr") return { kind: "stderr", text: String(m.text).trim() };
  if (m.type === "system" && m.subtype === "init") {
    const failed = ((m.mcp_servers as { name: string; status: string }[]) ?? []).filter((s) => s.status !== "connected").map((s) => s.name);
    return failed.length ? { kind: "stderr", text: `MCP servers failed to connect: ${failed.join(", ")}` } : null;
  }
  if (m.type === "result") return { kind: "result", text: `finished: ${String(m.subtype)}${m.total_cost_usd ? ` ($${Number(m.total_cost_usd).toFixed(2)})` : ""}` };
  if (m.type !== "assistant") return null;
  const content = (m.message as { content?: { type: string; text?: string; name?: string; input?: unknown }[] })?.content ?? [];
  const parts = content.map((c) => c.type === "text" ? { kind: "text" as const, text: c.text ?? "" } : c.type === "tool_use" ? { kind: "tool" as const, text: `${c.name} ${summarize(c.input)}` } : null);
  const first = parts.find((p) => p && p.text.trim());
  return first ?? null;
};

const summarize = (input: unknown) => {
  const s = JSON.stringify(input) ?? "";
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
};
