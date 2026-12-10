# Idea inbox and conversion

Each project can hold ideas with a title, description and recorded author.
The inbox lists open ideas by default. Conversion is an explicit command
which creates one root task and records its source idea.

Writers can [restore a trashed, unconverted idea](COLLABORATION_API.md#trash-and-retention)
with `POST /ideas/{idea_id}/restore`, a current `If-Match` and an
`Idempotency-Key`.

## Routes

All paths are relative to `/api/v1`.

| Method and path                     | Result                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `GET /projects/{project_id}/ideas`  | Paginated idea inbox. Use `state=open\|converted\|trashed`, `limit` or `cursor`. |
| `POST /projects/{project_id}/ideas` | Create an idea from `{title,description?}`.                                      |
| `GET /ideas/{idea_id}`              | Read the idea, its original author and any conversion or trash attribution.      |
| `PATCH /ideas/{idea_id}`            | Edit a live open idea's title or description.                                    |
| `DELETE /ideas/{idea_id}`           | Move a live open idea to trash with an empty request body.                       |
| `POST /ideas/{idea_id}/convert`     | Convert an idea to a task. Optional task fields are `priority` and `due_date`.   |

Reads and writes require the corresponding current project access. Browser
session mutations use the standard CSRF and Origin checks. Reads are scoped
to the authenticated workspace. The inbox orders by idea ID, defaults to
25 records and caps a page at 100. Continuations bind caller, workspace,
project and state.

Idea titles accept up to 200 Unicode code points and require nonblank text.
Descriptions accept up to 20,000 code points and default to empty. The
application preserves supported Unicode, whitespace and Markdown byte for
byte. The stored idea records the authenticated creator.

Idea creation, trash and conversion use the standard `Idempotency-Key`.
Patch, trash and conversion require a quoted `If-Match` for the current
idea version. Mutation responses include an `ETag`. Creation and
conversion return 201 and a `Location` for the created resource. Converted
and trashed ideas remain readable under their project permissions.

## Converting and retrying

Submit the idea version, a new key and the requested task options. An empty
body uses normal priority and no due date. The task receives the idea's exact
title and description, records the converter as its creator, and exposes
`origin_idea_id`. It begins open and unassigned with agent pull disabled.
The converted idea keeps its content at conversion and its original author.
It exposes
`converted_at`, `converted_by_id` and `converted_task_id`. The source link
remains visible when the task is in recoverable trash.

The project lock covers the decision and the write. Task number allocation,
task insert, conversion marker, attribution, audit and the saved response
commit in one transaction. A unique index on task origin gives PostgreSQL
an independent one-task constraint.

| Request                                                              | Result                                                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Same caller, key, version and options within the replay window       | The original 201 task response and `Idempotency-Replayed: true`, including after later task edits or trash. |
| Same caller and live key with changed intent                         | HTTP 409 `idempotency_conflict`.                                                                            |
| A new key, a different caller or an expired key for a converted idea | HTTP 409 `conflict_idea_converted`.                                                                         |
| A fresh conversion or write on a trashed idea                        | HTTP 409 `idea_trashed`.                                                                                    |
| A stale version on an editable idea                                  | HTTP 409 `conflict_stale_version`.                                                                          |

Replay requires current access to the project. The conversion marker persists
after the 24-hour response ledger expires. A failed transaction rolls back
the whole operation, including its task number and key.

Run `pnpm test:runtime` for migration and recovery checks.
