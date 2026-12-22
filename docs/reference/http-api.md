# HTTP API

The board server listens on `PORT` (4747). All bodies are JSON; `actor` may be passed in a body to record who acted. SSE endpoints stream `text/event-stream`. The definitions live in `src/routes/`.

## Board and system

| Method and path | Meaning |
| --- | --- |
| `GET /api/board` | board snapshot: tasks with pickup reasons, sessions, PR state |
| `GET /api/stream` | SSE: a new snapshot whenever the database changes |
| `GET\|POST /api/settings` | scheduler limits |
| `GET /api/tools` | resolved external tools with install hints |
| `GET /api/editors` | editor CLIs found on `PATH` (`code`, `cursor`, `idea`, `webstorm`, `zed`, `subl`) |
| `POST /api/open {path, editor?}`, `POST /api/open {path, reveal: true}` | open a project checkout or task worktree in an editor, or reveal it in the file manager; other paths are refused |
| `GET /api/codex-models` | models reported by the Codex CLI |
| `GET /api/agents/graph`, `GET /api/agents/stream` | agent session graph, once or live |
| `GET /api/workflow-templates` | built-in workflow templates |
| `POST /api/sessions/stop-all` | stop every running session |
| `GET /api/sessions/:id/log?after=n`, `POST /api/sessions/:id/pause\|resume\|stop` | one session |

## Projects

| Method and path | Meaning |
| --- | --- |
| `GET\|POST /api/projects` | list, or register `{name, path}` |
| `POST /api/projects/:id/auto-merge\|auto-resolve\|reserve-chat-slot\|auto-update-main {enabled}` | toggles |
| `POST /api/projects/:id/update-command {command}` | command after a master fast-forward |
| `POST /api/projects/:id/codex-model {model}` | project Codex model |
| `POST /api/projects/:id/default-workflow {workflow_id}` | default workflow |
| `POST /api/projects/:id/cleanup` | sweep finished tasks' worktrees and branches |
| `GET /api/projects/:id/issues?state=open\|closed\|all` | the repository's GitHub issues via `gh`, each with the `task_id` it was imported as or `null` |
| `POST /api/projects/:id/import-issues {ids?, text?, labels?, assignee?, milestone?, state?, status?, comment?}` | import issues as tasks; returns `{repo, created, skipped}` |
| `GET /api/projects/:id/jira-issues?jql&project&type&status_category&assignee&sprint&labels&text&next` | one page of Jira issues matching the filters, each with the `task_id` it was imported as or `null`; `next` is the cursor for the following page |
| `POST /api/projects/:id/import-jira {keys?, jql?, project?, type?, status_category?, assignee?, sprint?, labels?, text?, status?, comment?, transition?}` | import Jira issues as tasks; returns `{site, jql, created, skipped}` |
| `GET /api/projects/:ref/jira`, `POST …/jira/connect\|disconnect`, `GET …/jira/search?jql`, `GET …/jira/issues/:key`, `POST …/jira/issues/:key/comments`, `GET\|POST …/jira/issues/:key/transitions` | Jira connector, see [Jira](../integrations/jira.md) |
| `GET /api/projects/:ref/git[?refresh]`, `GET …/git/log?skip&limit`, `GET …/git/events` | checkout status, commits, tracker git actions |
| `POST /api/projects/:ref/git/fetch\|pull\|checkout\|branch\|stash\|stash-pop\|discard\|update-main` | Git page actions |
| `GET /api/projects/:ref/canvas`, `GET …/canvas/summary`, `PATCH …/canvas {ops}`, `GET …/canvas/stream` | canvas document, summary, drawing ops, live updates |
| `POST /api/projects/:ref/chat {message}`, `GET …/chat/stream`, `GET …/chat/queue`, `POST …/chat/reset`, `GET\|PUT …/chat/planner` | planner chat |
| `POST /api/projects/:ref/shell {command, cwd?, timeoutMs?}` | run a maintenance command (shell access level) |
| `GET\|POST /api/projects/:ref/workflows` | list or create workflows |
| `GET\|POST /api/projects/:ref/skills`, `PUT\|DELETE …/skills/:id`, `POST …/skills/:id/enable {enabled}` | project skills |
| `GET /api/skills[?project=<ref>]`, `GET /api/skills/:id` | presets and project skills, one skill with its files |

## Tasks

| Method and path | Meaning |
| --- | --- |
| `POST /api/tasks` | create `{title, description?, type?, source_url?, source_id?, project?, parent_id?, depends_on?, status?, auto_merge?, hooks?}`; `type` is `task`, `issue` or `jira` |
| `GET /api/tasks/:id` | task with events |
| `GET /api/tasks/:id/activity`, `…/conversation`, `…/polls`, `…/changes`, `…/file?path=` | timeline, chat, polls, branch diff summary, artifact file preview |
| `DELETE /api/tasks/:id` | delete with subtasks, worktree and branch |
| `GET\|POST /api/tasks/:id/worktree` | worktree path and whether it exists; `POST` creates it from the task branch |
| `POST /api/tasks/:id/open {editor?}` | open the task worktree in an editor |
| `POST /api/tasks/:id/status {status, message?, cascade?}` | set status |
| `POST /api/tasks/:id/move {status?, before?, cascade?}` | reorder or move |
| `POST /api/tasks/:id/claim`, `…/answer {message}` | take, or answer a question |
| `POST /api/tasks/:id/artifact {url, label?}`, `…/remove-artifact {url}` | artifacts |
| `POST /api/tasks/:id/dependencies {depends_on}` | dependencies |
| `POST /api/tasks/:id/auto-merge {enabled}` | per-task auto-merge |
| `POST /api/tasks/:id/workflow {workflow_id}` | per-task workflow |
| `POST /api/tasks/:id/hooks {hooks}` | replace the task's completion hooks; see [Hooks](../concepts.md#hooks) |
| `POST /api/tasks/:id/workflow-step {action: skip\|retry}` | skip or retry the current workflow step |
| `POST /api/tasks/:id/launch {agent?, model?}` | start or queue an agent |
| `POST /api/tasks/:id/message {message}` | message the task's agent |
| `POST /api/tasks/:id/stop` | stop its session |
| `DELETE /api/tasks/:id/queue/:slot`, `POST /api/tasks/:id/cancel-queue` | cancel a pending launch |
| `POST /api/tasks/:id/merge` | squash-merge the PR |
| `POST /api/tasks/:id/resolve`, `…/retry-resolve` | start a conflict-resolution session |
| `POST /api/tasks/:id/pr-refresh` | refresh PR state now |
| `POST /api/tasks/:id/poll {question, options, multi?}` | open a poll |
| `POST /api/polls/:id/vote {option}`, `POST /api/polls/:id/close` | vote, close and deliver |

## Workflows

| Method and path | Meaning |
| --- | --- |
| `GET\|PUT\|DELETE /api/workflows/:id[?version=n]` | read (optionally an old revision), update, delete |
| `GET /api/workflows/:id/versions` | revision list |
| `POST /api/workflows/:id/duplicate {name?}` | copy |
