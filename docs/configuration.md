# Configuration and settings

## Data location

| Path | Contents |
| --- | --- |
| `~/.my-task-tracker/tasks.db` | the SQLite database (`TT_DB` overrides; a relative path resolves from the working directory) |
| `~/.my-task-tracker/sessions/` | agent session logs and per-session Claude settings files |
| `~/.my-task-tracker/worktrees/` | agent worktrees, `<project>-<task id>` |
| `~/.my-task-tracker/patches/` | uncommitted changes saved before a worktree is removed |
| `~/.my-task-tracker/desktop.json` | `{ pid, port, db }` while the desktop app runs |

The server, CLI, MCP server and desktop app all read the same database. Pointing another copy at an existing database is `TT_DB=/path/to/tasks.db`. The store uses Node's built-in `node:sqlite`, so there is no native module. The desktop app keeps its database under Electron's `userData` directory instead; see [Desktop app](desktop.md#data-location).

## Environment variables

| Variable | Default | Used by | Meaning |
| --- | --- | --- | --- |
| `PORT` | `4747` | server | HTTP port |
| `TT_DB` | `~/.my-task-tracker/tasks.db` | all | database path |
| `TT_SERVER_URL` | `http://localhost:4747`, or the desktop app's port | CLI, MCP | board server for `tt ui`, `tt launch` and the MCP tools that need it |
| `TT_ACTOR` | `human:$USER` | CLI, MCP | actor id recorded on changes; agents use `agent:<session>` |
| `TT_WORKDIR` | | server | fallback working directory for tasks without a project |
| `TT_MAX_SESSIONS` | `3` | server | max parallel agents until a value is stored with `tt settings set` |
| `TT_MAX_PER_GOAL` | `2` | server | max parallel agents per parent task, same rule |
| `TT_MAX_RESOLVERS` | `1` | server | max parallel conflict resolvers, same rule |
| `TT_CLAUDE_BIN`, `TT_CLAUDE_ARGS` | `claude` on `PATH` | server | Claude Code executable and extra flags |
| `TT_CODEX_BIN`, `TT_CODEX_ARGS` | ChatGPT app's CLI on macOS, else `codex` | server | Codex executable and extra flags |
| `TT_CODEX_MODEL` | | server | global Codex model when a project sets none |
| `TT_JIRA_URL`, `TT_JIRA_TOKEN`, `TT_JIRA_EMAIL` | | server, CLI, MCP | Jira site (`https://acme.atlassian.net`), API token and, for Jira Cloud, the account email for basic auth; without an email the token is sent as a bearer token (Data Center). Read at call time, never stored; keep the token in a secrets manager and export it into the environment |
| `TT_BOARD_ACCESS` | `manage` | MCP | which tools the MCP server registers (`read`, `plan`, `manage`, `shell`); set by the planner chat |
| `TT_AGENT_REFRESH_MS` | `5000` | server | how often the agent graph is re-broadcast while sessions run |
| `TT_DESKTOP_STATE` | `~/.my-task-tracker/desktop.json` | all | desktop state file |
| `TT_DEV` | | server, desktop | `1` enables dev mode (Vite dev server, dev menu items) |
| `TT_RESTART_REASON_FILE` | | server | file read at startup to record why the previous server exited |
| `TT_UPDATE_URL` | GitHub Releases | desktop | alternative electron-updater feed |
| `NO_COLOR` | | `tt ui` | disable colors |

## Scheduler settings

Stored in the database and applied immediately by the running server. Change them in the New task dialog under **Defaults**, with `tt settings` / `tt settings set --max-sessions N --max-per-goal N --max-resolvers N`, or `GET|POST /api/settings`. Range 1..20. See [Agents](agents.md#slots-and-the-queue).

## Project settings

Set from the board header and the New task dialog, or over HTTP with `POST /api/projects/:id/<setting> {enabled}` for toggles.

| Setting | Default | HTTP | Meaning |
| --- | --- | --- | --- |
| Auto-merge | off | `auto-merge` | default for new tasks: squash-merge the PR once checks pass |
| Auto-resolve conflicts | off | `auto-resolve` | start a conflict-resolution agent when a PR in review conflicts with master |
| Reserve a chat slot | off | `reserve-chat-slot` | keep one agent slot free for human chat messages |
| Auto-update main after merge | on | `auto-update-main` | fetch and fast-forward master in the checkout after a merge |
| Update command | | `update-command {command}` | run after a fast-forward, for example `npm ci && npm run build` |
| Codex model | | `codex-model {model}` | model for Codex launches in this project |
| Default workflow | | `default-workflow {workflow_id}` | workflow new tasks use |
| Planner agent, model, board access | Claude, default, `manage` | `PUT /api/projects/:ref/chat/planner` | who runs the planner chat and what it may do |

## Per-task settings

- **Auto-merge** checkbox on the card and in the detail view; `tt auto-merge <id> on|off`; `auto_merge` on create. Tasks created before the per-task setting existed follow the project toggle until set explicitly.
- **Workflow**: `POST /api/tasks/:id/workflow {workflow_id}`.
- **Dependencies**: detail view, `POST /api/tasks/:id/dependencies {depends_on}`, `set_dependencies`.
- **Hooks** ("When done" in the detail view): `POST /api/tasks/:id/hooks {hooks}`, `tt hooks`, `hooks` on `create_task`, `set_hooks`. See [Hooks](concepts.md#hooks).

## External tools

`git` and `claude` are required, `gh` and `codex` optional. They are resolved from `PATH` at startup and before each launch; `GET /api/tools` reports each tool's path, purpose and install hint, and the board shows a banner for missing required tools. On macOS an app started from Finder inherits only the system `PATH`; the server then reads the login shell's `PATH` (`$SHELL -ilc`) and prepends it, so Homebrew, nvm and `~/.local/bin` installs are found. Agents inherit the fixed `PATH`.

## MCP registration

`.mcp.json` in this repository registers the `tasks` server for Claude Code sessions opened here. Elsewhere:

```sh
claude mcp add tasks -e TT_ACTOR=agent:$(hostname) -- tt-mcp
# or, without npm link:
claude mcp add tasks -e TT_ACTOR=agent:$(hostname) -- node /path/to/my-task-tracker/dist/mcp.js
```

Inside the desktop app the MCP server is spawned from the app binary with `ELECTRON_RUN_AS_NODE=1`.
