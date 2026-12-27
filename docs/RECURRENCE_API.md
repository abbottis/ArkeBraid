# Recurring series API

A recurring series materialises project tasks from an immutable planned template
on a daily, weekly or monthly cadence. The series is project-scoped: it has no
cross-project identity, and every route resolves the project from the authenticated
route selector before any ordering, limit or series lookup. There are no templates
and no interchange representation in this slice; those remain later work.

The REST surface is ordinary project REST. Reads are the ordinary project read
surface, so a real project read principal (including a named agent token with a
read grant) can list, inspect and preview. Every write is the ordinary project
write surface **and** the domain kernel additionally requires a live human
session, so a named agent or an owner API token can read and preview but can
never enable, edit, pause, resume, end or reauthorise a schedule.

All paths below are under `/api/v1`.

## Routes

| Route                                                                   | Policy          | Behaviour                                                           |
| ----------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------- |
| `GET /projects/{project_id}/recurrence-series`                          | `project:read`  | Bounded project series list with a project-pinned cursor            |
| `POST /projects/{project_id}/recurrence-series`                         | `project:write` | Create a series from a planned template                             |
| `GET /projects/{project_id}/recurrence-series/{series_id}`              | `project:read`  | Series detail with its current immutable revision and strong `ETag` |
| `GET /projects/{project_id}/recurrence-series/{series_id}/preview`      | `project:read`  | Upcoming occurrence dates without materialising tasks               |
| `PATCH /projects/{project_id}/recurrence-series/{series_id}`            | `project:write` | Versioned edit; appends a new immutable revision                    |
| `POST /projects/{project_id}/recurrence-series/{series_id}/pause`       | `project:write` | Pause an active series                                              |
| `POST /projects/{project_id}/recurrence-series/{series_id}/resume`      | `project:write` | Resume a paused series after an explicit authority recheck          |
| `POST /projects/{project_id}/recurrence-series/{series_id}/end`         | `project:write` | End a series permanently                                            |
| `POST /projects/{project_id}/recurrence-series/{series_id}/reauthorize` | `project:write` | Re-stake authority with a new revision                              |

The `series_id` in the path is a selector only: a foreign or inaccessible series
is indistinguishable from a missing one (`404`).

## Listing and the scoped cursor

```
GET /api/v1/projects/{project_id}/recurrence-series?limit=50&cursor=<opaque>
```

`limit` is `1..100` (default `50`). The response is

```json
{ "series": [ ... ], "returned": 2, "next_cursor": "<opaque>" }
```

Each item is a series row plus `planned_title`, the authored title of that
series' current revision. The listing query joins the current revision inside the
same project-scoped page, so a reader can tell one series from another without a
detail request per row, and the title always follows the revision the series
currently points at. `planned_title` is the only addition to an item; the
remaining item fields, the project scope, the keyset order and the continuation
are unchanged, and the detail response is still `{ "series": ..., "revision": ... }`
with its own strong `ETag`.

`next_cursor` is a stable keyset over `(created_at DESC, id DESC)`. It is
fingerprinted to the project and the requesting principal, and it is applied
**after** the project/access predicate, so the cursor never orders or limits
across scopes. A cursor from a different project or principal is not decoded: it
fails as an ordinary typed `validation_failed` (`400`), never as a leaked scope.
There is no global cap that hides valid older series; pass `next_cursor` until it
is `null`.

## Detail

```
GET /api/v1/projects/{project_id}/recurrence-series/{series_id}
```

Returns `{series, revision}` where `series` is the current series row
(`state`, `version`, `current_revision`, `next_local_date`,
`skipped_through_local_date`) and `revision` is the immutable template revision
currently in force. The response carries the strong `ETag` `"<series.version>"`,
which is the exact value an ordinary conditional `PATCH` sends as `If-Match`.
The route declares no query parameters; a query on this route is rejected as
`validation_failed` rather than silently ignored.

## Preview

```
GET /api/v1/projects/{project_id}/recurrence-series/{series_id}/preview?limit=10
```

`limit` is `1..32` (default `10`). Returns
`{series_id, project_id, local_dates: ["YYYY-MM-DD", ...]}` for the upcoming
occurrence dates derived from the current revision's calendar. Preview never
materialises tasks, never advances the cursor and never writes.

## Create

```
POST /api/v1/projects/{project_id}/recurrence-series
Idempotency-Key: <key>
```

The body is the project-less create shape:

