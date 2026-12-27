# Task execution and grouping completion

Execution commands claim work, release a claim, complete a task or explicitly
recover a claim as the owner. The API and browser share these domain
transactions. A claim reserves a saved execution generation for a participant.
Assignment records responsibility. A claim does not control an agent process or
isolate a Git worktree.

A claim generation is a holder-bound fence over claim-scoped writes to a task —
progress, handoff, release and claimed completion. It is not a process identity,
not proof of process liveness and not a separate credential. Sessions that use
the same credential are the same principal and can act on its current generation
with that principal's applicable rights. Two operating patterns are permitted:
a parent that is the sole ArkeBraid writer, whose workers have no writer access
and return findings through their harness; or independently accountable named
agents, each with a distinct, correctly scoped credential. Do not share or
inherit a parent's writer credential. Workers without write access do not claim,
report progress or complete on the parent's behalf. Prompts and MCP profile
visibility do not enforce server authorization; the API enforces permissions
for the authenticated principal.

[Questions and progress](QUESTIONS_API.md) allow claimed work to save progress
or hand off after a blocker appears. Open blocking questions exclude ready
work and prevent start or completion. [Prerequisites and manual
blockers](READINESS_API.md) participate in the same checks. Task reads expose
`blocking_question_count`, and linked question changes bump the task version.
Grouping tasks use a separate claim-free completion path.

## Command contract

