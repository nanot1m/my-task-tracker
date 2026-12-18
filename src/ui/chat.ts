import type { ChatEvent, QueuedMessage } from "../chat.js";
import type { ConversationItem } from "../sessions/index.js";
import type { Poll } from "../store.js";

export interface Span { text: string; bold?: boolean; italic?: boolean; code?: boolean }
export type Tone = "user" | "agent" | "tool" | "system" | "queued" | "error" | "poll";
export interface Line { spans: Span[]; tone: Tone }

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\([^)]+\))/g;

export const inline = (text: string): Span[] => {
  const spans: Span[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const raw = m[0];
    if (m.index > last) spans.push({ text: text.slice(last, m.index) });
    if (raw.startsWith("**") || raw.startsWith("__")) spans.push({ text: raw.slice(2, -2), bold: true });
    else if (raw.startsWith("`")) spans.push({ text: raw.slice(1, -1), code: true });
    else if (raw.startsWith("[")) { const l = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(raw)!; spans.push({ text: l[1]! }); spans.push({ text: ` (${l[2]})`, italic: true }); }
    else spans.push({ text: raw.slice(1, -1), italic: true });
    last = m.index + raw.length;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  return spans.length ? spans : [{ text: "" }];
};

export const markdown = (text: string, tone: Tone): Line[] => {
  const out: Line[] = [];
  let fence = false;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    if (/^\s*```/.test(raw)) { fence = !fence; continue; }
    if (fence) { out.push({ spans: [{ text: raw, code: true }], tone }); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (h) { out.push({ spans: [{ text: h[2]!, bold: true }], tone }); continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(raw)) { out.push({ spans: [{ text: "────" }], tone }); continue; }
    const li = /^(\s*)[-*+]\s+(.*)$/.exec(raw);
    if (li) { out.push({ spans: [{ text: `${li[1]}• ` }, ...inline(li[2]!)], tone }); continue; }
    const quote = /^>\s?(.*)$/.exec(raw);
    if (quote) { out.push({ spans: [{ text: "│ " }, ...inline(quote[1]!).map((s) => ({ ...s, italic: true }))], tone }); continue; }
    out.push({ spans: inline(raw), tone });
  }
  return out;
};

const spanLength = (spans: Span[]) => spans.reduce((n, s) => n + s.text.length, 0);

const slice = (spans: Span[], from: number, to: number): Span[] => {
  const out: Span[] = [];
  let pos = 0;
  for (const s of spans) {
    const start = Math.max(from, pos), end = Math.min(to, pos + s.text.length);
    if (end > start) out.push({ ...s, text: s.text.slice(start - pos, end - pos) });
    pos += s.text.length;
  }
  return out.length ? out : [{ text: "" }];
};

export const wrap = (line: Line, width: number, indent = 0): Line[] => {
  const total = spanLength(line.spans);
  if (width <= 1 || total <= width) return [line];
  const text = line.spans.map((s) => s.text).join("");
  const rows: Line[] = [];
  let start = 0;
  let first = true;
  while (start < total) {
    const w = first ? width : Math.max(1, width - indent);
    let end = Math.min(total, start + w);
    if (end < total) {
      const sp = text.lastIndexOf(" ", end);
      if (sp > start) end = sp;
    }
    const spans = slice(line.spans, start, end);
    rows.push({ spans: first ? spans : [{ text: " ".repeat(indent) }, ...spans], tone: line.tone });
    start = end < total && text[end] === " " ? end + 1 : end;
    first = false;
  }
  return rows;
};

export const wrapAll = (lines: Line[], width: number): Line[] => lines.flatMap((l) => wrap(l, width, 2));

export const shortActor = (actor: string) => actor.replace(/^human:/, "@").replace(/^agent:/, "⚙ ");

const block = (label: string, text: string, tone: Tone): Line[] => {
  const body = markdown(text, tone);
  const head = body[0] ?? { spans: [{ text: "" }], tone };
  return [{ spans: [{ text: `${label} `, bold: true }, ...head.spans], tone }, ...body.slice(1).map((l) => ({ ...l, spans: [{ text: "  " }, ...l.spans] }))];
};

const toolLabel = (name: string, input: unknown) => {
  const i = (input ?? {}) as Record<string, unknown>;
  const id = typeof i.id === "string" ? ` ${i.id}` : "";
  const title = typeof i.title === "string" ? `: ${i.title}` : typeof i.question === "string" ? `: ${i.question}` : typeof i.message === "string" ? `: ${i.message}` : "";
  return `${name}${id}${title}`;
};

export interface PlannerState { events: ChatEvent[]; queue: QueuedMessage[]; busy: boolean }

export const EMPTY_PLANNER: PlannerState = { events: [], queue: [], busy: false };

export const applyPlannerEvent = (s: PlannerState, e: ChatEvent): PlannerState => {
  switch (e.type) {
    case "planner": return s;
    case "done": return { ...s, busy: false };
    case "queued": return { ...s, queue: [...s.queue, { id: e.id, text: e.text, files: e.files }] };
    case "unqueued": return { ...s, queue: s.queue.filter((q) => q.id !== e.id) };
    case "user": return { ...s, busy: true, queue: s.queue.filter((q) => q.id !== e.id), events: [...s.events, e] };
    default: return { ...s, events: [...s.events, e] };
  }
};

export const plannerLines = (s: PlannerState): Line[] => {
  const lines: Line[] = [];
  for (const e of s.events) {
    if (e.type === "user") lines.push(...block("you:", e.text + (e.files?.length ? ` 📎 ${e.files.join(", ")}` : ""), "user"));
    else if (e.type === "text") lines.push(...block(`${e.planner?.agent ?? "planner"}:`, e.text, "agent"));
    else if (e.type === "tool") lines.push({ spans: [{ text: `  ⚙ ${toolLabel(e.name, e.input)}` }], tone: "tool" });
    else if (e.type === "error") lines.push({ spans: [{ text: `⚠ ${e.text}` }], tone: "error" });
  }
  for (const q of s.queue) lines.push(...block("queued:", q.text, "queued"));
  if (s.busy) lines.push({ spans: [{ text: "… thinking", italic: true }], tone: "system" });
  return lines;
};

export const pollLines = (poll: Poll, mine: number[] = []): Line[] => {
  const counts = poll.options.map((_, i) => poll.votes.filter((v) => v.option === i).length);
  const won = new Set(poll.result?.split(", ") ?? []);
  return [
    { spans: [{ text: `⊞ ${poll.question}`, bold: true }, { text: poll.status === "open" ? (poll.multi ? "  (open · choose any)" : "  (open)") : "  (closed)", italic: true }], tone: "poll" },
    ...poll.options.map((o, i) => ({
      spans: [{ text: `  ${i + 1}. ${o}`, bold: won.has(o) }, { text: `  ${counts[i]}${mine.includes(i) ? " ✓ you" : ""}`, italic: true }],
      tone: "poll" as const,
    })),
  ];
};

export const conversationLines = (items: ConversationItem[], mine: Map<string, number[]> = new Map()): Line[] =>
  items.flatMap((it): Line[] => {
    if (it.poll) return pollLines(it.poll, mine.get(it.poll.id));
    switch (it.role) {
      case "user": return block(`${shortActor(it.actor)}:`, it.text, "user");
      case "agent": return block(`${shortActor(it.actor)}:`, it.text, "agent");
      case "tool": return [{ spans: [{ text: `  ⚙ ${it.text}` }], tone: "tool" }];
      case "queued": return block("queued:", it.text, "queued");
      default: return [{ spans: [{ text: `· ${it.text}`, italic: true }], tone: "system" }];
    }
  });

export const toggleVote = (poll: Pick<Poll, "multi">, mine: number[], option: number): number[] =>
  poll.multi ? (mine.includes(option) ? mine.filter((x) => x !== option) : [...mine, option].sort()) : [option];

// Scroll is measured from the bottom so 0 keeps following new output.
export const clampScroll = (fromBottom: number, total: number, height: number) =>
  Math.max(0, Math.min(fromBottom, total - height));
