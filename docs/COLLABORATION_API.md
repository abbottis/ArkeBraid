# Comments, project activity and recovery

All routes use `/api/v1`. The current owner session or an authorised agent token
determines the actor and access. Cookie writes require CSRF. See the
[core API](CORE_API.md), [questions API](QUESTIONS_API.md) and
[execution API](EXECUTION_API.md) for the underlying workflow.

## Ordinary comments

| Request                                  | Outcome                                                  |
| ---------------------------------------- | -------------------------------------------------------- |
| `GET /tasks/{task_id}/comments`          | Read a bounded comment page for the task.                |
| `POST /tasks/{task_id}/comments`         | Add an attributed task comment.                          |
| `GET /questions/{question_id}/comments`  | Read a bounded comment page for the question.            |
| `POST /questions/{question_id}/comments` | Add an attributed comment to a task or project question. |

Reads require project read access. Comments remain readable if the project is
archived or the task is in trash. A list returns `{comments, returned,
next_cursor}`. The default `limit` is 25 and the maximum is 100. The opaque
cursor is scoped to the actor and target. Pages order by creation time and ID,
newest first.

Writes require project write access and a live target in an active or paused
project. Send `Idempotency-Key` and a strict JSON object with `text` only. Text
must contain non-whitespace and fit within 20,000 Unicode code points. Its
original whitespace and Unicode are preserved. Each accepted request returns
`201` and `Idempotency-Replayed`. A retry of the same intent and key within
24 hours returns the original comment after rechecking access. A changed
intent under the same key returns `409 idempotency_conflict`.

A comment carries its ID, project ID, exactly one non-null target ID (`task_id`
or `question_id`), `author_id`, an author projection, text and UTC creation
time. It needs no claim, generation or `If-Match`. An ordinary comment leaves
task and question versions, answers, blockers, notifications and execution
unchanged. The project lock coordinates the write with archive and trash.
Execution results and handoffs continue to require the current claim and version.

## Project activity

`GET /projects/{project_id}/activity` returns `{activity, returned, next_cursor}`
for a project the caller can read. It uses the same page sizes and a distinct
actor- and project-scoped cursor. Ordering is newest first by exact creation time
and stable ID. Earlier project, task, idea and question history remains visible
through the new read. Rows contain an event name, scoped subject kind and ID,
current actor projection (or `null`), project ID, event ID and UTC timestamp.
Authentication and access administration remain private. Raw metadata, comment
text and owner recovery reasons are outside this projection. Reads never change
history or acknowledge progress. The activity endpoint projects rows from the
existing immutable audit log, with an index for project reads.

## Task activity

`GET /api/v1/tasks/{task_id}/activity` returns `{activity, returned, next_cursor}`
for one task the caller can read (`task:read`). It uses the same page sizes and
a distinct actor- and task-scoped opaque cursor. Ordering is newest first by
exact creation time and stable ID. Rows contain the event name, scoped subject
kind and ID, the current actor projection (or `null`), project ID, event ID and
UTC timestamp. The read projects the append-only `activity_log` for that task;
authentication and access administration stay private, and raw metadata, comment
text and owner recovery reasons are outside this projection. Reads never change
history or acknowledge progress.

## Handoff receipts

`POST /api/v1/tasks/{task_id}/handoff` accepts an optional structured `receipt`
object alongside `note` and `question`:

- `summary`: authored text, default `""`, at most 2,000 Unicode code points.
- `open_items`: array of nonblank strings, default `[]`, at most 20 entries of
  at most 500 code points each.
- `blockers`: array of nonblank strings, default `[]`, at most 20 entries of at
  most 500 code points each.
- `suggested_next_actor_id`: a UUID or `null`, default `null`.

A receipt-only handoff is valid: a nonblank `note` or a `question` is not
required when `receipt` is supplied. The receipt is stored on the handoff
`task_progress` row as `handoff_receipt` and returned by the progress read. It
is advisory metadata for the next actor and does not by itself reassign the task
or change eligibility.

## Trash and retention

- List a project's trashed tasks with `GET /tasks?project_id={id}&trashed=true`
  and its trashed ideas with `GET /projects/{id}/ideas?state=trashed`.
- Restore a task via `POST /tasks/{task_id}/restore`. Restore an unconverted
  idea via `POST /ideas/{idea_id}/restore`. Both use a current strong `If-Match`,
  `Idempotency-Key` and an omitted or empty body. Restore preserves identity,
  original attribution and content. The response includes the new `ETag`.
  Archived projects must be unarchived before a new restore. A successful replay
  returns the original response under current access, without restoring again.
- Trash rejects tasks with active claims, unfinished `in_progress` tasks and
  parents with live children. Resolve execution explicitly and handle children
  individually. Restoration requires a valid parent and ancestor chain and
  rechecks the hierarchy and wait graph. A trashed prerequisite stays
  unsatisfied even if its saved lifecycle is `done`. Restoring a done
  prerequisite can unblock its dependants and advances their versions.
- An idea that already produced a task stays converted. Its source record and
  link remain associated with the task even when the task is in trash.

V1 retains trashed records, comments, activity, answers, and results until an
explicit protected operational retention policy is adopted. There is no
automatic purge or permanent-delete API. The 24-hour response ledger expiry
does not expire domain history. The [database recovery guide](DATABASE.md#backup-and-isolated-restore)
describes isolated restoration. For backup scheduling and retention, see the [operations runbook](operations-runbook.md).
