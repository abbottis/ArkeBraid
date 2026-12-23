# Decisions API

Project decisions are an explicit, bounded record of an accepted or rejected
choice. A decision is **not** a question, an answer, a comment or a task: it
promotes a choice that matters to the project into a first-class record with its
own authority, revision history and audit trail. An ordinary answer stays an
answer. Promoting an answer to a decision is an explicit, separately authorized
action that links the decision to the originating answer revision.

This document describes the HTTP surface. The MCP surface is described in
[`MCP_ADAPTER.md`](MCP_ADAPTER.md); the project-scoped startup projection is
described in [`STARTUP_RECOVERY.md`](STARTUP_RECOVERY.md).

## Scope and authority

Decisions are project scoped. Every route is `POST|GET|PATCH /api/v1/projects/:project_id/decisions…`
and reuses the existing project lifecycle, ACL and audit constructs.

| Action                                    | Required authority                                    |
| ----------------------------------------- | ----------------------------------------------------- |
| `POST …/decisions` (propose)              | `project:write`                                       |
| `PATCH …/decisions/:decision_id` (revise) | `project:write` **and** the original proposer         |
| `POST …/decisions/:decision_id/accept`    | human workspace owner **or** human project maintainer |
| `POST …/decisions/:decision_id/reject`    | human workspace owner **or** human project maintainer |
| `POST …/decisions/:decision_id/supersede` | human workspace owner **or** human project maintainer |

"human" means a current session proof; a named agent with a project write grant
may propose but can never accept, reject or supersede. The binding check is not
delegated to the generic maintain helper: the command re-checks the workspace
owner shortcut and the current project maintainer role inside the same
project-locked transaction, and it re-runs on idempotent replay.

## States and revisions

A decision has exactly one current revision and one state. Revision numbers are
consecutive per decision and only increase.

| State        | Meaning                                                 |
| ------------ | ------------------------------------------------------- |
| `proposed`   | Open proposal. May be revised by the original proposer. |
| `accepted`   | Binding. May be superseded.                             |
| `rejected`   | Explicitly not taken. Terminal.                         |
| `superseded` | Replaced by exactly one successor decision. Terminal.   |

The terminal transition is **atomic**: accept, reject and supersede check the
state, the task/answer links and the revision inside the idempotent `execute`
callback, and they close the prior decision before the successor's first revision
is written. The database enforces the same shape: a `superseded` decision must
carry a successor, a predecessor may only exist for `accepted`/`superseded`,
and a decision may never be its own predecessor or successor. Rejected and
superseded decisions are retained; there is no delete API.

Every change appends a `decision_revisions` row and a `decision_events` row.
Revisions, revision links and events are **append-only**: three
`reject_*_mutation()` triggers reject `UPDATE`, `DELETE` and `TRUNCATE` with
SQLSTATE `55000`, and the migration's updated privileges grant the runtime role
`SELECT, INSERT` only on those tables.

## Identity, links and events

- `id` is a decision UUID. `workspace_id`, `project_id` and all actor ids are
  UUIDs from the same tables as the rest of the project model.
- `origin` is `{origin_kind, origin_question_id, origin_answer_revision}` where
  `origin_kind` is `prose`, `question` or `answer`. An answer origin must name a
  real `(question, answer_revision)` pair; the origin is stored as typed source
  provenance and does not mutate the answer.
- `links` is the current revision's task relation, an array of `{task_id}`
  capped at 10 by contract (the domain accepts up to 100 for an import). Links
  are part of the revision and are versioned with it.
- `events` are `proposed`, `revised`, `accepted`, `rejected`, `superseded` and
  `restored`, each with the server-attributed actor, a reason where required,
  and a server timestamp. `restored` is only produced by project import and is
  attributed locally to the importing owner, with the source actor and time kept
  in typed metadata.

## Routes

