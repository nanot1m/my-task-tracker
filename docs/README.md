# Documentation

my-task-tracker is a local task board shared by people and coding agents (Claude Code and Codex). These pages cover using it, running agents, and how it is built.

## Using the tracker

- [Getting started](getting-started.md): install the CLI, the desktop app or run from source, register a project, run the first agent.
- [Concepts](concepts.md): projects, tasks, columns, Backlog versus Todo pickup, parents and children, dependencies.
- [Agents](agents.md): Claude Code and Codex, models, concurrency slots, worktrees and dependency reuse, sessions surviving restarts.
- [Planner chat and polls](planner-chat.md): one conversation per project, board access levels, questions and polls from agents.
- [Pull request flow](pull-requests.md): review, auto-merge, conflict auto-resolve, Done without merging, updating master after a merge.
- [Jira Cloud connector](integrations/jira.md): Atlassian OAuth setup, keychain storage, the Jira API endpoints.
- [Pages](pages.md): the board, Agents page and graph, Canvas, Git, workflows.
- [Terminal board](tui.md): `tt ui` keys and actions.

## Reference

- [CLI](reference/cli.md): every `tt` command and option.
- [MCP tools](reference/mcp.md): every tool with its arguments, generated from the tool schemas.
- [HTTP API](reference/http-api.md): endpoints used by the board, the TUI and the MCP tools.
- [Configuration and settings](configuration.md): environment variables, scheduler limits, project settings, data location.

## Operating

- [Desktop app and releases](desktop.md): how the Electron shell runs, packaging, signing, auto-update, cutting a release.
- [Troubleshooting](troubleshooting.md): lost sessions, orphaned worktrees, missing tools, landing page 404.
- [Architecture](architecture.md): components, data flow, source layout, developing and testing.
