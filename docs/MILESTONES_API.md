# Milestones API

A milestone is an optional, project-scoped authored group with a nullable
date-only target. It is deliberately small: a name, a description, an optional
target day, a strong version, and a paired archive record. A task may belong to
at most one milestone, and that membership is stored in its own table so no
existing task column, response field or patch shape changes.

A milestone never duplicates task lifecycle. It does not create a dependency, it
does not change Ready, it does not alter a claim, a review or a readiness
decision, and it adds no requirement to any task. Assigning or clearing a
membership is the only task-side effect, and it advances the task version only
when the membership genuinely changes.

The REST surface is ordinary project REST. Reads are the ordinary project read
surface and task read surface. Every write is the ordinary project write surface
or task write surface **and** the domain kernel additionally requires a live
human session, so a named agent or an owner API token can read but can never
create, edit, archive, restore or assign.

All paths below are under `/api/v1`.

## Routes

| Route                                                           | Policy          | Behaviour                                                |
| --------------------------------------------------------------- | --------------- | -------------------------------------------------------- |
| `GET /projects/{project_id}/milestones`                         | `project:read`  | Bounded project milestone summaries with a pinned cursor |
| `POST /projects/{project_id}/milestones`                        | `project:write` | Create an optional milestone                             |
| `GET /projects/{project_id}/milestones/{milestone_id}`          | `project:read`  | Detail with derived progress and a strong `ETag`         |
| `PATCH /projects/{project_id}/milestones/{milestone_id}`        | `project:write` | Versioned edit of authored metadata or target            |
| `POST /projects/{project_id}/milestones/{milestone_id}/archive` | `project:write` | Archive or restore without changing task state           |
| `GET /tasks/{task_id}/milestone`                                | `task:read`     | The optional membership envelope of one accessible task  |
| `PUT /tasks/{task_id}/milestone`                                | `task:write`    | Assign one milestone, or clear, with the task `If-Match` |

A `milestone_id` in a path is a selector only: a foreign or inaccessible
milestone is indistinguishable from a missing one (`404`).

## Listing and the scoped cursor

```
GET /api/v1/projects/{project_id}/milestones?limit=20&cursor=<opaque>
```

`limit` is `1..50` (default `20`). The response is

```json
{ "milestones": [ ... ], "returned": 2, "next_cursor": "<opaque>" }
```

Each item is a summary: identity, authored name/description, target, state,
version and archive metadata, without derived progress. `archived` defaults to
`false`, so the default list is active milestones only; pass `archived=true` to
list archived milestones. `next_cursor` is a stable keyset over
`(created_at DESC, id DESC)`, fingerprinted to the project and the requesting
principal and applied after the project/access predicate. A cursor from another
project or principal fails as an ordinary typed `validation_failed` (`400`).

## Detail and progress

```
GET /api/v1/projects/{project_id}/milestones/{milestone_id}
```

Returns the milestone record plus `progress` and the milestone version as a
strong `ETag`. `progress` is computed in SQL over the assigned non-trashed tasks:

```json
{
  "total": 3,
  "open": 1,
  "in_progress": 1,
  "done": 1,
  "cancelled": 1,
  "complete": false
}
```

`total` counts open/in-progress/done tasks and equals
`open + in_progress + done`. `cancelled` is reported separately and never enters
the denominator. `complete` is true only when `total > 0` and `done === total`,
so an empty group is never complete. A parent task is a standalone member row;
trashed tasks are excluded; reopening a task is the existing transition and
returns it to the denominator. An archived milestone stays readable with its
retained history.

## Create

```
POST /api/v1/projects/{project_id}/milestones
Idempotency-Key: <key>
```

```json
{
  "name": "Launch",
  "description": "First public release",
  "target_date": "2026-03-31"
}
```

