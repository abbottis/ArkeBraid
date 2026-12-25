# Project portability

Project export and import move a project's planning state between instances.
The wire format is versioned so a newer export can still be read by an older
client and an older export can still be imported by a newer one.

## Routes

| Method | Path                                   | Auth                | Success                              |
| ------ | -------------------------------------- | ------------------- | ------------------------------------ |
| `GET`  | `/api/v1/projects/{project_id}/export` | `project:read`      | `200 ProjectExportVersioned`         |
| `POST` | `/api/v1/projects/import`              | human owner session | `200 ProjectImportResponseVersioned` |
| `POST` | `/api/v1/projects/{project_id}/import` | human owner session | `200 ProjectImportResponseVersioned` |

`GET …/export` accepts `format` (`v1` default, `v2`, `v3`, `v4`). The **default
export is the frozen V1 shape** — adding a new collection never changes a V1
response, so existing consumers and recorded fixtures keep their exact bytes.
Only an explicit `format=v2` adds the newer collections (currently decisions,
decision revisions, revision links and decision events). Explicit `format=v3`
adds one full-fidelity `artifact_references` collection instead of the legacy
`external_links` collection; there is no duplicate legacy link collection in a
V3 bundle. Explicit `format=v4` keeps every V3 collection and adds the evidence
graph: `task_submissions` (immutable result submissions with their snapshotted
criterion and server-derived digest) and `task_evidence` (every provenance class
with its artifact snapshot, historical criterion, verdict and links).

A V4 bundle additionally carries durable source provenance: each submission and
evidence row keeps its original author, subject, artifact and creation time
separately from the local restore attribution, so a restored record never
becomes a locally authored one. A `verified` attestation is restored as
`restored_verified`: it is preserved as history, never offered as a verification
subject and never promoted to local authority. Restored rows report
`restored: true` on the evidence and submission read routes.

`POST …/import` creates a new project; `POST /projects/{id}/import` merges into
an existing writable project. Both require the current human workspace owner as
a cookie session, and cookie writes also send the CSRF token. The key is taken
from the `Idempotency-Key` header. Each accepts `strategy` (`create_new`,
default on the create route; `merge_append_only`, default on the merge route),
boolean `dry_run` (default `false`) and a `bundle`; the create route also
accepts an optional `project_name`. Both return `strategy`, `dry_run`,
`project_id`, `created`, `skipped`, `appended_history` and bounded `warnings`,
plus the `Idempotency-Replayed` header. `project_imported` is recorded outside
the response JSON on qualifying writes; an unchanged V2 merge makes no project
or audit change (V1 merges keep their historical update and audit behaviour).

A V2, V3 or V4 bundle additionally requires `restore_decisions: true`. Owner
authority is re-checked inside the import transaction on preview, write and
replay, so a replayed key cannot restore decisions — or restored evidence —
without a currently valid owner session.
There is no separate `restore_references` flag: a V3 or V4 import remaps its
artifact references under the same target lock as every other row. A V4 import
links evidence to the resolved live reference id while keeping the original
source artifact id, and it validates every submission and evidence link — task,
submission, evidence, progress and immutable meaning — before writing, so a
changed or ambiguous row is rejected without partial effects. Import failures
return `validation_failed` for malformed bundles, unmapped progress or
cross-task progress relations, and conflicting immutable reference meaning, and
`conflict_link_exists` when an incoming row collides with an existing primary
key; a dry run reports the same failures without writing.

## Identity, remapping and history

- Every exported id is a UUID. On import, ids are remapped deterministically
  from the target project id, so the same bundle merged into the same project
  resolves each source id consistently; an entity that exactly matches an
  existing target row keeps that row's id rather than creating a duplicate, and
  distinct projects never share primary keys. A create-new import uses a fresh
  project id, so its rows differ from any other import.
- Artifact references are matched by exact destination row id first, then by a
  deterministic project mapping. Two source rows that map to the same target row
  but carry different meaning are rejected instead of silently rebased; the
  immutable metadata is preserved and validated against the remapped task and
  progress relations. Legacy GitHub `pull_request`/`commit` URLs are preserved
  verbatim, including an ordinary query string, so a project's own V3 export
  merges back without re-normalizing the lookup; the strict canonical URL rules
  apply only to new typed references and CI runs.
- Participant references are resolved by principal id against the target
  workspace's memberships; display names are never used for matching. An
  unknown required actor is attributed to the importing principal and an unknown
  assignee is cleared; these resolutions are reported as bounded `warnings`.
  No users or memberships are created during import.
- Append-only history (`answer_revisions`, `question_events`, `task_progress`,
  `comments`, decision revisions/links/events) is matched by stable identity so
  an identical re-import skips those rows. Decision revisions are compared
  field-by-field and decision revision links must match the existing link set
  exactly; a conflicting or ambiguous mapping (for example a task link that maps
  to two different tasks) aborts the whole import atomically, including in a
  dry run.
- Decisions imported from another project keep their revision numbering and
  their typed origin references. A terminal decision (`accepted`, `rejected`,
  `superseded`) that this import actually restores gets one local `restored`
  attestation whose actor is the importing owner; its metadata keeps the
  original binding actor and instant plus any preceding restoration
  attestations as source provenance. Source `restored` rows are not copied, and
  an already-restored decision gets no duplicate attestation, so the bundle can
  be exported and restored again without losing provenance or duplicating
  events.

## Validation and atomicity

The bundle is validated before anything is written: unique ids per collection,
referential integrity, acyclic dependencies, and — for V2/V3 — the decision
supersession shape (a `superseded` decision must have exactly one successor, a
predecessor may only exist on `accepted`/`superseded`, no self references,
reciprocal pointers, and a current revision whose content matches the current
row). Imported decision rows are inserted in one bounded, FK-compatible
set-based statement inside the import transaction, so a chain with both immediate
predecessor and successor pointers resolves atomically; revisions, links, events
and local restoration attestations are appended as validated individual rows.

## Archive and retention

Importing into an archived project is refused by the shared `writable(project)`
check. Rejected and superseded decisions are retained on import exactly as they
are on export; there is no delete path.

See [`DECISIONS_API.md`](DECISIONS_API.md) for the decision model and
[`DATABASE_PRIVILEGES.md`](DATABASE_PRIVILEGES.md) for the runtime grants that
protect the append-only history.
