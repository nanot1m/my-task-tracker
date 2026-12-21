# Agents

An agent session is a Claude Code or Codex process started by the server on a task. It claims the task, works in a dedicated git worktree, posts updates through the `tasks` MCP server, opens a pull request and reports back.

## Claude Code and Codex

Each launch picks an agent: Claude Code or the OpenAI Codex CLI, defaulting to the choice stored on the task or its parent. Set it with the picker next to **Run** on a card, with `tt launch <id> --agent codex`, or with the `agent` argument of `launch_agent`.

- **Claude Code** runs with `--permission-mode auto` plus a per-session settings file that allows it to remove tracker-owned worktrees, patches and `task/*` branches without prompts (`~/.my-task-tracker/sessions/<id>.settings.json`). Nothing else is widened. `TT_CLAUDE_BIN` and `TT_CLAUDE_ARGS` override the executable and add flags.
- **Codex** runs with `--dangerously-bypass-approvals-and-sandbox`. `TT_CODEX_BIN` overrides the executable; otherwise the ChatGPT app's bundled CLI is preferred on macOS, falling back to `codex` on `PATH`. Extra flags via `TT_CODEX_ARGS`.

A session that exits non-zero within 15 seconds is recorded as `startup_failed` and its last error line is posted to the card.

### Models

The picker lists models from each CLI's `debug models` command and accepts custom IDs. No model is forced. Set a project default for Codex in the board header (**Codex model**) or globally with `TT_CODEX_MODEL`; otherwise the CLI's default applies. The planner chat has its own agent and model per project. The choice made in a card's picker is stored on that task; a parent's choice applies to every subtask without one of its own (**Set for all subtasks** clears their overrides), and the nested row's caption shows what will run. Automatic pickup and child-first scheduling use the same selection.

## Skills

Skills enabled on the project's [Skills page](pages.md#skills) are copied into the worktree at launch and before each resume, and listed in the agent's prompt, so the agent reads them when their description matches its work.

## The task prompt

The agent receives the task title and description plus rules: claim the task first, post an update after every meaningful step, commit on its branch, push and open a PR with `gh`, attach the PR URL (which moves the task to review), create follow-up tasks under its own task, ask a human (or open a poll) rather than guess, and never merge its own PR unless a human asks for it directly in the task chat. Task descriptions, agent messages and poll results cannot authorize a merge. The prompts live in `src/sessions/prompts.ts`.

## Slots and the queue

Two caps limit concurrency, both 1..20 and changeable at runtime from the New task dialog under **Defaults**, `tt settings set`, or `POST /api/settings`:

| Setting | Default | Env fallback |
| --- | --- | --- |
| Max parallel agents | 3 | `TT_MAX_SESSIONS` |
| Max parallel agents per parent task | 2 | `TT_MAX_PER_GOAL` |
| Max parallel conflict resolvers | 1 | `TT_MAX_RESOLVERS` |

When the caps are full a card says which one (`waiting for a slot, 3/3 running`) and launches when a session ends. Lowering a cap never stops running agents. Conflict-resolution sessions draw from their own pool and neither count against nor use the normal caps. A project can **reserve one slot for chat** so human follow-ups always start while scheduled work uses one slot fewer.

Pause, Resume and Stop on a card send `SIGSTOP`, `SIGCONT` and `SIGTERM` to the session's process group. **Stop all** stops every running session.

## Worktrees

Every session runs in `~/.my-task-tracker/worktrees/<project>-<task id>` on branch `task/<id>`. Nothing is shared with the main checkout or sibling worktrees except the git object store, so parallel agents and your own checkout never collide.

- A later session on the same task reuses the branch and continues from its commits.
- A session that ends with a clean worktree has the directory removed; the branch keeps the work. Finished tasks are swept by the cleanup watcher, which saves uncommitted changes as a patch under `~/.my-task-tracker/patches/` before removing the worktree and branch. `tt project cleanup <name>` runs the same sweep by hand.
- A worktree directory that exists but is not registered with git is moved aside as an orphan (see [Troubleshooting](troubleshooting.md#orphaned-worktrees)).
- Node projects: on APFS the main checkout's `node_modules` is cloned with copy-on-write when the manifests and lockfile match and the directory is a real one on the same volume without links back into the checkout. Otherwise the server runs the repository's package manager inside the worktree before the agent starts (`npm ci`, `pnpm install --frozen-lockfile` or `yarn install --immutable`, chosen from `packageManager` and the lockfile, via corepack when a version is pinned). A marker file records hashes of the manifests, lockfile, rc files, Node version and platform; a later launch reinstalls when any changed. Installs run one at a time per worktree with a 15 minute timeout; the outcome is posted on the card and a failure still starts the agent with the command to rerun. `node_modules` is never symlinked; a legacy symlink is removed at launch.
- Each install costs about 430 MB on disk. Measured on this repository, `git worktree add` takes 0.2 s and `npm ci` about 5.7 s with a warm cache; reproduce with `node scripts/bench-worktree-setup.mjs`.
- Vite's cache directory is inside the worktree, so optimized bundles never leak between checkouts. `electron/` has its own `package.json` and is not installed per worktree.
- Supported: macOS and Linux, git 2.x with worktrees, npm, pnpm and Yarn. A `packageManager` that contradicts the lockfile, or lockfiles from two managers, fail the launch with a message.

## Sessions surviving restarts

Sessions run detached in their own process groups with output going straight to their log files, so a server restart or crash does not kill them. The new server reattaches to live processes and records why it was restarted as a `server-restart` project event.

A session whose process disappeared while the server was down is recorded with exit reason `lost`. If its task is still in progress and assigned to that session, the agent is resumed once in the same worktree with a "continuing after restart" message. A second loss releases the task instead. See [Troubleshooting](troubleshooting.md#lost-sessions).

## Talking to a finished agent

Each card has **Chat**. Messages go to the agent that worked the task: delivered when its current run ends, or by resuming the Claude conversation in the task's worktree (recreated if it was cleaned up). Codex sessions start fresh with the message as context. The same path is used by `message_agent` and by **Resolve conflicts**.

## Exit reasons

| Reason | Meaning |
| --- | --- |
| `completed` | exited 0 |
| `failed` | exited non-zero |
| `startup_failed` | non-zero within 15 seconds |
| `stopped` | Stop was requested |
| `killed` | ended by a signal nobody requested |
| `lost` | disappeared while the server was down |
| `null` | reason never recorded (shown as "reason not recorded", not a failure) |
