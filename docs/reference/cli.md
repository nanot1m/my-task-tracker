# CLI

`tt` talks to the SQLite database directly. Commands marked *board server* call the HTTP API at `TT_SERVER_URL` instead. `tt-serve` starts the server, `tt-mcp` the MCP server.

## Global options

| Option | Default | Meaning |
| --- | --- | --- |
| `--db <path>` | `TT_DB` or `~/.my-task-tracker/tasks.db` | SQLite file |
| `--as <actor>` | `TT_ACTOR` or `human:$USER` | actor recorded on changes, for example `human:alice` or `agent:session-123` |
| `--json` | | machine-readable output |

## Projects

| Command | Meaning |
| --- | --- |
| `tt project add <path> [name] [--init]` | register a repository as a project; the name defaults to the folder name, `--init` runs `git init` when the folder is not a repository yet |
| `tt project import <repo> [--dir <path>] [--name <name>] [--install]` | clone a GitHub repository with `gh repo clone` (URL or `owner/name`) into `--dir` (default: the parent of the last project, else `~/dev`) and register it; `--install` installs dependencies afterwards |
| `tt project list` | list projects |
| `tt project cleanup <name> [-y] [--dry-run]` | remove worktrees and task branches left behind by finished tasks; uncommitted changes are saved as patches first |

## Settings

| Command | Meaning |
| --- | --- |
| `tt settings` | show scheduler settings |
| `tt settings set [--max-sessions N] [--max-per-goal N] [--max-resolvers N]` | change them (1..20); a running server applies the change immediately |

## Tasks

| Command | Meaning |
| --- | --- |
| `tt create <title> [-d <text>] [-P <project>] [-p <parent id>] [-a <actor>] [--ready] [--auto-merge\|--no-auto-merge] [--hook <json>]...` | create a task; `--ready` starts it in Todo instead of Backlog; `--hook` adds a completion hook |
| `tt import issues [-P <project>] [--ids 1,2] [--filter <text>] [--label <name>]... [--assignee <login>] [--milestone <title>] [--state open\|closed\|all] [--ready] [--comment]` | create issue-typed tasks from the project's GitHub issues via `gh`; already imported issues are skipped; `--comment` posts the PR link on the issue when the task is done |
| `tt import jira [-P <project>] [--key <KEY>]... [--jql <query>] [--jira-project <key>] [--type <name>] [--status-category new\|indeterminate\|done] [--assignee <who>\|me\|none] [--sprint <name>\|open\|future\|none] [--label <name>]... [--text <text>] [--ready] [--comment] [--transition <status>]` | create jira-typed tasks from Jira issues; filters are ANDed with `--jql`; already imported keys are skipped; `--comment` posts the PR link on the issue when the task is done and `--transition` then moves it; needs `TT_JIRA_URL`, `TT_JIRA_TOKEN` and, for Jira Cloud, `TT_JIRA_EMAIL` |
| `tt list [-s <status>] [-a <actor>] [-P <project>] [--mine]` | list tasks in board order |
| `tt tree [id]` | tasks as a tree, optionally under one root |
| `tt show <id>` | a task with its event log |
| `tt claim <id>` | take a task and mark it in progress |
| `tt release <id>` | give a task back |
| `tt unassign <id>` | clear the assignee |
| `tt update <id> <message>` | post a progress update |
| `tt status <id> <status> [-m <text>]` | set status: `backlog`, `todo`, `in_progress`, `in_review`, `blocked`, `done`, `cancelled` |
| `tt move <id> [-s <status>] [--before <id>]` | reorder within a column or drop into another; omit `--before` for the bottom |
| `tt done <id> [-m <text>]` | mark done |
| `tt delete <id>` | permanently delete a task and its subtasks; removes the task worktree and local branch, keeps any PR |
| `tt auto-merge <id> on\|off` | merge the task's PR automatically once checks pass |
| `tt hooks <id> [json...]` | replace the task's completion hooks, e.g. `'{"on":"done","action":"move_task","target":"a1b2c3"}'`; no arguments clears them |
| `tt artifact <id> <url> [-l <label>]` | attach a PR, branch or file link; a GitHub PR URL moves the task to review |
| `tt ask <id> <question>` | block a task on a human answer |
| `tt inbox` | open questions from agents |

## Agents and board

| Command | Meaning |
| --- | --- |
| `tt launch <id> [--agent claude\|codex] [--model <id>]` | start an agent on a task (*board server*) |
| `tt ui [-P <project>]` | interactive terminal board (*board server*); see [Terminal board](../tui.md) |

## Examples

```sh
tt create "Ship the board" -P my-app
tt create "Build card component" -p <goal-id>
tt --as agent:s1 claim <id>
tt --as agent:s1 update <id> "scaffolded component"
tt --as agent:s1 artifact <id> https://github.com/o/r/pull/7 -l PR
tt --as agent:s1 ask <id> "dark mode too?"
tt inbox
tt tree
tt done <id>
```
