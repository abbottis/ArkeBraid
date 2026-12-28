# Local stdio MCP adapter

The local stdio MCP server connects an external agent to ArkeBraid.
The adapter calls the same versioned JSON API as the browser. It uses the
authenticated agent's current project access and the API's task versions,
claim generations and idempotency rules.

## Set up the agent in the browser

As the workspace owner, open **Settings → Agents**, create a named agent,
issue a token and grant access to the intended project. Choose **Read** for a
first inspection and **Write** when the agent needs to change project records.
Pull is a separate permission. See [Connect a named agent](AGENT_ADMINISTRATION.md).

The trusted local [credential CLI](AUTHENTICATION.md) and
[access CLI](AUTHORIZATION.md) are available for setup and recovery.

Supply these variables to the client from its protected local configuration.

| Variable                | Value                                                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ARKEBRAID_API_URL`     | API origin, for example `https://planner.example.com`. Use HTTP only on loopback for local development.                                                                                             |
| `ARKEBRAID_API_TOKEN`   | The token issued to the named agent.                                                                                                                                                                |
| `ARKEBRAID_MCP_PROFILE` | Optional: `core` (32 worker tools, recommended default in client setups), `planning` (77 tools) or `full` (all 83 tools). Omitted or blank selects `full`; any other non-empty value stops startup. |

## Run from Pi

Use Node 26.13.1 and pnpm 10.34.9, as pinned in the repository.

Register the built adapter in a trusted project. A user-level registration omits
`-l`. Use the absolute path to the built entry point and the pinned Node binary
if Pi runs with a different PATH.

```sh
pnpm install --frozen-lockfile
pnpm --filter @arkebraid/mcp... build
pi mcp add -l arkebraid \
  --env ARKEBRAID_API_URL='${ARKEBRAID_API_URL}' \
  --env ARKEBRAID_API_TOKEN='${ARKEBRAID_API_TOKEN}' \
  --env ARKEBRAID_MCP_PROFILE='core' \
  --exposure deferred \
  -- node /absolute/path/to/arkebraid/adapters/mcp/dist/index.js
pi mcp list --json
```

The filtered build compiles only `@arkebraid/mcp` and its workspace
`@arkebraid/contracts` dependency. It does not build the web app or the server
and needs no Docker, so a clean frozen install plus this one build is the whole
adapter setup. The install resolves the same lockfile as the full workspace.

The single quotes store references to environment variables in the MCP config.
Keep the literal token in your secret configuration. Start or reload Pi in the
trusted project. Call `get_me` to verify the authenticated identity, then
`get_project_context` for a project to verify the read grant. With `core`,
`list_project_tasks` is not registered; select `planning` for whole-project
listing, as the [Quickstart](QUICKSTART.md) does for its read-only planning
example. See the [compatibility matrix](AGENT_COMPATIBILITY.md) for other
clients.

### Verify the local connection

This check changes no task, question, inbox or claim state and needs no write
permission.

- **Protected configuration.** The client configuration references the
  variables above and the literal token stays in the operator's secret store,
  never on a command line or in the repository. Profile visibility is a
  registration convenience only: the API authorizes every call for the
  authenticated principal, so a registered tool never grants a right.
- **Identity.** `get_me {}` returns the caller principal. `401 unauthenticated`
  means the credential was rejected or revoked, or the registration points at
  another workspace.
- **Project access.** A Read grant reaches its own project: `get_project` for
  that id returns it, and `get_project_context` returns the same project with
  `ready_tasks.status: "forbidden"`, because the executable ready queue needs
  project Write. That forbidden section is a narrower grant, not a denied
  project. A project the caller cannot see at all returns `404 not_found` for
  both calls, and a write tool on a Read grant returns `403 forbidden`.
- **Installation versus permission.** Startup reads the required
  `ARKEBRAID_API_URL` and `ARKEBRAID_API_TOKEN` and the optional
  `ARKEBRAID_MCP_PROFILE`. A missing or syntactically invalid origin or token, or
  a non-empty profile that is not `core`, `planning` or `full`, stops the adapter
  at startup with a short message on stderr and no MCP stdout, so the client
  reports a server that could not start. An omitted or blank profile is valid
  and selects `full`.
- **Three different failures.** Keep them apart. A rejected or revoked token is
  `401 unauthenticated`. A reachable adapter that returns a tool error with a
  shared `code` and HTTP `status` is an access or contract result. A client that
  cannot reach the origin at all gets `network_error` or `request_timeout` with
  no status.
- **Restart.** Each client start launches a fresh adapter process, so a changed
  environment or profile is picked up by restarting or reloading the client, and
  the new process re-registers the selected profile's tool set.

## Tools and resources

