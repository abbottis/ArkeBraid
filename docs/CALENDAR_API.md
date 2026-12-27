# Calendar API

The Calendar API is one optional, read-only projection of days that already
exist on a project's tasks and milestones. It exists so a project view can show
a month of authored dates; it stores nothing, writes nothing and changes no
task or milestone state.

## Scope

`GET /api/v1/projects/:project_id/calendar` requires the normal project read
capability (`project:read`). The same authorization check runs on every request,
including continuation requests that carry a cursor.

Two explicit, inclusive, date-only selectors bound the range:

| Query parameter | Meaning                                             |
| --------------- | --------------------------------------------------- |
| `from_date`     | First included day, `YYYY-MM-DD`, required.         |
| `to_date`       | Last included day, `YYYY-MM-DD`, required.          |
| `limit`         | Page size `1`–`100`, default `50`.                  |
| `cursor`        | Opaque continuation token from a previous response. |

A range must be real, ascending and at most 366 days inclusive (a whole leap
year). Both endpoints are included. A missing, malformed, reversed or too-long
range fails with `400 validation_failed` before any row is read.

## Response

The envelope is strict and additive:

```json
{
  "entries": [
    {
      "kind": "milestone",
      "id": "8d1f0a52-0f4c-4f6e-9d2a-3c5b7e1f0a11",
      "date": "2028-03-04",
      "title": "Launch"
    },
    {
      "kind": "task",
      "id": "4b2c9d70-6a1e-4b8f-8c3d-2e7a5f0b1c22",
      "date": "2028-03-04",
      "title": "Write the plan",
      "number": 4,
      "lifecycle": "done"
    }
  ],
  "returned": 2,
  "next_cursor": null
}
```

- `kind` is `task` or `milestone`.
- `id` is the existing task or milestone identifier; it is unique only within
  its kind, because tasks and milestones are separate tables.
- `date` is the authored day (`tasks.due_date` or `project_milestones.target_date`),
  serialized as `YYYY-MM-DD` and never converted through a timezone.
- `title` is the existing task title or milestone name, returned exactly as
  that view already validates and stores it, with no truncation.
- Tasks additionally carry their existing `number` and `lifecycle`; a
  `lifecycle` of `done` or `cancelled` is shown as such rather than hidden.
- `next_cursor` is non-null only when more entries exist in the range.

## Ordering and paging

Entries are ordered by ascending `date`, then milestone before task on the same
day, then by `id`. The cursor binds the caller, the project, the exact range and
the projection, so a cursor cannot be replayed against another project, another
range, another caller or a different response shape. A malformed or foreign
cursor fails with `400 validation_failed`. A cursor has no expiry and carries no
snapshot: it resumes the same ordering over current data, so the order is stable
for unchanged data and a concurrent edit can change what later pages contain.

Because the ordering is stable and total, same-day ties page without loss or
duplication, and a task and a milestone that share a UUID remain two distinct
rows.

## What is included

- Non-trashed tasks in the current project with a due date inside the range,
  including terminal (`done`, `cancelled`) tasks, which are labelled with their
  lifecycle.
- Active milestones of the current project with a target date inside the range.

Archived milestones are not part of this projection; they remain available
through the existing milestones list and its `archived` selector. Tasks without
a due date and milestones without a target date are not entries. Nothing from
another project, and no other resource detail, is included.

## Behaviour guarantees

The projection is read-only and emits no audit record, sync operation,
scheduling decision, notification or write. It never changes readiness, task
execution, dates, preferences or any other lifecycle behaviour, and it creates
no dependency between projects.

## HTTP-only projection

The calendar is deliberately excluded from the MCP tool registry. The existing
planning tools already expose the same data: `list_project_tasks` returns each
task's `due_date` and supports an optional lifecycle selector, and
`list_project_milestones` returns each milestone's target date. The calendar
therefore adds a view of the same data rather than a new capability, and all
existing MCP tools are unchanged.

## Web view

The project Calendar tab renders the same projection for the current month:
localized previous/next/today navigation, a compact list grouped by authored
day, and named links back to the existing task and milestone destinations. It
supports keyboard and touch targets, loading, empty, truncation and error
states, and a `Load more` action for further pages. Only the initial month
depends on the user's existing timezone; every authored date is rendered by the
shared date-only formatter, so no timezone shifts a day, and no timezone or
locale preference is changed.
