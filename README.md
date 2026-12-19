# my-task-tracker

[![CI](https://github.com/nanot1m/my-task-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/nanot1m/my-task-tracker/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nanot1m/my-task-tracker?display_name=tag)](https://github.com/nanot1m/my-task-tracker/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

One board for your team and your coding agents. Describe a goal, let Claude Code or Codex break it into tasks and pick them up, then review their pull requests. Each agent works in its own git worktree, reports progress to its card, asks when it needs a decision and opens a PR when done. Local-only: a Node.js server, SQLite, no accounts.

[Landing page](https://nanot1m.github.io/my-task-tracker/) · [Documentation](https://nanot1m.github.io/my-task-tracker/docs/) · [Releases](https://github.com/nanot1m/my-task-tracker/releases)

![The board with Backlog, Todo, In progress and In review columns. Cards show running agent sessions, a task queued for a slot and a pull request waiting for review.](site/public/shots/board-light.png)

## Quick start

Needs Node 24 or newer, `git`, the `claude` CLI (and optionally `codex`), and `gh` for pull requests.

**Desktop app.** Download the installer for macOS, Windows or Linux from [the latest release](https://github.com/nanot1m/my-task-tracker/releases/latest). It runs its own server and keeps its data in the app directory.

**CLI and board server.**

```sh
git clone https://github.com/nanot1m/my-task-tracker.git
cd my-task-tracker
npm install
npm run build && npm run build:web
npm link                                   # tt, tt-serve, tt-mcp

tt project add ~/dev/my-app
tt-serve                                   # board on http://localhost:4747
tt create "Add dark mode" -P my-app --ready
```

**From source, with hot reload.**

```sh
npm install
npm run dev                                # API + board on http://localhost:4747
```

Full walkthrough in [Getting started](docs/getting-started.md).

## Features

- **Backlog and Todo.** Backlog is parked work. Move a card to Todo and the scheduler starts an agent as soon as a slot is free; the card says why it is waiting when there is none. [Concepts](docs/concepts.md)
- **Goals, subtasks, dependencies.** Parents wait for their children, children run in dependency order, and the parent gets a verification pass at the end. [Concepts](docs/concepts.md#parents-and-children)
- **Claude Code and Codex.** Pick the agent and model per launch, cap parallel sessions globally and per goal, pause or stop from the card. Sessions survive server restarts. [Agents](docs/agents.md)
- **Isolated worktrees.** One branch per task under `~/.my-task-tracker/worktrees`, with `node_modules` cloned or installed per worktree, never shared. [Agents](docs/agents.md#worktrees)
- **Planner chat.** One conversation per project with only the tracker's tools: it turns a goal into a task tree, answers status questions and starts agents when you say so. Agents ask questions and open polls humans vote on. [Planner chat and polls](docs/planner-chat.md)
- **Pull request flow.** PRs move tasks to review, GitHub decides what merges, auto-merge once checks pass, conflict auto-resolve, Done without merging, master fast-forwarded after a merge. [Pull request flow](docs/pull-requests.md)
- **Agents page and graph, Canvas, Git, Skills.** What needs a person first, live sessions with their logs, an Excalidraw canvas agents can draw on, a Git page listing every git action the tracker took, and a skills library installed into agent worktrees. [Pages](docs/pages.md)
- **Terminal board.** `tt ui` follows the same event stream and offers the same actions. [Terminal board](docs/tui.md)
- **CLI, MCP and HTTP.** Every action is available from `tt`, the `tasks` MCP server and the HTTP API. [CLI](docs/reference/cli.md) · [MCP tools](docs/reference/mcp.md) · [HTTP API](docs/reference/http-api.md)

More: [Configuration](docs/configuration.md) · [Desktop app and releases](docs/desktop.md) · [Troubleshooting](docs/troubleshooting.md) · [Architecture](docs/architecture.md)

## Contributing

Issues and pull requests are welcome at [github.com/nanot1m/my-task-tracker](https://github.com/nanot1m/my-task-tracker). Run `npm run typecheck && npm test && npm run docs:check` before opening a PR; CI runs the same. See [Architecture](docs/architecture.md#developing) for the layout and dev loop.

## License

[MIT](LICENSE)
