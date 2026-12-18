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

// How a session that ended while no server was watching it finished, judged from its final log line.
export const loggedOutcome = (id: string): "completed" | "failed" | null => {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return null;
  const last = readFileSync(path, "utf8").split("\n").filter(Boolean).map(parseLine).findLast((l) => l?.kind === "result");
  return last ? (last.text === "finished: success" ? "completed" : "failed") : null;
};

// stdout and stderr pipes race, so an agent's own error message beats trailing raw stderr noise.
export const startupError = (id: string): string | undefined => {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return undefined;
  const raw = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const errors = raw.map((r) => ({ parsed: parseLine(r), structured: !r.startsWith('{"type":"stderr"') })).filter((l) => l.parsed?.kind === "stderr");
  const pick = errors.findLast((l) => l.structured) ?? errors.at(-1);
  return pick?.parsed?.text.split("\n").filter(Boolean).at(-1);
};

const parseLine = (raw: string): LogLine | null => {
  let m: Record<string, unknown>;
  try { m = JSON.parse(raw); } catch { return { kind: "stderr", text: raw }; }
  if (m.type === "stderr") return { kind: "stderr", text: String(m.text).trim() };
  if (m.type === "system" && m.subtype === "init") {
    const failed = ((m.mcp_servers as { name: string; status: string }[]) ?? []).filter((s) => s.status !== "connected").map((s) => s.name);
    return failed.length ? { kind: "stderr", text: `MCP servers failed to connect: ${failed.join(", ")}` } : null;
  }
  if (m.type === "error") return { kind: "stderr", text: String(m.message) };
  if (m.type === "turn.failed") return { kind: "stderr", text: String((m.error as { message?: string } | undefined)?.message ?? "turn failed") };
  if (m.type === "turn.completed") return { kind: "result", text: "finished: success" };
  if (m.type === "item.completed") return codexItem(m.item as Record<string, unknown>);
  if (m.type === "result") return { kind: "result", text: `finished: ${String(m.subtype)}${m.total_cost_usd ? ` ($${Number(m.total_cost_usd).toFixed(2)})` : ""}` };
  if (m.type !== "assistant") return null;
  const content = (m.message as { content?: { type: string; text?: string; name?: string; input?: unknown }[] })?.content ?? [];
  const parts = content.map((c) => c.type === "text" ? { kind: "text" as const, text: c.text ?? "" } : c.type === "tool_use" ? { kind: "tool" as const, text: `${c.name} ${summarize(c.input)}` } : null);
  const first = parts.find((p) => p && p.text.trim());
  return first ?? null;
};

const codexItem = (item: Record<string, unknown>): LogLine | null => {
  switch (item.type) {
    case "agent_message": return String(item.text ?? "").trim() ? { kind: "text", text: String(item.text) } : null;
    case "command_execution": return { kind: "tool", text: `Bash ${String(item.command)}` };
    case "mcp_tool_call": return { kind: "tool", text: `${String(item.tool)} ${summarize(item.arguments)}` };
    case "file_change": return { kind: "tool", text: `Edit ${((item.changes as { path: string }[]) ?? []).map((c) => c.path).join(", ")}` };
    case "error": return { kind: "stderr", text: String(item.message) };
    default: return null;
  }
};

const summarize = (input: unknown) => {
  const s = JSON.stringify(input) ?? "";
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
};
