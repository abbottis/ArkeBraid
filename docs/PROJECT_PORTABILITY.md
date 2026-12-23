# Project portability

Project export and import move a project's planning state between instances.
The wire format is versioned so a newer export can still be read by an older
client and an older export can still be imported by a newer one.

## Routes

| Method | Path                                   | Auth                | Success                     |
| ------ | -------------------------------------- | ------------------- | --------------------------- |
| `GET`  | `/api/v1/projects/{project_id}/export` | `project:read`      | `200 ProjectExportBundle`   |
| `POST` | `/api/v1/projects/import`              | human owner session | `200 ProjectImportResponse` |
| `POST` | `/api/v1/projects/{project_id}/import` | human owner session | `200 ProjectImportResponse` |

`GET …/export` accepts `format` (`v1` default, `v2`). The **default export is
the frozen V1 shape** — adding a new collection never changes a V1 response, so
existing consumers and recorded fixtures keep their exact bytes. Only an
explicit `format=v2` adds the newer collections (currently decisions, decision
revisions, revision links and decision events).

`POST …/import` creates a new project; `POST /projects/{id}/import` merges into
an existing writable project. Both are owner-only (a current human cookie
session plus the CSRF token) and both accept `strategy` (`dry_run` or `apply`),
an `idempotency_key`, and a `bundle`. Both return `strategy`, `dry_run`,
`project_id`, `created`, `skipped`, `warnings` and a `project_imported` audit
event.

A V2 bundle additionally requires `restore_decisions: true`. That consent is
checked again inside the project-locked transaction, together with the human
owner session, so a replayed key cannot restore decisions without a currently
valid owner.

## Identity, remapping and history

- Every exported id is a UUID. On import, ids are remapped deterministically to
  fresh UUIDs so the same bundle can be imported into the same project more
  than once without colliding.
- Imported actors are matched by `(workspace_id, kind, display_name)`. A
  participant that does not exist yet is created as an unassigned human member
  with a synthetic membership id; that member stays unassigned and is not
  counted as a real collaborator.
- Append-only history (`answer_revisions`, `question_events`, `task_progress`,
  `comments`, decision revisions/links/events) is compared by content and by
  exact link set. Identical deterministic rows are skipped; a conflicting or
  ambiguous mapping (for example a task link that maps to two different tasks)
  aborts the whole import atomically, including in a dry run.
- Decisions imported from another project keep their revision numbering and
  their typed origin references. A terminal decision (`accepted`, `rejected`,
  `superseded`) is attested locally to the importing owner with a `restored`
  event that carries the source actor and time in its metadata, so the bundle
  can be exported and restored again without losing provenance or duplicating
  events.

## Validation and atomicity

The bundle is validated before anything is written: unique ids per collection,
referential integrity, acyclic dependencies, and — for V2 — the decision
supersession shape (a `superseded` decision must have exactly one successor, a
predecessor may only exist on `accepted`/`superseded`, no self references,
reciprocal pointers, and a current revision whose content matches the current
row). Imported decisions, revisions, links and events are inserted in one
bounded, FK-compatible set-based statement inside the project lock, so a chain
with both immediate predecessor and successor pointers resolves atomically.

## Archive and retention

Importing into an archived project is refused by the shared `writable(project)`
check. Rejected and superseded decisions are retained on import exactly as they
are on export; there is no delete path.

See [`DECISIONS_API.md`](DECISIONS_API.md) for the decision model and
[`DATABASE_PRIVILEGES.md`](DATABASE_PRIVILEGES.md) for the runtime grants that
protect the append-only history.