Tool registration follows `ARKEBRAID_MCP_PROFILE` alone and does not depend on
the principal: the API checks live access for the authenticated token on every
call. The group table below shows the full surface. Commands that require the
human workspace owner are documented as source-backed exclusions below rather
than exposed as tools that would always be denied.

| Group                          | Tools                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity and projects          | `get_me`, `get_project`, `get_project_context`, `search_workspace`, `list_projects`, `update_project`, `transition_project`                                                                                                                                  |
| Tasks and execution            | `list_project_tasks`, `list_assigned_tasks`, `list_ready_tasks`, `get_task`, `create_task`, `update_task`, `start_task`, `release_task`, `complete_task`, `complete_grouping_task`, `delete_task`, `restore_task`, `cancel_task`, `reopen_task`, `move_task` |
| Dependencies and blockers      | `list_task_dependencies`, `add_task_dependency`, `remove_task_dependency`, `set_task_blocker`, `clear_task_blocker`                                                                                                                                          |
| Questions and revisions        | `list_questions`, `get_question`, `list_question_answers`, `ask_question`, `answer_question`, `withdraw_question`, `list_question_history`, `reopen_question`, `reassign_question`, `list_project_question_recipients`                                       |
| Progress, results and comments | `list_task_progress`, `save_result`, `handoff`, `list_comments`, `add_comment`, `list_activity`                                                                                                                                                              |
| Ideas                          | `list_ideas`, `create_idea`, `get_idea`, `update_idea`, `delete_idea`, `restore_idea`, `convert_idea`                                                                                                                                                        |
| Labels                         | `list_project_labels`, `manage_project_label`, `set_task_labels`                                                                                                                                                                                             |
| GitHub links                   | `list_task_links`, `manage_task_link`                                                                                                                                                                                                                        |
| Artifact references            | `list_task_references`, `manage_task_reference`, `list_project_references`                                                                                                                                                                                   |
| Preferences                    | `get_preferences`, `update_preferences`, `get_project_view_preferences`, `update_project_view_preferences`                                                                                                                                                   |

Resource templates expose the same scoped reads.

- `arkebraid://context/summary?project_id={id}` returns the canonical bounded project context.
- `arkebraid://task/{id}` returns current task detail.
- `arkebraid://question/{id}` returns current question detail and the full latest answer.

### Tool profiles

`ARKEBRAID_MCP_PROFILE` selects the tool surface the adapter registers. It is
optional; when it is unset the adapter keeps the 0.x behavior and registers
`full`.

