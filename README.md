# my-task-tracker

Task tracker for a mixed team of humans and Claude Code agents. Local-only, SQLite, TypeScript.

## Setup

```sh
npm install
npm run build
npm link        # exposes `tt` and `tt-mcp`
```

Data lives in `~/.my-task-tracker/tasks.db`. Override with `TT_DB`.

## Develop

```sh
npm run dev     # API + board with hot reload on http://localhost:4747
```

Environment: `PORT`, `TT_DB`, `TT_WORKDIR` (where agents run, default cwd), `TT_MAX_SESSIONS` (3), `TT_MAX_PER_GOAL` (2), `TT_CLAUDE_BIN`, `TT_CLAUDE_ARGS`.

## Board

```sh
npm run build && npm run build:web
npm run serve
```

Cards show who holds a task, the latest update, artifacts, and any open question. `▶ Agent` starts a Claude Code session on the task in `TT_WORKDIR`; Pause, Resume, Stop, and Stop all control sessions. Log shows the session transcript.

The chat panel runs a Claude Code session with only the tracker's tools. Describe a goal and it creates the task tree and launches agents; ask it what is going on; answer blocked tasks.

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
```

Actor defaults to `human:$USER`. Override with `--as` or `TT_ACTOR`. Agents use `agent:<session>`.

## MCP

`.mcp.json` registers the server for Claude Code sessions opened in this repo. Tools: `list_tasks`, `get_task`, `task_tree`, `create_task`, `claim_task`, `release_task`, `post_update`, `set_status`, `add_artifact`, `ask_human`.

To use from another project:

```sh
claude mcp add tasks -e TT_ACTOR=agent:$(hostname) -- node /path/to/my-task-tracker/dist/mcp.js
```

## Rules enforced by the store

- Every task records its creator and optional parent. Agent-created tasks nest under the task that spawned them.
- Task depth is capped at 4.
- A task assigned to one actor cannot be claimed by another until released.
- `ask_human` sets status `blocked`; any status change clears it from the inbox.