`name` is authored Unicode text (1..200 code points, not blank) and `description`
is authored Unicode text (0..2000 code points, default empty). `target_date` is
an optional date-only day; when present it must be `0001-01-01`..`9999-12-31`,
with no year zero, BC or infinity. A create returns `201` with `Location`, the
strong `ETag` of the new milestone (version `1`) and `Idempotency-Replayed`.
Replaying the same key with the same body returns the stored result; the same
key with a different body is `409 idempotency_conflict`.

## Edit

```
PATCH /api/v1/projects/{project_id}/milestones/{milestone_id}
If-Match: "<version>"
```

Omitted fields are unchanged; `target_date: null` clears a target. The body must
carry at least one field. A stale version is `409 conflict_stale_version`; a
version at the maximum is `503 service_unavailable`. Only authored metadata or
the target changes — never identity, scope or state. An archived milestone keeps
its history but rejects new authored changes with `409 invalid_transition`.

## Archive and restore

```
POST /api/v1/projects/{project_id}/milestones/{milestone_id}/archive
If-Match: "<version>"
```

```json
{ "archived": true }
```

Archiving keeps milestone identity and history, refuses new task additions and
never changes task lifecycle, claims, dependencies, reviews or readiness.
Restoring is the inverse. An already-matching state is a version-preserving
no-op, and both directions record an attributed audit event.

## Task membership

```
GET /api/v1/tasks/{task_id}/milestone
PUT /api/v1/tasks/{task_id}/milestone
If-Match: "<task version>"
Idempotency-Key: <key>
```

```json
{ "milestone_id": "<uuid>" }
```

`GET` returns an envelope `{ task_id, project_id, milestone_id, task_version }`,
with `milestone_id` null when the task is unassigned, and the task version from
the same locked snapshot as a strong `ETag`. `PUT` assigns the task to one
milestone of the same project, or clears the membership with `null`. A foreign,
archived or missing milestone is refused before any effect. Only a genuine
change advances the task `ETag`; an identical request or a replayed key returns
the stored identical result. The task lifecycle, claims, dependencies, reviews
and readiness are unchanged.

## Authorization and precedence

Every write runs the canonical project/actor/session fence before any effect and
rechecks the live proof at the end, so a session revoked during the transaction
cannot commit. Group commands require a currently writable project and record
plus the optimistic version; membership commands require current task write
access and the current task version. A named agent or owner API token is denied
before any effect or replay.

## Attribution and no hidden execution

Every milestone and membership write records an attributed audit event scoped to
the project and actor, with IDs and counts only — no new webhook, notification or
execution. There is no listener and no runtime setting.

## Portability

Milestones and memberships are carried by the explicit opt-in **V7** project
bundle (`GET /api/v1/projects/{project_id}/export?format=v7`), which keeps every
V6 collection and adds `milestones` (bounded to 500) and `task_milestone_links`
(bounded to 20 000). V1 stays the default and every V1–V6 response, replay and
frozen shape is unchanged. A V7 import additionally requires
`restore_milestones: true` next to the older consents; the flag is rejected on
any bundle that cannot carry it. See
[PROJECT_PORTABILITY.md](PROJECT_PORTABILITY.md#v7-milestone-provenance-and-bounded-export).

A membership is resolved from the actual source-task-to-target-task map the
create and merge paths already built — a preserved native target id or the
deterministic target id — never from a task number alone. A number-only match is
refused instead of attaching a milestone to an unrelated local task, two source
tasks resolving to one target are refused as ambiguous, and a target task that
already carries a different milestone conflicts and is never overwritten. A
restored milestone keeps its authored name, description, date-only target and
archived state; its author and timestamps are the current human owner and the
local import instant, and the bundle's source actor and time are recorded only
as bounded observational provenance in the private `project_imported` audit —
never in a JSON response or a dry-run report. An already-local
target task whose membership changes advances its task version once (so the
membership ETag changes exactly like a normal planning edit); a task the import
inserts already begins with its initial membership, and a repeat, self-export or
rejected import changes nothing. A restored link grants no authority and runs no
work, alert or readiness.
