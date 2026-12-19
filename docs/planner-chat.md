# Planner chat and polls

## Planner chat

The chat panel (`⌘/Ctrl+J` on the board, `O` in `tt ui`) runs a Claude Code or Codex session with only the tracker's tools, one conversation per project. Switching projects switches the conversation. Messages sent while the planner is busy are queued and shown as pending.

What it does:

- Describe a goal and it creates one root task with concrete subtasks, sets `depends_on` where one builds on another, and says which an autonomous agent could do unaided.
- Ask what is going on and it answers from `list_tasks`, `task_tree` and `agent_log`.
- Tell it to start an agent on a task and it calls `launch_agent`. It never starts agents on its own.
- Answer a blocked task's question through it and it sets the task back to in progress with your answer.
- To steer an agent that already ran (fix conflicts, address review comments) it calls `message_agent`. A relayed message cannot authorize a merge; only "merge this PR" typed directly in the task chat does.

Per project you choose the planner's agent, model and **Board access**:

| Access | Tools |
| --- | --- |
| `read` | list and read tasks, sessions, logs, canvases and workflows |
| `plan` | plus create tasks, post updates, move, set dependencies, draw on the canvas, edit workflows |
| `manage` (default) | plus claim, release, status, artifacts, questions, polls, launch, message and stop agents, delete |
| `shell` | plus `run_shell` for maintenance commands in the project checkout, shown in the chat and logged in git events |

The generated [MCP reference](reference/mcp.md) marks each tool's level. HTTP: `POST /api/projects/:ref/chat`, `GET …/chat/stream`, `GET …/chat/queue`, `POST …/chat/reset`, `GET|PUT …/chat/planner {agent, model, access}`.

## Task chat

Every card has its own chat with the agent that worked it (see [Agents](agents.md#talking-to-a-finished-agent)). On a blocked task, sending a message answers the question.

## Questions

An agent that needs a decision calls `ask_human`. The task moves to **Needs human**, the question shows on the card, in its chat and in `tt inbox`. Answer from the card, the chat, `tt status <id> in_progress -m "<answer>"` or `POST /api/tasks/:id/answer`. Any status change clears the question.

## Polls

When the choice is between a few concrete options an agent calls `ask_poll` with a question, two or more options and optionally `multi` for several choices. The task is blocked and the poll shows on the card and in its chat. Humans vote by clicking options; **Send result to agent** closes the poll, records the voted options as the answer and delivers them to the agent as a message. Open polls are listed first on the [Agents page](pages.md#agents-page).

HTTP: `POST /api/tasks/:id/poll`, `GET /api/tasks/:id/polls`, `POST /api/polls/:id/vote`, `POST /api/polls/:id/close`. In `tt ui`, digits vote in the task chat.
