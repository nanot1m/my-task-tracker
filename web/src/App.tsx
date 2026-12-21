import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { MessagesSquare, PanelLeft, PanelRight } from "lucide-react";
import { needsAttention } from "./activity";
import { stopAllSessions } from "./api/sessions";
import { ActivityOverview } from "./board/ActivityOverview";
import { Board, BoardSkeleton } from "./board/Board";
import { useBoardData } from "./board/hooks/useBoardData";
import { useBoardView } from "./board/hooks/useBoardView";
import { CodexModels } from "./board/hooks/useLaunch";
import { useSelection } from "./board/hooks/useSelection";
import type { ComposerHandle } from "./board/TaskComposer";
import { TaskDetail } from "./board/TaskDetail";
import { filterTasks } from "./board/tasks";
import { Toolbar } from "./board/Toolbar";
import { ChatPanel } from "./chat/ChatPanel";
import { OpenTaskContext, RepoContext } from "./markdown/Markdown";
import { repoOf } from "./markdown/render";
import { CommandPalette } from "./CommandPalette";
import { useDesktopBadge } from "./desktop";
import { GitPage } from "./GitPage";
import { SkillsPage } from "./SkillsPage";
import { isTyping, shortcutFor, stepFocus, type Command } from "./keys";
import { Divider, useLayout } from "./layout";
import { useModels } from "./ModelPicker";
import { parseTaskLink, taskIdFromPath, taskPath } from "./routes";
import { TopBar, type PageKey } from "./shell";
import { Sidebar, type Project } from "./Sidebar";
import { Toasts, setToastHandler, type Toast } from "./toast";
import { ToolsBanner } from "./ToolsBanner";
import type { DetailFocus } from "./types";
import { SkeletonLines } from "./ui";
import "./CanvasPage.css";
const CanvasPage = lazy(() => import("./CanvasPage").then((m) => ({ default: m.CanvasPage })));
const WorkflowsPage = lazy(() => import("./workflows/WorkflowsPage").then((m) => ({ default: m.WorkflowsPage })));