All routes are `POST /api/v1/tasks/{task_id}/…`. They require project write
access, a current strong quoted `If-Match` and an `Idempotency-Key` with the
[existing 24-hour contract](CORE_API.md#retry-sensitive-commands). Responses are
`200 Task` with `ETag` and `Idempotency-Replayed: true|false`. Cookie mutations
also require the existing CSRF/origin checks. Actors and project containment
come from current authentication and the stored task, never body fields.

| Suffix     | Strict JSON body                                                             | Effect                                                                                                            |
| ---------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `claim`    | `{}` or `{acknowledged_handoff_id?}`; an absent body also normalises to `{}` | Acquire a fresh generation, assign permitted unassigned work, set `in_progress`, optionally acknowledge a handoff |
| `release`  | `{generation}`                                                               | Close the caller's current generation; preserve assignment and `in_progress`                                      |
| `complete` | `{mode:"claimed", generation, result?}`                                      | Complete the caller's current generation and store its result atomically                                          |
| `complete` | `{mode:"quick", result?}`                                                    | Human-only atomic assign, claim and completion for own/unassigned eligible work                                   |
| `complete` | `{mode:"grouping", result?}`                                                 | Finish a group after its live children are closed or moved, retaining assignment                                  |
| `recover`  | `{action:"release", generation, reason}`                                     | Owner-only invalidation; preserve assignment and unfinished state                                                 |
| `recover`  | `{action:"start", generation:UUID\|null, reason}`                            | Explicit owner takeover with a fresh generation assigned to the owner                                             |
| `recover`  | `{action:"complete", generation:UUID\|null, reason, result?}`                | Explicit owner takeover and completion in one transaction                                                         |

`generation` is a UUID. Recovery's explicit `null` means that the caller expects
no active execution; it fails if another execution has appeared. Release always
requires an existing generation. Unknown fields, including supplied actors,
versions, project selectors or recovery flags on other commands, fail validation.
The normal human Start button calls `claim`; there is no duplicate `/start` route.

`claim` accepts an optional `acknowledged_handoff_id` UUID. Inside the claim
transaction it is validated against `task_progress` for the same workspace,
project and task with `kind = 'handoff'`; an unknown, foreign or non-handoff ID
fails with `400 validation_failed`. The accepted ID is recorded in the
`task_claimed` audit metadata and projected on the new claim as
`active_claim.acknowledged_handoff_id`; omitting it leaves the claim without an
acknowledgement.

Results default to empty and accept at most 20,000 Unicode code points. Recovery
requires a nonblank reason of at most 1,000 code points. Supported Unicode,
whitespace and authored text remain unchanged; NUL and unpaired surrogates are
rejected. Limits use the pinned Zod version’s Unicode code-point semantics,
aligned with PostgreSQL character length. API fields, modes and machine error codes remain English.

## Selection and transitions

A new claim requires an active project, a live leaf without an active claim, and
either an open task or the caller's own unclaimed `in_progress` task. Work
assigned to someone else is never acquired by a normal command. A human can
explicitly self-assign unassigned open work without enabling a pull pool. An
agent needs both `task.pull_enabled` and its current write ACL's
`project_access.pull_enabled` to acquire unassigned open work.

Every successful external action increments the task version once, including
quick completion and owner recovery's combined internal steps. Each acquisition
gets a fresh UUID. Release invalidates the old generation and leaves unfinished
work resumable; completion closes it, sets `done` and stores its result in the
same transaction. An agent must claim first. Human quick completion rejects
foreign assigned/claimed work; an already held own claim uses claimed completion.

Grouping completion is an organisational action available to project writers.
It requires a current version, an active project, at least one live child,
zero unfinished live children and zero open blockers on the group. It stores
an attributed result with a null generation and preserves assignment. Claim,
quick completion and owner execution return `task_grouping` for a group.
Use [cancel or reopen](CORE_API.md#hierarchy-commands) for other lifecycle changes.

When the project's [review policy](REVIEW_API.md) is `review`, completion instead
submits an immutable review request. The task stays `in_progress` with no active
claim until a human owner or maintainer accepts it or requests changes. While a
request is pending, the sibling transitions listed in the review guide (PATCH,
cancel/reopen, trash/restore, move, dependency/blocker writes and child
topology changes) are refused with `review_required`, and the Ready selector
skips the task. Pausing and resuming stay available and only bump the task ETag,
so the decision is made with the fresh `If-Match`.

Owner recovery is a distinct command with current owner authority, expected
version, expected generation or explicit absence, and a reason. It invalidates
the previous generation before acting. Start/complete assign to the actual owner
and create a fresh generation; release preserves responsibility. It does not
implicitly reopen terminal work or enable unreleased cancel/trash transitions.

Paused projects permit release and planning, but reject new execution and
completion. Archived projects reject new writes. Historical idempotent outcomes
remain replayable after current access checks. See the [project lifecycle actions](CORE_API.md#project-lifecycle).

Ordinary PATCH cannot write lifecycle, claim, generation, actor or audit fields.
Descriptive planning edits remain possible with normal versions. An active
claim rejects actual assignee/pull changes; after release, an unclaimed
`in_progress` task may be deliberately reassigned without creating a claim.
A changed assignment or pull flag records its previous and new values in the
same attributed `task_updated` audit event as the task version change.
Terminal assignment changes remain closed. Trash rejects active claims,
unfinished `in_progress` work and tasks with live children.

## Current-state reads

Every Task response now includes:

- `active_claim`: null or `{generation, principal_id, principal:{id,kind,display_name}, acquired_at, last_progress_at, acknowledged_handoff_id}`.
  `acquired_at` is the claim start. `last_progress_at` is the creation time of
  the latest saved result or handoff progress for that generation; it is null
  until the first `POST /results` or `POST /handoff` and is preserved on the
  released claim row after a handoff release. `acknowledged_handoff_id` is the
  handoff progress ID the claim acknowledged, or null.
- `completion`: null or the latest `{id, generation, author_id, result, created_at}`
  for a currently done task. The generation is null for grouping completion.
  Reopening preserves prior completion rows while clearing the current projection.

Generation values are bound to the authenticated holder — the principal, not a
process — and are not access credentials. A generation does not prove that a
process is alive. Knowing a foreign generation does not authorise release or
completion. Browser controls show participant names and ordinary actions rather
than technical generation IDs. Older cached task responses without these fields still parse with both defaulting
to null.

`GET /tasks/ready` now returns `scope: eligible_flat_leaf` and a
`selection_reason` per task: `assigned_open`, `assigned_resume`,
`human_unassigned` or `agent_pull`. Grouping tasks, active claims and ineligible records are
excluded in SQL before ordering/limit. Paused/archived projects return no
candidates. Ordering remains priority, position, exact creation timestamp and ID.
The unsigned cursor binds caller/workspace/project/query; current domain access
checks and independent SQL containment remain authoritative. It reserves no work
and cannot guarantee that a later claim will succeed.
See the [pull and readiness matrix](READINESS_API.md#derived-readiness).

### Historical claim context

`GET /api/v1/tasks/:task_id/claim-context/:generation` (`task:read`) returns the
bounded snapshot captured for exactly one past claim. It is not a current read
and never substitutes current content for a historical value. A nonexistent
generation or one belonging to another task returns `404 not_found`; every real
scoped claim without a snapshot returns `state: "legacy"`, including
quick-completion and recovery generations. A captured claim returns its stored
`schema_version`, `captured_at`, `author_id`, `project_version`, `task_version`,
`metadata` and a `text` state of `captured`, `disabled`, `capacity` or
`restricted`. Retained working rules and acceptance criteria are visible only to
the original claimant with current task access, or to a current active human
workspace owner or maintainer of that project; every other reader receives
`restricted` with no content and no sizes. The current project version comes
from `GET /projects/:project_id` and the current task version from a plain
`GET /tasks/:task_id`. See [context snapshots](CONTEXT_SNAPSHOTS.md).

## Concurrency, retries and audit

Execution commands use the same canonical project advisory lock and credential →
principal → membership → session fences as the core. The decisive state,
version and generation checks occur after locking, with final wall-clock proof
validation before commit. One active claim per task is additionally enforced by
a partial unique index. A concurrent acquisition loser gets
`conflict_existing_claim`, including when the winner also advanced the version.
When the first child wins the project lock, a competing claim gets
`task_grouping`. When the claim wins, child creation gets
`conflict_existing_claim`. Child changes advance the affected parent versions.

Current credentials, session generation, membership and project rights are
checked before replay. The canonical intent includes task/project, submitted
version and parsed body. A live key with changed intent returns
`idempotency_conflict`; the same intent returns its original historical response
even after another version, release, completion or recovery. Replay performs no
new action. An old generation in that historical response still fails on a new
mutation. Expired keys may start a new operation. Final proof checks also run
on replay, including after database lock waits.

Claim/history changes, task version/state, completion result, attributed audit
and idempotency response commit or roll back together. Events are
`task_claimed`, `task_released`, `task_completed` and `task_recovered`. Ordinary
audit metadata contains IDs, generations, versions and action/mode/selection.
An explicit owner recovery reason is the narrow authored-text exception: it is
retained with the actual actor and invalidated/new generations in the append-only
log. This preserves every intervention if a recovered claim is itself later
invalidated for another reason. Completion results and ordinary task content do
not enter audit metadata.

## Errors and persistence

Existing authentication/access/validation errors retain their status and generic
messages. New execution conflicts use HTTP 409: `project_paused`,
`conflict_existing_claim`, `conflict_foreign_claim`, `claim_required` and
`claim_invalid_generation`. Collaboration, hierarchy and readiness also use
`blocked_question`, `blocked_manual`, `blocked_prerequisite`, `task_grouping`,
`not_ready_for_handoff`, `conflict_open_children` and `conflict_hierarchy`.
A project with `readiness_policy.mode = 'strict'` rejects a new claim whose task
is missing a required description or acceptance criteria with
`409 not_ready_for_handoff`; `advisory` projects still allow the claim. The
same rule filters `GET /tasks/ready` in a strict project, while quick
completion, existing claims, saved progress, handoff and release keep their
existing paths.
Stale conditional versions use
`conflict_stale_version`; archived/trashed/terminal boundaries keep their
existing codes. Agent quick mode and non-owner recovery return 403. Stale or
foreign generations cannot act even when the submitted task version is current.
[Review](REVIEW_API.md) adds `review_required` (a pending request refused a
sibling transition or child change) and `review_stale_criterion` (the
acceptance criterion changed since submission); both use 409.

Scoped foreign keys bind claims and completion results to the same workspace,
project, task and generation. Grouping results have a null generation and
retain task and author references. Each non-null generation permits one
completion result.

Verification commands:

```bash
pnpm check
pnpm test:core
pnpm test:execution
pnpm test:questions
pnpm test:interface
pnpm test:runtime
```

The execution suite uses real PostgreSQL and production HTTP for races,
generation/actor/version fences, current access before replay, expiry during
locks/commit, strict input, durable results/reasons and rollback. See the
[runtime guide](RUNTIME.md) for the migration and recovery rehearsal.

## Evidence is not completion

A result submission and a verification are evidence records, not completions. They
do not claim a task, do not release a claim, do not change `lifecycle` and do not
increment the task version, so a task with submissions and verified evidence can
still be open and still be completed through the ordinary `complete` route. A
verification attests that a submission meets a criterion; it never completes the
task and never grants release or approval authority. See
[Evidence API](EVIDENCE_API.md).
