# Packaging the desktop app

## Native dependencies

None. The store uses `node:sqlite`, which ships inside Electron's Node (Electron ≥ 36). No `@electron/rebuild`, no `postinstall` rebuild step. If a native module is ever added, rebuild it with `electron-builder install-app-deps` and keep it outside the asar with `asarUnpack`.

## What goes in the asar

Build `dist/` (`npm run build`) and `web/dist/` (`npm run build:web`) first. `electron/scripts/prepare.mjs` (run by `npm --prefix electron run dist`) then checks the Electron version and copies `dist/`, `web/dist/` and the root `package.json` into `electron/server/`, so the server keeps its `../web/dist` layout and `"type": "module"` inside the package. `electron/package.json` declares the server's runtime deps (`@modelcontextprotocol/sdk`, `commander`, `zod`), which electron-builder packs into the asar; `ink`/`react` are CLI-only and left out.

```yaml
files:
  - dist/**                  # main.js, preload.js
  - server/**                # server/dist, server/web/dist, server/package.json
  - package.json
asarUnpack:
  - server/**                # the server reads web assets and spawns dist/mcp.js from real paths
  - "**/*.node"
```

The MCP server (`dist/mcp.js`) is started by `claude`/`codex` as a child process using `process.execPath`, which in a packaged app is the Electron binary. `mcpCommand()` sets `ELECTRON_RUN_AS_NODE=1` for that child automatically when running under Electron; nothing else is needed as long as the entry is reachable on disk (hence `asarUnpack`). `node_modules` stay inside the asar and resolve through Electron's asar-aware `fs`.

## Electron version

`prepare.mjs` fails the build if Electron is older than 36 or if `ELECTRON_RUN_AS_NODE=1 electron -e "require('node:sqlite')"` exits non-zero, so a bump that drops `node:sqlite` is caught before packaging.

## External tools

`git`, `gh`, `claude` and `codex` are not bundled. They are resolved from `PATH` at runtime (`src/tools.ts`), surfaced on `GET /api/tools` and in the board's missing-tools banner, and launch failures name the tool and how to install it. On macOS the server calls `fixPath()` at startup, which runs the user's login shell (`$SHELL -ilc 'printf %s "$PATH"'`) when the inherited `PATH` is the bare system one or when running inside Electron, and prepends the result. Agents spawned by the server inherit the fixed `PATH`.

To verify in a packaged build: open the app from Finder, then check `GET /api/tools` on the app's port; `path` must be set for `git` and `claude` and `path` (the server's `PATH`) must include the login shell directories (for example `/opt/homebrew/bin`). Launch an agent on a task; the session log's first lines must not contain `not found`.

## Data location

The CLI and server default to `~/.my-task-tracker/tasks.db`. The desktop app passes `TT_DB` to the server as `<userData>/tasks.db` (`~/Library/Application Support/Tasks/tasks.db` on macOS) so each install owns its data and uninstalling removes it; `TT_DB` set in the app's environment still wins. `tt` and `tt-mcp` find the app's database through `~/.my-task-tracker/desktop.json` while the app runs. To reuse an existing database, set `TT_DB` in the app's environment (for example in a launcher script) or symlink `<userData>/tasks.db` to the existing file.

## Verifying a packaged build

`TT_SMOKE=1` on the packaged binary loads the window, prints `/api/tools` and the server's `PATH`, and exits. Add `TT_SMOKE_LAUNCH=<path to a git repo>` to also create a throwaway project and task there and launch a `claude` agent; the run fails if the session log contains `not found`. Run it with a bare environment to mimic Finder:

```sh
env -i HOME="$HOME" USER="$USER" SHELL="$SHELL" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  TT_SMOKE=1 TT_SMOKE_LAUNCH=/tmp/some-repo TT_DB=/tmp/smoke.db TT_DESKTOP_STATE=/tmp/desktop.json \
  electron/release/mac-arm64/Tasks.app/Contents/MacOS/Tasks --user-data-dir=/tmp/smoke-userdata
```
