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

## Releases, signing and auto-update

`.github/workflows/release.yml` runs on every `v*` tag (and manually via workflow_dispatch) and builds on macOS, Windows and Linux with electron-builder, publishing to a **draft** GitHub Release on the tag. The tag must equal `electron/package.json`'s version (`v0.1.1` ↔ `0.1.1`); the workflow fails early otherwise.

To ship: bump `electron/package.json` version, merge, `git tag v0.1.1 && git push --tags`, then publish the draft release once all three jobs attach their files. electron-updater only sees published releases.

### Secrets (added by a human in repo Settings → Secrets → Actions; never committed)

| Secret | What |
| --- | --- |
| `CSC_LINK` | base64 of the Developer ID Application `.p12` (`base64 -i cert.p12 \| pbcopy`) |
| `CSC_KEY_PASSWORD` | password of that `.p12` |
| `APPLE_ID` | Apple ID that owns the Developer ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | app-specific password from appleid.apple.com |
| `APPLE_TEAM_ID` | 10-character team id |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | optional; Windows Authenticode `.pfx` |

Without them the workflow still succeeds and emits `::warning::` annotations: the macOS app is unsigned and not notarized (Gatekeeper blocks it until right-click → Open, and it **cannot auto-update**, because Squirrel.Mac refuses to install an app whose signature does not match the running one), the Windows installer shows the SmartScreen warning. Signing and notarization are both driven by those env vars inside electron-builder (`mac.notarize: true` is a no-op until `APPLE_ID` is present), so nothing else changes when the secrets appear.

### Auto-update

`electron/src/updater.ts` uses electron-updater against the GitHub Releases feed (`publish` block in `electron/package.json`). Packaged builds check silently 5 s after launch and download in the background; "Check for Updates…" (app menu on macOS, Help menu elsewhere) does the same with dialogs. When a download is ready the app asks to restart now or installs on quit.

To test against a local feed instead of GitHub, build two versions and serve the newer one:

```sh
cd electron
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac zip --arm64 --publish never
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac zip --arm64 --publish never -c.directories.output=release/new -c.extraMetadata.version=0.1.1
python3 -m http.server 8765 --bind 127.0.0.1 -d release/new &
TT_DEV= TT_UPDATE_URL=http://127.0.0.1:8765/ release/mac-arm64/Tasks.app/Contents/MacOS/Tasks
```

The log shows `Found version 0.1.1` and `New version 0.1.1 has been downloaded`. On an unsigned build the final step fails with `SQRLCodeSignatureErrorDomain`; with a Developer ID in the keychain (`CSC_IDENTITY_AUTO_DISCOVERY` unset) the restart prompt appears and the app relaunches as 0.1.1.
