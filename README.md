# my-task-tracker

Landing page: https://nanot1m.github.io/my-task-tracker/

Task tracker for a mixed team of humans and Claude Code agents. Local-only, SQLite, TypeScript.

## Setup

```sh
npm install
npm run build
npm link        # exposes `tt` and `tt-mcp`
```

Data lives in `~/.my-task-tracker/tasks.db`. Override with `TT_DB`. See [Data and external tools](#data-and-external-tools).

## Projects

A project is a repository on disk. Every root task belongs to one; subtasks inherit it.

```sh
tt project add ~/dev/my-task-tracker
tt project list
tt create "Add dark mode" -P my-task-tracker
```

New tasks start in **Backlog** (`tt create --ready`, the "Ready for pickup" box in the New task dialog, or `status: "todo"` via API/MCP puts them straight into Todo). Moving a card to **Todo** with no human assignee declares it ready: the scheduler starts an agent on it as soon as a concurrency slot is free, moving it to **In progress** at launch. Moving a card straight to **In progress** (or setting `in_progress` via CLI/API/MCP) queues it the same way. A card with subtasks never runs while any of them is unfinished: Run on it (or a Todo card with subtasks) schedules the ready Todo children and leaves the parent where it is, showing `waiting on x of y subtasks`. Moving a Backlog parent to Todo (drag, Ready, `set_status`/`move_task`) takes its unfinished unassigned Backlog subtasks along, nested parents included, so they become eligible for pickup in dependency order; moving a Todo parent back to Backlog returns its Todo subtasks and cancels their pending pickup. Done, cancelled, in-review, in-progress and person-held subtasks stay where they are; each moved subtask gets one `with parent #<id>` status event, the response lists them in `moved`, and the board shows "Moved parent and n subtasks" with Undo (`cascade: false` on `/status` and `/move` moves one card alone). Dragging or setting such a parent to In progress, or taking it, is refused with the unfinished subtasks named. When the last subtask is done or cancelled, a Backlog parent moves to Todo as `ready for verification` and is picked up like any Todo card (or started with Run) for a single verification session, keeping the agent Run chose. Dependencies (`depends_on`) must be done first: children are scheduled in dependency order and a waiting child says `waiting on #<id>`; the detail view numbers subtasks in that order with `after <task>` labels and lets you pick which sibling tasks a task runs after (`POST /api/tasks/:id/dependencies {depends_on}`, MCP `set_dependencies`). A card that already ran is only picked up again after a human moves it back to Todo. Releasing, unassigning or answering an unassigned task returns it to Backlog, never to Todo. Upgrading from a version without Backlog moves every unassigned Todo task to Backlog once. When the concurrency caps are full the card shows which cap is full ("waiting for a slot, 3/3 running") and launches once a session ends. Both caps ("Max parallel agents", "Max parallel agents per parent task", 1..20) live in the New task dialog under Defaults and in `tt settings set --max-sessions N --max-per-goal N`; the scheduler applies a change immediately, and lowering a cap never stops running agents. Conflict-resolution sessions run from their own pool ("Max parallel conflict resolvers", default 1, `--max-resolvers N`): they neither count against nor use the normal caps, extra conflicting PRs queue in it oldest PR first ("waiting for a resolver slot, 1 of 1 resolving"), and the header shows the pool as "n of m resolving". Dragging a queued In progress card back to Todo cancels the pending launch; move a Todo or queued card to Backlog to keep it out of the queue.

Each launch picks an agent: Claude Code (default) or OpenAI Codex CLI (`TT_CODEX_BIN` overrides the executable, otherwise prefer the ChatGPT app’s bundled CLI on macOS and fall back to `codex` on PATH; extra flags via `TT_CODEX_ARGS`). The picker lists models from that CLI’s `debug models` command and accepts custom IDs. No model is forced: set one per project in the board header ("Codex model") or globally with `TT_CODEX_MODEL`; otherwise the Codex CLI default applies. A session that exits non-zero within 15 seconds posts its last error line to the task card. When an agent is launched on a task, the tracker creates a git worktree for that session under `~/.my-task-tracker/worktrees/` on branch `task/<id>` and runs the agent there, so parallel agents and your own checkout never collide. Worktrees are kept after the session ends; clean up with `git worktree prune` after deleting them.

**Delete** (task detail view or card menu, `D` in `tt ui`, `tt delete <id>`, `DELETE /api/tasks/:id`, `delete_task` MCP tool) permanently removes a task, unlike Cancel which keeps the card. Subtasks are deleted with their parent; the confirmation dialog says how many. Deletion is refused while an agent session is running on the task or any subtask, naming the session and where it runs; stop it first. The task's worktree under `~/.my-task-tracker/worktrees/` and its local `task/<id>` branch are removed when present (a worktree created elsewhere, and a branch still checked out there, are kept); the GitHub PR is left untouched. Each deletion is recorded in the project's git events (`GET /api/projects/:id/git/events`, shown on the Git page) with the actor, the deleted ids and the git cleanup performed.

## Data and external tools

The SQLite database is `~/.my-task-tracker/tasks.db` (`TT_DB` overrides the path; a relative path is resolved from the working directory). Session logs, planner chats and agent worktrees sit next to it under `~/.my-task-tracker/`. The server, CLI, MCP server and the desktop app all read the same file, so pointing another copy at an existing database is just `TT_DB=/path/to/tasks.db`; the desktop app also accepts `TT_DB` from its environment, or a symlink from the default location to the existing file. The store uses Node's built-in `node:sqlite`, so there is no native module to rebuild for Electron; a packaged app needs Electron ≥ 36 (Node 22.13+, where `node:sqlite` is unflagged).

External tools are resolved from `PATH` at startup and before each launch: `git` and `claude` are required, `gh` (PR status, merging) and `codex` are optional. `GET /api/tools` reports each tool's resolved path, purpose and install hint, and the board shows a banner listing missing required tools. A launch whose executable is missing fails immediately with the same hint on the task card instead of a bare `spawn ENOENT`. On macOS an app started from Finder or the Dock inherits only `/usr/bin:/bin:/usr/sbin:/sbin`; the server then reads the login shell's `PATH` (`$SHELL -ilc`) and prepends it, so Homebrew, nvm and `~/.local/bin` installs are found. The same happens whenever the process runs inside Electron. Agents inherit the fixed `PATH`. Inside Electron the `tasks` MCP server is spawned from the app binary with `ELECTRON_RUN_AS_NODE=1`. Packaging notes for the Electron shell are in [docs/packaging.md](docs/packaging.md).

## Develop

```sh
npm run dev     # API + board with hot reload on http://localhost:4747
```

The dev watcher runs on Node alone. It runs `npm install` on first start, after dependency changes in `package.json`, `package-lock.json` or `.npmrc`, and when a direct dependency or the tsx loader disappears. npm may update the lockfile. Backend edits restart the server, while Vite handles frontend hot reload. Agent sessions run detached in their own process groups with output going straight to their log files, so they survive server restarts; the new server reattaches to live processes and records why it was restarted as a `server-restart` project event. If installation fails, fix the problem and save a backend file or restart the watcher to retry. Agent worktrees get their own dependencies: on APFS volumes the main checkout’s `node_modules` is cloned with copy-on-write when the manifests and lockfile match, otherwise, before the agent starts, the server runs the repository’s package manager inside the worktree (`npm ci`, `pnpm install --frozen-lockfile` or `yarn install --immutable`, picked from `packageManager` and the lockfile) whenever nothing is installed there or the manifests, lockfile, Node version or platform changed. The install runs in the background, one at a time per worktree; its outcome lands on the task card, and a failure still starts the agent with the command to rerun. Running `npm ci` in a worktree cannot clear the dev server’s packages. Isolation details, failure modes and setup timings are in [docs/worktrees.md](docs/worktrees.md).

Environment: `PORT`, `TT_DB`, `TT_MAX_SESSIONS` (3), `TT_MAX_PER_GOAL` (2) and `TT_MAX_RESOLVERS` (1) as defaults until `tt settings set` stores a value, `TT_CLAUDE_BIN`, `TT_CLAUDE_ARGS`, `TT_WORKDIR` (fallback for tasks without a project).

## Desktop app

```sh
cd electron && npm install && cd ..
npm run dev:desktop    # Electron shell with hot reload
npm run test:desktop   # smoke test: window loads, API answers
```

The app runs its own server on a free port with the database under Electron's `userData` directory and records `{ pid, port, db }` in `~/.my-task-tracker/desktop.json`; while it runs, `tt` and `tt-mcp` use that server and database unless `TT_SERVER_URL` / `TT_DB` are set. Details in `electron/README.md`.

### Releasing

```sh
npm run release:patch   # or release:minor / release:major
```

`npm version` bumps `package.json` and `electron/package.json` together, commits `v<version>`, tags it and pushes the tag. The tag starts [`.github/workflows/release.yml`](.github/workflows/release.yml): it checks that the tag equals both `package.json` versions, builds the server and web UI, packages with electron-builder for macOS (arm64 and x64 dmg + zip), Linux (AppImage, deb) and Windows (nsis), then creates a GitHub Release from the tag with auto-generated notes, the installers and the electron-updater feeds (`latest-mac.yml`, `latest-linux.yml`, `latest.yml`). Mac releases require the `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` repository secrets. Run from a clean `master` checkout; if a build fails, delete the release and tag, fix, and tag again.

## Board

```sh
npm run build && npm run build:web
npm run serve
```

Columns run Backlog, Todo, In progress, In review, Needs human, Done; the status filter and project counts include Backlog. Each of the first two columns carries a one-line hint: Backlog is parked work and nothing there starts on its own; Todo is ready work that an agent picks up automatically. Every unassigned Todo card says why it has not started yet (`ready for automatic pickup`, `waiting for slot`, `waiting on #<id>` for unfinished dependencies, or `ran before · move to Todo again to retry`, from `pickup` on `/api/stream`), and a card taken by a person says so and is never picked up. Reopen sends a card to Backlog. Cards keep a manual order inside each column: drag a card to a slot (a line shows where it lands, also when dropping into another column) or press Alt+↑/↓ on a focused card; `tt move <id> [--before <id>] [--status <status>]`, `POST /api/tasks/:id/move` and the `move_task` MCP tool do the same. New cards join at the bottom, and the order is the priority: automatic pickup from Todo and child scheduling take the top card first. Reordering is not recorded in the event log. Cards show the project, who holds a task, the latest update, artifacts, and any open question. Subtasks that share a column with their parent are listed inside the parent card (one level deep, collapsible per parent, collapsed by default past five) with their own Run and Chat; drag a nested row to move just that subtask. Subtasks in other columns stay separate cards. `▶ Agent` starts a Claude Code session on the task in its project's worktree; Pause, Resume, Stop, and Stop all control sessions. Log shows the session transcript.

Keyboard: `⌘/Ctrl+K` opens the command palette (commands, pages, projects and open tasks; type to filter, ↑/↓ or Ctrl+N/P to move, Enter to run, Escape to close, focus returns to where it was). On the board `C` opens New task, `/` focuses search, `J`/`K` move focus between cards, `Enter` opens the focused card, `Escape` closes the detail panel or clears the selection, `⌘/Ctrl+B` toggles the projects sidebar, `⌘/Ctrl+J` the chat and `⌘/Ctrl+I` the task panel. Single-letter shortcuts are ignored while typing in a field or dialog.

The chat panel runs a Claude Code session with only the tracker's tools, one conversation per project (`/api/projects/<ref>/chat`, plus `/stream`, `/queue`, `/reset`); switching projects switches the conversation. Describe a goal and it creates the task tree; agents never start on their own, so run them with `▶ Run agent` or by telling the chat to start one; ask it what is going on; answer blocked tasks.

## Agents page

`/agents` leads with what needs a person (questions, open polls, paused or failed sessions, review and merge problems), then tasks waiting to start (queued for a slot, waiting on dependencies), active sessions and failures from the last 24 hours, each with a count. Older exited sessions and the live graph sit in collapsed sections; their open state and the project filter persist in the browser. The project switcher and a status select filter every section. Inspect opens the session log and stays open while the streams update.

## Agent graph

Each agent session records its task, status, start/end time, exit code, exit reason and the agent session that launched it (set when `launch_agent` is called from another agent's MCP session). `exit_reason` is one of `completed`, `failed`, `startup_failed` (non-zero exit within 15 seconds), `stopped` (Stop was requested), `killed` (ended by a signal nobody requested) or `lost` (the process disappeared while the server was down without logging a result; the task's agent is resumed once in the same worktree with a "continuing after restart" message); `null` on an exited session means the reason was never recorded, which the UI shows as "reason not recorded" rather than a failure. Graph nodes add `project`, `project_id`, `task_title`, `task_status`, the open `question` or `poll` the session is waiting on (live sessions only), and `last_activity_at`/`last_activity` (the session log's modification time and last text or tool line; both `null` until the agent writes anything). The Agents page shows these with a live elapsed timer, refreshed every `TT_AGENT_REFRESH_MS` (5000) while sessions run.

- `GET /api/agents/graph` — `{ nodes: AgentNode[], edges: { from, to }[] }`, one edge per parent → child.
- `GET /api/agents/stream` — SSE; sends the full graph on connect and again whenever a session starts, changes status, or ends.

## CLI

```sh
tt create "Ship the board"
tt create "Build card component" -p <goal-id>
tt --as agent:s1 claim <id>
tt --as agent:s1 update <id> "scaffolded component"
tt --as agent:s1 artifact <id> https://github.com/o/r/pull/7 -l PR
tt --as agent:s1 ask <id> "dark mode too?"     # blocks the task, shows in inbox
tt inbox
tt tree
tt show <id>
tt done <id>
tt delete <id>    # permanent; removes subtasks, worktree and local branch
```

Actor defaults to `human:$USER`. Override with `--as` or `TT_ACTOR`. Agents use `agent:<session>`.

### Terminal board

```sh
tt ui                 # needs the board server (TT_SERVER_URL, default http://localhost:4747)
tt ui -P my-project   # start with one project selected
```

Same columns as the web board. Cards show title, id, parent, holder (person or agent session), PR state, and the latest update. The view follows `/api/stream` and shows `live` in the header; if the stream is unavailable it polls `/api/board` every 3 seconds (`polling`) and retries the stream. Columns that do not fit scroll horizontally as you move; wider terminals open the detail pane beside the board, narrow ones replace it.

Keys: arrows or `hjkl` move between cards and columns, `g`/`G` jump to the first/last card, `Enter` opens the task with its event timeline (`j`/`k` scroll it, `Esc` closes), `/` filters by text, `p`/`P` switch project, `s`/`S` cycle the status filter, `a`/`A` cycle the assignee filter, `c` clears filters, `r` refreshes, `q` quits. `C` opens the selected task's agent chat (Enter sends; on a blocked task it answers the question; with an open poll, digits vote), `O` opens the project planner chat (live over the chat SSE stream, with queued messages shown while the planner is busy), `L` tails the selected task's agent log (`[`/`]` switch sessions). Chat output is markdown rendered as plain text with bold/italic/code; `↑`/`↓` and PgUp/PgDn scroll it. `NO_COLOR` turns colors off; selection and focus are shown with bold borders and inverse text instead.

Actions on the selected card go through the board server's API; the line above the navigation hints lists the ones available right now with their keys: `R` run (opens an agent/model picker: `a` cycles the agent, `m`/`M` the model, `Enter` starts), `X` stop the agent, `t` take, `u` unassign, `m` Ready / Back to backlog, `d` done (warns when it would leave a PR unmerged), `M` merge the PR, `v` resolve conflicts, `x` cancel, `D` delete (the task with its subtasks and history; hidden while an agent runs), `o` reopen, `<`/`>` move to the neighbouring column, `K`/`J` reorder within the column, `n` new task, `N` new subtask of the selected card. Destructive actions ask `y/N` first. The task form takes a title and description (`Tab` switches field, `⌥Enter` adds a line, `^P` cycles the project, `^R` toggles Ready for pickup, `Enter` saves). API errors appear on the action line until you press `Esc`.

## Landing page

The landing page is published at https://nanot1m.github.io/my-task-tracker/ by [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on every push to `master` that touches `site/` (or by running the workflow manually). It needs GitHub Pages enabled with source "GitHub Actions"; set the `PAGES_CNAME` repository variable to serve a custom domain.

`npm run build:site` builds the static site in `site/` to `site/dist`. Screenshots in `site/public/shots` come from a scratch database, never from real data: seed one with `TT_DB=/tmp/tt-demo/demo.db npx tsx site/scripts/seed-demo.ts <throwaway repo>`, start the server against it (`TT_DB=... PORT=4799 TT_DEV=1 npx tsx src/server.ts`), then run `npx tsx site/scripts/capture.mjs http://localhost:4799 <project id> <task id>` (headless Chrome, light and dark). `site/scripts/capture-tui.py` records a `tt ui` frame and `site/scripts/ansi-to-html.mjs` turns it into `site/src/tui.html`.

## Skills

A skill is a named Markdown instruction set (a `SKILL.md` with optional supporting files) that agents read when its description matches their work. The Skills page (`#/skills/<project>`) lists presets and the project's own skills, each with an enable checkbox and a preview; project skills are created and edited there in a Markdown editor. Presets are a pinned copy of [github.com/mattpocock/skills](https://github.com/mattpocock/skills) under `skills/vendor/mattpocock` (MIT, see its `LICENSE` and `SOURCE.json` for the commit); refresh them with `node scripts/update-vendored-skills.mjs [ref]`. Presets are read-only; project skills live in the database per project.

Enabled skills are installed into the agent's worktree at launch and before each resume. Claude Code gets `.claude/skills/<name>/` plus a `# Skills` section in its prompt listing them; Codex gets `.agents/skills/<name>/` and the same list in a managed `<!-- tt-skills -->` block of `AGENTS.md`. Only folders the tracker wrote are removed when a skill is disabled, so skills committed in the repository are untouched. API: `GET /api/skills[?project=<ref>]`, `GET /api/skills/:id`, `GET|POST /api/projects/:ref/skills`, `PUT|DELETE /api/projects/:ref/skills/:id`, `POST /api/projects/:ref/skills/:id/enable {enabled}`. MCP: `list_skills(project?)` and `get_skill(id, project?)`.

## MCP

`.mcp.json` registers the server for Claude Code sessions opened in this repo. Tools: `list_projects`, `list_tasks`, `get_task`, `task_tree`, `create_task`, `claim_task`, `release_task`, `post_update`, `set_status`, `add_artifact`, `ask_human`, `ask_poll`, `read_canvas`, `write_canvas`, `list_skills`, `get_skill`, `delete_task`, `launch_agent`, `stop_agent`, `message_agent` (the last three need the board server running). `delete_task` (also `tt delete <id>`, `DELETE /api/tasks/:id`, Delete in a card's menu or the task detail view after a confirmation, and `D` then `y` in `tt ui`) permanently removes a task with its subtasks, events, polls and session records; it refuses while any of them has a running session, removes the task worktree and local branch, leaves the GitHub PR alone and is recorded in the project git events (see Projects). Cancel is the non-destructive alternative. `read_canvas(project, raw?)` returns a summary of the project's Excalidraw canvas (texts, labelled shapes, arrows as from/to, frames, groups); `raw=true` adds the element list. Same data over HTTP at `GET /api/projects/:ref/canvas/summary`. `write_canvas(project, ops)` draws: add text, add labelled shapes, add arrows between ids or labels, update, delete, clear; it goes through `PATCH /api/projects/:ref/canvas` (needs the board server) which builds the Excalidraw elements and pushes the document to open canvas pages over `GET /api/projects/:ref/canvas/stream`. No PNG export: Excalidraw's `exportToBlob`/`exportToSvg` need a browser DOM and fonts, which would mean bundling jsdom or a headless browser into the server for little gain over the summary.

**Workflows** are per-project node graphs that describe how an agent should run a task. A document has an `entry` node, `nodes` (`plan`, `implement`, `test`, `review`, `resolve_conflicts`, `ask_human`, `open_pr`, `run_command`, `custom_prompt`, `condition`, `loop`; each with optional `label`, `position` and `settings`: `agent`, `model`, `instructions`, `skills`, `timeout_minutes`, `retries`, plus `command` for `run_command` and `question`/`options` for `ask_human`) and `edges` with optional conditions (`tests_passed`/`tests_failed` after `test`, `pr_mergeable`/`pr_not_mergeable` after `open_pr` or `resolve_conflicts`, `human_answer {equals|matches}` after `ask_human`, `iterations_below {max}` after `loop`). Saving validates the graph: the entry exists, every node is reachable from it, edges join existing nodes, conditions fit the node they leave. Each document change bumps `version` and keeps the previous revision. Built-in templates `simple`, `plan-first` and `tdd-loop` are at `GET /api/workflow-templates`. MCP: `list_workflows`, `get_workflow`, `save_workflow`, `duplicate_workflow`, `delete_workflow`. HTTP: `GET|POST /api/projects/:ref/workflows`, `GET|PUT|DELETE /api/workflows/:id` (`?version=n` reads an old revision), `GET /api/workflows/:id/versions`, `POST /api/workflows/:id/duplicate`, `POST /api/projects/:id/default-workflow {workflow_id}`, `POST /api/tasks/:id/workflow {workflow_id}`. A task's `workflow_id` wins over the project's `default_workflow_id`; both null means the plain single-session launch.

Launching a task that has a workflow (Run, automatic pickup or `launch_agent`) starts a **workflow run** instead of a single session. The runner walks the graph: agent nodes (`plan`, `implement`, `test`, `review`, `resolve_conflicts`, `open_pr`, `custom_prompt`) each become an agent session in the task worktree with the node's `agent`, `model`, `instructions` and `skills`, prompted with the step's purpose and the results of earlier steps; `run_command` (and `test` with a `command`) runs the command in the worktree and branches on its exit code; `ask_human` blocks the task on a poll (`options`) or a question and branches on the answer; `loop` counts its visits for `iterations_below`; `condition` just picks an edge. Step agents call `report_outcome` (MCP) with the label edges branch on (`passed`/`failed` for tests). `pr_mergeable` waits for the PR status poller. A failed agent step retries up to the node's `retries`, then fails the run; a run also fails after 50 steps. Run state (current node, step history with durations and results, outputs) is in the database, so runs continue across server restarts. Cards show the steps with the current one highlighted; the detail view adds results, durations and **Skip step** / **Retry step** (`POST /api/tasks/:id/workflow-step {action: skip|retry}`). Every step is logged as a `step` event. Tasks without a workflow launch a single session as before.

To use from another project:

```sh
claude mcp add tasks -e TT_ACTOR=agent:$(hostname) -- node /path/to/my-task-tracker/dist/mcp.js
```

## Rules enforced by the store

- Every task records its creator and optional parent. Agent-created tasks nest under the task that spawned them.
- Task depth is capped at 4.
- A task assigned to one actor cannot be claimed by another until released.
- `ask_human` sets status `blocked`; any status change clears it from the inbox.
- `ask_poll` (question plus 2+ options, optionally multi-select) also blocks the task and shows the poll on the card and in its chat. Humans vote by clicking options; **Send result to agent** closes the poll, records the voted option(s) as the answer, and delivers them to the agent as a message. HTTP: `POST /api/tasks/:id/poll`, `GET /api/tasks/:id/polls`, `POST /api/polls/:id/vote`, `POST /api/polls/:id/close`.
- `add_artifact` with a GitHub pull request URL moves the task to `in_review` (the "In review" column, with a link to the PR). The server polls `gh pr view` every minute and marks the task done once the PR is merged. To finish a review even if the PR is open or closed without merging, choose `Done` (it finishes the task without merging the PR) and confirm if prompted. The PR link and state stay intact.
- `Merge PR` squash-merges the task's PR with `gh pr merge --squash --delete-branch`, posts the outcome as a task event, and removes the task worktree and local branch. GitHub's branch protection decides; nothing is force-pushed. HTTP: `POST /api/tasks/:id/merge`.
- **Auto-merge** (checkbox on the card next to the PR chip and in the task detail; `POST /api/tasks/:id/auto-merge {enabled}`, `tt auto-merge <id> on|off`, `auto_merge` on `create_task` / `tt create --auto-merge`): when an agent sets a task `done` and its PR is open, has no conflicts, and all checks passed, the server merges it the same way. Otherwise it posts why it was skipped (failing or pending checks, conflicts, draft, branch protection). Turning the checkbox on after the agent finished triggers the same attempt. The project header checkbox (`POST /api/projects/:id/auto-merge {enabled}`) is the default for new tasks; tasks created before the per-task setting follow the project toggle until set explicitly.
- **Auto-update main after merge** (project setting, default on; `POST /api/projects/:id/auto-update-main {enabled}`): once a task's PR is merged (Merge PR, auto-merge or the review poller), the server runs `git fetch origin` and `git merge --ff-only origin/master` in the project checkout, only when master is checked out and the working tree is clean. A dirty or diverged checkout is skipped with the reason recorded as a project git event, and the Git page shows a banner with **Pull now** (`POST /api/projects/:id/git/update-main`). Nothing is rebased, reset or stashed. An optional command (`POST /api/projects/:id/update-command {command}`, e.g. `npm ci && npm run build`) runs in the checkout after a fast-forward; its output is kept in the git event.
- Each card has a `💬 Chat`: messages go to the agent that worked the task. If the agent is running, the message is delivered when the run ends; otherwise the Claude conversation is resumed in the task's worktree (recreated if it was cleaned up). Codex sessions start fresh with the message as context.

## License

[MIT](LICENSE)