```json
{
  "cadence": "daily" | "weekly" | "monthly",
  "interval": 1,
  "weekday": 1,
  "month_day": 1,
  "start_local_date": "2026-12-27",
  "end_local_date": "2027-12-27",
  "timezone": "UTC",
  "due_date_offset_days": 0,
  "planned": {
    "title": "...",
    "description": "",
    "acceptance_criteria": "",
    "priority": "normal",
    "assignee_id": null,
    "pull_enabled": false
  }
}
```

`project_id` comes from the path, never the body. Exactly the cadence's own
parameter is allowed (`weekday` for weekly, `month_day` for monthly, neither for
daily), and `end_local_date` must not precede `start_local_date`. `planned` keeps
its defaults (`description`/`acceptance_criteria` empty, `priority: normal`,
`assignee_id: null`, `pull_enabled: false`), and `due_date_offset_days` defaults
to `0`. Create requires an `Idempotency-Key` and the normal cookie session
(exact `Origin`, `X-CSRF-Token`); unlike the versioned changes it takes no
`If-Match`. The accepted command inserts the series, its first immutable
revision and the first `next_local_date`. It returns `201` with `Location`,
`ETag` `"<version>"` and `Idempotency-Replayed`.

## Edit

```
PATCH /api/v1/projects/{project_id}/recurrence-series/{series_id}
If-Match: "<version>"
Idempotency-Key: <key>
```

The body is a partial edit of the same shape (each field optional; `weekday`,
`month_day` and `end_local_date` are nullable). A combined invalid edit state —
for example a weekly series patched to `monthly` while still carrying
`weekday` — is a typed `validation_failed` (`400`), not a generic server error.
The accepted command appends a new immutable revision, re-computes the next
occurrence unless the series is paused, and refuses an `ended` series
(`invalid_transition`), a stale `version` (`conflict_stale_version`) and a
revision parked by an authority loss (`forbidden`). It returns `200` with the new
`ETag` and `Idempotency-Replayed`.

A `planned` object in an edit body is parsed with the planned schema, whose
defaults are applied to absent keys. Omitting `planned.assignee_id` therefore
applies `null` and omitting `planned.pull_enabled` applies `false` — it never
means "leave the stored value alone". A client that edits only the schedule or
the authored fields and must not clear an assignee or a pull preference sends the
current revision's values for those two keys alongside the fields it changes.

## Pause, resume, end, reauthorize

```
POST /api/v1/projects/{project_id}/recurrence-series/{series_id}/pause
POST /api/v1/projects/{project_id}/recurrence-series/{series_id}/resume
POST /api/v1/projects/{project_id}/recurrence-series/{series_id}/end
POST /api/v1/projects/{project_id}/recurrence-series/{series_id}/reauthorize
If-Match: "<version>"
Idempotency-Key: <key>
```

Each command takes no request body; a non-empty body is `validation_failed`. Each
returns `200` with the new `ETag` and `Idempotency-Replayed`.

- `pause`: `active` → `paused`. The bounded pass stops seeing the series.
- `resume`: `paused` → `active`. Before reactivating, the current write action of
  the current revision's authoriser is rechecked. A revision parked by an
  authority loss stays parked even after a bare regrant of the old role; only an
  explicit `reauthorize` followed by `resume` reactivates it. The paused gap is
  folded into the compact skip watermark so a slot from inside the paused period
  is never materialised.
- `end`: `active` or `paused` → `ended`; `next_local_date` becomes null and the
  series never reactivates implicitly.
- `reauthorize`: appends an identical revision authored by the current permitted
  human, preserving state and cursor. It is the only way a series recovers after
  its authoriser loses the in-project write action.

Versioned changes require both a current strong `If-Match` and an
`Idempotency-Key`; create requires only the `Idempotency-Key`. Every write needs
a normal cookie session with exact `Origin` and `X-CSRF-Token` (the CSRF gate
applies to session mutations). Archived projects reject every schedule write,
paused projects still accept schedule planning, and materialisation requires an
active project.

## Authorization and precedence

Project/access is decided before ordering, limit or lookup: the route selector
fixes the project, the project lock and membership check run inside the same
transaction, and the series predicate is added after. Archived projects reject
every schedule write; paused projects still accept schedule planning, and
materialisation requires an active project. Named agents and owner API tokens
have no write path to a schedule. There is no generic auth fallback.

## Attribution and no hidden execution