| Profile    | Tools | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`     | 32    | Worker execution: `get_me`, `get_project`, `get_project_context`, `get_project_review_policy`, `get_task_review`, `list_task_review_history`, `submit_task_review`, `list_assigned_tasks`, `list_ready_tasks`, `get_task`, `start_task`, `release_task`, `complete_task`, `save_result`, `handoff`, `list_task_progress`, `list_task_submissions`, `record_task_submission`, `list_task_evidence`, `record_task_evidence`, `observe_task_evidence`, `list_questions`, `get_question`, `list_question_answers`, `ask_question`, `answer_question`, `list_task_links`, `manage_task_link`, `list_task_references`, `list_project_references`, `list_decisions`, `get_decision`. |
| `planning` | 77    | Includes `core` plus workspace/project discovery, task creation/editing/lifecycle/hierarchy/dependencies/blockers, question triage, comments, activity, ideas, labels, decisions, recurring-series planning reads, bounded reusable-template reads, and `manage_task_reference`.                                                                                                                                                                                                                                                                                                                                                                                              |
| `full`     | 83    | Includes `planning` plus project settings/lifecycle (`update_project`, `transition_project`) and user/project view preferences.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

`core` is the recommended default in client setups because it keeps the worker
context small. `planning` and `full` are optional for triage and project
administration. Tools outside the selected profile are not registered, so they
are absent from discovery rather than denied at call time.

Profiles are additive within a major version: a tool is never removed from its
own profile without a major version, and the published v0.3.0 names remain in
each profile. The published v0.3.0 inventories were 23 `core`, 59 `planning` and
65 `full`; the inventories above are larger and still contain every published
name. Adding a tool is not a removal and does not change an existing tool's
request or response shape, and an unset `ARKEBRAID_MCP_PROFILE` still registers
`full`. See the
[compatibility and deprecation policy](AGENT_COMPATIBILITY.md#compatibility-and-deprecation-policy).

### HTTP route-to-tool matrix

| HTTP command                                                                 | MCP tool / disposition                                                                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/csrf`                                                      | Excluded: human login flow                                                                                           |
| `POST /api/v1/auth/login`                                                    | Excluded: human owner credential/session                                                                             |
| `POST /api/v1/auth/accept-invite`                                            | Excluded: public invite acceptance                                                                                   |
| `POST /api/v1/auth/logout`                                                   | Excluded: human owner session                                                                                        |
| `GET /api/v1/auth/mfa`                                                       | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/mfa/enroll`                                               | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/mfa/confirm`                                              | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/mfa/disable`                                              | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/mfa/verify`                                               | Excluded: human MFA/OIDC authentication                                                                              |
| `GET /api/v1/auth/oidc/config`                                               | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/oidc/start`                                               | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/oidc/callback`                                            | Excluded: human MFA/OIDC authentication                                                                              |
| `POST /api/v1/auth/oidc/unlink`                                              | Excluded: human MFA/OIDC authentication                                                                              |
| `GET /api/v1/me`                                                             | `get_me`                                                                                                             |
| `GET /api/v1/agents`                                                         | Excluded: owner-only agent administration                                                                            |
| `POST /api/v1/agents`                                                        | Excluded: owner-only agent administration                                                                            |
| `GET /api/v1/agents/:agent_id`                                               | Excluded: owner-only agent administration                                                                            |
| `POST /api/v1/agents/:agent_id/tokens`                                       | Excluded: owner-only one-time token disclosure                                                                       |
| `POST /api/v1/agents/:agent_id/tokens/:token_id/revoke`                      | Excluded: owner-only token revocation                                                                                |
| `PUT /api/v1/projects/:project_id/grants/:agent_id`                          | Excluded: owner-only project grant administration                                                                    |
| `GET /api/v1/projects/:project_id/grants/:agent_id`                          | Excluded: owner-only project grant administration                                                                    |
| `DELETE /api/v1/projects/:project_id/grants/:agent_id`                       | Excluded: owner-only project grant administration                                                                    |
| `GET /api/v1/projects/:project_id/members`                                   | Excluded: human session project-maintainer/owner administration                                                      |
| `PUT /api/v1/projects/:project_id/members/:principal_id`                     | Excluded: human session project-maintainer/owner administration                                                      |
| `DELETE /api/v1/projects/:project_id/members/:principal_id`                  | Excluded: human session project-maintainer/owner administration                                                      |
| `GET /api/v1/users`                                                          | Excluded: human owner user/invitation administration                                                                 |
| `POST /api/v1/users/invitations`                                             | Excluded: human owner user/invitation administration                                                                 |
| `POST /api/v1/users/invitations/:invitation_id/revoke`                       | Excluded: human owner user/invitation administration                                                                 |
| `POST /api/v1/users/:principal_id/disable`                                   | Excluded: human owner user/invitation administration                                                                 |
| `GET /api/v1/search`                                                         | `search_workspace`                                                                                                   |
| `POST /api/v1/projects`                                                      | Excluded: owner-only project creation                                                                                |
| `GET /api/v1/projects`                                                       | `list_projects`                                                                                                      |
| `GET /api/v1/projects/:project_id`                                           | `get_project`                                                                                                        |
| `GET /api/v1/projects/:project_id/context`                                   | `get_project_context`                                                                                                |
| `GET /api/v1/projects/:project_id/review-policy`                             | `get_project_review_policy`                                                                                          |
| `PUT /api/v1/projects/:project_id/review-policy`                             | Excluded: owner-only review-policy administration                                                                    |
| `GET /api/v1/projects/:project_id/context-policy`                            | Excluded: project context-retention policy administration                                                            |
| `PUT /api/v1/projects/:project_id/context-policy`                            | Excluded: owner-only context-retention policy administration                                                         |
| `GET /api/v1/tasks/:task_id/claim-context/:generation`                       | `get_task`                                                                                                           |
| `GET /api/v1/review-queue`                                                   | Excluded: human reviewer queue; agent identities never receive entries                                               |
| `PATCH /api/v1/projects/:project_id`                                         | `update_project`                                                                                                     |
| `POST /api/v1/projects/:project_id/pause`                                    | `transition_project` (`action: "pause"`)                                                                             |
| `POST /api/v1/projects/:project_id/resume`                                   | `transition_project` (`action: "resume"`)                                                                            |
| `POST /api/v1/projects/:project_id/archive`                                  | `transition_project` (`action: "archive"`)                                                                           |
| `POST /api/v1/projects/:project_id/unarchive`                                | `transition_project` (`action: "unarchive"`, `status` required)                                                      |
| `GET /api/v1/projects/:project_id/decisions`                                 | `list_decisions`                                                                                                     |
| `POST /api/v1/projects/:project_id/decisions`                                | `propose_decision`                                                                                                   |
| `GET /api/v1/projects/:project_id/decisions/:decision_id`                    | `get_decision`                                                                                                       |
| `PATCH /api/v1/projects/:project_id/decisions/:decision_id`                  | Excluded: proposer-only revision of a proposed decision                                                              |
| `GET /api/v1/projects/:project_id/decisions/:decision_id/history`            | Excluded: human audit trail UI                                                                                       |
| `GET /api/v1/projects/:project_id/decisions/:decision_id/revisions`          | Excluded: human audit trail UI                                                                                       |
| `POST /api/v1/projects/:project_id/decisions/:decision_id/accept`            | Excluded: human session project-maintainer/owner authority                                                           |
| `POST /api/v1/projects/:project_id/decisions/:decision_id/reject`            | Excluded: human session project-maintainer/owner authority                                                           |
| `POST /api/v1/projects/:project_id/decisions/:decision_id/supersede`         | Excluded: human session project-maintainer/owner authority                                                           |
| `GET /api/v1/projects/:project_id/decision-activity`                         | Excluded: human audit trail UI                                                                                       |
| `GET /api/v1/projects/:project_id/decision-search`                           | Excluded: scoped decision search UI                                                                                  |
| `GET /api/v1/projects/:project_id/recurrence-series`                         | `list_recurrence_series`                                                                                             |
| `POST /api/v1/projects/:project_id/recurrence-series`                        | Excluded: human session project-write authority for recurring schedules                                              |
| `GET /api/v1/projects/:project_id/recurrence-series/:series_id`              | `get_recurrence_series`                                                                                              |
| `GET /api/v1/projects/:project_id/recurrence-series/:series_id/preview`      | `preview_recurrence_series`                                                                                          |
| `PATCH /api/v1/projects/:project_id/recurrence-series/:series_id`            | Excluded: human session project-write authority for recurring schedules                                              |
| `POST /api/v1/projects/:project_id/recurrence-series/:series_id/pause`       | Excluded: human session project-write authority for recurring schedules                                              |
| `POST /api/v1/projects/:project_id/recurrence-series/:series_id/resume`      | Excluded: human session project-write authority for recurring schedules                                              |
| `POST /api/v1/projects/:project_id/recurrence-series/:series_id/end`         | Excluded: human session project-write authority for recurring schedules                                              |
| `POST /api/v1/projects/:project_id/recurrence-series/:series_id/reauthorize` | Excluded: human session project-write authority for recurring schedules                                              |
| `GET /api/v1/projects/:project_id/templates`                                 | `list_project_templates`                                                                                             |
| `GET /api/v1/projects/:project_id/templates/:template_id`                    | `get_project_template`                                                                                               |
| `GET /api/v1/projects/:project_id/templates/:template_id/export`             | Excluded: standalone portable export is HTTP-only; the bounded detail payload is available as `get_project_template` |
| `POST /api/v1/projects/:project_id/templates/capture-task`                   | Excluded: human session project-write authority for template capture                                                 |
| `POST /api/v1/projects/:project_id/templates/capture-project`                | Excluded: human session project-write authority for template capture                                                 |
| `POST /api/v1/projects/:project_id/templates/import`                         | Excluded: human session project-write authority for standalone import                                                |
| `PATCH /api/v1/projects/:project_id/templates/:template_id`                  | Excluded: human session project-write authority for template metadata                                                |
| `POST /api/v1/projects/:project_id/templates/:template_id/archive`           | Excluded: human session project-write authority for template archive/restore                                         |
| `POST /api/v1/projects/:project_id/templates/:template_id/apply`             | Excluded: human session project-write authority for template application                                             |
| `GET /api/v1/projects/:project_id/calendar`                                  | Excluded: HTTP-only projection; `list_project_tasks` and `list_project_milestones` expose the same dates             |
| `GET /api/v1/projects/:project_id/timeline`                                  | Excluded: HTTP-only projection; the existing planning and dependency tools cover the same data                       |
| `GET /api/v1/projects/:project_id/milestones`                                | `list_project_milestones`                                                                                            |
| `POST /api/v1/projects/:project_id/milestones`                               | Excluded: human session project-write authority for milestone creation                                               |
| `GET /api/v1/projects/:project_id/milestones/:milestone_id`                  | `get_project_milestone`                                                                                              |
| `PATCH /api/v1/projects/:project_id/milestones/:milestone_id`                | Excluded: human session project-write authority for milestone metadata                                               |
| `POST /api/v1/projects/:project_id/milestones/:milestone_id/archive`         | Excluded: human session project-write authority for milestone archive/restore                                        |
| `GET /api/v1/tasks`                                                          | `list_project_tasks`, `list_assigned_tasks`, `list_milestone_tasks`                                                  |
| `GET /api/v1/tasks/ready`                                                    | `list_ready_tasks`                                                                                                   |
| `POST /api/v1/tasks`                                                         | `create_task`                                                                                                        |
| `GET /api/v1/tasks/:task_id`                                                 | `get_task`                                                                                                           |
| `GET /api/v1/tasks/:task_id/milestone`                                       | `get_task_milestone`                                                                                                 |
| `PUT /api/v1/tasks/:task_id/milestone`                                       | Excluded: human session task-write authority for milestone membership                                                |
| `GET /api/v1/tasks/:task_id/planning`                                        | Excluded: HTTP-only planning projection; `get_task` carries no authored estimate                                     |
| `PATCH /api/v1/tasks/:task_id/planning`                                      | Excluded: HTTP-only task-write authority for the optional effort estimate                                            |
| `PATCH /api/v1/tasks/:task_id`                                               | `update_task`                                                                                                        |
| `DELETE /api/v1/tasks/:task_id`                                              | `delete_task`                                                                                                        |
| `GET /api/v1/tasks/:task_id/dependencies`                                    | `list_task_dependencies`                                                                                             |
| `POST /api/v1/tasks/:task_id/dependencies`                                   | `add_task_dependency`                                                                                                |
| `DELETE /api/v1/tasks/:task_id/dependencies`                                 | `remove_task_dependency`                                                                                             |
| `PUT /api/v1/tasks/:task_id/blocker`                                         | `set_task_blocker`                                                                                                   |
| `DELETE /api/v1/tasks/:task_id/blocker`                                      | `clear_task_blocker`                                                                                                 |
| `POST /api/v1/tasks/:task_id/claim`                                          | `start_task`                                                                                                         |
| `POST /api/v1/tasks/:task_id/release`                                        | `release_task`                                                                                                       |
| `POST /api/v1/tasks/:task_id/complete` (`claimed`)                           | `complete_task`                                                                                                      |
| `POST /api/v1/tasks/:task_id/complete` (`grouping`)                          | `complete_grouping_task`                                                                                             |
| `POST /api/v1/tasks/:task_id/complete` (`quick`)                             | Excluded: human-only quick completion                                                                                |
| `POST /api/v1/tasks/:task_id/recover`                                        | Excluded: owner-only execution recovery                                                                              |
| `GET /api/v1/tasks/:task_id/review`                                          | `get_task_review`                                                                                                    |
| `GET /api/v1/tasks/:task_id/review/status`                                   | Excluded: human review eligibility projection; `get_task_review` returns the agent-facing review state               |
| `GET /api/v1/tasks/:task_id/review/history`                                  | `list_task_review_history`                                                                                           |
| `POST /api/v1/tasks/:task_id/review/submit`                                  | `submit_task_review`                                                                                                 |
| `POST /api/v1/tasks/:task_id/review/accept`                                  | Excluded: human session owner/maintainer review decision                                                             |
| `POST /api/v1/tasks/:task_id/review/changes`                                 | Excluded: human session owner/maintainer review decision                                                             |
| `POST /api/v1/tasks/:task_id/move`                                           | `move_task`                                                                                                          |
| `POST /api/v1/tasks/:task_id/restore`                                        | `restore_task`                                                                                                       |
| `POST /api/v1/tasks/:task_id/cancel`                                         | `cancel_task`                                                                                                        |
| `POST /api/v1/tasks/:task_id/reopen`                                         | `reopen_task`                                                                                                        |
| `GET /api/v1/projects/:project_id/questions`                                 | `list_questions`                                                                                                     |
| `POST /api/v1/projects/:project_id/questions`                                | `ask_question`                                                                                                       |
| `GET /api/v1/tasks/:task_id/questions`                                       | `list_questions`                                                                                                     |
| `POST /api/v1/tasks/:task_id/questions`                                      | `ask_question`                                                                                                       |
| `GET /api/v1/questions/:question_id`                                         | `get_question`                                                                                                       |
| `GET /api/v1/questions/:question_id/answers`                                 | `list_question_answers`                                                                                              |
| `POST /api/v1/questions/:question_id/answers`                                | `answer_question`                                                                                                    |
| `POST /api/v1/questions/:question_id/withdraw`                               | `withdraw_question`                                                                                                  |
| `POST /api/v1/questions/:question_id/reopen`                                 | `reopen_question`                                                                                                    |
| `POST /api/v1/questions/:question_id/reassign`                               | `reassign_question`                                                                                                  |
| `GET /api/v1/questions/:question_id/history`                                 | `list_question_history`                                                                                              |
| `GET /api/v1/projects/:project_id/question-recipients`                       | `list_project_question_recipients`                                                                                   |
| `GET /api/v1/projects/:project_id/inbox-preview`                             | Excluded: owner-only notification preview                                                                            |
| `POST /api/v1/tasks/:task_id/results`                                        | `save_result`                                                                                                        |
| `POST /api/v1/tasks/:task_id/handoff`                                        | `handoff`                                                                                                            |
| `GET /api/v1/tasks/:task_id/progress`                                        | `list_task_progress`                                                                                                 |
| `GET /api/v1/tasks/:task_id/comments`                                        | `list_comments`                                                                                                      |
| `POST /api/v1/tasks/:task_id/comments`                                       | `add_comment`                                                                                                        |
| `GET /api/v1/questions/:question_id/comments`                                | `list_comments`                                                                                                      |
| `POST /api/v1/questions/:question_id/comments`                               | `add_comment`                                                                                                        |
| `GET /api/v1/projects/:project_id/activity`                                  | `list_activity`                                                                                                      |
| `GET /api/v1/tasks/:task_id/activity`                                        | `list_activity`                                                                                                      |
| `GET /api/v1/projects/:project_id/ideas`                                     | `list_ideas`                                                                                                         |
| `POST /api/v1/projects/:project_id/ideas`                                    | `create_idea`                                                                                                        |
| `GET /api/v1/ideas/:idea_id`                                                 | `get_idea`                                                                                                           |
| `PATCH /api/v1/ideas/:idea_id`                                               | `update_idea`                                                                                                        |
| `DELETE /api/v1/ideas/:idea_id`                                              | `delete_idea`                                                                                                        |
| `POST /api/v1/ideas/:idea_id/restore`                                        | `restore_idea`                                                                                                       |
| `POST /api/v1/ideas/:idea_id/convert`                                        | `convert_idea`                                                                                                       |
| `GET /api/v1/preferences`                                                    | `get_preferences`                                                                                                    |
| `PATCH /api/v1/preferences`                                                  | `update_preferences`                                                                                                 |
| `GET /api/v1/projects/:project_id/view-preferences`                          | `get_project_view_preferences`                                                                                       |
| `PATCH /api/v1/projects/:project_id/view-preferences`                        | `update_project_view_preferences`                                                                                    |
| `GET /api/v1/projects/:project_id/labels`                                    | `list_project_labels`                                                                                                |
| `POST /api/v1/projects/:project_id/labels`                                   | `manage_project_label` (`action: "create"`)                                                                          |
| `PATCH /api/v1/projects/:project_id/labels/:label_id`                        | `manage_project_label` (`action: "update"`)                                                                          |
| `DELETE /api/v1/projects/:project_id/labels/:label_id`                       | `manage_project_label` (`action: "delete"`)                                                                          |
| `PUT /api/v1/tasks/:task_id/labels`                                          | `set_task_labels`                                                                                                    |
| `GET /api/v1/tasks/:task_id/links`                                           | `list_task_links`                                                                                                    |
| `POST /api/v1/tasks/:task_id/links`                                          | `manage_task_link` (`action: "add"`)                                                                                 |
| `DELETE /api/v1/tasks/:task_id/links/:link_id`                               | `manage_task_link` (`action: "remove"`)                                                                              |
| `POST /api/v1/tasks/:task_id/links/:link_id/sync`                            | Excluded: explicit on-demand external GitHub status check                                                            |
| `GET /api/v1/tasks/:task_id/references`                                      | `list_task_references`                                                                                               |
| `POST /api/v1/tasks/:task_id/references`                                     | `manage_task_reference` (`action: "add"`)                                                                            |
| `DELETE /api/v1/tasks/:task_id/references/:reference_id`                     | `manage_task_reference` (`action: "remove"`)                                                                         |
| `GET /api/v1/tasks/:task_id/submissions`                                     | `list_task_submissions`                                                                                              |
| `POST /api/v1/tasks/:task_id/submissions`                                    | `record_task_submission`                                                                                             |
| `GET /api/v1/tasks/:task_id/evidence`                                        | `list_task_evidence`                                                                                                 |
| `POST /api/v1/tasks/:task_id/evidence`                                       | `record_task_evidence`                                                                                               |
| `POST /api/v1/tasks/:task_id/evidence/observations`                          | `observe_task_evidence`                                                                                              |
| `POST /api/v1/tasks/:task_id/evidence/verifications`                         | Excluded: human-only local verification of another submission                                                        |
| `GET /api/v1/projects/:project_id/references`                                | `list_project_references`                                                                                            |
| `GET /api/v1/projects/:project_id/export`                                    | Excluded: owner-only bulk portability operation                                                                      |
| `POST /api/v1/projects/import`                                               | Excluded: owner-only bulk portability operation                                                                      |
| `POST /api/v1/projects/:project_id/import`                                   | Excluded: owner-only bulk portability operation                                                                      |
| `GET /api/v1/notifications`                                                  | Excluded: owner-only notification read                                                                               |
| `PUT /api/v1/notifications/:notification_id/read`                            | Excluded: owner-only notification read                                                                               |
| `GET /api/v1/notification-preferences`                                       | Excluded: owner-only notification read                                                                               |
| `PATCH /api/v1/notification-preferences/:channel`                            | Excluded: owner-only notification recipient binding                                                                  |
| `GET /api/v1/reminder-preferences`                                           | Excluded: human-only per-human reminder opt-in read                                                                  |
| `PATCH /api/v1/reminder-preferences`                                         | Excluded: human-only per-human reminder opt-in write                                                                 |
| `DELETE /api/v1/notification-preferences/:channel/binding`                   | Excluded: human self-service notification binding                                                                    |
| `POST /api/v1/notification-preferences/:channel/verify`                      | Excluded: human self-service notification binding                                                                    |
| `POST /api/v1/notification-preferences/:channel/verify/confirm`              | Excluded: human self-service notification binding                                                                    |
| `GET /api/v1/notification-deliveries`                                        | Excluded: owner-only delivery ledger                                                                                 |
| `POST /api/v1/notification-deliveries/:delivery_id/retry`                    | Excluded: owner-only delivery operation                                                                              |
| `GET /api/v1/webhooks`                                                       | Excluded: owner-only webhook and secret administration                                                               |
| `POST /api/v1/webhooks`                                                      | Excluded: owner-only webhook and secret administration                                                               |
| `PATCH /api/v1/webhooks/:webhook_id`                                         | Excluded: owner-only webhook and secret administration                                                               |
| `DELETE /api/v1/webhooks/:webhook_id`                                        | Excluded: owner-only webhook and secret administration                                                               |
| `POST /api/v1/webhooks/:webhook_id/rotate-secret`                            | Excluded: owner-only webhook and secret administration                                                               |
| `POST /api/v1/webhooks/:webhook_id/ping`                                     | Excluded: owner-only webhook and secret administration                                                               |
| `GET /api/v1/webhook-deliveries`                                             | Excluded: owner-only webhook and secret administration                                                               |
| `POST /api/v1/webhook-deliveries/:delivery_id/retry`                         | Excluded: owner-only webhook and secret administration                                                               |
| `GET /api/v1/openapi.json`                                                   | Excluded: contract document, not a domain command                                                                    |
| `GET /api/v1/health/live`                                                    | Excluded: operational liveness                                                                                       |
| `GET /api/v1/health/ready`                                                   | Excluded: operational readiness                                                                                      |

