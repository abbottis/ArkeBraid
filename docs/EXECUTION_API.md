# Task execution and grouping completion

P2.2 adds claim, release, completion and explicit owner recovery to the
[project/task core](CORE_API.md). The API and browser share these domain
transactions. A claim reserves a saved execution generation for a participant;
assignment remains responsibility. It does not report whether a process is
online, stop an external process or isolate a Git worktree.

P2.3 adds [questions, intermediate results
and atomic handoff](QUESTIONS_API.md). Open blocking questions now exclude ready
work and reject Start/Done, including owner start/complete; newly blocked claims
can still save progress, hand off or release. Task reads expose
`blocking_question_count`, and linked question changes bump the task version.
P3.1 adds direct child counts and claim-free grouping completion.
P3.2 enforces [prerequisites and manual blockers](READINESS_API.md) alongside
question blockers.

## Command contract

All routes are `POST /api/v1/tasks/{task_id}/…`. They require project write
access, a current strong quoted `If-Match` and an `Idempotency-Key` with the
[existing 24-hour contract](CORE_API.md#retry-sensitive-commands). Responses are
`200 Task` with `ETag` and `Idempotency-Replayed: true|false`. Cookie mutations
also require the existing CSRF/origin checks. Actors and project containment
come from current authentication and the stored task, never body fields.

| Suffix     | Strict JSON body                                              | Effect                                                                           |
| ---------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `claim`    | `{}`; an absent body also normalises to `{}`                  | Acquire a fresh generation, assign permitted unassigned work, set `in_progress`  |
| `release`  | `{generation}`                                                | Close the caller's current generation; preserve assignment and `in_progress`     |
| `complete` | `{mode:"claimed", generation, result?}`                       | Complete the caller's current generation and store its result atomically         |
| `complete` | `{mode:"quick", result?}`                                     | Human-only atomic assign, claim and completion for own/unassigned eligible work  |
| `complete` | `{mode:"grouping", result?}`                                  | Finish a group after its live children are closed or moved, retaining assignment |
| `recover`  | `{action:"release", generation, reason}`                      | Owner-only invalidation; preserve assignment and unfinished state                |
| `recover`  | `{action:"start", generation:UUID\|null, reason}`             | Explicit owner takeover with a fresh generation assigned to the owner            |
| `recover`  | `{action:"complete", generation:UUID\|null, reason, result?}` | Explicit owner takeover and completion in one transaction                        |

`generation` is a UUID. Recovery's explicit `null` means that the caller expects
no active execution; it fails if another execution has appeared. Release always
requires an existing generation. Unknown fields, including supplied actors,
versions, project selectors or recovery flags on other commands, fail validation.
The normal human Start button calls `claim`; there is no duplicate `/start` route.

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

Owner recovery is a distinct command with current owner authority, expected
version, expected generation or explicit absence, and a reason. It invalidates
the previous generation before acting. Start/complete assign to the actual owner
and create a fresh generation; release preserves responsibility. It does not
implicitly reopen terminal work or enable unreleased cancel/trash transitions.

Paused projects permit release and planning, but reject new execution and
completion. Archived projects reject new writes. Historical idempotent outcomes
remain replayable after current access checks. The lifecycle routes themselves
remain P3.4; these states are exercised by private integration fixtures.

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

- `active_claim`: null or `{generation, principal_id, principal:{id,kind,display_name}, acquired_at}`.
- `completion`: null or the latest `{id, generation, author_id, result, created_at}`
  for a currently done task. The generation is null for grouping completion.
  Reopening preserves prior completion rows while clearing the current projection.

Generation values are bound to the authenticated holder and are not access
credentials. Knowing a foreign generation does not authorise release or
completion. Browser controls show participant names and ordinary actions rather
than technical generation IDs. Historical P2.1 cached Task projections still
parse with both new fields defaulting to null.

`GET /tasks/ready` now returns `scope: eligible_flat_leaf` and a
`selection_reason` per task: `assigned_open`, `assigned_resume`,
`human_unassigned` or `agent_pull`. Grouping tasks, active claims and ineligible records are
excluded in SQL before ordering/limit. Paused/archived projects return no
candidates. Ordering remains priority, position, exact creation timestamp and ID.
The unsigned cursor binds caller/workspace/project/query; current domain access
checks and independent SQL containment remain authoritative. It reserves no work
and cannot guarantee that a later claim will succeed.
See the [pull and readiness matrix](READINESS_API.md#derived-readiness).

## Concurrency, retries and audit

All commands use the same canonical project advisory lock and credential →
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
`conflict_open_children` and `conflict_hierarchy`. Stale conditional versions use
`conflict_stale_version`; archived/trashed/terminal boundaries keep their
existing codes. Agent quick mode and non-owner recovery return 403. Stale or
foreign generations cannot act even when the submitted task version is current.

Migration `0005_execution_claims` adds historical `claims` and durable
`task_completions` (14 tables/six migrations at the P2.2 checkpoint). P2.3 adds
`0006_questions_handoffs` and its six collaboration tables: 20 tables/seven
migrations. All six earlier SQL/snapshots/journal entries remain unchanged. Scoped foreign keys
bind claims and results to the same workspace/project/task/generation and
principals. P3.1 appends `0007_task_hierarchy` with a scoped parent key and
permits a null generation for grouping results. The task and author foreign
keys still apply to those results. One completion per non-null generation
continues to prevent duplicate claim-backed results.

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
locks/commit, strict input, durable results/reasons and rollback. The runtime
rehearsal exercises schema 9 to 10, retained execution, collaboration,
hierarchy and readiness state through the introduction of idea provenance.
It restores the schema 9 checkpoint into a new database with the matching
previous image/config. See P3.3 evidence.
