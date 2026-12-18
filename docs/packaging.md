# Packaging the desktop app

## Native dependencies

None. The store uses `node:sqlite`, which ships inside Electron's Node (Electron ≥ 36). No `@electron/rebuild`, no `postinstall` rebuild step. If a native module is ever added, rebuild it with `electron-builder install-app-deps` and keep it outside the asar with `asarUnpack`.

## What goes in the asar

Build `dist/` (`npm run build`) and `web/dist/` (`npm run build:web`) first. The server resolves the web assets as `../web/dist` relative to `dist/server.js`, so keep that layout inside the package:

```yaml
files:
  - dist/**
  - web/dist/**
  - package.json
  - node_modules/**          # runtime deps only; devDependencies are pruned by electron-builder
asarUnpack:
  - dist/mcp.js              # spawned by agents as a separate process
  - dist/**                  # simplest: unpack the whole server so child processes need no asar support
  - "**/*.node"
```

The MCP server (`dist/mcp.js`) is started by `claude`/`codex` as a child process using `process.execPath`, which in a packaged app is the Electron binary. `mcpCommand()` sets `ELECTRON_RUN_AS_NODE=1` for that child automatically when running under Electron; nothing else is needed as long as the entry is reachable on disk (hence `asarUnpack`).

## External tools

`git`, `gh`, `claude` and `codex` are not bundled. They are resolved from `PATH` at runtime (`src/tools.ts`), surfaced on `GET /api/tools` and in the board's missing-tools banner, and launch failures name the tool and how to install it. On macOS the server calls `fixPath()` at startup, which runs the user's login shell (`$SHELL -ilc 'printf %s "$PATH"'`) when the inherited `PATH` is the bare system one or when running inside Electron, and prepends the result. Agents spawned by the server inherit the fixed `PATH`.

To verify in a packaged build: open the app from Finder, then check `GET /api/tools` on the app's port; `path` must be set for `git` and `claude` and `path` (the server's `PATH`) must include the login shell directories (for example `/opt/homebrew/bin`). Launch an agent on a task; the session log's first lines must not contain `not found`.

## Data location

The database is `~/.my-task-tracker/tasks.db` unless `TT_DB` is set; the Electron main process should pass `TT_DB` through to the server if it wants the app data under `app.getPath("userData")`, and document the chosen default. To use an existing database, set `TT_DB` in the app's environment (for example in a launcher script) or symlink the default path to the existing file.
