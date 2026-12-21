# Pages

The web UI has five pages, switchable from the header or with `⌘/Ctrl+K`. In the desktop app `⌘1`–`⌘4` open the first four.

## Board

Columns run Backlog, Todo, In progress, In review, Needs human, Done (see [Concepts](concepts.md#columns)). Cards show the project, who holds the task, the latest update, artifacts, PR state and any open question or poll. **Run** starts an agent (with an agent and model picker); Pause, Resume, Stop and Stop all control sessions. **Log** shows the session transcript as it streams. The sidebar lists projects with counts; the toolbar filters by text, status and assignment and can hide empty columns.

Keyboard: `⌘/Ctrl+K` command palette (commands, pages, projects and open tasks), `C` new task, `/` search, `J`/`K` move between cards, `Enter` open, `Escape` close or clear, `⌘/Ctrl+B` sidebar, `⌘/Ctrl+J` chat, `⌘/Ctrl+I` task panel, Alt+↑/↓ reorder. Single-letter shortcuts are ignored while typing.

The task detail panel has Activity (events, chat, polls, artifacts with file preview), Logs per run, the change list for the task branch, dependencies and the auto-merge toggle. **Open in <editor>** (also in the card's ⋯ menu, and in the TUI with `e`) opens the task worktree in an editor CLI found on `PATH`; the dropdown next to it switches editors, reveals the folder in Finder or Explorer, copies the path, or creates the worktree from the task branch when it does not exist yet. The last editor choice is kept in the browser. The project checkout has the same control in the toolbar's View menu and on the Git page. Task links have the form `/#/task/<id>` and `/#/task/<id>/logs/<run>`.

Live updates arrive over `GET /api/stream`; the server checks the database for changes every 500 ms and pushes a new board snapshot.

## Agents page

`/agents` leads with what needs a person: questions, open polls, paused or failed sessions, review and merge problems. Then tasks waiting to start (queued for a slot, waiting on dependencies), active sessions with a live elapsed timer, and failures from the last 24 hours. Older exited sessions and the live graph sit in collapsed sections; their state and the project filter persist in the browser. **Inspect** opens a session log and keeps following it.

### Agent graph

Each session records its task, status, start and end time, exit code, exit reason and the session that launched it (set when `launch_agent` is called from another agent's MCP session). The graph draws one edge per parent → child. Nodes add the project, task title and status, the open question or poll a live session is waiting on, and the time and text of its last log line.

- `GET /api/agents/graph` returns `{ nodes, edges }`.
- `GET /api/agents/stream` sends the full graph on connect and whenever a session starts, changes status or ends. While sessions run it is also refreshed every `TT_AGENT_REFRESH_MS` (5000).

## Canvas

Every project has an Excalidraw canvas (`/#/canvas/<project>`), stored in the database and pushed live to open pages. Agents read it as a summary (`read_canvas`: texts, labelled shapes, arrows as from/to, frames, groups) and draw on it with `write_canvas` (add text, labelled shapes, arrows between ids or labels, update, delete, clear). Every op takes an optional `style`: a role preset (`title`, `subtitle`, `note`, `caption` for text; `primary`, `secondary`, `muted`, `success`, `warning`, `danger`, `container` for shapes and arrows) or raw Excalidraw fields (colors, fill and stroke style, roughness, roundness, opacity, arrowheads, font size and family, alignment). A top-level `style` sets the batch default. Summaries report each element's role or non-default tokens. HTTP: `GET /api/projects/:ref/canvas`, `GET …/canvas/summary`, `PATCH …/canvas {ops}`, `GET …/canvas/stream`.

The server does not render PNGs, since Excalidraw's export needs a browser DOM. `scripts/export-canvas-svg.mjs` renders regions of the raw element list to plain SVG; the diagrams in [Architecture](architecture.md) were made that way.

## Git

`/#/git/<project>` shows the project checkout: current branch, status, recent commits, branches and worktrees, with fetch, stash and branch controls. Below it is the log of every git action the tracker took on your behalf: merges, master fast-forwards and skips, cleanups, deletions, `run_shell` commands and stash conflicts. A banner with **Pull now** appears when master could not be updated automatically. HTTP: `GET /api/projects/:ref/git`, `GET …/git/log`, `GET …/git/events`, `POST …/git/update-main`.

## Skills

A skill is a named Markdown instruction set (a `SKILL.md` with optional supporting files) that agents read when its description matches their work. `/#/skills/<project>` lists presets and the project's own skills, each with an enable checkbox and a preview; project skills are created and edited there in a Markdown editor. Presets are a pinned copy of [mattpocock/skills](https://github.com/mattpocock/skills) under `skills/vendor/mattpocock` (MIT; `SOURCE.json` records the commit), refreshed with `node scripts/update-vendored-skills.mjs [ref]`. Presets are read-only; project skills live in the database.

Enabled skills are installed into the agent's worktree at launch and before each resume: Claude Code gets `.claude/skills/<name>/` plus a `# Skills` section in its prompt, Codex gets `.agents/skills/<name>/` and the same list in a managed block of `AGENTS.md`. Only folders the tracker wrote are removed when a skill is disabled, so skills committed in the repository are untouched. HTTP: `GET /api/skills[?project=<ref>]`, `GET /api/skills/:id`, `GET|POST /api/projects/:ref/skills`, `PUT|DELETE /api/projects/:ref/skills/:id`, `POST /api/projects/:ref/skills/:id/enable {enabled}`. MCP: `list_skills`, `get_skill`.

## Workflows

Workflows are per-project node graphs that describe how an agent should run a task. A document has an `entry` node, `nodes` (`plan`, `implement`, `test`, `review`, `resolve_conflicts`, `ask_human`, `open_pr`, `run_command`, `custom_prompt`, `condition`, `loop`, each with optional label, position and settings such as agent, model, instructions, skills, timeout, retries, plus `command` for `run_command`, `question`/`options` for `ask_human`, and `hooks` to run [completion hooks](concepts.md#hooks) when the step finishes) and `edges` with optional conditions (`tests_passed`/`tests_failed` after `test`, `pr_mergeable`/`pr_not_mergeable` after `open_pr` or `resolve_conflicts`, `human_answer` after `ask_human`, `iterations_below` after `loop`).

Saving validates the graph: the entry exists and has no incoming edges, every node is reachable, edges join existing nodes, conditions fit the node they leave. Each change bumps `version` and keeps the previous revision. Built-in templates `simple`, `plan-first` and `tdd-loop` are at `GET /api/workflow-templates`. A task's `workflow_id` wins over the project's `default_workflow_id`; both null means the plain single-session launch.

Launching a task that has a workflow (Run, automatic pickup or `launch_agent`) starts a **workflow run** instead of a single session. Agent nodes (`plan`, `implement`, `test`, `review`, `resolve_conflicts`, `open_pr`, `custom_prompt`) each become an agent session in the task worktree with the node's agent, model, instructions and skills, prompted with the step's purpose and the results of earlier steps. `run_command` (and `test` with a `command`) runs the command in the worktree and branches on its exit code; `ask_human` blocks the task on a poll (`options`) or a question and branches on the answer; `loop` counts its visits for `iterations_below`; `condition` just picks an edge. Step agents call `report_outcome` with the label edges branch on (`passed`/`failed` for tests). `pr_mergeable` waits for the PR status poller. A failed agent step retries up to the node's `retries`, then fails the run; a run also fails after 50 steps. Run state (current node, step history with durations and results, outputs) is stored in the database, so runs continue across server restarts. Cards show the steps with the current one highlighted; the detail view adds results, durations and **Skip step** / **Retry step** (`POST /api/tasks/:id/workflow-step {action: skip|retry}`). Every step is logged as a `step` event. Tasks without a workflow launch a single session as before.

The documents, API and MCP tools (`list_workflows`, `get_workflow`, `save_workflow`, `duplicate_workflow`, `delete_workflow`, `report_outcome`) are in place; a visual editor page is not yet. HTTP: `GET|POST /api/projects/:ref/workflows`, `GET|PUT|DELETE /api/workflows/:id` (`?version=n`), `GET /api/workflows/:id/versions`, `POST /api/workflows/:id/duplicate`, `POST /api/projects/:id/default-workflow`, `POST /api/tasks/:id/workflow`.
