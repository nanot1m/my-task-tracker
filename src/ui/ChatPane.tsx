import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { LogLine } from "../log.js";
import type { ConversationItem } from "../sessions/index.js";
import type { Poll } from "../store.js";
import { usesColor, type UiTask } from "./board.js";
import { Api, type Run } from "./client.js";
import {
  applyPlannerEvent, clampScroll, conversationLines, EMPTY_PLANNER, plannerLines, toggleVote, wrapAll,
  type Line, type PlannerState, type Tone,
} from "./chat.js";

const COLOR = usesColor();
const paint = (c: string | undefined) => (COLOR ? c : undefined);
const TONE_COLOR: Record<Tone, string | undefined> = { user: "cyan", agent: undefined, tool: "gray", system: "gray", queued: "yellow", error: "red", poll: "magenta" };

export type ChatTarget =
  | { kind: "planner"; projectId: string; projectName: string }
  | { kind: "task"; taskId: string }
  | { kind: "log"; taskId: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Output({ lines, height, scroll }: { lines: Line[]; height: number; scroll: number }) {
  const end = lines.length - scroll;
  const shown = lines.slice(Math.max(0, end - height), end);
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      {shown.map((l, i) => (
        <Text key={i} color={paint(TONE_COLOR[l.tone])} dimColor={l.tone === "tool" || l.tone === "system"} wrap="truncate-end">
          {l.spans.map((s, j) => <Text key={j} bold={s.bold} italic={s.italic} inverse={s.code && !COLOR} color={paint(s.code ? "yellow" : undefined)}>{s.text}</Text>)}
        </Text>
      ))}
      {!lines.length && <Text dimColor>nothing yet</Text>}
    </Box>
  );
}

// Text input plus scrollback keys; digits vote when the draft is empty and a poll is open.
function useChatKeys(o: { focused: boolean; total: number; height: number; onSend: (text: string) => void; onClose: () => void; onDigit?: (n: number) => void }) {
  const [draft, setDraft] = useState("");
  const [scroll, setScroll] = useState(0);
  const safe = clampScroll(scroll, o.total, o.height);
  useEffect(() => { if (safe !== scroll) setScroll(safe); }, [safe, scroll]);
  useInput((input, key) => {
    if (key.escape) { if (draft) setDraft(""); else o.onClose(); return; }
    if (key.return) { if (draft.trim()) { o.onSend(draft); setDraft(""); setScroll(0); } return; }
    if (key.upArrow) return setScroll((s) => clampScroll(s + 1, o.total, o.height));
    if (key.downArrow) return setScroll((s) => clampScroll(s - 1, o.total, o.height));
    if (key.pageUp) return setScroll((s) => clampScroll(s + o.height, o.total, o.height));
    if (key.pageDown) return setScroll((s) => clampScroll(s - o.height, o.total, o.height));
    if (key.backspace || key.delete) return setDraft((d) => d.slice(0, -1));
    if (key.ctrl && input === "u") return setDraft("");
    if (!draft && o.onDigit && /^[1-9]$/.test(input)) return o.onDigit(Number(input) - 1);
    if (input && !key.ctrl && !key.meta) setDraft((d) => d + input);
  }, { isActive: o.focused });
  return { draft, scroll: safe };
}

function Frame({ title, status, children, width, height, hint, draft, placeholder }:
  { title: string; status: string | null; children: React.ReactNode; width: number; height: number; hint: string; draft: string | null; placeholder: string }) {
  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="round" borderColor={paint("cyan")} paddingX={1} overflow="hidden">
      <Box justifyContent="space-between">
        <Text bold wrap="truncate-end">{title}</Text>
        {status && <Text dimColor wrap="truncate-end">{status}</Text>}
      </Box>
      {children}
      {draft !== null && (
        <Text wrap="truncate-start"><Text color={paint("cyan")}>› </Text>{draft || <Text dimColor>{placeholder}</Text>}<Text inverse> </Text></Text>
      )}
      <Text dimColor wrap="truncate-end">{hint}</Text>
    </Box>
  );
}