### Personal saved project views (excluded)

The five personal saved-view routes are browser-only per-principal state over
the existing project scope and are intentionally outside the agent adapter.

| HTTP command                                               | MCP tool / disposition                 |
| ---------------------------------------------------------- | -------------------------------------- |
| `GET /api/v1/projects/:project_id/saved-views`             | Excluded: personal browser saved views |
| `POST /api/v1/projects/:project_id/saved-views`            | Excluded: personal browser saved views |
| `GET /api/v1/projects/:project_id/saved-views/:view_id`    | Excluded: personal browser saved views |
| `PATCH /api/v1/projects/:project_id/saved-views/:view_id`  | Excluded: personal browser saved views |
| `DELETE /api/v1/projects/:project_id/saved-views/:view_id` | Excluded: personal browser saved views |

Agent administration routes are identity-authenticated at the HTTP boundary
but their domain functions require a live human workspace-owner session inside
the transaction. Agent principals are always forbidden, and project-domain access
does not confer administration. Token issuance is excluded because the raw value
is disclosed exactly once and must never be replayable through an agent tool.

`create_project` and `recover_task` are deliberately absent. Project creation
is limited to the workspace owner by `createProject`; owner recovery uses the
`taskCommand` permission against the active claim and is limited to the task
owner. Agent principals cannot perform either operation. Notification routes
are identity-authenticated but their domain functions require an active human
workspace owner, while agent memberships carry the `member` role. Exposing
them would add dead surface without changing rights.

