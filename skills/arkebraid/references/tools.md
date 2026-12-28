# Tool contracts

All calls go through the existing ArkeBraid stdio MCP adapter. The adapter
exposes tools and three resource templates. The complete route-to-tool matrix is in
`docs/MCP_ADAPTER.md`. This reference covers the tools used by the skill
workflow. Parameter names and error codes are the API's actual contracts.

## Tool profiles

`ARKEBRAID_MCP_PROFILE` selects the registered tool surface. `core` exposes 32
execution, clarification and PR-link tools and is the recommended worker
default. `planning` exposes 77 tools, adding workspace and project discovery,
whole-project task listing, task planning, triage, comments, ideas and labels.
`full` exposes all 83 tools, adding project settings, lifecycle and preferences;
it is the fallback default in `0.x` when the variable is unset. Tools outside
the selected profile are absent from discovery rather than denied at call time.

## Envelope

- Success: `{ "data": ... }` or `{ "data": ..., "replayed": true }` for a
  repeated idempotency key with the same intent.
- Failure: `{ "error": { "code": "...", "status": 400 } }`. Transport failures
  use an adapter code with `status: null`.
- The caller must preserve `code` and `status` when reporting a failure.

## Identity, project and context

| Tool                  | Parameters                                           | Use                                                                                                                                      |
| --------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `get_me`              | `{}`                                                 | Caller principal. First call of the connection check.                                                                                    |
| `get_project`         | `{ project_id }`                                     | Project existence and caller access.                                                                                                     |
| `get_project_context` | `{ project_id, limit?: 1..10 = 5, handoff_cursor? }` | Scoped summary: `identity.principal`, `ready_tasks.status`, assigned work, questions, handoffs. Read-only; never acknowledges or claims. |
| `list_ready_tasks`    | `{ project_id, limit?: 1..25 = 10, cursor? }`        | Eligible flat leaf queue in `scope: "eligible_flat_leaf"`.                                                                               |
| `list_assigned_tasks` | `{ project_id, limit?, cursor?, lifecycle? }`        | Caller's assigned tasks.                                                                                                                 |
| `list_projects`       | `{ limit?, cursor? }`                                | Discover accessible projects.                                                                                                            |
| `search_workspace`    | `{ q, limit?, cursor? }`                             | Search accessible workspace content.                                                                                                     |

## Reading one task

| Tool                    | Parameters                                    | Use                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_task`              | `{ task_id, claim_generation? }`              | Current `version`, `active_claim`, lifecycle, blocking counts. Re-read before every write. An optional `claim_generation` reads one past claim's bounded snapshot instead (see recovery). |
| `get_question`          | `{ question_id }`                             | Question `state`, `version`, `answer_revision`, current answer.                                                                                                                           |
| `list_question_answers` | `{ question_id, limit?, cursor? }`            | Answer history.                                                                                                                                                                           |
| `list_task_progress`    | `{ task_id, limit?, cursor? }`                | Progress and handoff records.                                                                                                                                                             |
| `list_task_links`       | `{ task_id }`                                 | External GitHub pull request and commit links recorded on the task. Informational only.                                                                                                   |
| `list_comments`         | `{ task_id \| question_id, limit?, cursor? }` | Comments; supply exactly one of `task_id` or `question_id`.                                                                                                                               |
| `list_activity`         | `{ project_id \| task_id, limit?, cursor? }`  | Project or task activity; supply exactly one of `project_id` or `task_id`.                                                                                                                |

## Claim, write and complete

| Tool            | Parameters                                                                                                                                                                                                       | Use                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start_task`    | `{ task_id, expected_version, idempotency_key, acknowledged_handoff_id? }`                                                                                                                                       | Claim. Returns the claim `generation` and a bumped `version`. `acknowledged_handoff_id` acknowledges a prior handoff progress record.                        |
| `save_result`   | `{ task_id, generation, expected_version, idempotency_key, result }`                                                                                                                                             | Atomic progress record. `result` is a string of 1..20000 characters.                                                                                         |
| `handoff`       | `{ task_id, generation, expected_version, idempotency_key, note, release?: true, question?: { addressee_id, text, blocking?: true }, receipt?: { summary?, open_items?, blockers?, suggested_next_actor_id? } }` | Progress plus optional blocking question plus optional release. `release` defaults to `true`; `note` is required unless a question or `receipt` is supplied. |
| `release_task`  | `{ task_id, generation, expected_version, idempotency_key }`                                                                                                                                                     | Release the claim and invalidate the generation.                                                                                                             |
| `complete_task` | `{ task_id, generation?, expected_version, idempotency_key, result? }`                                                                                                                                           | Complete. `generation` is required for a claimed task; `result` is a string.                                                                                 |
| `update_task`   | `{ task_id, expected_version, patch }`                                                                                                                                                                           | Planning edits only when the owner requests or delegates them. `patch` is the API task patch; this tool takes no idempotency key.                            |