export function PlannerChat({ api, projectId, projectName, width, height, focused, onClose }:
  { api: Api; projectId: string; projectName: string; width: number; height: number; focused: boolean; onClose: () => void }) {
  const [state, setState] = useState<PlannerState>(EMPTY_PLANNER);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    setState(EMPTY_PLANNER);
    const controller = new AbortController();
    Promise.all([api.chatHistory(projectId), api.chatQueue(projectId), api.chatBusy(projectId)]).then(([events, queue, sel]) => {
      if (!controller.signal.aborted) setState((s) => ({ events: [...events, ...s.events], queue: [...queue, ...s.queue], busy: sel.busy || queue.length > 0 || s.busy }));
    }, (e: unknown) => setError(errorText(e)));
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          await api.chatStream(projectId, (e) => { setLive(true); setState((s) => applyPlannerEvent(s, e)); }, controller.signal);
        } catch (e) { if (!controller.signal.aborted) setError(errorText(e)); }
        setLive(false);
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    return () => controller.abort();
  }, [api, projectId]);
  const inner = width - 4;
  const bodyHeight = Math.max(1, height - 5);
  const lines = useMemo(() => wrapAll(plannerLines(state), inner), [state, inner]);
  const send = useCallback((text: string) => {
    api.chatSend(projectId, text).then(() => setError(null), (e: unknown) => setError(errorText(e)));
  }, [api, projectId]);
  const { draft, scroll } = useChatKeys({ focused, total: lines.length, height: bodyHeight, onSend: send, onClose });
  const status = error ? `⚠ ${error}` : state.busy ? `busy${state.queue.length ? ` · ${state.queue.length} queued` : ""}` : live ? "live" : "connecting…";
  return (
    <Frame title={`planner · ${projectName}`} status={status} width={width} height={height} draft={draft}
      placeholder={state.busy ? "message (queued until the planner is free)" : "message the planner"}
      hint={`Enter send · ↑↓ PgUp/PgDn scroll${scroll ? ` (↑${scroll})` : ""} · Esc ${draft ? "clear" : "close"}`}>
      <Output lines={lines} height={bodyHeight} scroll={scroll} />
    </Frame>
  );
}

export function TaskChat({ api, task, width, height, focused, onClose }:
  { api: Api; task: UiTask; width: number; height: number; focused: boolean; onClose: () => void }) {
  const [items, setItems] = useState<ConversationItem[]>([]);
  const [polls, setPolls] = useState<Map<string, Poll>>(new Map());
  const [mine, setMine] = useState<Map<string, number[]>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const live = task.session !== null && task.session.status !== "exited";
  const refresh = useCallback(() => api.conversation(task.id).then((c) => { setItems(c); setError(null); }, (e: unknown) => setError(errorText(e))), [api, task.id]);
  useEffect(() => { setItems([]); setMine(new Map()); setPolls(new Map()); }, [task.id]);
  useEffect(() => {
    void refresh();
    const h = setInterval(() => void refresh(), live ? 2000 : 5000);
    return () => clearInterval(h);
  }, [refresh, live, task.updated_at]);
  const merged = useMemo(() => items.map((it) => (it.poll && polls.get(it.poll.id) ? { ...it, poll: polls.get(it.poll.id) } : it)), [items, polls]);
  const inner = width - 4;
  const bodyHeight = Math.max(1, height - 5);
  const lines = useMemo(() => wrapAll(conversationLines(merged, mine), inner), [merged, mine, inner]);
  const openPoll = task.poll && task.poll.status === "open" ? task.poll : null;
  const send = useCallback((text: string) => {
    const req = task.question ? api.answer(task.id, text).then(() => setNote("answered")) : api.message(task.id, text).then((r) => setNote(r.queued ? "queued · delivered when the agent finishes its turn" : "sent"));
    req.then(() => { setError(null); void refresh(); }, (e: unknown) => setError(errorText(e)));
  }, [api, task.id, task.question, refresh]);
  const vote = useCallback((i: number) => {
    if (!openPoll || i >= openPoll.options.length) return;
    const next = toggleVote(openPoll, mine.get(openPoll.id) ?? [], i);
    setMine((m) => new Map(m).set(openPoll.id, next));
    api.vote(openPoll.id, next).then((p) => { setPolls((ps) => new Map(ps).set(p.id, p)); setError(null); }, (e: unknown) => setError(errorText(e)));
  }, [api, openPoll, mine]);
  const { draft, scroll } = useChatKeys({ focused, total: lines.length, height: bodyHeight, onSend: send, onClose, onDigit: openPoll ? vote : undefined });
  const status = error ? `⚠ ${error}` : note ?? (live ? `${task.session!.agent} ${task.session!.status}` : "no live session");
  const placeholder = task.question ? `answer: ${task.question}` : live ? "send after this turn…" : "tell the agent what to do next…";
  const hint = [`Enter ${task.question ? "answer" : "send"}`, openPoll && !draft ? `1-${openPoll.options.length} vote` : null, `↑↓ PgUp/PgDn scroll${scroll ? ` (↑${scroll})` : ""}`, `Esc ${draft ? "clear" : "close"}`].filter(Boolean).join(" · ");
  return (
    <Frame title={`#${task.id} ${task.title}`} status={status} width={width} height={height} draft={draft} placeholder={placeholder} hint={hint}>
      <Output lines={lines} height={bodyHeight} scroll={scroll} />
    </Frame>
  );
}