To create a subtask, `create_task` accepts `parent_id` and `parent_version`
together. Use the current parent version from `get_task`. Ready selection
excludes groups. `move_task` preserves the contract rule that `position` and
`relative` are mutually exclusive, and that `parent_id: null` is paired with an
absent `parent_version`.

`list_activity` accepts either `project_id` or `task_id`, `handoff` accepts
optional structured `receipt` fields instead of a free-text note, and
`start_task` can acknowledge a prior handoff with `acknowledged_handoff_id`.

Ready reads exclude tasks with unsatisfied prerequisites or active manual
blockers. The project summary includes the unsatisfied prerequisite count and
indicates whether a manual blocker is active. `get_task` returns the blocker
reason. Dependency and blocker commands retain the task version, idempotency
key and claim fences enforced by the shared API. Dependencies are same-project
only: `add_task_dependency` and `remove_task_dependency` return
`409 conflict_cross_project_dependency` when the prerequisite belongs to another
readable project in the workspace and `404 not_found` otherwise.

Current task reads expose `origin_idea_id` for tasks converted from ideas.
Idea conversion returns the created task record.

`get_task` reads the current task unless the caller supplies the optional
`claim_generation` argument. With it, the tool reads the bounded historical
observation for exactly that past claim through the task-scoped route; without
it, the input, output shape and current-state semantics are unchanged. Locate a
real generation from the `active_claim.generation` that `get_task` and
`start_task` return, from a generation you saved earlier, or from the known
generation on task progress or completion; the submission contract does not
carry a claim generation. The historical read is scoped to the task and the
exact claim generation: a generation that never existed or belongs to another
task returns `404 not_found`, while every real scoped claim that has no
snapshot, including quick-completion and recovery generations, returns
`state: "legacy"`, and a captured claim returns its stored `schema_version`,
`captured_at`, `author_id`, `project_version`, `task_version` and `metadata`.
Current project version comes from `get_project` and the current task version
from the unparameterised `get_task`; the historical
`project_version`/`task_version` are the values at capture time and are never
substituted for legacy or missing records. Retained working rules and
acceptance criteria appear only in `text` when the caller is the original
claimant or a current authorized human owner/maintainer; every other reader
receives `text: {state: "restricted"}` with no content or sizes. `text.state`
is `captured`, `disabled`, `capacity` or `restricted`, and the response never
implies content when none was captured. `claim_generation` is read-only: it
never grants authority, reopens a task or changes the current record, and it
is not a policy control.

