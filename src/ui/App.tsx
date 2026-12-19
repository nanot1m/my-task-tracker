import { useEffect, useMemo, useState } from "react";
import { Box, render, Text, useApp, useInput, useWindowSize } from "ink";
import type { Event, Project, Status, Task } from "../store.js";
import { Api, subscribe, type Mode } from "./client.js";
import { Mutations, movingWith } from "./actions.js";
import { useTaskActions } from "./ActionBar.js";
import { LogPane, PlannerChat, TaskChat } from "./ChatPane.js";
import {
  ago, assignees, COLUMNS, cycle, EMPTY_FILTERS, filterTasks, holder, kindGlyph, move, prChip, scrollWindow, usesColor,
  type Cursor, type Filters, type Tone, type UiTask,
} from "./board.js";

const COL_WIDTH = 34;
const CARD_HEIGHT = 7;
const DETAIL_WIDTH = 56;
const CHAT_WIDTH = 72;

type Pane = { kind: "detail" | "task" | "log"; id: string } | { kind: "planner"; projectId: string };
const COLOR = usesColor();

const TONE: Record<Tone, string> = { ok: "green", danger: "red", warn: "yellow", review: "cyan", muted: "gray" };
const STATUS_COLOR: Record<Status, string> = { backlog: "gray", todo: "blue", in_progress: "yellow", in_review: "magenta", blocked: "red", done: "green", cancelled: "gray" };
const paint = (c: string | undefined) => (COLOR ? c : undefined);

const MODE_LABEL: Record<Mode, string> = { connecting: "connecting…", live: "live", polling: "polling" };

function Card({ t, parent, selected, width }: { t: UiTask; parent: UiTask | undefined; selected: boolean; width: number }) {
  const pr = prChip(t);
  const needsAnswer = t.question !== null || (t.poll !== null && t.poll.status === "open");
  const fourth = pr ? <Text color={paint(TONE[pr.tone])} wrap="truncate-end">{pr.label}</Text>
    : needsAnswer ? <Text color={paint("red")} wrap="truncate-end">? {t.question ?? t.poll?.question}</Text>
    : t.pickup ? <Text dimColor wrap="truncate-end">{t.pickup}</Text>
    : <Text> </Text>;
  return (
    <Box flexDirection="column" width={width} height={CARD_HEIGHT} borderStyle={selected ? (COLOR ? "round" : "bold") : "round"}
      borderColor={paint(selected ? "cyan" : "gray")} paddingX={1}>
      <Text bold={selected} wrap="truncate-end">{t.title}</Text>
      <Text dimColor wrap="truncate-end">#{t.id}{parent ? ` ↑ #${parent.id} ${parent.title}` : t.parent_id ? ` ↑ #${t.parent_id}` : ""}  {ago(t.updated_at)}</Text>
      <Text color={paint(t.session && t.session.status !== "exited" ? "yellow" : undefined)} wrap="truncate-end">{holder(t)}</Text>
      {fourth}
      <Text dimColor wrap="truncate-end">{t.last_update ? `↳ ${t.last_update}` : " "}</Text>
    </Box>
  );
}

function Column({ status, title, tasks, all, focused, cursor, height, width }:
  { status: Status; title: string; tasks: UiTask[]; all: Map<string, UiTask>; focused: boolean; cursor: number; height: number; width: number }) {
  const size = Math.max(1, Math.floor((height - 1) / CARD_HEIGHT));
  const [start, setStart] = useState(0);
  const next = scrollWindow(tasks.length, size, focused ? cursor : 0, start);
  useEffect(() => { if (next !== start) setStart(next); }, [next, start]);
  const visible = tasks.slice(next, next + size);
  const more = tasks.length - next - visible.length;
  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Text color={paint(STATUS_COLOR[status])} bold={focused} inverse={focused && !COLOR} wrap="truncate-end">
        {" "}{title} ({tasks.length}){next > 0 ? ` ↑${next}` : ""}{more > 0 ? ` ↓${more}` : ""}
      </Text>
      {visible.map((t, i) => (
        <Card key={t.id} t={t} parent={t.parent_id ? all.get(t.parent_id) : undefined} selected={focused && next + i === cursor} width={width} />
      ))}
      {!tasks.length && <Text dimColor>  empty</Text>}
    </Box>
  );
}