A materialised task records the authorising human as `created_by_id`, exactly as
an ordinary task would, but the authoriser did **not** issue a live request: the
task carries no parent and no label, and no assignment notification is written.
The schedule provenance is recorded in internal `activity_log` metadata
(`recurrence_series_id`, `recurrence_revision`); the default activity projection
does not expose that metadata, so no series field appears in public activity. The
default `task_created` event keeps its existing shape and carries a truthful
null system actor, because no human command actor issued the request. The pass
performs no hidden execution: it never claims, completes or mutates a task, and
it implies no notification, recovery or claim behaviour.

## Bounded pass behaviour

The production pass runs only through the existing authenticated server
lifecycle, once per interval, and never overlaps itself: a slow pass is awaited
before the next starts, and shutdown aborts the pass between candidates. It reads
the database clock and the actual stored current scopes. It materialises at most
the **latest eligible slot** per active series — the latest occurrence on or
before the series-local today in the revision's captured IANA time zone that is
not already covered by the skip watermark
— so a series that fell behind catches up to the latest slot in one bounded step
instead of replaying every missed date. Brief overlapping runs during a rolling
restart stay duplicate-safe: each materialisation is a single project-locked
transaction whose occurrence link and cursor compare-and-swap either both commit
or both roll back.

Per series the pass can block with `authority_lost` (parked, see below),
`project_unavailable` (project no longer active), `assignee_ineligible`,
`revision_missing` or `revision_stale`. When the current revision's authoriser no
longer holds the in-project write action, the series is **parked**: it becomes
`paused` with no `next_local_date`, and a private system-attributed
`recurrence_authority_lost` activity marker is bound to the exact revision so a
later regrant of the same role cannot implicitly resume materialisation. Only an
explicit `reauthorize` (a new revision) followed by `resume` reactivates it. This
parking is a schedule-authority decision; it is not a notification, recovery or
claim event.

## Project export and import

Recurring work is portable only through an explicit `format=v6` project export,
which keeps every V5 collection and adds three bounded arrays:
`recurrence_series` (each series with its lifecycle and creation instant),
`recurrence_series_revisions` (every immutable revision with its cadence,
bounds, planned snapshot and source author) and `recurrence_occurrences` (each
materialised occurrence with the exact revision that produced it and the scoped
task it became). The default `format=v1` and every V1–V5 body are unchanged, and
the `format` selector, the strict JSON envelopes, the query and count/replay
semantics and existing import authorization are unchanged: the import routes
still require the current human workspace-owner session with CSRF.

Import restores the recurrence graph only when the request adds an explicit
`restore_recurrence: true` on top of `restore_decisions: true` and
`restore_reviews: true`; the flag is rejected as an unknown scope on a bundle
that cannot carry it. A restored non-ended series lands **paused** with a NULL
`next_local_date` and a private, revision-bound `recurrence_authority_lost`
marker written in the same import transaction, so bundle data alone can never
create a schedulable series. Resuming a restored series is not enough even when
the importer already holds the current project write action: an explicit local
`reauthorize` (a new revision authored by a permitted local human) is required
first, and only a separate `resume` then makes the series schedulable again. A
restored ended series stays ended and is not parked.

Source author, source time, source lifecycle and provenance are preserved
distinctly from each local importer and survive export/restore/re-export/
restore across hops; bundled author credentials are never used and no local
running mandate is inferred from them. The planned snapshot keeps its original
assignee only when that principal exists in the target workspace; an unknown one
is cleared and reported as a warning. Occurrences are matched by resolved series
and local date and always reference the exact imported revision and the scoped,
already-resolved task, so importing never creates, mutates or re-executes a task
and never advances the scheduler. An occurrence link under an existing (matched)
series is compared only against an exact existing link: one the target does not
already hold is refused with `validation_failed` rather than appended, so an
asserted future occurrence can never occupy a live local schedule's unique date
or task point without a trusted local materialisation. Only a new parked series
appends its occurrences, and a new occurrence may still resolve to a native
existing target task. A repeated unchanged import, including a project's own
self-merge, is idempotent and audit/counter-accurate, and an
internally inconsistent graph (a current revision that is not the highest
immutable revision, a cursor pair violating `skipped_through < next`, an
occurrence off its revision's schedule, or an unresolved task) is refused with
`validation_failed` in both the dry run and the apply, with no partial row.
Transferring a recurrence occurrence is not a task transfer: a normal project
transfer may create copied tasks, but an occurrence only links an already
resolved task and can never materialise or execute new scheduled work. See
[project portability](PROJECT_PORTABILITY.md).
