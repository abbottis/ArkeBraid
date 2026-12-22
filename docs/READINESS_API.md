# Task dependencies and readiness

An unfinished task may require another task in the same project or in another
project of the same workspace. The prerequisite satisfies the edge when its
lifecycle is `done` and it is live. Cancellation and recoverable trash leave the
edge unsatisfied. A writer can remove the edge explicitly, including when the
prerequisite is in trash.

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
`items` entry contains the two task IDs, its current counterpart as `task`,
the prerequisite's `satisfied` flag, and `cross_project`, which is true when the
counterpart belongs to another project. A readable counterpart also carries its
`project_id`, number, title, lifecycle, version and trashed state. A counterpart
in a project the caller cannot read is replaced by `{ id, redacted: true }` and
never exposes a title, number, status or project ID. The response supplies
`returned` and `next_cursor`. The cursor is bound to caller, workspace, project,
task and direction. A trashed prerequisite remains visible to an authorised
reader.

Writes require current project write access, a strong `If-Match`, an
`Idempotency-Key` and the existing CSRF/origin checks for sessions. They
return the Task with `ETag` and `Idempotency-Replayed`. The task must be live
and unfinished. Projects in the paused state allow planning changes.
A fresh add with a trashed prerequisite is rejected. The prerequisite version
is checked inside the same transaction as the dependent's version.

The prerequisite may belong to another project of the same workspace. The
caller needs at least `read` access on the prerequisite's source project and
current `write` access on the dependent's project. A readable cross-project
prerequisite is accepted. Unknown tasks, tasks in projects the caller cannot
read, and tasks in other workspaces remain `404 not_found`, so the write never
reveals that an inaccessible task exists.

A manual blocker is independent free text. It does not clear automatically when
another task completes and must be cleared explicitly with `DELETE /blocker`.

The service stores the server-derived author and timestamps. Replacing a
blocker clears its earlier row and inserts a new row in one transaction.
The same idempotency intent returns the original Task after current access
checks. A different intent needs a new key. Project permissions, optimistic
checks and audit apply to both operations.

## Cross-project dependencies

A dependency may cross a project boundary inside the same workspace when the
caller can read the source project and write the dependent's project. The
service then operates on both projects under the canonical
`arkebraid:project:<uuid>` advisory locks, acquired in ascending UUID order so
concurrent cross-project writes cannot deadlock. Current credentials, active
principal, membership, session generation and project permissions are
re-checked inside that locked transaction, with a final wall-clock expiry check
before commit.

Cycle detection is workspace-wide. `checkDependencyCycle` and `checkWaitCycle`
follow dependency edges across every project in the workspace, so an edge that
leaves the dependent's project cannot close a cycle unnoticed. A rejected write
rolls back with `conflict_dependency_cycle`.

Archived projects stay immutable. A state change on an upstream task, such as
completion, reopen, trash or restore, does not mutate an archived downstream
project; the edge keeps its stored evaluation and the archived project's tasks
and versions are left untouched.

Project exports separate the two edge kinds: same-project edges stay in
`dependencies`, while cross-project edges are emitted in `external_dependencies`.
A project-scoped import does not re-link `external_dependencies`; it reports
them as warnings instead.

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
acceptance criteria. The same rule applies to `GET /tasks/ready`: in a strict
project a candidate is eligible only when its description and acceptance
criteria satisfy the current policy, so the queue and the claim check share one
rule. Advisory and legacy defaults are unchanged, and existing claims, saved
progress, handoff and release remain available.

Strict mode changes the `GET /tasks/ready` result set, not its wire contract.
Existing clients keep the same route, query parameters, cursor, ordering,
`eligible_flat_leaf` scope and task shape; a strict project simply omits
candidates that lack a required nonblank description or acceptance criteria.
Excluded tasks remain visible in ordinary task lists, planning views and task
reads, together with their `readiness` diagnostics. MCP clients see the same
membership through `ready_tasks`, and the HTTP project context exposes it as
`ready_work`. No new flag, route or claim gate is introduced. Because rollout
can change which tasks are eligible, an existing Strict consumer should restart
paging from the first page after upgrading: the wire contract is unchanged, but
a cursor captured before the change may not line up with later pages.

`GET /tasks/ready` filters before pagination. Eligible leaves require an active
project, an advanceable task version, no active claim, no blocker and, in a
strict project, a nonblank value for each required description or acceptance
criteria field. Ordering is priority, position, exact creation timestamp and
ID across all selection reasons. The `eligible_flat_leaf` scope identifies this
queue.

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

Self-dependency and pure dependency cycles are rejected, including cycles that
span multiple projects in the workspace. The active wait graph also includes an
edge from a group to each live unfinished direct child.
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
