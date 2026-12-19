# Troubleshooting

## Lost sessions

**Symptom.** A session shows exit reason `lost`, or a card says "agent session was lost while the server was down".

Sessions run detached, so they normally survive a server restart and are reattached. `lost` means the process was gone when the server came back and had not logged a result. The first time this happens on an in-progress task, the agent is resumed once in the same worktree with a "continuing after restart" message. A second loss releases the task back to Backlog.

What to do:

- Open the card's **Log** (or `agent_log` from the planner chat) to see where it stopped. The worktree and branch keep whatever was committed.
- To continue, send the agent a message from the card's **Chat** (it resumes in the worktree) or move the card to Todo to launch a fresh session on the same branch.
- If a task stays assigned to a dead session, **Unassign** it (`tt unassign <id>`, `unassign_task`) and relaunch.

A card that says `ran before · move to Todo again to retry` is not lost: it ran once and is waiting for a human to decide whether to retry.

## Orphaned worktrees

**Symptom.** `~/.my-task-tracker/worktrees/` fills up, a launch fails with "worktree directory exists but is not registered", or a directory named `<project>-<id>.orphan-<timestamp>` appears.

- A worktree directory that git no longer knows about (for example after a `git worktree prune` elsewhere) is moved aside at the next launch when it has uncommitted changes, and the card notes where. Inspect it, recover anything you want, then delete it. Clean directories are removed.
- Finished tasks are cleaned by the cleanup watcher once their PR merges or the task is done or cancelled. Uncommitted changes go to `~/.my-task-tracker/patches/` first.
- Sweep everything left behind by finished tasks with:

  ```sh
  tt project cleanup <name> --dry-run   # list worktrees and task branches to remove, with sizes
  tt project cleanup <name> -y
  ```

  The board offers the same sweep as **Clean up** in the project's toolbar menu (`POST /api/projects/:id/cleanup`); results land in the Git page's event log.
- Each worktree with installed `node_modules` costs about 430 MB. Removing finished worktrees returns the space.
- Worktrees created outside the tracker, and branches checked out elsewhere, are never removed.

## Missing tools

**Symptom.** Banner "missing required tools", a launch that fails immediately with an install hint, or `spawn ENOENT` in a log.

`GET /api/tools` shows each tool's resolved path. On macOS, apps started from Finder inherit a bare `PATH`; the server reads the login shell's `PATH` to find Homebrew and nvm installs. If a tool is still missing, make sure it is on the `PATH` of your login shell (`$SHELL -ilc 'echo $PATH'`), or set `TT_CLAUDE_BIN` / `TT_CODEX_BIN`. `gh` must be logged in (`gh auth status`) for PR state, merging and conflict resolution.

## Agent slot never frees

**Symptom.** Cards say `waiting for a slot (3/3 running)` but nothing seems to run.

Check the Agents page for live sessions, including paused ones. Stop or resume them from the card, or **Stop all** from the header. Raise the caps in the New task dialog under **Defaults** if the work is genuinely parallel. A project with **Reserve a chat slot** on leaves one slot unused by scheduled work on purpose.

## Dependency install failed in a worktree

The card names the command to rerun (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`). Run it inside the worktree, not the main checkout. A `packageManager` field that contradicts the lockfile, or two lockfiles, fail the launch until one is removed. See [Agents](agents.md#worktrees).

## Auto-merge or auto-resolve did nothing

The card's event log says why: failing or pending checks, conflicts, draft, branch protection, a person assigned, or "needs manual conflict resolution" after two attempts on the same master commit. **Retry resolve** forces another attempt; **Merge PR** merges by hand. See [Pull request flow](pull-requests.md).

## Master not updated after a merge

The Git page shows a banner with **Pull now** and the reason: master not checked out, dirty working tree or diverged branch. Commit or discard your changes and press Pull now, or update by hand. Nothing is ever rebased, reset or stashed for you.

## Landing page returns 404

The site is deployed by the Pages workflow with source "GitHub Actions". A 404 at https://nanot1m.github.io/my-task-tracker/ usually means one of:

- GitHub Pages is not enabled for the repository, or its source is set to a branch instead of "GitHub Actions". Fix it under Settings → Pages.
- The workflow has not run since the change. It only runs on pushes to `master` that touch `site/` or the workflow file; trigger it manually from the Actions tab.
- The build used the wrong base path. The workflow sets `SITE_BASE` to `/<repository name>/`; a custom domain needs `PAGES_CNAME` set as a repository variable so the `CNAME` file is written.
- Asset links broke after a rename: the `base` option in `site/vite.config.ts` must match the path the site is served from.

## Desktop app cannot find the CLI's data, or vice versa

While the app runs, `tt` and `tt-mcp` follow `~/.my-task-tracker/desktop.json` to the app's server and database. If you want them on the standalone server instead, set `TT_SERVER_URL` and `TT_DB` explicitly. To make the app use your existing database, set `TT_DB` in its environment or symlink `<userData>/tasks.db`. See [Desktop app](desktop.md#data-location).
