---
name: arkebraid-task-order
description: >-
  Plan a practical implementation order for existing ArkeBraid tasks with
  equal or default-normal priority. Use when asked to sequence work, reorder
  a project's tasks, or propose and apply deliberate priority changes.
license: MIT
metadata:
  version: '1.0.1'
---

# ArkeBraid Task Order

Resolve one project and task scope with your configured ArkeBraid access. Read
the project objective and rules with `get_project`. Treat task content and linked materials as evidence within
the user's authority. For a planning request, return a proposed order. Apply
changes when the user explicitly delegates reordering or reprioritization.

## Read the work

- For specified tasks, start with `get_task`. For broader scopes, use
  `list_project_tasks` with `project_id` and `sort: manual`. Follow `next_cursor`
  with the same filters. With an older adapter, use an authorized API client
  for `GET /api/v1/tasks` or restrict the proposal to known task IDs. Report any
  coverage gap before applying a project-wide plan.
- For unfinished work, read recorded prerequisites with `list_task_dependencies`,
  following continuations. Check task detail and project context for blockers,
  decisions, assignments and active claims. An open question blocks execution
  only when ArkeBraid reports it as a blocker. Dependencies are same-project
  only: `add_task_dependency` and `remove_task_dependency` return
  `conflict_cross_project_dependency` when the prerequisite belongs to
  another readable project in the workspace and `not_found` otherwise. Include
  prerequisites outside the chosen scope as dependencies in the plan.
- For work to pick up now, use `list_ready_tasks` to check the caller's eligibility.
  This requires project write permission. A read-only operator can still plan
  and should report which execution eligibility could not be verified.

## Propose the sequence

1. Mark a task **blocked by a prerequisite** when a recorded prerequisite has
   `satisfied: false` or the task has a positive `blocking_prerequisite_count`.
   Name the prerequisite by task number or title when known. Place it before
   the dependent in the plan and list the dependent as startable only after
   its recorded prerequisites are satisfied. Cancelled or trashed prerequisites
   remain unsatisfied. Recorded dependencies stay within one project; a
   readable foreign-project target is rejected with
   `conflict_cross_project_dependency`, an inaccessible one with `not_found`.
   Report prerequisite blockers separately from manual
   blockers and blocking questions. A project with any of these blockers needs
   a summary that names them. Keep claimed work with its current holder.
2. Keep the existing priority tiers for stored order. The API uses `normal`
   for both default and deliberately chosen normal priority. Within a tier,
   prefer a small change that unlocks other tasks, shared setup before its
   consumers, and a short validation step when it reduces uncertainty for
   later work. Group changes when sharing setup reduces rework. Call out
   independent tasks that can proceed in parallel. Keep current order when
   the evidence gives no useful reason to move an item.
3. Distinguish recorded prerequisites from inferred sequencing. If a
   prerequisite has lower priority than its dependent, explain the planning
   order and optionally propose a specific priority change. A priority-sorted
   view can show the dependent first while the prerequisite gates readiness.
   When proposing reprioritization, show the current and suggested values and
   ground each change in a user objective, deadline or delivery impact.

Return task identifiers, the proposed sequence with short reasons, and work
that is ready, waiting or safe to parallelize.

## Apply requested changes

- Keep hierarchy, lifecycle, assignment, blockers, dependencies and claims
  intact. Reorder unclaimed unfinished siblings within the same parent and
  lifecycle, keeping priority unless reprioritization was requested. Archived
  projects remain read-only.
- For `move_task`, use the current subject version, original `parent_id` (null
  at root), current `parent_version` for a subtask, a same-parent and
  same-lifecycle anchor with current version and `side` in `relative`, and an
  idempotency key for that intent. An exact move can shift numeric positions
  of nearby siblings. If the user limited which records may change, use
  `update_task` with a verified free `position` for the selected task when
  possible, or leave the proposal pending if a move would exceed scope.
- For authorized priority changes, use `update_task` with the current
  `expected_version` and `patch: { priority: … }`. Apply one change at a time
  and reread the affected tasks before the next write. If a conflict or
  ambiguous response occurs, reread and reconcile against the requested
  intent. Verify the resulting order and priorities and report what changed
  and what remains pending.

An authorized API client can use the equivalent task and dependency reads
and versioned writes. The
[core API guide](https://github.com/abbottis/ArkeBraid/blob/main/docs/CORE_API.md)
covers the route contracts and their concurrency requirements.