| Method  | Path                                                       | Auth            | Success                                  |
| ------- | ---------------------------------------------------------- | --------------- | ---------------------------------------- |
| `GET`   | `/projects/{project_id}/decisions`                         | `project:read`  | `200 DecisionListResponse`               |
| `POST`  | `/projects/{project_id}/decisions`                         | `project:write` | `201 DecisionWriteResponse` + `Location` |
| `GET`   | `/projects/{project_id}/decisions/{decision_id}`           | `project:read`  | `200 DecisionDetail`                     |
| `PATCH` | `/projects/{project_id}/decisions/{decision_id}`           | `project:write` | `200 DecisionWriteResponse`              |
| `POST`  | `/projects/{project_id}/decisions/{decision_id}/accept`    | human maintain  | `200 DecisionWriteResponse`              |
| `POST`  | `/projects/{project_id}/decisions/{decision_id}/reject`    | human maintain  | `200 DecisionWriteResponse`              |
| `POST`  | `/projects/{project_id}/decisions/{decision_id}/supersede` | human maintain  | `200 DecisionWriteResponse`              |
| `GET`   | `…/decisions/{decision_id}/history`                        | `project:read`  | `200 DecisionHistoryResponse`            |
| `GET`   | `…/decisions/{decision_id}/revisions`                      | `project:read`  | `200 DecisionRevisionListResponse`       |
| `GET`   | `…/decision-activity`                                      | `project:read`  | `200 DecisionActivityResponse`           |
| `GET`   | `/projects/{project_id}/decision-search`                   | `project:read`  | `200 DecisionSearchResponse`             |

### Query and body shapes

`GET …/decisions` accepts `limit` (1–100, default 25), `cursor`, `state`
(`proposed|accepted|rejected|superseded`) and `task_id`. Passing `task_id` adds
the current-revision task relation to the **project-scoped SQL predicate before
pagination**, so a linked decision beyond the first unfiltered page is still
returned. The cursor is bound to the actor, project, state and task filter, so
the default list keeps its previous cursor fingerprint. Responses are
`{items, returned, next_cursor, scope: 'project_decisions'}`.

`POST …/decisions` accepts `{title, body?, origin?, links?, idempotency_key}`.
`title` is required, trimmed and nonblank; `body` defaults to `''`; `origin`
defaults to `{origin_kind:'prose'}`; `links` defaults to `[]` and is capped at 10.
The response carries `ETag` and `Idempotency-Replayed`.

`PATCH …/decisions/{id}` accepts `{title?, body?, origin?, links?, idempotency_key}`
with `If-Match: <decision.version>` and requires at least one editable field.
Only the original proposer may revise, and only while the decision is
`proposed`; the server bumps `decision.version` and appends a `revised` event.

`accept`, `reject` and `supersede` accept `{reason?, idempotency_key}` (plus
`{title, body?, origin?, links?}` for `supersede`) with `If-Match`. The body is
re-validated after the cached replay, so a revoked human session or a lost
maintainer role cannot take effect through a replayed key.

## Idempotency, concurrency and errors

All writes require an explicit `idempotency_key` and reuse the existing
24-hour idempotent replay. Replay is only returned when the request hash matches
**and** the actor still passes the access check inside the callback; otherwise a
new execution runs. A lost access decision produces `409 conflict_stale_version`
on a version mismatch and `403 forbidden` on an authority failure.

Two concurrent superseders produce one winner: the successor insert takes the
existing project advisory lock and the `…_successor_unique` partial index makes a
second competing successor impossible. A request naming a successor that is
itself superseded, or a decision that is already superseded, fails with
`validation_failed` / `conflict_stale_version`.

Errors use the existing envelope and codes: `400 validation_failed`,
`403 forbidden`, `404 not_found`, `409 conflict_stale_version`,
`409 idempotency_conflict`, `423 project_archived`.

## Archive and retention

Archived projects keep decision reads. Writes are refused with
`project_archived` through the shared `writable(project)` check, exactly like
the rest of the project model. Rejected and superseded decisions are never
removed, so the history, the supersession chain and the audit trail survive
archival.

## Project export and import

The default export remains the frozen V1 shape; decision collections are only
present in an explicit V2 export. A V2 import requires `restore_decisions: true`
and a current human owner session, and it re-checks that consent and the owner
session in the same project-locked transaction. Imported revisions, links and
events are compared by content (and by exact link set) against the stored
history; identical deterministic rows are skipped, any conflicting or ambiguous
mapping aborts the whole import atomically. Terminal decisions imported from
another project are attested locally to the importing owner with a `restored`
event that carries the source actor and time as typed metadata, so a restored
bundle can be exported and restored again without losing provenance. See
[`PROJECT_PORTABILITY.md`](PROJECT_PORTABILITY.md) and
[`DATABASE_PRIVILEGES.md`](DATABASE_PRIVILEGES.md).
