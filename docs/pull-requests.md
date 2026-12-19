# Pull request flow

## Review

An agent that pushes its branch opens a PR with `gh` and attaches the URL with `add_artifact`. A GitHub pull request URL moves the task to **In review**; the card shows a PR chip with state, checks, review decision and conflicts. The server refreshes PR state with `gh pr view` every minute (`POST /api/tasks/:id/pr-refresh` forces it) and marks the task done once GitHub reports the PR merged.

Nothing is force-pushed and no protection is bypassed: GitHub's branch protection decides what can merge.

## Merging

- **Merge PR** on the card (`M` in `tt ui`, `POST /api/tasks/:id/merge`) squash-merges with `gh pr merge --squash --delete-branch`, posts the outcome as a task event and removes the task worktree and local branch.
- Telling the task chat "merge this PR" authorizes the task's agent to merge after verifying the PR, checks and reviews. Task descriptions, planner relays and poll results do not.

## Auto-merge

A checkbox on the card next to the PR chip and in the task detail (`POST /api/tasks/:id/auto-merge {enabled}`, `tt auto-merge <id> on|off`, `auto_merge` on `create_task` and `tt create --auto-merge`). When an agent sets a task done and its PR is open, mergeable and all checks passed, the server squash-merges it. Otherwise it posts why it was skipped: failing or pending checks, conflicts, draft, branch protection, or checks not reported yet during the first ten minutes after the PR opened. Turning the checkbox on after the agent finished triggers the same attempt.

The project header checkbox (`POST /api/projects/:id/auto-merge {enabled}`) is the default for new tasks.

## Conflict auto-resolve

When a PR in review conflicts with master and the project's **Auto-resolve conflicts** toggle is on (`POST /api/projects/:id/auto-resolve {enabled}`), the server starts a conflict-resolution session on the task: merge `origin/master` into the task branch, resolve preserving both intents, run typecheck and tests, push, and return the task to review. The PR itself is never merged by this session.

- Resolvers run from their own pool (**Max parallel conflict resolvers**, default 1). Extra conflicting PRs queue oldest first; the header shows `n of m resolving`.
- At most 2 attempts per master commit; after that the card says `needs manual conflict resolution` until master moves again. **Retry resolve** (`POST /api/tasks/:id/retry-resolve`) forces another attempt.
- Skipped when a person is assigned, the PR is a draft or a session is already running; the reason is recorded once as a conflict event.
- **Resolve conflicts** on the card (`v` in `tt ui`, `POST /api/tasks/:id/resolve`) starts the same session by hand.

## Done without merging

**Mark done** on a card with an open or closed-unmerged PR finishes the task without touching the PR. The board asks for confirmation; `tt ui` warns on `d`. The event is recorded as `manual_done` with "Completed manually without changing the PR", and the PR link and state stay on the card. Use it for PRs merged by other means, superseded work or when the branch was folded into another PR.

## Updating master after a merge

**Auto-update main after merge** (project setting, default on; `POST /api/projects/:id/auto-update-main {enabled}`). Once a task's PR is merged by any path, the server runs `git fetch origin` and `git merge --ff-only origin/master` in the project checkout, only when master is checked out and the working tree is clean. A dirty or diverged checkout is skipped with the reason recorded as a project git event, and the Git page shows a banner with **Pull now** (`POST /api/projects/:id/git/update-main`). Nothing is rebased, reset or stashed.

An optional command (`POST /api/projects/:id/update-command {command}`, for example `npm ci && npm run build`) runs in the checkout after a fast-forward; its output is kept in the git event.

## After the merge

The cleanup watcher removes the task's worktree and local branch, saving uncommitted changes as a patch first. Deleting a task does the same. `tt project cleanup <name>` sweeps everything left behind by finished tasks. See [Troubleshooting](troubleshooting.md#orphaned-worktrees).