The `result` payloads and the full tool set are defined by the API contracts;
do not invent fields. `idempotency_key` is scoped to caller, operation and
payload for 24 hours. Reusing a key with a different intent returns
`idempotency_conflict`.

## Planning and links

| Tool               | Parameters                                                                                  | Use                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manage_task_link` | `{ task_id, action: 'add' \| 'remove', expected_version, idempotency_key, ref?, link_id? }` | Add or remove an external GitHub pull request or commit link on a task. `ref` is required for `add`, `link_id` for `remove`. Bumps `version`; informational only and never affects claims or readiness. |

## Decisions

| Tool               | Parameters                                                       | Use                                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_decisions`   | `{ project_id, limit?, cursor?, state? }`                        | Bounded project decision list. `state` is `proposed`, `accepted`, `rejected` or `superseded`.                                                                       |
| `get_decision`     | `{ project_id, decision_id }`                                    | Decision detail with its current revision, origin and task links.                                                                                                   |
| `propose_decision` | `{ project_id, title, body?, origin?, links?, idempotency_key }` | Create a `proposed` decision. `origin` is `prose` (default), `question` or `answer`; an answer origin names the question and answer revision. `links` are task ids. |

Accept, reject and supersede are **not** exposed to agents. They need a human
workspace owner or project maintainer, rechecked inside the project-locked
transaction and again before an idempotent replay. An agent with project write
access may propose and may revise its own `proposed` decision; it can never bind
one. Decisions are read-only observations for an agent: they never imply a
claim, a completion or a write. The full decision surface is in
[DECISIONS_API.md](../../../docs/DECISIONS_API.md).

## Connection check mapping

| Observation                                    | Meaning                                            | Next step                                                                         |
| ---------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| Server or tool absent from discovery           | Setup gap: adapter not registered or wrong command | Check `pi mcp list` / `codex mcp list` and the registration in [setup](setup.md). |
| Transport error, `status: null`                | Unreachable adapter or wrong `ARKEBRAID_API_URL`   | Check the adapter process and URL.                                                |
| `401 unauthenticated`                          | Missing or invalid token                           | Check `ARKEBRAID_API_TOKEN` and registration.                                     |
| `404 not_found` or `403 forbidden`             | No project access                                  | Ask the owner to grant project access.                                            |
| `ready_tasks.status: "forbidden"`              | Connected but not allowed to pull                  | Access is denied; do not treat as an empty queue.                                 |
| `ready_tasks.status: "available"`, `tasks: []` | Empty ready queue                                  | Report no eligible work; change nothing.                                          |
| `start_task` success                           | Successful claim                                   | Keep `generation` and the new `version`.                                          |

## Common error codes

`validation_failed` (400), `unauthenticated` (401), `forbidden` (403),
`not_found` (404), `rate_limited` (429), `service_unavailable` (503),
`conflict_stale_version` (409), `conflict_existing_claim` (409),
`conflict_foreign_claim` (409), `claim_required` (409),
`claim_invalid_generation` (409), `idempotency_conflict` (409),
`conflict_dependency_cycle` (409), `conflict_dependency_exists` (409),
`conflict_cross_project_dependency` (409), `conflict_link_exists` (409),
`blocked_question`,
`blocked_prerequisite`, `blocked_manual`, `project_paused`,
`project_archived`. Dependencies are same-project only: `add_task_dependency`
and `remove_task_dependency` return `409 conflict_cross_project_dependency`
when the prerequisite belongs to another readable project in the workspace and
`404 not_found` otherwise. The adapter returns the API code and status
unchanged.
