# Project portability

Project export and import move a project's planning state between instances.
The wire format is versioned. The **default export is the frozen V1 shape**, so
a consumer written against V1 keeps its exact bytes, and a newer instance reads
and imports that V1 bundle. A newer bundle uses an explicit opt-in schema with
separate collections; an older strict reader is allowed to reject it, so a
newer export is not promised to be readable by an older client. An older V1
export is imported by a newer client.

Project export/import moves **one project's versioned projections**, including
identifiers and history, and intentionally omits active runtime state; it is not
a full database backup. It is not a reusable template format. Reusable templates
use the separate inert `arkebraid.template` v1 document and the
`/api/v1/projects/{project_id}/templates` routes; their structured fields carry
no task, project, workspace or principal identifiers, no history and no
authority, and applying one creates ordinary local work. See [CORE_API.md](CORE_API.md#reusable-templates)
and [TEMPLATES.md](TEMPLATES.md). Template import never restores a project
bundle.

## Routes

| Method | Path                                   | Auth                | Success                              |
| ------ | -------------------------------------- | ------------------- | ------------------------------------ |
| `GET`  | `/api/v1/projects/{project_id}/export` | `project:read`      | `200 ProjectExportVersioned`         |
| `POST` | `/api/v1/projects/import`              | human owner session | `200 ProjectImportResponseVersioned` |
| `POST` | `/api/v1/projects/{project_id}/import` | human owner session | `200 ProjectImportResponseVersioned` |

`GET …/export` accepts `format` (`v1` default, `v2`, `v3`, `v4`, `v5`, `v6`, `v7`, `v8`). The **default
export is the frozen V1 shape** — adding a new collection never changes a V1
response, so existing consumers and recorded fixtures keep their exact bytes.
Only an explicit `format=v2` adds the newer collections (currently decisions,
decision revisions, revision links and decision events). Explicit `format=v3`
adds one full-fidelity `artifact_references` collection instead of the legacy
`external_links` collection; there is no duplicate legacy link collection in a
V3 bundle. Explicit `format=v4` keeps every V3 collection and adds the evidence
graph: `task_submissions` (immutable result submissions with their snapshotted
criterion and server-derived digest) and `task_evidence` (every provenance class
with its artifact snapshot, historical criterion, verdict and links). Explicit
`format=v5` keeps every V4 collection and adds the immutable review graph:
`review_policies` (project review-mode revisions), `review_requests` (each
raised review with its frozen criterion and the reviewed task version) and
`review_decisions` (the single decision recorded against a request, with its
reason). Explicit `format=v6` keeps every V5 collection and adds the bounded
recurrence graph: `recurrence_series` (each series with its lifecycle and
creation instant), `recurrence_series_revisions` (every immutable revision with
its cadence, bounds, planned snapshot and source author) and
`recurrence_occurrences` (each materialised occurrence with the exact revision
that produced it and the scoped task it became). Explicit `format=v7` keeps
every V6 collection and adds the bounded milestone graph: `milestones` (each
project milestone with its authored name, description, date-only target and
archived state) and `task_milestone_links` (the optional one-per-task
membership). Explicit `format=v8` keeps every V7 collection and additionally
carries the optional task estimate in minutes on each task. The V1 shape, the V1
default and every V1–V7 response, outcome and recorded replay are unchanged;
V8 is a new opt-in format and changes nothing that V1–V7 already return.

A V4 bundle additionally carries durable source provenance: each submission and
evidence row keeps its original author, subject, artifact and creation time
separately from the local restore attribution, so a restored record never
becomes a locally authored one. A `verified` attestation is restored as
`restored_verified`: it is preserved as history, never offered as a verification
subject and never promoted to local authority. Restored rows report
`restored: true` on the evidence and submission read routes.

A V5 bundle carries the same kind of provenance for review history. Each
`review_policies`, `review_requests` and `review_decisions` row reports its
source actor, its source instant and its own `restored` flag separately from the
local restore attribution, and a restored row keeps the ordinal it had at the
source (`revision_version`, `request_version`). Restored review rows are history
only: an import never creates a live `task_review_pending` pointer, never binds a
claim, never makes a restored revision the project's current policy and never
grants review, rework or verification authority. A restored request therefore
reads as an unresolved historical record, not as a waiting review, and a restored
decision never changes the lifecycle, policy or grouping/dependency state of an
existing local task.

A V6 bundle carries the same kind of provenance for recurring work. Each
`recurrence_series` row reports its source lifecycle and creation instant, and
each `recurrence_series_revisions` row reports its source author and source
instant, all separately from the local restore attribution and from the
`restored` flag. A restored non-ended series lands **paused** with a NULL next
date and a private, revision-bound park marker written in the same import
transaction, so bundle data alone can never create a schedulable series: a bare
resume is refused and only an explicit local reauthorisation (a fresh revision)
followed by a separate resume can make it schedulable again. A restored ended
series stays ended and is not parked. The planned snapshot keeps its original
assignee reference only when that principal exists in the target workspace;
otherwise it is cleared and reported as a warning, so a later local
reauthorisation cannot silently revive a foreign assignee. No occurrence ever
creates, mutates or re-executes a task: it links to the already-resolved
imported task, and importing a recurrence graph never advances the scheduler.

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

A V2, V3 or V4 bundle additionally requires `restore_decisions: true`. A V5
bundle requires `restore_decisions: true` **and** an explicit
`restore_reviews: true`, so the review graph is restored only by a request that
names it. A V6 bundle additionally requires an explicit
`restore_recurrence: true`, so the recurrence graph is restored only by a
request that names it too. A V7 bundle additionally requires an explicit
`restore_milestones: true`, so the milestone graph is restored only by a
request that names it too, and all four consents are then required together. A
V8 bundle additionally requires an explicit `restore_estimates: true`, so a V8
import requires all five consents together. `restore_reviews`,
`restore_recurrence`, `restore_milestones` and `restore_estimates` are
opt-in, never a default; each is rejected as an unknown scope on a bundle that
cannot carry it — in particular, enabling `restore_milestones: true` on an
older bundle is refused — and an older bundle without `restore_decisions` is
rejected as before. The V1–V7 response versions, their shapes, their replays
and their matching compatibility are unchanged; V7 and V8 are additional
versions, not revisions of them. Owner authority is re-checked inside
the import transaction on preview, write and replay, so a replayed key cannot
restore decisions, restored evidence or restored review history without a
currently valid owner session.
There is no separate `restore_references` flag: a V3 or V4 import remaps its
artifact references under the same target lock as every other row. A V4 import
links evidence to the resolved live reference id while keeping the original
source artifact id, and it validates every submission and evidence link — task,
submission, evidence, progress and immutable meaning — before writing, so a
changed or ambiguous row is rejected without partial effects. A V5 import
resolves the same scoped task and submission ids and then validates the whole
review graph: one decision per request, a request raised by its submission's
submitter, a decision recorded by someone other than that submitter and never
before the request or the submission, an ordinal that is unique per project
(`revision_version`) and per task (`request_version`), an immutable criterion
that matches the submission it reviews, a coherent `mode`/`generation` pair and a
known, same-task submission. A row whose ordinal is already held by a different
row is rejected instead of being silently renumbered, because renumbering would
lose the source ordinal. A V6 import resolves the same scoped task identities
and then validates the recurrence graph before any write: the current revision
must be the highest immutable revision the bundle carries for that series (so a
later local reauthorisation can never append an ordinal that is already
present), a cursor pair must satisfy `skipped_through < next`, every occurrence
must name an addressed revision that exists and must fall on a real slot of that
revision's schedule, and every occurrence task must be a scoped, exactly
resolved import target. A well-typed but internally inconsistent graph is
refused in the dry run and the apply alike, with `validation_failed` and no
partial row. Import failures
return `validation_failed` for malformed bundles, unmapped progress or
cross-task progress relations, and conflicting immutable reference meaning, and
`conflict_link_exists` when an incoming row collides with an existing primary
key; a dry run reports the same failures without writing.

A merge respects the fence a live review request already puts on the target
project. A new child whose resolved parent, a new prerequisite whose dependent,
or a new active blocker whose task is a local task with a pending request is
refused with `review_required`, exactly like the ordinary guarded task and
dependency commands, and a dry run refuses it too, because attaching either
would re-author the topology or readiness the pending request is being decided
against. An unchanged bundle still merges back with no write and no audit record,
and a bundle whose new rows only touch tasks without a pending request applies as
before.

## V7 milestone provenance and bounded export

A V7 bundle carries the authored milestone planning content and nothing that
grants authority. Each `milestones` row reports its own source author, source
creation instant and, when archived, its source archive author and instant;
each `task_milestone_links` row reports its source author and source instant.
Those values are **observational provenance only**: they are recorded in the
bounded `milestone_provenance` entry of the **private `project_imported`
audit** — never in a JSON response or a dry-run report (at most 200 entries per
collection, with a `truncated` flag) — and are never re-applied as local
authority, never turned into synthetic users and never copied into authored
content. Each milestone provenance entry keeps its mapped source and target ids
with the source author, source creation instant and, when archived, the source
archive author and instant; each link provenance entry keeps its mapped source
task, target task, source milestone and target milestone with the source author
and source creation instant. Every restored row is authored by the current
human owner and carries the local import instant. A later re-export of a
restored project therefore reports the _local_ owner and import instant as that
row's source, not the original remote one; the original remote actor is
preserved only in the private import audit of the run that created the row.
Nothing about milestones is copied from a bundle into policy, work, alerts or
readiness.

The two V7 collections are read with an explicit bound: the export reads one row
past the declared maximum (500 milestones, 20 000 memberships) and fails with a
typed `service_unavailable` error on overflow instead of emitting a partial
bundle or surfacing a raw schema parse failure. Older export formats never run
those queries and keep their exact prior shape.

A V7 import resolves each membership from the actual source-task-to-target-task
map the create and merge paths already built — the preserved native target id
or the deterministic target id — never from a task number alone. A number-only
match is refused instead of attaching a milestone to an unrelated local task,
and two distinct source tasks that resolve to one target task are refused as an
ambiguous assignment. A target task that already carries a different milestone
conflicts and is never overwritten. An already-local target task whose
membership changes advances its task `version` and `updated_at` exactly once in
the same project transaction, with the established max-version guard in the dry
run and the apply alike, so the scoped membership ETag changes exactly like a
normal planning edit; a task the import inserts already begins with its initial
membership and is never bumped, and an unchanged repeat, a self-export or a
rejected import never bumps. Lifecycle, active claim generation, acceptance
criteria and pending review are untouched by a restored link.

## V8 task estimates

A V8 bundle is the full-fidelity format: it carries every V7 collection plus
`estimate_minutes` on each task, an integer of authored effort in minutes or
`null`. The column is **nullable and optional**, and the two states are
distinct: `null` means _unknown_ and is carried as `null`, while `0` means a
known zero and is carried as `0`. A V8 bundle never invents an estimate and
never defaults one, so an export of a project whose estimates were never
authored restores exactly as unknown. Estimates are planning metadata only:
restoring one never changes scheduling, readiness, claim state, task versions or
any reported elapsed time, and no task projection other than the explicit
planning read route exposes it.

An import accepts a V8 bundle only with `restore_estimates: true` in addition to
the inherited `restore_decisions`, `restore_reviews`, `restore_recurrence` and
`restore_milestones` consents. A missing flag, or a flag naming a scope the
bundle cannot carry, is refused as `validation_failed` before any effect.

A V8 import attaches an estimate only to a task the bundle named by its own
scoped native id or by the deterministic id derived from it — the same mapping
the other V7 collections use. A task matched by task number alone is never an
identity, so a non-null estimate for it is **not attached** and is reported in
the `estimates.unmapped` counter with a warning; a `null` for a number-only
match is not intent and is reported neither as restored nor as unmapped. Two
distinct source task ids that would both present an estimate to one target task
are refused as `validation_failed`, exactly like an ambiguous milestone
assignment, so a value is never applied to whichever task a loop reaches first.

On a create-new import every source task is inserted, so each non-null estimate
is attached atomically with its own task row and counted in `estimates.restored`.
On a merge an inserted task is treated the same way, while a task the bundle
matches to an already-local target is never rewritten: an equal value is counted
as `estimates.unchanged` with no write, and a differing value keeps the
target's established estimate and is counted as `estimates.conflicted` with a
warning. The import never silently overwrites a local estimate, and it never
reports full restoration while an estimate was dropped.

The V8 report adds one `estimates` object with `restored`, `unchanged`,
`conflicted` and `unmapped` counts. They are planned by the same code path on a
dry run and an apply, so dry-run and applied counts agree, and an idempotent
replay returns the recorded report unchanged. The counts are also recorded in
the bounded private `project_imported` audit entry; the estimate value itself is
never copied into audit metadata. A V8 re-export of a restored project reports
the restored values, so a V8 round trip preserves every non-conflicted estimate
including zero and unknown. Imports of V1–V7 bundles are unaffected: they carry
no estimate intent, leave the column untouched, and keep their exact report
shapes.

## Context snapshots are out of interchange

Context snapshots, their retained working rules and acceptance criteria, and the
per-project context policy are deliberately absent from every transfer format.
V1 through V7 keep their schemas, default projection and behavior unchanged and
carry no snapshot, policy or capacity row; V8 adds only the task estimate and
shares the same deliberate exclusion, so a V8 export never reads those tables
and a V8 import never creates or changes them. The same exclusion applies to
project clone and template flows. Importing a project therefore cannot restore
a remote retention decision or recover another workspace's retained text, and
the policy stays whatever the target project's own owner set. Retained text that
already exists locally is not affected by an export or import. See
[context snapshots](CONTEXT_SNAPSHOTS.md).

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
- Review history is matched like the rest of the evidence graph: a row that
  already exists with the same id, or the deterministic target id, must be equal
  on every immutable field (mode, ordinals, actors, criterion and instants) or
  the import is rejected. A matching row is skipped rather than cloned, so a
  project's own V5 export merges back with no write and no audit record.
- Recurring work is matched the same way. A stored series is matched by exact
  id or deterministic target id and compared on its origin lifecycle, its
  origin instant and its current revision ordinal; a stored revision is compared
  on every immutable field plus its origin author and instant; a stored
  occurrence is compared on its resolved series, its local date, its addressed
  revision and its resolved task. The mutable runtime cursor (`next_local_date`)
  is deliberately never compared, so a self-merge after the local scheduler
  advanced cannot spuriously conflict, and a matching row is skipped rather than
  cloned, so a project's own V6 export merges back with no write, no re-park and
  no audit record. An occurrence link under an **existing** (matched) series is
  compared only against an exact existing link: a link the target does not
  already hold is refused with `validation_failed` rather than appended, because
  an asserted future occurrence under a live local schedule would occupy a
  unique date or task point without a trusted local materialisation. Only a
  **new** parked series appends its occurrences, and even then a new occurrence
  may resolve to a native existing target task.
- A live project review revision is allocated inside the locked transaction as
  the first ordinal no row holds — local or restored — so restoring history never
  blocks the next real activation, and the default `direct` mode is untouched
  until an owner activates review.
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
For V5 the same pre-write validation covers the review graph, so a malformed or
ambiguous review link fails atomically with `validation_failed` and no partial
row. For V6 the same pre-write validation covers the recurrence graph — series
identity, revision ordinals and cadence shape, occurrence slots, revision and
task references and the stored-series comparison — so a malformed, remapped or
inconsistent recurrence link fails atomically with `validation_failed` and no
partial row. Timestamps are compared at full microsecond precision, so an instant
that differs only in its sub-millisecond fraction is still detected.

## Archive and retention

Importing into an archived project is refused by the shared `writable(project)`
check. Rejected and superseded decisions are retained on import exactly as they
are on export; there is no delete path.

See [`DECISIONS_API.md`](DECISIONS_API.md) for the decision model and
[`DATABASE_PRIVILEGES.md`](DATABASE_PRIVILEGES.md) for the runtime grants that
protect the append-only history.