export function App() {
  const models = useModels();
  const data = useBoardData();
  const { all, projects, projectsLoaded, connected, limits } = data;
  const [filter, setFilterState] = useState<string>(() => localStorage.getItem("tt.project") ?? "");
  const view = useBoardView(filter);
  const { query, statusFilter, assignment, type, attention, setAttention, hideEmpty, setHideEmpty, setSearchOpen, resetFilters, resetView } = view;

  useDesktopBadge(all?.filter(needsAttention).length ?? 0);
  const [toast, setToast] = useState<Toast | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  useEffect(() => {
    setToastHandler(setToast);
    return () => { setToastHandler(() => {}); };
  }, []);
  const [page0, setPage] = useState(() => location.hash);
  useEffect(() => {
    const h = () => setPage(location.hash);
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);
  const setFilter = (id: string) => {
    setFilterState(id);
    localStorage.setItem("tt.project", id);
    const m = /^#\/(git|canvas|skills|workflows)\//.exec(location.hash);
    if (m) location.hash = id ? `#/${m[1]}/${id}` : "";
  };
  // Deep links such as the task detail workflow chip name a project that may not be the current filter.
  useEffect(() => {
    const id = /^#\/(?:git|canvas|skills|workflows)\/([^/]+)/.exec(page0)?.[1];
    if (id && id !== filter && projects.some((p) => p.id === id)) { setFilterState(id); localStorage.setItem("tt.project", id); }
  }, [page0, projects]);
  const layout = useLayout();
  const { selectedId, closeTask, show } = layout;
  const routed = useRef(taskIdFromPath(location.pathname));
  useEffect(() => {
    if (routed.current) show("detail", routed.current);
    routed.current = null;
    const on = () => {
      const id = taskIdFromPath(location.pathname);
      if (id) show("detail", id); else closeTask();
    };
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, [show, closeTask]);
  const closeDetail = useCallback(() => {
    if (taskIdFromPath(location.pathname)) history.pushState(null, "", "/");
    closeTask();
  }, [closeTask]);
  const boardEl = useRef<HTMLDivElement>(null);
  const selection = useSelection(boardEl);
  const composer = useRef<ComposerHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    setSearchOpen(true);
    search.current?.focus();
    search.current?.select();
    requestAnimationFrame(() => { if (document.activeElement !== search.current) search.current?.focus(); });
  };
  const [palette, setPalette] = useState(false);
  const focusCard = (direction: -1 | 1) => {
    const cards = [...(boardEl.current?.querySelectorAll<HTMLElement>(".card[data-task-id]") ?? [])];
    const current = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>(".card[data-task-id]")?.dataset.taskId ?? null : null;
    const next = stepFocus(cards.map(c => c.dataset.taskId!), current, direction);
    cards.find(c => c.dataset.taskId === next)?.focus();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const shortcut = shortcutFor(e, isTyping(e.target));
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut === "palette") setPalette(v => !v);
      else if (shortcut === "create") composer.current?.open();
      else if (shortcut === "search") focusSearch();
      else focusCard(shortcut === "next" ? 1 : -1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const selected = all?.find((t) => t.id === selectedId) ?? null;
  const [focus, setFocus] = useState<DetailFocus>();
  useEffect(() => {
    const link = parseTaskLink(page0);
    if (!link || !all) return;
    const known = all.some((t) => t.id === link.id);
    if (known) {
      resetFilters();
      if (filter && all.find((t) => t.id === link.id)?.project_id !== filter) setFilter("");
      setFocus(link);
      layout.show("detail", link.id);
    }
    history.replaceState(null, "", known ? taskPath(link.id) : location.pathname);
    setPage("");
  }, [page0, all === null]);
  const taskVisible = layout.open && (layout.sideBySide || layout.tab === "detail");
  const chatVisible = layout.open && (layout.sideBySide || layout.tab === "chat");
  useEffect(() => {
    if (!taskVisible || !selectedId) return;
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") closeDetail(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [selectedId, taskVisible, closeDetail]);

  const onCreated = (p: Project) => {
    data.addProject(p);
    setFilter(p.id);
  };

  if (!all) {
    return (
      <>
        <TopBar page="board" projects={projects} projectsLoaded={projectsLoaded} active={filter} onSelect={setFilter} connected={connected} />
        <BoardSkeleton />
      </>
    );
  }
  const parents = new Map(all.map((t) => [t.id, t]));
  const byId = new Map(projects.map((p) => [p.id, p]));
  const active = byId.get(filter);
  const scoped = active ? all.filter((t) => t.project_id === filter) : all;
  const matches = filterTasks(scoped, query, statusFilter, assignment, type);
  const flagged = matches.filter(needsAttention);
  const tasks = attention ? flagged : matches;
  const live = all.filter((t) => t.session && t.session.status !== "exited");
  const running = live.length;
  const counts = new Map<string, { open: number; running: number }>();
  for (const t of all) {
    const key = t.project_id ?? "";
    const c = counts.get(key) ?? { open: 0, running: 0 };
    if (t.status !== "done" && t.status !== "cancelled") c.open++;
    if (t.session && t.session.status !== "exited") c.running++;
    counts.set(key, c);
  }

  const openTask = (id: string) => {
    location.hash = "";
    if (active && parents.get(id)?.project_id !== active.id) setFilter("");
    if (location.pathname !== taskPath(id)) history.pushState(null, "", taskPath(id));
    layout.show("detail", id);
  };
  const workflowRoute = active ? new RegExp(`^#/workflows/${active.id}(?:/([^/]+))?$`).exec(page0) : null;
  const page: PageKey = active && page0 === `#/git/${active.id}` ? "git" : active && page0 === `#/canvas/${active.id}` ? "canvas" : active && page0 === `#/skills/${active.id}` ? "skills" : workflowRoute ? "workflows" : "board";
  const commands: Command[] = [
    { id: "create", label: "New task", hint: "C", run: () => composer.current?.open() },
    { id: "search", label: "Search tasks", hint: "/", run: focusSearch },
    { id: "sidebar", label: `${layout.sidebarOpen ? "Hide" : "Show"} projects sidebar`, hint: "⌘B", run: layout.toggleSidebar },
    { id: "chat", label: `${chatVisible ? "Hide" : "Show"} project chat`, hint: "⌘J", run: () => layout.show("chat", undefined, true) },
    { id: "detail", label: `${taskVisible ? "Hide" : "Show"} task details`, hint: "⌘I", run: () => layout.show("detail", undefined, true) },
    { id: "attention", label: `${attention ? "Show all tasks" : "Show only tasks that need attention"} (${flagged.length})`, run: () => setAttention(!attention) },
    { id: "hide-empty", label: `${hideEmpty ? "Show" : "Hide"} empty columns`, run: () => setHideEmpty(!hideEmpty) },
    { id: "reset", label: "Reset view", run: resetView },
    ...(running > 0 ? [{ id: "stop-all", label: `Stop all running agents (${running})`, run: () => { if (confirm("Stop all running agents?")) stopAllSessions(); } }] : []),
    { id: "page-board", label: "Board", group: "Go to", run: () => { location.hash = ""; } },
    { id: "page-agents", label: "Agents", group: "Go to", run: () => { location.href = "/agents"; } },
    ...(active ? [
      { id: "page-git", label: "Git", group: "Go to", run: () => { location.hash = `#/git/${active.id}`; } },
      { id: "page-canvas", label: "Canvas", group: "Go to", run: () => { location.hash = `#/canvas/${active.id}`; } },
      { id: "page-skills", label: "Skills", group: "Go to", run: () => { location.hash = `#/skills/${active.id}`; } },
      { id: "page-workflows", label: "Workflows", group: "Go to", run: () => { location.hash = `#/workflows/${active.id}`; } },
    ] : []),
    { id: "project-all", label: "All projects", group: "Project", run: () => setFilter("") },
    ...projects.map(p => ({ id: `project-${p.id}`, label: p.name, group: "Project", run: () => setFilter(p.id) })),
    ...scoped.filter(t => t.status !== "done" && t.status !== "cancelled").map(t => ({ id: `task-${t.id}`, label: `${t.title} · #${t.id}`, group: "Open task", run: () => openTask(t.id) })),
  ];
  const repo = repoOf(all.filter((t) => !active || t.project_id === active.id));
  return (
    <CodexModels.Provider value={models.ids}>
    <RepoContext.Provider value={repo}><OpenTaskContext.Provider value={openTask}>
      <TopBar page={page} projects={projects} projectsLoaded={projectsLoaded} active={active ? filter : ""} onSelect={setFilter} connected={connected}
        left={<button className={`quiet toggle ${!layout.sidebarOpen ? "" : "on"}`} onClick={() => layout.toggleSidebar()} title="Toggle projects (⌘B)" aria-pressed={layout.sidebarOpen}><PanelLeft /></button>}
        right={<>
          <ActivityOverview tasks={all} limits={limits} openTask={(id) => { resetFilters(); openTask(id); }} />
          {running > 0 && <button className="danger" onClick={() => { if (confirm("Stop all running agents?")) stopAllSessions(); }}>Stop all</button>}
          <button className={`quiet toggle ${!taskVisible ? "" : "on"}`} onClick={() => layout.show("detail", undefined, true)} title="Toggle task details (⌘I)" aria-pressed={taskVisible}><PanelRight /></button>
          <button className={`quiet toggle ${!chatVisible ? "" : "on"}`} onClick={() => layout.show("chat", undefined, true)} title="Toggle chat (⌘J)" aria-pressed={chatVisible}><MessagesSquare /></button>
        </>}
      />
      <ToolsBanner />
      <div className={`layout ${layout.overlay ? "overlay" : ""}`} style={{ "--sidebar-w": `${layout.widths.sidebar}px`, "--right-w": `${layout.widths.right}px`, "--task-w": `${layout.widths.task}px` } as React.CSSProperties}>
      {layout.sidebarOpen && (
        <div className="pane sidebar-pane">
          <Sidebar projects={projects} loaded={projectsLoaded} active={active ? filter : ""} counts={counts} onSelect={setFilter} onCreated={onCreated} />
          <Divider panel="sidebar" side="left" width={layout.widths.sidebar} limits={layout.limits.sidebar} onResize={layout.resize} onReset={layout.reset} />
        </div>
      )}
      {page === "git" && active ? <GitPage project={active} onBack={() => { location.hash = ""; }} />
      : page === "skills" && active ? <SkillsPage project={active} onBack={() => { location.hash = ""; }} />
      : page === "workflows" && active ? <Suspense fallback={<main className="wf" aria-busy><SkeletonLines n={4} /></main>}><WorkflowsPage project={active} selectedId={workflowRoute?.[1] ?? null} onBack={() => { location.hash = ""; }} /></Suspense>
      : page === "canvas" && active ? <Suspense fallback={<main className="canvas" aria-busy><div className="canvas-head"><SkeletonLines n={1} /></div><div className="canvas-body skeleton-fill" /></main>}><CanvasPage project={active} onBack={() => { location.hash = ""; }} /></Suspense>
      : <main className="board-page">
        <Toolbar composer={composer} search={search} active={active} data={data} models={models} view={view} flagged={flagged.length} focusSearch={focusSearch} openTask={openTask} />
        <Board all={all} parents={parents} tasks={tasks} projects={projects} byId={byId} active={active} filter={filter} selectedId={selectedId}
          openTask={openTask} closeDetail={closeDetail} view={view} selection={selection} boardEl={boardEl} />
      </main>}
      {layout.open && (
        <div className={`pane right-pane ${layout.sideBySide ? "split" : ""}`}>
          <Divider panel="right" side="right" width={layout.widths.right} limits={layout.limits.right} onResize={layout.resize} onReset={layout.reset} />
          <div className="panel-tabs" role="group" aria-label="Right panel">
            <button className={taskVisible ? "on" : "quiet"} aria-pressed={taskVisible} onClick={() => layout.selectTab("detail")}>Task</button>
            <button className={chatVisible ? "on" : "quiet"} aria-pressed={chatVisible} onClick={() => layout.selectTab("chat")}>Project chat</button>
            <button className="quiet" aria-pressed={layout.pinned} onClick={layout.pin}>{layout.pinned ? "Unpin" : "Pin both"}</button>
          </div>
          <div className="panel-body">
            {taskVisible && <div className="task-pane">
              {selected
                ? <TaskDetail key={`${selected.id}:${focus?.id === selected.id ? focus.run ?? focus.tab : ""}`} t={selected} focus={focus?.id === selected.id ? focus : undefined} parents={parents} project={selected.project_id ? byId.get(selected.project_id) : undefined} onClose={closeDetail} onOpen={openTask} />
                : <aside className="detail"><p className="hint">Select a task on the board to see its details.</p></aside>}
              {layout.sideBySide && <Divider panel="task" side="left" width={layout.widths.task} limits={layout.limits.task} onResize={layout.resize} onReset={layout.reset} />}
            </div>}
            <div className="project-chat" hidden={!chatVisible}>
              <ChatPanel key={active?.id ?? (projects.length === 1 ? projects[0]?.id : undefined)} project={active ?? (projects.length === 1 ? projects[0]! : null)} />
            </div>
          </div>
        </div>
      )}
      {layout.overlay && (layout.sidebarOpen || layout.open) && (
        <div className="scrim" onClick={layout.dismiss} />
      )}
      {palette && <CommandPalette commands={commands} onClose={() => setPalette(false)} />}
      <Toasts toast={toast} onClose={closeToast} />
      </div>
    </OpenTaskContext.Provider></RepoContext.Provider>
    </CodexModels.Provider>
  );
}
