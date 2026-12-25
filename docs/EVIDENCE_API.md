# Evidence API

Evidence records what is known about a task and where that knowledge came from.
It is deliberately separate from task completion: recording evidence, submitting
a result or verifying a submission never changes task lifecycle, never claims a
task and never releases a claim.

Every evidence write needs an authenticated actor and the task's project scope.
There are exactly four write routes, and each uses the ordinary `Idempotency-Key`
header and returns `Idempotency-Replayed`. None of them takes `If-Match` and none
changes the task version, because they never mutate the task. A repeated request
with the same key and the same body replays the stored result instead of writing
again, including the provider-observation route, which does not re-fetch.

| Method | Path                                             | Access | Body                                                             |
| ------ | ------------------------------------------------ | ------ | ---------------------------------------------------------------- |
| GET    | `/api/v1/tasks/{task_id}/submissions`            | read   | —                                                                |
| POST   | `/api/v1/tasks/{task_id}/submissions`            | write  | `result`                                                         |
| GET    | `/api/v1/tasks/{task_id}/evidence`               | read   | —                                                                |
| POST   | `/api/v1/tasks/{task_id}/evidence`               | write  | `artifact_id`, `verdict`, optional `progress_id`/`submission_id` |
| POST   | `/api/v1/tasks/{task_id}/evidence/observations`  | write  | `reference_id`                                                   |
| POST   | `/api/v1/tasks/{task_id}/evidence/verifications` | write  | `evidence_id`, `submission_id`, `verdict`                        |

## Submissions

`POST /tasks/{task_id}/submissions` records an immutable result submission.

```json
{ "result": "The release checklist is wired end to end." }
```

The server attributes the submitter, snapshots the task's `acceptance_criteria`
at that moment (with `criteria_missing: true` when the task has none) and stores
the task version it observed. The criterion text, its version and its SHA-256
digest are server-derived: a caller cannot supply them. A submission is never a
completion, so a task can hold a submission and still be open.

## Evidence records

`POST /tasks/{task_id}/evidence` records evidence against a scoped task
reference.

```json
{ "artifact_id": "9d2f…", "verdict": "satisfied" }
```

The server resolves `artifact_id` under the project lock and snapshots the
reference's canonical identity and source. Caller-supplied source fields are
rejected, and the imported `cached_state` of a GitHub reference is never treated
as a provider observation. `progress_id` and `submission_id` are optional and
must belong to the same task. A report linked to a submission adopts that
submission's immutable criterion and version rather than the current task text.
Contradictory reports and contradictory observations are all retained: evidence
is append-only and is never deduplicated, so a later observation never replaces
or erases an earlier one.

`POST /tasks/{task_id}/evidence/observations` records a bounded,
server-attributed observation for a GitHub pull request or commit reference.

```json
{ "reference_id": "9d2f…" }
```

The server performs the single canonical provider read outside the project lock,
then re-checks the actor, the source identity and the scope under the lock. Only
facts the provider actually returned are recorded: `observed_commit` is populated
only when the provider response matches the reference's canonical source, and it
stays `null` otherwise. The authored `commit` and `revision` are kept separately
and are never relabelled as provider-confirmed. Every observation carries
`verdict: "unknown"`: a provider status proves nothing about acceptance criteria.
A replay with the same key returns the stored observation without another
provider read, so a replay never depends on the provider being reachable.
There is no route that fetches a caller-supplied URL and no generic ingestion
path.

## Verification

`POST /tasks/{task_id}/evidence/verifications` records a local human
verification of another principal's submission.

```json
{
  "evidence_id": "…",
  "submission_id": "…",
  "verdict": "satisfied"
}
```

Verification is the only evidence operation that requires a distinct role. All
of the following must hold, checked inside the project lock before replay:

- the actor holds an active authenticated **human session**;
- the actor is the **human Owner** of the workspace or a **human Maintainer** of
  that project; an agent token never satisfies this;
- the submitter and the verifier are different principals;
- the evidence row is a live (non-restored) report bound to the supplied
  submission and matches its immutable task version, criterion reference,
  version, digest, text and `criteria_missing` flag.

Verification records the immutable submitted version, not the current task
revision, and it never upgrades a task. Restored history can never be verified
and never grants local authority. A same-request replay returns the stored
verification and remains idempotent.

## Provenance

`provenance` is one of:

| Value                  | Meaning                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- |
| `self_report`          | Authored by a named principal. Never verified by itself.                          |
| `external_observation` | Derived by the server from a provider response. Attaches no acceptance criterion. |
| `verified`             | A local human verification of another principal's live submission.                |
| `restored_verified`    | A `verified` attestation that arrived through a V4 restore. Historical only.      |

`restored` is a read-only projection of whether the row arrived through a restore.
The current human owner or project maintainer sees the verification affordance
only for another principal's valid local submission; restored rows, self-reports
and already verified rows are never offered it.

## Archives and trashed tasks

Evidence writes follow the ordinary task guard: an archived project is read-only
for project content, and a trashed task rejects evidence writes. The guard is
re-checked before replay, so a replay cannot bypass it.

## Project context

The bounded startup context keeps its released default shape. An opt-in
`evidence=true` query parameter adds an `evidence` section with at most ten
items, its `returned` count, a `truncated` flag and a `next_cursor` that points
back at the same context endpoint. See [STARTUP_RECOVERY](STARTUP_RECOVERY.md).
