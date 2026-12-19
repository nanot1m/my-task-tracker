# Desktop shell

Electron wrapper around the existing server and web UI. Nothing in `src/` or `web/` is desktop-specific beyond the small `window.desktop` bridge in `web/src/desktop.ts`.

## How it runs

- The main process picks a free localhost port and forks `dist/server.js` as an Electron utility process (Electron's bundled Node 24 has `node:sqlite`, so no system Node is needed). `PORT` and `TT_DB` point the server at that port and `<userData>/tasks.db`.
- It polls `/api/board` until the server answers, then opens a `BrowserWindow` on the web UI. The renderer has context isolation on, `nodeIntegration` off and the sandbox on; the only bridge is `preload.ts`.
- While running, `~/.my-task-tracker/desktop.json` holds `{ pid, port, db }`. `tt` and `tt-mcp` read it (via `serverUrl()` and `defaultDbPath()` in `src/config.ts`) so they talk to the app's server and database; `TT_SERVER_URL` and `TT_DB` still override. The file is removed on quit and ignored if the pid is dead.
- Window bounds are saved to `<userData>/window.json`; the dock badge shows how many tasks need attention, computed by the web UI with the same rule as the Agents page.
- The View menu has Board, Agents, Git, Canvas (⌘1–4), Reload and Toggle Dark Mode (⌘⇧D); Git and Canvas open the currently selected project.
- `updater.ts` wires electron-updater to the GitHub Releases feed: a silent check at startup plus "Check for Updates…" in the app/Help menu, and a restart prompt once a download is ready. Signing, notarization and the release workflow are described in [docs/desktop.md](../docs/desktop.md).

## Why electron-builder

The app is a plain `main.js` + `preload.js` plus two already-built directories (`dist/`, `web/dist/`). electron-builder expresses that as a short `build` block in `package.json` (`scripts/prepare.mjs` copies the server and web bundles into `server/`, which goes into the asar and is unpacked; see [docs/desktop.md](../docs/desktop.md)) with no bundler or plugin pipeline, and produces signed/notarized dmg/zip/AppImage/nsis targets from the same config. Forge would add a Vite/webpack plugin layer we do not need because nothing here is bundled by Electron.

## Commands

From the repo root:

```sh
npm run dev:desktop    # Electron + server with Vite hot reload (TT_DEV=1)
npm run test:desktop   # build, then launch the app headlessly and check the window loads and /api/board answers
npm run build:desktop  # build server + web, then electron-builder into electron/release/
```

`electron/` has its own `node_modules` (`cd electron && npm install`), since the root install is shared between agent worktrees and must not carry the Electron binary.