function Detail({ api, task, projects, width, height, focused }:
  { api: Api; task: UiTask; projects: Project[]; width: number; height: number; focused: boolean }) {
  const [data, setData] = useState<(Task & { events: Event[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [row, setRow] = useState(-1);
  const [start, setStart] = useState(0);
  useEffect(() => {
    let stale = false;
    api.task(task.id).then((d) => { if (!stale) { setData(d); setError(null); } }, (e: unknown) => { if (!stale) setError(String(e)); });
    return () => { stale = true; };
  }, [api, task.id, task.updated_at]);
  const events = data?.events ?? [];
  useEffect(() => { setRow(-1); setStart(0); }, [task.id]);
  const cursor = row < 0 ? Math.max(0, events.length - 1) : Math.min(row, events.length - 1);
  useInput((input, key) => {
    if (key.downArrow || input === "j") setRow(Math.min(events.length - 1, cursor + 1));
    if (key.upArrow || input === "k") setRow(Math.max(0, cursor - 1));
    if (input === "g") setRow(0);
    if (input === "G") setRow(-1);
  }, { isActive: focused });
  const pr = prChip(task);
  const project = projects.find((p) => p.id === task.project_id);
  const head = [
    `#${task.id} · ${COLUMNS.find((c) => c.status === task.status)?.title ?? task.status}${project ? ` · ${project.name}` : ""}`,
    task.parent_id ? `parent #${task.parent_id}` : null,
    holder(task),
    pr?.label ?? null,
    task.question ? `? ${task.question}` : null,
    ...task.artifacts.filter((a) => !pr || !a.url.includes("/pull/")).map((a) => `⎘ ${a.label ?? a.url}`),
  ].filter((s): s is string => Boolean(s));
  const descLines = Math.min(6, Math.max(0, height - 4 - head.length - 3));
  const desc = task.description.split("\n").slice(0, descLines);
  const timelineHeight = Math.max(1, height - 4 - head.length - desc.length - 1);
  const next = scrollWindow(events.length, timelineHeight, cursor, start);
  useEffect(() => { if (next !== start) setStart(next); }, [next, start]);
  const inner = width - 4;
  return (
    <Box flexDirection="column" width={width} height={height} borderStyle="round" borderColor={paint(focused ? "cyan" : "gray")} paddingX={1} overflow="hidden">
      <Text bold wrap="truncate-end">{task.title}</Text>
      {head.map((line, i) => <Text key={i} dimColor={i > 0} wrap="truncate-end">{line}</Text>)}
      {desc.map((line, i) => <Text key={`d${i}`} wrap="truncate-end">{line || " "}</Text>)}
      <Text dimColor>── timeline {events.length ? `${next + 1}–${Math.min(events.length, next + timelineHeight)} of ${events.length}` : ""} {error ? `(${error})` : ""}</Text>
      {events.slice(next, next + timelineHeight).map((e, i) => {
        const selected = focused && next + i === cursor;
        const when = e.created_at.slice(5, 16).replace("T", " ");
        return (
          <Text key={e.id} inverse={selected} wrap="truncate-end">
            {`${when} ${kindGlyph(e.kind)} ${e.actor.replace(/^human:/, "@").replace(/^agent:/, "⚙")} ${e.kind} ${e.body}`.slice(0, inner)}
          </Text>
        );
      })}
    </Box>
  );
}

export function App({ api, mutations, initialProject }: { api: Api; mutations: Mutations; initialProject?: string }) {
  const { exit } = useApp();
  const { columns: termWidth, rows: termHeight } = useWindowSize();
  const [tasks, setTasks] = useState<UiTask[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [search, setSearch] = useState(false);
  const [cursor, setCursor] = useState<Cursor>({ col: 1, row: 0 });
  const [colStart, setColStart] = useState(0);
  const [pane, setPane] = useState<Pane | null>(null);

  useEffect(() => {
    api.projects().then((ps) => {
      setProjects(ps);
      if (initialProject) setProjectId(ps.find((p) => p.name === initialProject || p.id === initialProject)?.id ?? null);
    }, (e: unknown) => setError(String(e)));
    const sub = subscribe(api, { onBoard: (b) => { setTasks(b); setError(null); }, onMode: setMode, onError: setError });
    return sub.close;
  }, [api, initialProject]);

  const all = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const shown = useMemo(() => filterTasks(tasks, filters, projectId), [tasks, filters, projectId]);
  const byStatus = useMemo(() => COLUMNS.map((c) => shown.filter((t) => t.status === c.status)), [shown]);
  const lengths = byStatus.map((c) => c.length);
  const safe = move(cursor, "clamp", lengths);
  const selected = byStatus[safe.col]?.[safe.row];
  const paneTask = pane && pane.kind !== "planner" ? all.get(pane.id) ?? null : null;
  const detail = pane?.kind === "detail" ? paneTask : null;
  const paneWidth = pane?.kind === "detail" ? DETAIL_WIDTH : CHAT_WIDTH;
  const open = pane !== null && (pane.kind === "planner" || paneTask !== null);
  const typing = open && (pane.kind === "task" || pane.kind === "planner");

  const sideBySide = termWidth >= COL_WIDTH * 2 + paneWidth + 2;
  const showBoard = !open || sideBySide;
  const boardWidth = open && sideBySide ? termWidth - paneWidth : termWidth;
  const visibleCols = Math.max(1, Math.floor(boardWidth / COL_WIDTH));
  const nextColStart = scrollWindow(COLUMNS.length, visibleCols, safe.col, colStart);
  useEffect(() => { if (nextColStart !== colStart) setColStart(nextColStart); }, [nextColStart, colStart]);
  const actions = useTaskActions({
    api: mutations, selected: selected ?? null, projects, projectId, color: COLOR,
    column: selected ? { tasks: byStatus[safe.col] ?? [], index: safe.row } : undefined,
    moving: selected ? movingWith(selected, tasks).length : 0,
  });
  const bodyHeight = termHeight - 3 - actions.overlayHeight;

  const assigneeOptions = useMemo(() => ["", "unassigned", ...assignees(tasks)], [tasks]);
  const projectOptions = useMemo(() => [null, ...projects.map((p) => p.id)], [projects]);
  const statusOptions: (Status | "")[] = ["", ...COLUMNS.map((c) => c.status)];

  useInput((input, key) => {
    if (search) {
      if (key.return || key.escape) { setSearch(false); if (key.escape) setFilters((f) => ({ ...f, query: "" })); }
      else if (key.backspace || key.delete) setFilters((f) => ({ ...f, query: f.query.slice(0, -1) }));
      else if (input && !key.ctrl && !key.meta) setFilters((f) => ({ ...f, query: f.query + input }));
      return;
    }
    if (key.ctrl && input === "c") { exit(); return; }
    if (typing) return;
    if (pane?.kind !== "log" && actions.onInput(input, key)) return;
    if (input === "q") { if (open) setPane(null); else exit(); return; }
    if (key.escape) { setPane(null); return; }
    if (key.return) { if (open) setPane(null); else if (selected) setPane({ kind: "detail", id: selected.id }); return; }
    if (open) return;
    if (input === "C" && selected) { setPane({ kind: "task", id: selected.id }); return; }
    if (input === "L" && selected) { setPane({ kind: "log", id: selected.id }); return; }
    if (input === "O") {
      const pid = projectId ?? selected?.project_id ?? projects[0]?.id;
      if (pid) setPane({ kind: "planner", projectId: pid });
      return;
    }
    if (key.leftArrow || input === "h") setCursor(move(safe, "left", lengths));
    else if (key.rightArrow || input === "l") setCursor(move(safe, "right", lengths));
    else if (key.upArrow || input === "k") setCursor(move(safe, "up", lengths));
    else if (key.downArrow || input === "j") setCursor(move(safe, "down", lengths));
    else if (input === "g") setCursor({ ...safe, row: 0 });
    else if (input === "G") setCursor({ ...safe, row: Math.max(0, (lengths[safe.col] ?? 1) - 1) });
    else if (input === "/") setSearch(true);
    else if (input === "p" || input === "P") setProjectId(cycle(projectOptions, projectId, input === "p" ? 1 : -1));
    else if (input === "s" || input === "S") setFilters((f) => ({ ...f, status: cycle(statusOptions, f.status, input === "s" ? 1 : -1) }));
    else if (input === "a" || input === "A") setFilters((f) => ({ ...f, assignee: cycle(assigneeOptions, f.assignee, input === "a" ? 1 : -1) }));
    else if (input === "c") setFilters(EMPTY_FILTERS);
    else if (input === "r") api.board().then((b) => { setTasks(b); setError(null); }, (e: unknown) => setError(String(e)));
  });

  const projectName = projectId === null ? "All projects" : projects.find((p) => p.id === projectId)?.name ?? projectId;
  const filterText = [
    filters.status && `status=${filters.status}`,
    filters.assignee && `assignee=${filters.assignee}`,
    (search || filters.query) && `/${filters.query}${search ? "▏" : ""}`,
  ].filter(Boolean).join("  ");
  const hints = search ? "type to filter · Enter keep · Esc clear"
    : detail ? "j/k timeline · g/G ends · Enter/Esc/q close"
    : open ? null
    : "←→↑↓ hjkl move · Enter detail · C chat · O planner · L log · / search · p project · s status · a assignee · c clear · r refresh · q quit";
  const sideWidth = sideBySide ? paneWidth : termWidth;
  const closePane = () => setPane(null);
  const actionLine = actions.error ? <Text color={paint("red")} wrap="truncate-end">⚠ {actions.error} <Text dimColor>(Esc to dismiss)</Text></Text>
    : <Text wrap="truncate-end" color={paint(actions.active ? "cyan" : undefined)} dimColor={!actions.active}>{actions.help}</Text>;
  const cols = COLUMNS.slice(nextColStart, nextColStart + visibleCols);

  return (
    <Box flexDirection="column" width={termWidth} height={termHeight}>
      <Box justifyContent="space-between" width={termWidth}>
        <Text wrap="truncate-end"><Text bold>tt board</Text> · <Text color={paint("cyan")}>{projectName}</Text> · {shown.length} tasks{filterText ? `  ${filterText}` : ""}</Text>
        <Text color={paint(mode === "live" ? "green" : mode === "polling" ? "yellow" : "gray")}>{error ? `⚠ ${error.slice(0, 40)} · ` : ""}{MODE_LABEL[mode]} </Text>
      </Box>
      <Box flexDirection="row" height={bodyHeight} width={termWidth}>
        {showBoard && (
          <Box flexDirection="row" width={boardWidth} height={bodyHeight} overflow="hidden">
            {nextColStart > 0 && <Text color={paint("cyan")}>‹</Text>}
            {cols.map((c, i) => {
              const idx = nextColStart + i;
              return <Column key={c.status} status={c.status} title={c.title} tasks={byStatus[idx] ?? []} all={all}
                focused={!detail && idx === safe.col} cursor={safe.row} height={bodyHeight} width={Math.floor((boardWidth - 2) / visibleCols)} />;
            })}
            {nextColStart + visibleCols < COLUMNS.length && <Text color={paint("cyan")}>›</Text>}
          </Box>
        )}
        {detail && <Detail api={api} task={detail} projects={projects} width={sideWidth} height={bodyHeight} focused={!actions.active} />}
        {pane?.kind === "task" && paneTask && <TaskChat api={api} task={paneTask} width={sideWidth} height={bodyHeight + 1} focused onClose={closePane} />}
        {pane?.kind === "log" && paneTask && <LogPane api={api} task={paneTask} width={sideWidth} height={bodyHeight + 1} focused onClose={closePane} />}
        {pane?.kind === "planner" && <PlannerChat api={api} projectId={pane.projectId} projectName={projects.find((p) => p.id === pane.projectId)?.name ?? pane.projectId}
          width={sideWidth} height={bodyHeight + 1} focused onClose={closePane} />}
      </Box>
      {actions.overlay}
      {actionLine}
      {hints !== null && <Text dimColor wrap="truncate-end">{hints}</Text>}
    </Box>
  );
}

export const runUi = async ({ server, project }: { server: string; project?: string }) => {
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw new Error("tt ui needs an interactive terminal");
  const api = new Api(server);
  const app = render(<App api={api} mutations={new Mutations(server)} initialProject={project} />, { alternateScreen: true, exitOnCtrlC: false });
  await app.waitUntilExit();
};
