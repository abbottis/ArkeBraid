# Artifact references API

Artifact references are first-class, typed pointers from a task (or a project)
to an external artifact. They are informational only: they never change task
lifecycle, claims, readiness or portability authority, and they carry no proof,
verification or authorization claim.

## Kinds

| Kind                | Provider | Required fields                                            |
| ------------------- | -------- | ---------------------------------------------------------- |
| `pull_request`      | `github` | `repo_owner`, `repo_name`, `external_ref`, canonical `url` |
| `commit`            | `github` | same as above                                              |
| `ci_run`            | `github` | same as above                                              |
| `document_url`      | `https`  | `url`                                                      |
| `report_url`        | `https`  | `url`                                                      |
| `generic_reference` | `https`  | `url` (no query string or fragment)                        |

GitHub references are normalized from a pull request URL, `owner/repo#number`,
a bare `#number` or commit SHA resolved against the project's `repo_url`. HTTPS
references must use `https://`; credentials (`user@host`) are rejected, and a
`generic_reference` may not contain a query or fragment. Document and report URLs
may keep a bounded query string but their fragment is stripped. The server
performs **no network request** to validate or fetch any reference and stores no
secret.

Optional immutable metadata is recorded per row: `label` (≤120), descriptive
`source` (default `user`, ≤64), `revision` (≤64), `commit` (7–40 lowercase hex)
and `version` (≤64). A reference may also point at a `progress_id` in the same
workspace, project and task. `created_by_id`/`created_at` are assigned by the
server.

## Routes

| Method   | Path                                                | Auth           | Success                             |
| -------- | --------------------------------------------------- | -------------- | ----------------------------------- |
| `GET`    | `/api/v1/tasks/{task_id}/references`                | `task:read`    | `200 ArtifactReferenceListResponse` |
| `POST`   | `/api/v1/tasks/{task_id}/references`                | `task:write`   | `201 ArtifactReference`             |
| `DELETE` | `/api/v1/tasks/{task_id}/references/{reference_id}` | `task:write`   | `200 ArtifactReference`             |
| `GET`    | `/api/v1/projects/{project_id}/references`          | `project:read` | `200 ProjectArtifactReferencePage`  |

`POST` requires a strong `If-Match` with the current task version and an
`Idempotency-Key`; it accepts `{ kind, ref? | url?, progress_id?, title?,
label?, source?, revision?, commit?, version? }` and returns `201` with
`Location` and `Idempotency-Replayed`. An unknown progress relation, or one
that belongs to another task, is `404 not_found`; a conflicting row is
`409 conflict_link_exists`; a stale version is `409 conflict_stale_version`. Add and remove bump
`task.version`. `DELETE` requires an empty body.

Task and project listings are bounded by `limit` (default 10) and keyset
`cursor`. Duplicates are collapsed by a distinct fingerprint **before** the row
limit is applied, and cursors are bound to the workspace, principal, scope and
selector so a cursor from another filter or project is rejected. The project
listing additionally accepts `kind` and `q` (title/label/source/url substring)
and returns `{ references, returned, next_cursor, summary }` where `summary`
is a nested `summary.summary` object carrying `total` plus `by_kind` and
`by_provider` count maps.

Legacy `/links` routes are unchanged strict projections over
`pull_request`/`commit` rows only; a CI run or HTTPS reference is invisible to
legacy list, delete and sync paths. Explicit GitHub sync still exists only on
`/links/{link_id}/sync`.

## Context opt-in

`GET /api/v1/projects/{project_id}/context` keeps its existing response shape
and remains compatible with established MCP context consumers. Artifact
references are opt-in: pass `references=true` to add a `references` section
(`scope` `project_artifact_references`, at most 10 items) and `references_cursor`
to continue from that section's `next_cursor`. Omitting both parameters returns
the previous context response unchanged. The section reuses the project
reference identity fingerprint and keyset contract, so a context cursor can
continue at `/projects/{project_id}/references` with the default selector.

## Portability

Export format `v3` carries exactly one full-fidelity `artifact_references`
collection and omits the legacy `external_links` collection. Import of a V3
bundle reuses the existing owner-session fence and `restore_decisions: true`
requirement; there is no separate `restore_references` flag. Imported references
are remapped under the target lock: an exact destination row id matches first,
then a deterministic project mapping; a conflicting meaning is rejected rather
than silently rebased. See [`PROJECT_PORTABILITY.md`](PROJECT_PORTABILITY.md).

## UI and MCP

The task detail page exposes a compact **Artifact references** panel with the
same add/remove/version/replay semantics as GitHub links. URLs open only when
the user activates them, with `target="_blank"` and `rel="noopener noreferrer"`.
The MCP adapter registers `list_task_references` and `list_project_references`
in the `core` profile and `manage_task_reference` in `planning`/`full`.