The project summary is the canonical `GET /api/v1/projects/:project_id/context`
read. It runs in one repeatable-read read-only transaction and reports a
single `freshness.as_of`, the shared per-section limit and preview budget.
Each collection supplies the returned count, a cheap total where available, a
truncation flag and a continuation when available. The context defaults to
five items per section and accepts up to ten. Other list tools accept up to 25
records per page. Read-only agents can see the allowed summary sections and
receive an explicit forbidden status for ready work. The HTTP context field
`ready_work` uses the same eligibility as the MCP `ready_tasks` projection
(`list_ready_tasks`), including the strict project description and acceptance
criteria rule. The summary provides
detail links for truncated authored text and long answers; answer bodies are
never silently dropped, and a truncated answer carries its revision and a
detail reference. Current versions come from the detailed reads before
mutation. See the route-to-tool matrix for the available operations and
owner-only exclusions.

A successful tool returns `{data,replayed}`. For reads and unkeyed PATCH,
`replayed` is null. Keyed writes use the caller's `idempotency_key`, including
on retry after an uncertain response. A historical result preserves its original
version and may differ from the current record. Read the current record before
a new action. Versions and generations are explicit tool parameters. The
adapter returns the stable API error and status as `{error:{code,status}}` with
MCP's error flag. Transport failures use adapter codes and a null status when
no HTTP status is available.

