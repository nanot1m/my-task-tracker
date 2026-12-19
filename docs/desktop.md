# Desktop app and releases

The desktop app is an Electron shell around the same server and web UI. Nothing in `src/` or `web/` is desktop-specific beyond a small `window.desktop` bridge.

## How it runs

- The main process picks a free localhost port and forks the server as an Electron utility process. Electron's bundled Node has `node:sqlite`, so no system Node is needed.
- It polls `/api/board` until the server answers, then opens a window on the web UI with context isolation on, `nodeIntegration` off and the sandbox on.
- While running, `~/.my-task-tracker/desktop.json` holds `{ pid, port, db }`. `tt` and `tt-mcp` read it and talk to the app's server and database; `TT_SERVER_URL` and `TT_DB` still override. The file is removed on quit and ignored if the pid is dead.
- Window bounds are saved to `<userData>/window.json`. The dock badge shows how many tasks need attention, by the same rule as the Agents page.
- The View menu has Board, Agents, Git, Canvas (`⌘1`–`⌘4`), Reload and Toggle Dark Mode (`⌘⇧D`).

## Data location

The app passes `TT_DB` to the server as `<userData>/tasks.db` (`~/Library/Application Support/Tasks/tasks.db` on macOS) so each install owns its data and uninstalling removes it. `TT_DB` set in the app's environment still wins. To reuse an existing database, set `TT_DB` in a launcher script or symlink `<userData>/tasks.db` to the existing file.

## Developing

```sh
cd electron && npm install && cd ..
npm run dev:desktop    # Electron + server with Vite hot reload
npm run test:desktop   # build, then launch headlessly and check the window loads and /api/board answers
npm run build:desktop  # build server + web, then electron-builder into electron/release/
```

`electron/` has its own `node_modules`, since the root install is shared between agent worktrees and must not carry the Electron binary. More in [electron/README.md](../electron/README.md).

## Packaging

