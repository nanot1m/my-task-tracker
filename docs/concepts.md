# Concepts

## Projects

A project is a repository on disk. Every root task belongs to one, subtasks inherit it, and agents run inside a worktree of that repository. Register one with `tt project add <path> [name]` or the **+** in the board sidebar, which opens a folder picker. **Import from GitHub** in the same form (or `tt project import <repo>`) clones a repository with `gh repo clone` and registers it. Per-project settings (planner agent and model, board access, auto-merge, auto-resolve, master auto-update, Codex model, default workflow) are described in [Configuration](configuration.md#project-settings).

## Tasks and actors

A task has a title, description, project, optional parent, assignee, status, artifacts (PR links, branches, files) and an event log. Every change is recorded with the actor who made it: `human:<name>` for people and `agent:<session>` for agents. The CLI uses `human:$USER` unless `--as` or `TT_ACTOR` says otherwise.

Rules enforced by the store:

- Task depth is capped at 4.
- A task assigned to one actor cannot be claimed by another until released.
- A question (`ask_human`) or poll (`ask_poll`) sets status `blocked`; any status change clears it from the inbox.
- A GitHub pull request URL attached as an artifact moves the task to `in_review`.

## Columns

| Column | Status | Meaning |
| --- | --- | --- |
| Backlog | `backlog` | Parked work. Nothing here starts on its own. |
| Todo | `todo` | Ready work. An unassigned card is picked up by an agent as soon as a slot is free. |
| In progress | `in_progress` | Someone holds the task, or an agent is running or queued for a slot. |
| In review | `in_review` | A pull request is open. The server polls GitHub and marks the task done once it merges. |
| Needs human | `blocked` | An agent asked a question or opened a poll. |
| Done | `done` | Finished. `cancelled` cards are also shown here. |

Cards keep a manual order inside each column. Drag a card to a slot, press Alt+↑/↓ on a focused card, or use `tt move <id> [--before <id>] [--status <status>]`. New cards join at the bottom. The order is the priority: automatic pickup and child scheduling take the top card first. Reordering is not recorded in the event log.

## Backlog versus Todo pickup

- New tasks start in **Backlog**. `tt create --ready`, the **Ready for pickup** box in the New task dialog, or `status: "todo"` over the API or MCP put them straight into Todo.
- Moving a card to **Todo** with no human assignee declares it ready. The scheduler launches an agent when a slot is free and moves the card to In progress. Moving a card straight to In progress queues it the same way.
- Every unassigned Todo card says why it has not started: `ready for automatic pickup`, `waiting for a slot (3/3 running)`, `waiting on #<id>` for an unfinished dependency, or `ran before · move to Todo again to retry`.
- A card that already ran is only picked up again after a human moves it back to Todo. Releasing, unassigning or answering an unassigned task returns it to Backlog, never to Todo.
- A card taken by a person (**Take**, `tt claim`) is never picked up automatically.
- Dragging a queued In progress card back to Todo cancels the pending launch. Move it to Backlog to keep it out of the queue.

## Parents and children

A task with subtasks is a goal. It never runs while any subtask is unfinished.

- **Run** on a parent (or a Todo parent with subtasks) schedules its ready Todo children and leaves the parent where it is, showing `waiting on x of y subtasks`.
- Moving a Backlog parent to Todo takes its unfinished, unassigned Backlog subtasks along, nested parents included, so they become eligible in dependency order. Moving a Todo parent back to Backlog returns its Todo subtasks and cancels their pending pickup. Done, cancelled, in-review, in-progress and person-held subtasks stay put. The board shows "Moved parent and n subtasks" with Undo; `cascade: false` on the status and move endpoints moves one card alone.
- Setting a parent to In progress, or taking it, is refused while subtasks are unfinished.
- When the last subtask is done or cancelled, the parent moves to Todo as `ready for verification` and gets a single verification session: the agent inspects the children's reports and diffs, runs tests and either sets the parent `in_review` or reports gaps and sets it `blocked`. It never modifies code.
- Subtasks that share a column with their parent are listed inside the parent card (one level deep, collapsible, collapsed past five) with their own Run and Chat. Subtasks in other columns stay separate cards.

Agent-created tasks nest under the task that spawned them: an agent that discovers follow-up work calls `create_task` with its own task as parent and leaves the new task unassigned.

## Dependencies

`depends_on` lists sibling tasks that must be done before a task is scheduled. Children run in dependency order, a waiting child says `waiting on #<id>`, and independent children run in parallel up to the per-goal cap. The task detail view numbers subtasks in that order with `after <task>` labels and lets you pick which siblings a task runs after. Set them with the detail view, `POST /api/tasks/:id/dependencies`, or the `set_dependencies` MCP tool.

## GitHub issues

**New task ▾ › Import from GitHub issues** lists the project's issues through `gh` with filters for text, labels, assignee, milestone, state and not-yet-imported, and creates one task per selected issue. An imported task has type `issue`, the issue body plus a Source line as description, the issue as an artifact, and `source_id` (`owner/repo#123`) so re-imports are skipped and the dialog marks what is already on the board. Issue cards carry a GitHub badge linking to the issue and can be filtered by type. Agents get the issue URL in their prompt and the tracker adds `Closes #123` to the PR body when it is missing. The same import is available as `tt import issues` and the `import_issues` MCP tool.

## Jira issues

**New task ▾ › Import from Jira** searches a Jira site with a JQL box plus quick filters for project, issue type, status category, assignee, sprint, labels, text and not-yet-imported, pages through the results and creates one task per selected issue. The connection comes from `TT_JIRA_URL`, `TT_JIRA_TOKEN` and, on Jira Cloud, `TT_JIRA_EMAIL` in the server environment (see [Configuration](configuration.md#environment-variables)); nothing is stored in the database. An imported task has type `jira`, title `<KEY> <summary>`, the rendered description followed by type, priority, labels, sprint and a Source line, the issue as an artifact, and `source_id` set to the key so re-imports are skipped and the dialog marks what is already on the board. Jira cards carry a Jira badge linking to the issue and can be filtered by type. Agents get the issue link in their prompt and the tracker adds the key to the PR body when it is missing, so Jira's GitHub integration links the pull request. The same import is available as `tt import jira` and the `import_jira_issues` MCP tool.

## Hooks

A task can list actions to run once it finishes. Each hook is `{on, action, target?, args?}`:

- `on`: `done` or `cancelled` when the task closes; `failed` when one of its agent sessions exits with an error or its workflow run fails.
- `action`: `move_task` (`target` task id, `args.status` `todo` or `in_progress`; In progress starts an agent), `message_agent` (`target` task id, `args.message`), `launch_task` (`target` task id, optional `args.agent`, `args.model`), `run_shell` (`args.command` in the project's main checkout or a `target` directory inside it or the worktrees dir, optional `args.timeout_seconds`, same guard rails as the planner's `run_shell`), `post_chat` (`args.message` into the project chat), `webhook` (`target` URL, optional `args.method`, `args.body`; the default body is JSON with the task and trigger), `comment_issue` (comments on the GitHub issue an imported task came from, with the PR link or `args.message`), `comment_jira` (comments on the Jira issue an imported task came from, with the PR link or `args.message`; optional `args.transition` then moves the issue to that status).

Hooks are edited under **When done** in the task detail, `tt create --hook` / `tt hooks`, `POST /api/tasks/:id/hooks`, `hooks` on `create_task` and `set_hooks`. Workflow nodes take the same list in their settings and fire it when the step finishes (`done`, `failed`, or `cancelled` when skipped). The scheduler runs hooks after the completion signal, once per closing: reopening a task and closing it again fires them again, and adding hooks to an already closed task does not fire them for that closing. Every hook is logged as a `hook` event on the task with its result; a failing hook never changes the task's status.

## Finishing and deleting

- **Done** finishes a task. On a card with an open or closed-unmerged PR the board asks for confirmation and leaves the PR untouched. See [Pull request flow](pull-requests.md#done-without-merging).
- **Cancel** keeps the card and its history.
- **Delete** (card menu, detail view, `D` in `tt ui`, `tt delete`, `DELETE /api/tasks/:id`, `delete_task`) removes the task with its subtasks, events, polls and session records. It is refused while an agent runs on the task or a subtask. The task's worktree and local `task/<id>` branch are removed; a worktree created elsewhere, or a branch checked out there, is kept. The PR is left alone. Each deletion is recorded in the project's git events.
- **Reopen** sends a finished card to Backlog.
