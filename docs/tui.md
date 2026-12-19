# Terminal board

```sh
tt ui                 # needs the board server (TT_SERVER_URL, default http://localhost:4747)
tt ui -P my-project   # start with one project selected
```

Same columns as the web board. Cards show title, id, parent, holder (person or agent session), PR state and the latest update. The view follows `/api/stream` and shows `live` in the header; if the stream is unavailable it polls `/api/board` every 3 seconds (`polling`) and keeps retrying the stream. Columns that do not fit scroll horizontally as you move. Wide terminals open the detail pane beside the board, narrow ones replace it.

## Navigation

| Key | Action |
| --- | --- |
| arrows, `hjkl` | move between cards and columns |
| `g` / `G` | first / last card |
| `Enter` | open the task with its event timeline (`j`/`k` scroll, `Esc` closes) |
| `/` | filter by text |
| `p` / `P` | switch project |
| `s` / `S` | cycle the status filter |
| `a` / `A` | cycle the assignee filter |
| `c` | clear filters |
| `r` | refresh |
| `q` | quit |

## Chat and logs

| Key | Action |
| --- | --- |
| `C` | the selected task's agent chat. Enter sends; on a blocked task it answers the question; with an open poll, digits vote |
| `O` | the project planner chat, live over the chat stream, with queued messages shown while the planner is busy |
| `L` | tail the selected task's agent log (`[` / `]` switch sessions) |
| `↑` / `↓`, PgUp / PgDn | scroll chat output |

Chat output is markdown rendered as plain text with bold, italic and code.

## Actions

Actions go through the board server's API. The line above the navigation hints lists the ones available for the selected card.

| Key | Action |
| --- | --- |
| `R` | run: opens the agent/model picker (`a` cycles the agent, `m`/`M` the model, `Enter` starts) |
| `X` | stop the agent |
| `t` / `u` | take / unassign |
| `m` | Ready / Back to backlog |
| `d` | done (warns when it would leave a PR unmerged) |
| `M` | merge the PR |
| `v` | resolve conflicts |
| `x` | cancel |
| `D` | delete the task with its subtasks and history (hidden while an agent runs) |
| `o` | reopen |
| `<` / `>` | move to the neighbouring column |
| `K` / `J` | reorder within the column |
| `n` / `N` | new task / new subtask of the selected card |

Destructive actions ask `y/N` first. The task form takes a title and description (`Tab` switches field, `⌥Enter` adds a line, `^P` cycles the project, `^R` toggles Ready for pickup, `Enter` saves). API errors appear on the action line until you press `Esc`.

`NO_COLOR` turns colors off; selection and focus are shown with bold borders and inverse text instead.
