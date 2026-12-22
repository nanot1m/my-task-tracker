# Jira Cloud connector

Links a project to a Jira Cloud site with Atlassian OAuth 2.0 (3LO). Tokens, the site's `cloudId` and URL live in the OS keychain, never in `tasks.db` or logs.

## Register an Atlassian app

1. Open <https://developer.atlassian.com/console/myapps/> and create an **OAuth 2.0 integration**.
2. Under **Permissions**, add the Jira API with scopes `read:jira-work`, `write:jira-work`, and the User identity API with `read:me`. `offline_access` is requested automatically for refresh tokens.
3. Under **Authorization**, set the callback URL to the one shown in the Jira panel of project settings. By default that is `http://localhost:4748/jira/callback` (`TT_JIRA_CALLBACK_PORT` changes the port). The desktop app also registers `my-task-tracker://jira/callback`; set `TT_JIRA_REDIRECT_URI` to it only if Atlassian accepts the scheme for your app.
4. Copy the **Client ID** and **Secret**.

## Give the tracker the credentials

Either export them before starting the server:

```sh
export TT_JIRA_CLIENT_ID=...
export TT_JIRA_CLIENT_SECRET=...
```

or paste them into the Jira panel in project settings (New task dialog, project options). The client id is stored in the settings table; the secret goes to the OS keychain (`security` on macOS, `secret-tool` on Linux). Without a keychain the panel refuses to save a secret, so use the environment variables there. Never commit either value.

## Connect

**Connect Jira** opens Atlassian's consent page in the browser. After consent the tracker exchanges the code (PKCE, S256), lists the accessible sites and, when there are several, asks you to pick one on the callback page. The panel then shows the site and account with a **Disconnect** button, which deletes the keychain entry.

Access tokens are refreshed before expiry and once more on a `401`. Requests hitting `429` or `5xx` wait for `Retry-After` (bounded) and retry up to three times.

## Importing issues

**New task ▾ › Import from Jira**, `tt import jira` and the `import_jira_issues` MCP tool create tasks from issues of the connected site; see [Jira issues](../concepts.md#jira-issues). The `comment_jira` hook comments on the issue, and optionally transitions it, when the task is done.

## HTTP API

| Method and path | Meaning |
| --- | --- |
| `GET\|POST /api/jira/app {client_id?, client_secret?, redirect_uri?}` | app credentials status; the secret is write-only |
| `GET /api/projects/:ref/jira` | connection status |
| `POST /api/projects/:ref/jira/connect {redirect_uri?}` | start the flow, returns `{url, state}` |
| `POST /api/projects/:ref/jira/disconnect` | forget the connection |
| `GET /api/projects/:ref/jira/search?jql=...&limit=&next=` | JQL search |
| `GET /api/projects/:ref/jira/issues/:key` | one issue |
| `POST /api/projects/:ref/jira/issues/:key/comments {text}` | add a comment |
| `GET\|POST /api/projects/:ref/jira/issues/:key/transitions {transition_id}` | list or apply transitions |
| `GET /api/projects/:ref/jira-issues?jql&project&type&status_category&assignee&sprint&labels&text&next` | one page of normalized issues for the import dialog, each with the `task_id` it was imported as or `null` |
| `POST /api/projects/:ref/import-jira {keys?, jql?, project?, type?, status_category?, assignee?, sprint?, labels?, text?, status?, comment?, transition?}` | import issues as tasks; returns `{site, jql, created, skipped}` |

`GET /api/jira/callback` and `POST /api/jira/select` serve the same callback pages as the fixed-port listener, for the desktop deep link.
