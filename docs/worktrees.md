# Agent worktrees

Each agent session runs in its own git worktree under `~/.my-task-tracker/worktrees/<project>-<task id>` on branch `task/<id>` (`src/sessions/worktree.ts`). Nothing is shared with the main checkout or with sibling worktrees except the git object store.

## Dependencies

- Every worktree owns its `node_modules`. On macOS, when the worktree has none and its manifests and lockfile match the main checkout, the main `node_modules` is cloned with APFS copy-on-write (`src/sessions/clone.ts`); otherwise the server installs inside the worktree before the agent starts (`src/sessions/install.ts`): `npm ci`, `pnpm install --frozen-lockfile` or `yarn install --immutable` (`--frozen-lockfile` for Yarn 1), chosen from `packageManager` and the lockfile (`src/sessions/deps.ts`), through `corepack` when a pnpm or Yarn version is pinned. A successful clone or install records `node_modules/.tt-deps.json` with hashes of the manifests, workspace manifests, lockfile and rc files plus the Node version and platform; a later launch reinstalls when any of them changed. Installs run asynchronously, one at a time per worktree, with a 15 minute timeout. The outcome is posted on the task card; after a failure the agent still starts and the card names the command to rerun. Stop during an install aborts it. Either way, installing, patching or uninstalling a package in one worktree does not change the main checkout or any sibling.
- Cloning is skipped when the main `node_modules` is a symlink, sits on another volume, or contains links back into the checkout (`npm link`, `file:` dependencies). `.cache`, `.vite` and `.vite-temp` are left out of the clone.
- `node_modules` is never linked. A symlink to the main checkout's `node_modules` left by tracker versions before `b9a72d2` is removed at launch, including a dangling one; any other symlink or a real directory is kept.
- `scripts/dev.mjs` refuses to install while `node_modules` is a symlink, so a stale link can never redirect an install into another checkout.
- Vite's `cacheDir` is `.vite` relative to `web/` and `site/`, so optimized bundles live inside the worktree that built them.
- Each install costs about 430 MB on disk; five active worktrees cost about 2 GB. Remove finished worktrees to get it back.
- `electron/` has a separate `package.json` and is not installed per worktree.

## Failure modes

- A project path that no longer exists, and a worktree directory that exists but is not registered with git, fail the launch with a message on the task card.
- When `git worktree add -b task/<id>` fails after creating the branch (for example the worktree root is not writable), the branch stays. The next launch reuses it and starts fresh, since it has no commits beyond the default branch.

## Cleanup

- A session that ends with a clean worktree has the worktree removed; the branch keeps the work (`releaseWorktree`).
- Deleting a task, or the cleanup sweep, saves uncommitted changes to a patch under `~/.my-task-tracker/` and then removes the worktree and its local branch. Ignored content such as `node_modules` is removed with the worktree and never ends up in the patch.

## Permissions

- Claude Code runs with `--permission-mode auto` plus a per-session settings file, `~/.my-task-tracker/sessions/<session id>.settings.json`, passed with `--settings` (`src/sessions/permissions.ts`). Its `permissions.allow` list holds prefix-scoped Bash rules so the agent can clean up after itself without a prompt: `rm`, `rm -r`, `rm -f`, `rm -rf`, `mv` and `git worktree remove [--force]` on paths under the worktree root, the session's own worktree, `~/.my-task-tracker/orphans`, `~/.my-task-tracker/patches` and `~/.my-task-tracker/sessions`; and `git worktree prune`, `git branch -D task/*` and `git branch -d task/*`, both bare and as `git -C <project path> ...`. Each root is listed as written, as its real path and with `~`, since rules match the literal command text.
- Nothing else is widened: a delete or move outside those roots, or `branch -D` on a non-`task/` branch, still goes through Claude Code's default policy. Prefix rules match only the start of a command, so `rm -rf <worktree> /elsewhere` would also pass; the roots are tracker-owned, so the exposure is limited to what the tracker itself creates.
- Codex runs with `--dangerously-bypass-approvals-and-sandbox`, so it needs no allowlist.

## Setup cost

Measured on 2026-12-18 on macOS arm64 with Node 24.22.3, npm 11.19.1 and git 2.51.2, for this repository's 326 packages. `npm ci` always deletes `node_modules` first, so a repeated `npm ci` costs the same as a first install with a warm cache.

| Step | Seconds |
|---|---:|
| `git worktree add` | 0.2 |
| `npm ci`, empty npm cache (downloads 130 MB) | 5.6 |
| `npm ci`, warm npm cache | 5.7 |
| `npm install --prefer-offline`, nothing to do (dev watcher re-sync) | 0.5 |

Reproduce with `node scripts/bench-worktree-setup.mjs [repo] [--offline]`; it creates and removes a scratch worktree on a `bench/` branch.

## Supported configurations

- Node 22.13 or later (unflagged `node:sqlite`); measured on Node 24.
- npm, pnpm and Yarn, detected from `packageManager` and the lockfile; a `packageManager` that contradicts the lockfile, or lockfiles from two managers, fail the launch with a message. Projects without `package.json` skip dependency handling.
- git 2.x with worktree support. The worktree root must be writable and must not already hold an unregistered directory for the task.
- macOS and Linux. Windows paths are not handled by the launch or cleanup code.

Verification: `npx vitest run test/sessions/isolation.test.ts test/sessions/clone.test.ts test/sessions/permissions.test.ts` covers two concurrent worktrees with different package versions, edits to a cloned copy, legacy symlinks, per-worktree Vite caches, a failed checkout, cleanup, the clone preconditions and the generated permission rules.