The API client fixes the origin in configuration, confines paths to `/api/v1`
and rejects redirects. It uses a 15-second timeout and a 4 MiB response limit.
Page through large collections with a smaller limit. The server writes JSON-RPC
over stdout. Startup diagnostics use stderr with no original secret, server
body or stack.

Tool annotations expose read and write effects to the host: `read` tools are
read-only, `write` tools use an explicit expected version, and `keyed-write`
tools also require the caller's idempotency key. Authentication, access checks,
claim fences and atomic writes remain in ArkeBraid. Owner-only recovery and
notification recipient binding are not exposed because the shared API denies
them for agent principals. ArkeBraid starts no agent processes on behalf of a
project.

## Verification

`pnpm check` includes transport and MCP registration tests. After building the
workspace, run `pnpm test:mcp` for an isolated production API and PostgreSQL
round trip through the actual stdio process. The test issues disposable named
credentials and removes its containers and data volume afterward.

The standard CI check uses the deterministic SDK client and Docker.
`pnpm test:mcp --pi` opts into a live model call with a private disposable
fixture. Set `ARKEBRAID_PI_MODEL` to an available model and optionally set
`ARKEBRAID_PI_BIN` to override the `pi` executable. To run Pi in an existing
Rex session, set `ARKEBRAID_REX_CLI` and `ARKEBRAID_REX_SESSION`.

Run `pnpm test:mcp-recovery` from an interactive terminal for the recovery
walkthrough. It requires the same model and an active Rex session, Docker, and
Playwright Chromium. The walkthrough creates disposable fixtures, launches Pi
for a handoff, records the owner’s browser answer, then asks you to type
`restart` before launching a fresh Pi instance. The optional
`ARKEBRAID_MCP_RECOVERY_OUTPUT` selects the parent directory for local screenshots
and the receipt.

The supported operator startup and recovery procedure — protected credentials,
Pi registration, scoped context interpretation, durable questions/handoff and
resume after losing a process or claim — is
[STARTUP_RECOVERY.md](STARTUP_RECOVERY.md).
