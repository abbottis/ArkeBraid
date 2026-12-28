# Task planning API

A task estimate is an optional, authored effort figure in whole minutes. It is
deliberately small: one nullable integer on the task row and one strict,
minimal planning projection. It is not part of the default task projection, not
a task PATCH field, and not exposed by any existing MCP tool, so the default
task, ready, context and legacy wire shapes stay byte-identical.

An estimate never schedules work, never changes readiness or a claim, never
enters a priority decision, and never records elapsed time. Unknown (`null`) and
an authored zero are distinct values: `null` means nobody has authored an
estimate, `0` is an explicit zero-effort authoring. There is no default and no
backfill, so every pre-existing task reads as `null`.

The REST surface is ordinary task REST. Reads are the ordinary task read
surface. Writes reuse the ordinary task update authority (`task.update`) with
the strong task `If-Match`, a scoped `Idempotency-Key` and the canonical task
lock, so a named agent with the corresponding grant may write exactly as it may
for an ordinary task edit. No new trust role, capability or authorization
system is introduced.

All paths below are under `/api/v1`.

## Routes

| Route                             | Policy       | Behaviour                                                  |
| --------------------------------- | ------------ | ---------------------------------------------------------- |
| `GET /tasks/{task_id}/planning`   | `task:read`  | The strict planning projection with the task `ETag`        |
| `PATCH /tasks/{task_id}/planning` | `task:write` | Set or clear the estimate with the task `If-Match` and key |

A `task_id` in a path is a selector only: a foreign or inaccessible task is
indistinguishable from a missing one (`404`).

## The projection

```
GET /api/v1/tasks/{task_id}/planning
```

```json
{
  "task_id": "20000000-0000-4000-8000-000000000001",
  "project_id": "10000000-0000-4000-8000-000000000016",
  "estimate_minutes": 90,
  "task_version": 7
}
```

The response is a `strictObject`: `task_id`, `project_id`, `estimate_minutes`
and `task_version`. `estimate_minutes` is `null` when unknown. `task_version` is
the task's optimistic version from the same locked snapshot, so the response
carries the task `ETag` without an unlocked reread. No other task field is
repeated.

## Writing an estimate

```
PATCH /api/v1/tasks/{task_id}/planning
If-Match: "7"
Idempotency-Key: <opaque>
```

```json
{ "estimate_minutes": 90 }
```

`estimate_minutes` is required and nullable. A whole number from `0` to
`1000000` sets an estimate; `null` clears an authored estimate. An absent field
is refused (`400 validation_failed`), so a caller can never send an empty body
and be treated as a no-op. A value outside the range, a non-integer, or any
unknown field is refused by the strict schema before any SQL.

The current task version is required via `If-Match`. The canonical task lock is
taken, the ordinary task write authority is checked, and a current proof is
required. Only a genuine change advances the task version exactly once and
writes one server-attributed audit row whose `changed_fields` names
`estimate_minutes`; the authored value is never copied into audit metadata. An
equal value at a current version is a genuine no-op: no version bump, no audit,
no side effect. A replay returns the stored identical result and sets
`Idempotency-Replayed: true` without re-executing.

The response is the projection with the new task version, plus `ETag` and
`Idempotency-Replayed`.

## Lifecycle, claims and review

The estimate is not a lifecycle, claim or review field:

- An active claim keeps its lifecycle, authority and generation; writing an
  estimate neither frees nor changes the claim.
- A pending review stays decidable with the current task version. Writing an
  estimate does **not** call the review-freeze guard, does not strand the
  pending request and does not change its frozen criteria or generation.
- Archived and trashed tasks keep the ordinary task errors
  (`project_archived`, `task_trashed`), and a paused project behaves exactly as
  for an ordinary task edit.
- Permission and stale-version errors are the ordinary task errors
  (`forbidden`, `not_found`, `conflict_stale_version`).

## Browser control

Task detail exposes the estimate as one compact **Estimate** disclosure inside
**Dependencies and blockers**, so it is explicit rather than ambient. It performs
no request while closed, and on open it reads the projection above and shows
unknown apart from a known zero. Saving and clearing are ordinary writes through
the PATCH route: the current task version, the session CSRF header and one
scoped idempotency key. Editing and clearing are frozen while a write is
uncertain, and a single explicit retry replays the recorded key, version and
body — including a clear — before the value is re-read through this same scoped
GET. Closing the disclosure discards the projection, so a reopen always rechecks
and a denied, stale or mismatched read never leaves an earlier value on screen.
Viewers see the value read-only. The control stores nothing locally and never
infers actual effort, scheduling or readiness.

## Compatibility and storage

The estimate lives in one additive nullable column,
`tasks.estimate_minutes integer`, with a database check that it is `null` or in
`0..1000000`. The default task projection, the ready/context/legacy MCP
projections, the generic task PATCH and the existing task schema are unchanged.
The projection is HTTP-only: the MCP route matrix documents both planning routes
as excluded, and no MCP tool, profile or tool list changes.

Portability export/import schemas V1–V7 stay frozen and carry no estimate. The
explicit V8 full-fidelity format carries `estimate_minutes` on every task with
its inherited V7 collections, requires `restore_estimates: true` alongside the
inherited consents, and reports `restored`/`unchanged`/`conflicted`/`unmapped`
counts with the same values on a dry run, an apply and an idempotent replay. See
[project portability](PROJECT_PORTABILITY.md).