export function LogPane({ api, task, width, height, focused, onClose }:
  { api: Api; task: UiTask; width: number; height: number; focused: boolean; onClose: () => void }) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [index, setIndex] = useState(-1);
  const [lines, setLines] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [scroll, setScroll] = useState(0);
  const next = useRef(0);
  useEffect(() => {
    setIndex(-1);
    api.runs(task.id).then((r) => { setRuns(r); setError(null); }, (e: unknown) => setError(errorText(e)));
  }, [api, task.id, task.session?.id]);
  const run = runs[index < 0 ? runs.length - 1 : index];
  const live = run?.status !== "exited";
  useEffect(() => {
    if (!run) return;
    setLines([]);
    next.current = 0;
    let stop = false;
    const tick = () => api.sessionLog(run.id, next.current).then((d) => {
      if (stop) return;
      next.current = d.next;
      setError(null);
      if (d.lines.length) setLines((l) => [...l, ...d.lines].slice(-500));
    }, (e: unknown) => { if (!stop) setError(errorText(e)); });
    void tick();
    const h = setInterval(() => void tick(), live ? 2000 : 8000);
    return () => { stop = true; clearInterval(h); };
  }, [api, run?.id, live]);
  const inner = width - 4;
  const bodyHeight = Math.max(1, height - 4);
  const rows = useMemo(() => wrapAll(lines.map((l): Line => ({
    spans: [{ text: l.kind === "tool" ? `⚙ ${l.text}` : l.text, bold: l.kind === "result" }],
    tone: l.kind === "stderr" ? "error" : l.kind === "tool" ? "tool" : "agent",
  })), inner), [lines, inner]);
  const safe = clampScroll(scroll, rows.length, bodyHeight);
  useEffect(() => { if (safe !== scroll) setScroll(safe); }, [safe, scroll]);
  useInput((input, key) => {
    if (key.escape || input === "q") return onClose();
    if (key.upArrow || input === "k") setScroll((s) => clampScroll(s + 1, rows.length, bodyHeight));
    else if (key.downArrow || input === "j") setScroll((s) => clampScroll(s - 1, rows.length, bodyHeight));
    else if (key.pageUp || (key.ctrl && input === "u")) setScroll((s) => clampScroll(s + bodyHeight, rows.length, bodyHeight));
    else if (key.pageDown || (key.ctrl && input === "d")) setScroll((s) => clampScroll(s - bodyHeight, rows.length, bodyHeight));
    else if (input === "g") setScroll(rows.length);
    else if (input === "G") setScroll(0);
    else if (input === "[" && runs.length) setIndex((i) => Math.max(0, (i < 0 ? runs.length - 1 : i) - 1));
    else if (input === "]" && runs.length) setIndex((i) => Math.min(runs.length - 1, (i < 0 ? runs.length - 1 : i) + 1));
  }, { isActive: focused });
  const which = run ? `${run.agent} ${run.id} · ${run.status} · ${runs.indexOf(run) + 1}/${runs.length}` : "no sessions";
  const status = error ? `⚠ ${error}` : safe ? `↑${safe}` : live && run ? "tailing" : null;
  return (
    <Frame title={`log · #${task.id}`} status={status} width={width} height={height} draft={null} placeholder=""
      hint="j/k PgUp/PgDn scroll · g/G ends · [ ] session · Esc/q close">
      <Text dimColor wrap="truncate-end">{which}</Text>
      <Box flexDirection="column" height={bodyHeight - 1} overflow="hidden">
        {rows.length ? <Output lines={rows} height={bodyHeight - 1} scroll={safe} />
          : <Text dimColor>{run ? "no output yet" : "run an agent on this task to see its log"}</Text>}
      </Box>
    </Frame>
  );
}
