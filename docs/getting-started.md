# Getting started

Everything stays on your machine: a SQLite file, session logs and agent worktrees under `~/.my-task-tracker/`.

## Requirements

- Node 24 or newer for the CLI and server (the desktop app bundles its own).
- `git`, and the agent CLIs you intend to use: `claude` (Claude Code) and optionally `codex`.
- `gh` (GitHub CLI), logged in, for pull request state, merging and conflict resolution.

The board shows a banner when a required tool is missing; `GET /api/tools` lists what was found. See [Troubleshooting](troubleshooting.md#missing-tools).

## Install

### Desktop app

Download the installer for macOS, Windows or Linux from [GitHub Releases](https://github.com/nanot1m/my-task-tracker/releases/latest) and open it. The app runs its own server on a free port and keeps its database in the app data directory. While it is running, `tt` and `tt-mcp` from the CLI install below talk to the app's server automatically. Details in [Desktop app and releases](desktop.md).

### CLI and board server

```sh
git clone https://github.com/nanot1m/my-task-tracker.git
cd my-task-tracker
npm install
npm run build && npm run build:web
npm link            # exposes tt, tt-serve and tt-mcp
```

The package is not on npm yet, so the CLI is installed from a checkout.

### From source, with hot reload

```sh
npm install
npm run dev         # API + board on http://localhost:4747
```

The dev watcher reinstalls dependencies when the manifests change, restarts the server on backend edits and lets Vite reload the frontend. See [Architecture](architecture.md#developing).

## First project and first agent

1. Register a repository as a project:

   ```sh
   tt project add my-app ~/dev/my-app
   ```

2. Start the board server (skip with the desktop app or `npm run dev`):

   ```sh
   tt-serve           # http://localhost:4747
   ```

3. Create a task. New tasks land in **Backlog**, where nothing starts on its own. `--ready` puts it in **Todo**, which an agent picks up as soon as a slot is free:

   ```sh
   tt create "Add dark mode" -P my-app --ready
   ```

   Or open the board, press `C`, describe the task and tick **Ready for pickup**. Or describe a goal in the planner chat (`⌘/Ctrl+J`) and let it create the task tree.

4. Watch the card move to **In progress**. The agent works in its own git worktree on branch `task/<id>`, posts updates to the card, opens a pull request and the card moves to **In review**. Merge the PR on GitHub or with **Merge PR** on the card; the task becomes **Done**.

## Using the tools from another Claude Code project

```sh
claude mcp add tasks -e TT_ACTOR=agent:$(hostname) -- tt-mcp
```

The `tasks` MCP server then gives that session the tools listed in the [MCP reference](reference/mcp.md). Inside this repository `.mcp.json` registers it already.

## Next

- [Concepts](concepts.md) explains columns, pickup rules and parent tasks.
- [Agents](agents.md) covers agent choice, models and concurrency.
- [Terminal board](tui.md) if you prefer `tt ui` to the browser.
