// Fills a scratch database with fictional data for the landing-page screenshots.
// Usage: TT_DB=/tmp/tt-demo/tasks.db node --import tsx site/scripts/seed-demo.ts /tmp/tt-demo/repo
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Store } from "../../src/store.js";

const repo = process.argv[2];
if (!process.env.TT_DB || !repo) throw new Error("usage: TT_DB=<scratch db> seed-demo.ts <demo repo path>");
const store = new Store(process.env.TT_DB);
const human = "human:maya";
const planner = "agent:planner";

const project = store.addProject("atlas-notes", repo);
const P = project.id;
const mk = (actor: string, title: string, o: Partial<Parameters<Store["create"]>[1]> = {}) =>
  store.create(actor, { title, project: P, ...o });

const goal = mk(human, "Ship offline sync", { description: "Notes must survive flaky connections: queue edits locally, replay on reconnect, surface conflicts." });
const schema = mk(planner, "Add sync queue table and migration", { parent_id: goal.id, status: "todo" });
const replay = mk(planner, "Replay queued edits on reconnect", { parent_id: goal.id, status: "todo", depends_on: [schema.id] });
mk(planner, "Conflict banner in the editor", { parent_id: goal.id });

const search = mk(human, "Full-text search across notebooks", { status: "todo" });
const dark = mk(human, "Dark theme tokens", { status: "todo" });
const exportMd = mk(human, "Export a notebook as Markdown", { status: "todo" });
const tags = mk(human, "Tag autocomplete in the editor", { status: "todo" });
const perf = mk(human, "Speed up notebook list render", { status: "todo" });
const onboarding = mk(human, "Onboarding checklist for new workspaces", { status: "todo" });
const a11y = mk(human, "Keyboard shortcuts cheat sheet");
const docs = mk(human, "Write the sync design doc", { status: "todo" });
const flaky = mk(human, "Fix flaky editor test", { status: "todo" });

type RunOpts = { parent?: string; status?: "running" | "paused" | "exited"; exit?: [number, "completed" | "failed" | "stopped"] };
const run = (task: { id: string }, actor: string, updates: string[], o: RunOpts = {}) => {
  store.claim(actor, task.id);
  const s = store.createSession(task.id, `${repo}-worktrees/${task.id}`, { actor, parentId: o.parent ?? null, agent: "claude", model: "claude-sonnet-5-5" });
  for (const u of updates) store.update(actor, task.id, u);
  if (!o.exit) {
    // The server marks a session without a live process as lost on startup.
    const proc = spawn("sleep", ["86400"], { detached: true, stdio: "ignore" });
    proc.unref();
    store.setSessionPid(s.id, proc.pid!);
    appendFileSync(join(dirname(process.env.TT_DB!), "pids"), `${proc.pid}\n`);
  }
  if (o.status === "paused") store.setSessionStatus(s.id, "paused");
  if (o.exit) store.setSessionStatus(s.id, "exited", o.exit[0], o.exit[1]);
  return s;
};

const sDark = run(dark, "agent:7f3a21", ["Read the existing token file and the three themed components", "Added dark values for surface, line and accent tokens", "Running the visual regression suite"]);
run(search, "agent:b81c90", ["Indexing notebooks with a SQLite FTS5 table", "Wiring the search box to /api/search"], { parent: sDark.id });
run(flaky, "agent:c4d2e0", ["Reproduced the failure: the autosave timer races the unmount"], { parent: sDark.id, status: "paused" });

run(exportMd, "agent:e5f601", ["Exporter handles headings, lists and attachments", "Opened a PR"], { exit: [0, "completed"] });
store.addArtifact("agent:e5f601", exportMd.id, "https://github.com/example/atlas-notes/pull/42", "PR #42");
run(perf, "agent:a9d3c7", ["Virtualised the notebook list; 2k notes render in 11 ms"], { exit: [0, "completed"] });
store.setStatus(human, perf.id, "done");
run(onboarding, "agent:0b2f44", ["Checklist renders in the empty workspace state"], { exit: [1, "failed"] });

run(tags, "agent:d1e2f3", ["Autocomplete lists existing tags as you type"], { exit: [0, "completed"] });
store.needsHuman("agent:d1e2f3", tags.id, "Should new tags be created on Enter, or only picked from existing ones?");
run(docs, "agent:9c8b7a", ["Drafted the sync design doc with three storage options"], { exit: [0, "completed"] });
store.createPoll("agent:9c8b7a", docs.id, "Which storage should the sync queue use?", ["SQLite table", "IndexedDB", "Append-only log file"]);

store.setStatus(human, a11y.id, "done");
store.setStatus(human, mk(human, "Pin notebooks to the sidebar", { status: "todo" }).id, "done");

const chat = crypto.randomUUID();
store.setChatSession(P, { session_id: chat, started: true, planner: { agent: "claude", model: "claude-opus-5-5", access: "manage", thread: chat } });
const say = (e: unknown) => store.appendChatEvent(P, chat, e);
say({ type: "user", id: crypto.randomUUID(), text: "We need offline sync before the beta. Break it down so agents can pick it up." });
say({ type: "text", text: "Offline sync splits into three pieces: a local queue of edits, replaying that queue on reconnect, and showing conflicts to the writer. The queue has to land first." });
say({ type: "tool", name: "create_task", input: { title: "Ship offline sync" } });
say({ type: "tool", name: "create_task", input: { title: "Add sync queue table and migration", parent_id: goal.id } });
say({ type: "tool", name: "create_task", input: { title: "Replay queued edits on reconnect", parent_id: goal.id, depends_on: [schema.id] } });
say({ type: "tool", name: "create_task", input: { title: "Conflict banner in the editor", parent_id: goal.id } });
say({ type: "text", text: "Created \"Ship offline sync\" with three subtasks. The first two are ready in Todo and will be picked up in order; the conflict banner waits in Backlog until the replay lands. Say the word and I'll start an agent on the migration now." });
say({ type: "done" });

store.logGitAction(P, human, "fetch", "origin: 2 new commits on master", true);
store.logGitAction(P, "system", "merge", `squash-merged task/${perf.id} (PR #38) and removed its worktree`, true);
store.logGitAction(P, human, "checkout", "switched to task/a1b2c3", true);
store.logGitAction(P, "system", "stash-pop", "conflict in README.md; stash kept", false);

console.log(JSON.stringify({ project: P, goal: goal.id, dark: dark.id, tags: tags.id, replay: replay.id }));
