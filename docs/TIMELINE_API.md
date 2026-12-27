# Timeline API

The Timeline API is one optional, read-only projection of the same authored days
the calendar already reads. It exists so a project view can show a month of
authored dates on one ascending axis together with a bounded indication of
same-project dependency links between the tasks on the current page. It stores
nothing, writes nothing and changes no task or milestone state.

## Scope

`GET /api/v1/projects/:project_id/timeline` requires the normal project read
capability (`project:read`). The same authorization check runs on every request,
including continuation requests that carry a cursor.

Two explicit, inclusive, date-only selectors bound the range, and one optional
selector narrows it to a single existing lifecycle:

| Query parameter | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| `from_date`     | First included day, `YYYY-MM-DD`, required.                              |
| `to_date`       | Last included day, `YYYY-MM-DD`, required.                               |
| `limit`         | Page size `1`–`100`, default `50`.                                       |
| `cursor`        | Opaque continuation token from a previous response.                      |
| `lifecycle`     | Optional existing lifecycle: `open`, `in_progress`, `done`, `cancelled`. |

A range must be real, ascending and at most 366 days inclusive (a whole leap
year). Both endpoints are included. A missing, malformed, reversed or too-long
range, an unknown lifecycle, or any other unknown query parameter fails with
`400 validation_failed` before any row is read.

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
      "lifecycle": "done",
      "prerequisite_ids": ["7c9e1b30-5d2a-4f81-9a6c-1b3d5e7f9a02"]
    }
  ],
  "returned": 2,
  "has_undated_tasks": true,
  "dependencies_incomplete": false,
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
- `prerequisite_ids` lists the existing identifiers of this task's
  prerequisites that are themselves on the current page. It is capped at 100
  entries, and it never contains an identifier that is off the page, in another
  project or in another workspace.
- `has_undated_tasks` is `true` when at least one non-trashed task in the
  project (matching the optional lifecycle filter) has no due date and is
  therefore absent from this projection. It is a boolean, not a count, so it
  costs one indexed existence check rather than an aggregate over the project.
  This hint covers undated **tasks only**: a milestone with no target date is
  not counted or reported here, and remains available through the existing
  milestones list.
- `dependencies_incomplete` is `true` when the visible dependency hint may not
  be complete: either the bounded visible edge list was clipped, or at least one
  visible task has a same-project prerequisite that is not on the page. It never
  reveals which off-page or foreign identifier caused it.
- `next_cursor` is non-null only when more entries exist in the range.

## Ordering and paging

Entries are ordered by ascending `date`, then milestone before task on the same
day, then by `id`. The cursor binds the caller, the project, the exact range and
the lifecycle filter, so a cursor cannot be replayed against another project,
another range, another lifecycle selection, another caller or a different
response shape. A malformed or foreign cursor fails with `400 validation_failed`.
A cursor has no expiry and carries no snapshot: it resumes the same ordering
over current data, so the order is stable for unchanged data and a concurrent
edit can change what later pages contain.

Because the ordering is stable and total, same-day ties page without loss or
duplication, and a task and a milestone that share a UUID remain two distinct
rows.

## Dependency hint

The dependency hint is a bounded, same-project, same-page projection. Both
endpoints of every returned edge are restricted to the task identifiers on the
current page before the bounded edge query is ordered and limited, so an earlier
off-page prerequisite can never crowd out an otherwise visible same-page edge.
The edge count is capped; when the cap is reached the hint is clipped and
`dependencies_incomplete` is set. Off-page same-project prerequisites are
detected with a separate indexed existence check and raise the same flag without
serializing any off-page identifier. A prerequisite in another project is never
returned, never counted and never hinted at, even for a caller who can read both
projects.

The hint is an indication, not a graph: it invents no span, duration, schedule,
estimate, priority, critical path or readiness rule, and it does not change the
existing dependency or task payloads.

## What is included

- Non-trashed tasks in the current project with a due date inside the range,
  including terminal (`done`, `cancelled`) tasks, which are labelled with their
  lifecycle, and optionally narrowed to one lifecycle.
- Active milestones of the current project with a target date inside the range.

Archived milestones are not part of this projection. Tasks without a due date
and milestones without a target date are not entries; the undated hint reports
the existence of undated tasks without listing them, and says nothing about
milestones without a target date. Nothing from another project, and no other
resource detail, is included.

## Behaviour guarantees

The projection is read-only and emits no audit record, sync operation,
scheduling decision, notification or write. It never changes readiness, task
execution, dates, preferences or any other lifecycle behaviour, and it creates
no dependency between projects.

## HTTP-only projection

The timeline is deliberately excluded from the MCP tool registry. The existing
planning tools already expose the same data: `list_project_tasks` returns each
task's `due_date` and supports an optional lifecycle selector,
`list_project_milestones` returns each milestone's target date, and
`list_task_dependencies` returns the dependency links. The timeline therefore
adds a view of the same data rather than a new capability, and all existing MCP
tools are unchanged.

## Web view

The project Timeline tab renders the same projection for the current month:
localized previous/next/today navigation, a compact list grouped by authored
day, and named links back to the existing task and milestone destinations. It
supports keyboard and touch targets, loading, empty, truncation and error
states, a `Load more` action for further pages, an explicit absent-dated hint,
an explicit incomplete-dependency hint, and an optional lifecycle filter that
reuses the existing lifecycle vocabulary. A saved view may pre-fill that filter
only when it stores nothing the timeline cannot express; any other active filter
is reported explicitly and applied not at all, and no view preference is ever
written. Only the initial month depends on the user's existing timezone; every
authored date is rendered by the shared date-only formatter, so no timezone
shifts a day, and no timezone or locale preference is changed.
