# Architecture

A single Node.js process serves the HTTP API and the React board, schedules agent sessions and watches pull requests. Everything persists in one SQLite file through Node's built-in `node:sqlite`. The CLI and the MCP server open the same file directly and call the server only for actions that need a running process (launching, messaging and stopping agents, drawing on a canvas, shell commands).

![System architecture: the React web app talks to the Node.js server, which reads and writes the shared SQLite store, runs the chat and session manager that launches Claude Code or Codex agents in git worktrees, and talks to GitHub about pull requests. The CLI and MCP tools write to the same store.](images/architecture.svg)

## Flows

![Four flows. Scheduling: a move to In progress on the board or API enqueues the task in SQLite, the session manager applies the global and per-goal limits and starts Claude or Codex in an isolated worktree. Live updates: agents and users write tasks and events through MCP, CLI or HTTP, the server polls the store every 500 ms, builds snapshots and streams them to the board and agent graph over SSE. Project chat: the composer sends to the chat hub, which queues while the planner is busy, the planner session processes the next turn and the response streams back over SSE. Pull requests: a task in review with a linked PR is polled by the review watcher, GitHub confirms the merge and the store marks the task done.](images/flows.svg)

- **Scheduling.** Moving a card to Todo or In progress records a scheduling entry. The scheduler walks goals top-down in board order, respects dependencies and the two caps, and asks the launcher to start a session. A full queue waits; moving the card back cancels the request. Conflict resolvers use a separate pool.
- **Live updates.** Writers only touch SQLite. The server notices changes by polling the database every 500 ms, rebuilds the board snapshot and pushes it to every `GET /api/stream` client, so the web board, `tt ui` and the agent graph stay in sync without a message bus.
- **Project chat.** One planner conversation per project, backed by a Claude Code or Codex session that only has the `tasks` MCP tools. Messages sent while it is busy queue up; replies stream over SSE.
- **Pull requests.** A PR URL attached as an artifact moves the task to review. Watchers poll `gh` every minute for PR state, auto-merge when allowed, start conflict resolvers, mark merged tasks done, fast-forward master in the checkout and clean up worktrees.

Both diagrams are exported from the project's own canvas with `scripts/export-canvas-svg.mjs`.

## Source layout

| Path | What |
| --- | --- |
| `src/server.ts`, `src/routes/` | HTTP API and SSE streams, one resource module per area (tasks, projects, sessions, chat, polls, canvas, git, shell, workflows, skills, system) |
| `skills/vendor/` | pinned copy of the preset skills library |
| `src/store/` | SQLite schema, tasks, board snapshots, scheduling entries, sessions, polls, pull requests, canvases, workflows |
| `src/sessions/` | launcher, scheduler and queue, worktree preparation, dependency clone and install, Claude permission files, prompts, cleanup |
| `src/watchers/` | review poller, PR status, auto-merge, conflict auto-resolve, worktree cleaner |
| `src/chat.ts` | planner chat hub and per-project sessions |
| `src/mcp.ts` | the `tasks` MCP server ([reference](reference/mcp.md)) |
| `src/cli.ts`, `src/ui/` | the `tt` CLI and the Ink terminal board |
| `src/merge.ts`, `src/autoupdate.ts`, `src/git.ts`, `src/gitcache.ts` | `gh` and `git` operations |
| `src/canvas.ts`, `src/workflow.ts` | canvas summaries and ops, workflow validation and templates |
| `src/tools.ts`, `src/shell.ts` | external tool discovery, login-shell `PATH` |
| `web/` | React board, Agents page, Canvas and Git pages (Vite) |
| `electron/` | desktop shell ([details](desktop.md)) |
| `site/` | static landing page |
| `scripts/` | dev watcher, file-length lint, docs generators, worktree benchmark |
| `test/` | Vitest suites |

Binaries: `tt` (CLI), `tt-serve` (server), `tt-mcp` (MCP server), all from `dist/`.

## Developing

```sh
npm install
npm run dev          # API + board with hot reload on http://localhost:4747
npm run typecheck
npm test             # file-length lint + vitest
npm run docs:mcp     # regenerate docs/reference/mcp.md from the tool schemas
npm run docs:check   # fail if the MCP reference is stale or a markdown link is broken
```

The dev watcher runs on Node alone: it runs `npm install` on first start and after dependency changes, restarts the server on backend edits and leaves frontend reloads to Vite. It refuses to install while `node_modules` is a symlink, so a stale link can never redirect an install into another checkout. Agent sessions keep running across restarts.

Source files are capped at 400 lines by `scripts/lint-file-length.mjs`. CI runs typecheck, lint, tests and the docs check on every pull request.

## Boundaries worth knowing

- The store is the only writer to SQLite; routes, CLI and MCP go through it, and it enforces the task rules (depth, claims, blocked status, PR artifacts).
- The server never force-pushes, rebases or bypasses branch protection. Merges go through `gh pr merge`, master updates are fast-forward only.
- Agents get the tracker's tools over MCP and nothing else from the tracker; their code access is whatever the agent CLI allows in the worktree.
- No PNG rendering of canvases on the server: Excalidraw's export needs a DOM, so agents work from the structured summary.
