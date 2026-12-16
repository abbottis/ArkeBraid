# Task dependencies and readiness

An unfinished task may require another task in the same project. The
prerequisite satisfies the edge when its lifecycle is `done` and it is live.
Cancellation and recoverable trash leave the edge unsatisfied. A writer can
remove the edge explicitly, including when the prerequisite is in trash.

## Dependency and blocker commands

All routes are relative to `/api/v1/tasks/{task_id}`.

| Method and path        | Body or options                                          | Result                                                                        |
| ---------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /dependencies`    | `direction=prerequisites\|dependents`, `limit`, `cursor` | Scoped counterparts ordered by ID, with satisfaction state and a continuation |
| `POST /dependencies`   | `{prerequisite_task_id, prerequisite_version}`           | Add the prerequisite                                                          |
| `DELETE /dependencies` | `{prerequisite_task_id, prerequisite_version}`           | Remove the existing edge                                                      |
| `PUT /blocker`         | `{reason}`, nonblank, at most 1,000 Unicode code points  | Set or replace the active manual blocker                                      |
| `DELETE /blocker`      | Empty object or absent body                              | Clear the active blocker and retain history                                   |

Dependency reads require current project read access. Their default direction
is `prerequisites`, with a default page of 25 and a maximum of 100. Each
`items` entry contains the two task IDs, its current counterpart as `task`
and the prerequisite's `satisfied` flag. The response supplies `returned`
and `next_cursor`. The cursor is bound to caller, workspace, project, task
and direction. A trashed prerequisite remains visible to an authorised reader.

Writes require current project write access, a strong `If-Match`, an
`Idempotency-Key` and the existing CSRF/origin checks for sessions. They
return the Task with `ETag` and `Idempotency-Replayed`. The task must be live
and unfinished. Projects in the paused state allow planning changes.
A fresh add with a trashed prerequisite is rejected. The prerequisite version
is checked inside the same transaction as the dependent's version.

Both the dependent task and the prerequisite must belong to the same project.
Linking or removing an edge against a task in another project of the same
workspace that the caller can read returns
`409 conflict_cross_project_dependency`. Unknown tasks, tasks in projects the
caller cannot read, and tasks in other workspaces remain `404 not_found`, so
the conflict response never reveals that an inaccessible task exists.

A manual blocker is independent free text. It does not clear automatically when
another task completes and must be cleared explicitly with `DELETE /blocker`.

The service stores the server-derived author and timestamps. Replacing a
blocker clears its earlier row and inserts a new row in one transaction.
The same idempotency intent returns the original Task after current access
checks. A different intent needs a new key. Project permissions, optimistic
checks and audit apply to both operations.

## Derived readiness

Task reads expose `blocking_prerequisite_count`, the nullable active
`manual_blocker` and the existing `blocking_question_count`. Clearing one
source does not change the others. These blockers apply to the named task.
Hierarchy and sibling order carry no implicit prerequisites.

Task reads also expose `readiness`: `{ready_for_handoff, policy_mode, missing}`.
`missing` is the ordered list of unmet requirements: `project_inactive`,
`not_leaf`, `blocking_question`, `blocking_prerequisite`, `manual_blocker`,
`description` and `acceptance_criteria`. `ready_for_handoff` is true exactly when
`missing` is empty, and `policy_mode` mirrors the project policy. The projection
is derived from the task, its blockers and the current project policy.

Projects carry `readiness_policy`: `{mode, require_description,
require_acceptance_criteria}`. Creation defaults to
`{mode: "advisory", require_description: true, require_acceptance_criteria:
false}`, project reads return the stored value, and `PATCH` accepts the same
strict object. `advisory` reports gaps without changing eligibility or commands.
`strict` is an explicit opt-in: a new claim is rejected with
`409 not_ready_for_handoff` when the task lacks a required description or
acceptance criteria. Strict mode does not alter `GET /tasks/ready` eligibility,
and existing claims, saved progress, handoff and release remain available.

`GET /tasks/ready` filters before pagination. Eligible leaves require an active
project, an advanceable task version, no active claim and no blocker. Ordering
is priority, position, exact creation timestamp and ID across all selection
reasons. The `eligible_flat_leaf` scope identifies this queue.

| Eligible assignment or pool                                                                                                 | Selection reason   |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Open work assigned to the caller                                                                                            | `assigned_open`    |
| Unclaimed `in_progress` work assigned to the caller                                                                         | `assigned_resume`  |
| Unassigned open work and a human owner session                                                                              | `human_unassigned` |
| Unassigned open work and an agent with both `task.pull_enabled` and the current write grant's `project_access.pull_enabled` | `agent_pull`       |

Ready reads and claims require current write authority through the owner session
or a project write grant. A read grant receives 403 and an inaccessible project
receives 404. Agent pull permission is scoped
to the selected project. Directly assigned work is available to its writer
regardless of either pull flag. A task assigned to someone else stays outside
the caller's queue. Claim acquisition rechecks these rules under the project
lock, even when the task version has stayed the same since the ready read.

Two agents can see the same pull candidate. If they claim concurrently,
exactly one gets an active generation and the assignment in the same
transaction. The other receives `409 conflict_existing_claim`. Releasing
preserves the winner's assignment. A writer can deliberately reassign
unclaimed work with a current task version. The audit records the old and new
assignee and any changed task pull flag. This planning write creates no claim.

Claim and all forms of completion recheck under the project lock. Manual and
prerequisite blockers return `blocked_manual` or `blocked_prerequisite` (409).
A valid execution can still save progress, hand off or release after acquiring
a blocker. Adding or removing an edge advances both endpoint versions. A
change in prerequisite satisfaction advances all affected direct dependents,
including when a completed prerequisite is reopened, trashed or restored.

## Cycle and race handling

Self-dependency and pure dependency cycles are rejected. The active wait graph
also includes an edge from a group to each live unfinished direct child.
The service checks whether an added dependency, hierarchy move, reopen or
restore would close a cycle. A rejected write rolls back with
`conflict_dependency_cycle`. A fresh duplicate edge returns
`conflict_dependency_exists`. Cancelling an unclaimed task can proceed
despite blockers, subject to the existing child rules.

If an added manual blocker or unsatisfied prerequisite wins the lock before
completion, it prevents completion without clearing the current claim.
If completion wins, the competing addition finds a terminal task and is
rejected. For these new blockers an otherwise valid completion returns the
current blocker even if the prerequisite or blocker write advanced its
expected version. Existing question-only stale-version behaviour is preserved.

Run `pnpm test:execution` for dependency checks and `pnpm test:mcp` for agent pull verification.