- **No native dependencies.** The store uses `node:sqlite`, available in Electron 36 and later. `electron/scripts/prepare.mjs` fails the build if Electron is older or `require('node:sqlite')` fails under `ELECTRON_RUN_AS_NODE=1`. If a native module is ever added, rebuild it with `electron-builder install-app-deps` and keep it outside the asar with `asarUnpack`.
- **Asar layout.** Build `dist/` and `web/dist/` first. `prepare.mjs` copies them, `skills/` (vendored skill presets) and the root `package.json` into `electron/server/`, so the server keeps its `../web/dist` and `../skills` layout and `"type": "module"`. `electron/package.json` declares the server's runtime dependencies; `ink` and `react` are CLI-only and left out. `server/**` is unpacked because the server reads web assets and spawns `dist/mcp.js` from real paths; `node_modules` stay inside the asar.
- **MCP from the app.** `claude`/`codex` start `dist/mcp.js` through `process.execPath`, which in a packaged app is the Electron binary; `mcpCommand()` sets `ELECTRON_RUN_AS_NODE=1` for that child.
- **External tools** (`git`, `gh`, `claude`, `codex`) are not bundled; see [Configuration](configuration.md#external-tools) for how `PATH` is fixed up when launched from Finder.

### Verifying a packaged build

`TT_SMOKE=1` on the packaged binary loads the window, prints `/api/tools` and the server's `PATH`, and exits. `TT_SMOKE_LAUNCH=<path to a git repo>` also creates a throwaway project and task there and launches a `claude` agent; the run fails if the session log contains `not found`. Run it with a bare environment to mimic Finder:

```sh
env -i HOME="$HOME" USER="$USER" SHELL="$SHELL" PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  TT_SMOKE=1 TT_SMOKE_LAUNCH=/tmp/some-repo TT_DB=/tmp/smoke.db TT_DESKTOP_STATE=/tmp/desktop.json \
  electron/release/mac-arm64/Tasks.app/Contents/MacOS/Tasks --user-data-dir=/tmp/smoke-userdata
```

## Releases

```sh
npm run release:patch   # or release:minor / release:major
```

Run from a clean `master` checkout. If the release changes anything visible in the UI, [refresh the landing page screenshots](#refreshing-the-screenshots) first. `npm version` bumps `package.json` and `electron/package.json` together, commits `v<version>`, tags it and pushes the tag. The tag starts [`release.yml`](../.github/workflows/release.yml): it checks that the tag equals both versions, builds the server and web UI, packages with electron-builder for macOS (arm64 and x64 dmg + zip), Linux (AppImage, deb) and Windows (nsis), verifies the Mac signatures and stapled notarization tickets, then publishes `@nanot1m/task-tracker` to npm (`prepack` builds `dist/` and `web/dist/`) and creates a GitHub Release from the tag with auto-generated notes, the installers and the electron-updater feeds (`latest-mac.yml`, `latest-linux.yml`, `latest.yml`).

If a build fails, delete the release and tag, fix, and tag again. The npm publish runs after the installers build, so a failed build never leaves a version on npm.

### Signing secrets

Added by a human in repository Settings → Secrets → Actions, never committed.

| Secret | What |
| --- | --- |
| `CSC_LINK` | base64 of the Developer ID Application `.p12` |
| `CSC_KEY_PASSWORD` | password of that `.p12` |
| `APPLE_ID` | Apple ID that owns the Developer ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | app-specific password from appleid.apple.com |
| `APPLE_TEAM_ID` | 10-character team id |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | optional Windows Authenticode `.pfx` |
| `NPM_TOKEN` | npm granular access token with publish rights on `@nanot1m/task-tracker` |

All five Apple secrets are required. Without a Windows certificate the installer is unsigned and may trigger SmartScreen.

## Auto-update

`electron/src/updater.ts` uses electron-updater against the GitHub Releases feed. Packaged builds check silently 5 s after launch and download in the background; **Check for Updates…** (app menu on macOS, Help menu elsewhere) does the same with dialogs. When a download is ready the app asks to restart now or installs on quit.

To test against a local feed, build two versions and serve the newer one:

```sh
cd electron
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac zip --arm64 --publish never
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac zip --arm64 --publish never -c.directories.output=release/new -c.extraMetadata.version=0.1.1
python3 -m http.server 8765 --bind 127.0.0.1 -d release/new &
TT_DEV= TT_UPDATE_URL=http://127.0.0.1:8765/ release/mac-arm64/Tasks.app/Contents/MacOS/Tasks
```

The log shows `Found version 0.1.1` and `New version 0.1.1 has been downloaded`. On an unsigned build the final step fails with `SQRLCodeSignatureErrorDomain`; with a Developer ID in the keychain the restart prompt appears and the app relaunches as the new version.

## Landing page

The landing page at https://nanot1m.github.io/my-task-tracker/ is built from `site/` by [`pages.yml`](../.github/workflows/pages.yml) on every push to `master` that touches `site/` or `docs/`, or manually. It needs GitHub Pages enabled with source "GitHub Actions"; the `PAGES_CNAME` repository variable serves a custom domain.

`npm run build:site` builds to `site/dist`, then `site/scripts/build-docs.mjs` renders `docs/` into `site/dist/docs/` with the same theme and header, so the docs are served at https://nanot1m.github.io/my-task-tracker/docs/. Screenshots in `site/public/shots` come from a scratch database, never real data. See [Refreshing the screenshots](#refreshing-the-screenshots).

### Refreshing the screenshots

Retake the shots after any visible change to the board, chat panel, Agents page, Canvas, Git page or `tt ui`.

```sh
rm -rf /tmp/tt-demo && mkdir -p /tmp/tt-demo/repo
git -C /tmp/tt-demo/repo init -b master      # any throwaway repo with a few commits works
TT_DB=/tmp/tt-demo/demo.db npx tsx site/scripts/seed-demo.ts /tmp/tt-demo/repo
# prints {"project": "<project id>", "dark": "<task id>", ...}

TT_DB=/tmp/tt-demo/demo.db PORT=4799 TT_DEV=1 npx tsx src/server.ts &
CANVAS_OPS=site/scripts/demo-canvas.json node site/scripts/capture.mjs http://localhost:4799 <project id> <task id>

TT_SERVER_URL=http://localhost:4799 python3 site/scripts/capture-tui.py /tmp/tt-demo/tui-frame.txt
node site/scripts/ansi-to-html.mjs /tmp/tt-demo/tui-frame.txt site/src/tui.html
```

`capture.mjs` drives headless Chrome (`CHROME` overrides the binary) at 1440×900, device scale factor 2, and writes board, chat, agents, canvas and git in light and dark. Rounded corners and the shadow come from the page CSS, so the PNGs stay plain captures. Before committing, open every image: no chip or nested row may overflow its card, no text may be clipped, and nothing from a real project may appear.
