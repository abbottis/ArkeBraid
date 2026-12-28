# Core projects, tasks and hierarchy

ArkeBraid projects group tasks, subtasks and recoverable trash. This reference
covers project and task fields, lifecycle transitions, hierarchy and request
retry semantics. Related workflows have dedicated references for
[execution claims](EXECUTION_API.md), [readiness](READINESS_API.md),
[questions and handoffs](QUESTIONS_API.md), [idea conversion](IDEAS_API.md),
and [comments and activity](COLLABORATION_API.md).

The authenticated `GET /api/v1/openapi.json` document describes all implemented
JSON API operations, shared schemas, security, conditional headers, limits and
responses. Its inventory is checked against actual server registrations. API
names, values and error codes are English; the browser presents them in
en/de/es/fr. Authored content is preserved.

## Routes and permissions

| Route                                                                   | Behaviour                                                                                 |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GET /me`                                                               | Current authenticated identity                                                            |
| `GET /agents`                                                           | Owner-session named-agent list and canonical API origin                                   |
| `POST /agents`                                                          | Owner session; create a named agent without a token or grant                              |
| `GET /agents/{agent_id}`                                                | Owner-session agent detail with token and project-grant metadata                          |
| `POST /agents/{agent_id}/tokens`                                        | Owner session; issue one token, raw value disclosed exactly once                          |
| `POST /agents/{agent_id}/tokens/{token_id}/revoke`                      | Owner session; revoke one token; idempotent                                               |
| `PUT /projects/{project_id}/grants/{agent_id}`                          | Owner session; explicit `read`/`write` grant with optional pull                           |
| `DELETE /projects/{project_id}/grants/{agent_id}`                       | Owner session; revoke the grant; idempotent                                               |
| `GET /projects`                                                         | Scoped project list, bounded cursor pagination                                            |
| `POST /projects`                                                        | Owner-only creation in the authenticated workspace; active by default                     |
| `GET /projects/{project_id}`                                            | Scoped project detail and ETag                                                            |
| `PATCH /projects/{project_id}`                                          | Versioned project and repository metadata changes                                         |
| `POST /projects/{project_id}/pause`                                     | Pause an active project and retain its current claims                                     |
| `POST /projects/{project_id}/resume`                                    | Resume a paused project                                                                   |
| `POST /projects/{project_id}/archive`                                   | Archive an active or paused project with no active claims                                 |
| `POST /projects/{project_id}/unarchive`                                 | Explicitly return an archived project to active or paused                                 |
| `GET /tasks`                                                            | Project-scoped, filtered, paginated tasks; live records by default                        |
| `POST /tasks`                                                           | Create a root task or subtask. A root needs only project_id and title                     |
| `GET /tasks/ready`                                                      | Eligible unclaimed leaves, including permitted pull/resume. Requires current write access |
| `GET /tasks/{task_id}`                                                  | Scoped detail, including an authorised trashed record for recovery                        |
| `PATCH /tasks/{task_id}`                                                | Versioned ordinary task fields                                                            |
| `DELETE /tasks/{task_id}`                                               | Versioned recoverable trash, preserving ID/number/content                                 |
| `POST /tasks/{task_id}/restore`                                         | Restore a trashed task after checking its ancestors                                       |
| `POST /tasks/{task_id}/move`                                            | Change parent or position with current versions                                           |
| `POST /tasks/{task_id}/cancel`                                          | Cancel unfinished unclaimed work after its children are closed or moved                   |
| `POST /tasks/{task_id}/reopen`                                          | Reopen a live closed task after checking its ancestors                                    |
| `POST /tasks/{task_id}/claim`                                           | Acquire a generation for an eligible leaf                                                 |
| `POST /tasks/{task_id}/release`                                         | Release the current holder's generation; retain responsibility                            |
| `POST /tasks/{task_id}/complete`                                        | Claimed leaf, human quick or grouping completion                                          |
| `POST /tasks/{task_id}/recover`                                         | Explicit reason-bearing owner recovery                                                    |
| `GET /projects/{project_id}/decisions`                                  | Bounded project decision list; optional state and current-revision task filter            |
| `POST /projects/{project_id}/decisions`                                 | Propose a decision with an optional origin and task links                                 |
| `GET /projects/{project_id}/decisions/{decision_id}`                    | Scoped decision detail with its current revision and task links                           |
| `PATCH /projects/{project_id}/decisions/{decision_id}`                  | Revise a proposed decision; original proposer only                                        |
| `POST /projects/{project_id}/decisions/{decision_id}/accept`            | Human owner/maintainer binding accept                                                     |
| `POST /projects/{project_id}/decisions/{decision_id}/reject`            | Human owner/maintainer explicit reject                                                    |
| `POST /projects/{project_id}/decisions/{decision_id}/supersede`         | Human owner/maintainer atomic supersession with one successor                             |
| `GET /projects/{project_id}/decisions/{decision_id}/history`            | Bounded decision event history                                                            |
| `GET /projects/{project_id}/decisions/{decision_id}/revisions`          | Bounded immutable revision list                                                           |
| `GET /projects/{project_id}/decision-activity`                          | Bounded decision audit slice                                                              |
| `GET /projects/{project_id}/decision-search`                            | Scoped decision search over title, body and revision text                                 |
| `GET /projects/{project_id}/recurrence-series`                          | Bounded project series list; project-pinned cursor, `next_cursor` continuation            |
| `POST /projects/{project_id}/recurrence-series`                         | Human-session series creation from a planned task template                                |
| `GET /projects/{project_id}/recurrence-series/{series_id}`              | Scoped series detail with its current immutable revision and strong ETag                  |
| `GET /projects/{project_id}/recurrence-series/{series_id}/preview`      | Bounded upcoming occurrence dates without materialising tasks                             |
| `PATCH /projects/{project_id}/recurrence-series/{series_id}`            | Human-session versioned edit; appends a new immutable revision                            |
| `POST /projects/{project_id}/recurrence-series/{series_id}/pause`       | Human-session pause; the pass stops seeing the series                                     |
| `POST /projects/{project_id}/recurrence-series/{series_id}/resume`      | Human-session resume after an explicit authority recheck                                  |
| `POST /projects/{project_id}/recurrence-series/{series_id}/end`         | Human-session permanent end; never reactivates implicitly                                 |
| `POST /projects/{project_id}/recurrence-series/{series_id}/reauthorize` | Human-session explicit re-stake of authority (new revision)                               |
| `GET /projects/{project_id}/templates`                                  | Bounded project template summaries; archived rows opt-in                                  |
| `POST /projects/{project_id}/templates/capture-task`                    | Human-session capture of one task subtree as a task template                              |
| `POST /projects/{project_id}/templates/capture-project`                 | Human-session capture of a project plan as a project template                             |
| `POST /projects/{project_id}/templates/import`                          | Human-session inert import of a standalone `arkebraid.template` v1 document               |
| `GET /projects/{project_id}/templates/{template_id}`                    | Scoped template detail with immutable payload and strong ETag                             |
| `GET /projects/{project_id}/templates/{template_id}/export`             | Standalone portable template document; no identifiers or history                          |
| `PATCH /projects/{project_id}/templates/{template_id}`                  | Human-session versioned metadata-only edit                                                |
| `POST /projects/{project_id}/templates/{template_id}/archive`           | Human-session versioned archive or restore                                                |
| `POST /projects/{project_id}/templates/{template_id}/apply`             | Human-session apply or clone by stored template kind                                      |
| `GET /openapi.json`                                                     | Authenticated OpenAPI 3.1 contract                                                        |

All paths use `/api/v1`. Existing login/CSRF/logout and own-profile preferences
remain unchanged; see [authentication](AUTHENTICATION.md) and
[interface](INTERFACE.md).

Owners act within their workspace. Agents need explicit project ACLs; read-only
access cannot mutate or obtain executable-ready work. Agents with write access
can create/edit/trash/restore tasks and assign work to the human owner or another
eligible agent. Workspace project creation is owner-only: project-domain rights
do not allow an agent to create its own access grants. A live human owner
browser session may administer named agents, token metadata and explicit project
grants under CSRF/Origin enforcement; agents and anonymous callers have no HTTP
access, credential, membership or audit administration.

Every direct task selector resolves its actual fixed project, then rechecks
containment and permissions under that project's lock. A request cannot substitute
a different project/workspace/actor. Foreign or inaccessible records return 404;
a known read-only grant returns 403 on writes. Paused projects permit planning.
Archived projects permit reads and the explicit unarchive command. Already-committed
idempotent replays return their recorded response after current access checks.

## Project lifecycle

An owner or a named agent with current project write access can invoke the four
commands. Each requires a strong `If-Match` with the project's version. Cookie
sessions require CSRF. Pause, resume and archive accept an omitted or empty JSON
body. Unarchive requires exactly `{"status":"active"}` or `{"status":"paused"}`.
Each success returns the updated project and a strong `ETag`. Reusing the
previous version returns `409 conflict_stale_version`. An action from an invalid
state returns `409 invalid_transition` with a fresh version.

The commands and claim acquisition share the project advisory lock. A pause or
archive that commits first makes a queued claim fail with `project_paused` or
`project_archived`. A claim that commits first remains active through a pause
and prevents archive with `conflict_existing_claim`. While paused, writers can
plan and answer questions. Current holders can save progress, hand off and release
using refreshed task versions. Starting and completing execution require an active
project. An archive is read-only for project content and unarchiving does not
restore old generations.

Successful transitions increment the project version and every task version in
that project once, including trashed tasks. The status, task versions and
actor-attributed audit event commit together. A rejected transition leaves all of
them unchanged.

## Fields and versions

Project creation accepts name and optional description/objective/working_rules.
The server derives workspace and active status. Create and ordinary PATCH also
accept three independent, optional repository fields. Project reads return all
three, with `null` for absent values. PATCH uses `null` to clear a field and omission
to preserve it. The fields store descriptive references without network or
filesystem activity.

| Field                 | Accepted input                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `repo_url`            | Absolute HTTP, HTTPS, SSH or Git URL up to 2,048 UTF-16 units, with no userinfo, query or fragment. Invalid legacy URLs are presented as null. |
| `repo_default_branch` | A branch name such as `main` or `release/v1`, up to 255 UTF-16 units, using Git branch naming constraints.                                     |
| `repo_monorepo_dir`   | A slash-separated relative directory such as `apps/web`, up to 1,024 UTF-16 units. Empty, `.` and `..` components are rejected.                |

Project status, access, version and actor fields are server-managed. Creation
keeps its existing idempotency semantics, including replay of historical project
responses with missing repository fields represented as null.

A task has an immutable UUID and a positive per-project visible number that is
never reused after trash/restore. Creation accepts:

- Required project_id and a nonblank title (up to 200 Unicode code points).
- Description and acceptance_criteria, each up to 20,000 code points, default empty.
- Optional assignee_id, default null. A target must be active in the same workspace:
  the human owner or an agent with explicit write access to that project.
- Pull_enabled, default false; priority low/normal/high/urgent, default normal.
- Optional nonnegative position; default is the allocated visible number.
- Optional due_date, default null, as a real calendar `YYYY-MM-DD` in years 0001–9999.
- Optional `parent_id` and `parent_version`, supplied together to create a
  subtask under an unfinished live parent in the same project.

Date-only values use PostgreSQL DATE and return calendar text, without timezone
conversion. NUL/unpaired Unicode surrogates are rejected; authored whitespace,
accents and Markdown remain literal. IDs and visible numbers survive recovery.

Responses also include workspace_id, lifecycle, version, created_by_id,
created_at, updated_at, trashed_at/trashed_by_id and an assignee projection
`{id, kind, display_name}` or null. The response includes nullable `active_claim`
and `completion` projections plus the hierarchy fields `parent_id`, `child_count`
and `open_child_count`. `origin_idea_id` links a converted task to its source idea.
The child counts include live direct children and their unfinished
subset. See [execution reads](EXECUTION_API.md#current-state-reads). Internal allocation counters, credentials,
sessions and access configuration are excluded.

PATCH accepts only the ordinary task fields above, excluding project_id. It
requires at least one defined field. IDs, number, lifecycle, parent, claim,
generation, actor, audit, version and trash fields are server-managed. A
descriptive update increments the version and appends attributed audit metadata
in the same transaction. Active claims reject actual assignee/pull changes.
Unclaimed in-progress work can be deliberately reassigned; terminal assignment
changes remain closed. Trash of active or unfinished in-progress work is rejected.

PATCH, DELETE and restore require a current strong header such as
`If-Match: "3"`. Missing, weak, wildcard, multiple or stale versions fail with 409
`conflict_stale_version`. DELETE/restore accept an absent body or an empty object.
Trashed task edits fail `task_trashed`; a fresh trash/restore command in the wrong
state fails `invalid_transition`. Discovery uses `GET /tasks?project_id=...&trashed=true`;
detail remains available to authorised readers. No cascade or physical deletion
is performed.

## Hierarchy commands

Use `POST /tasks/{task_id}/move` with `{parent_id,parent_version,position?}` to
move a task under another parent. Set `parent_id` to null and omit
`parent_version` to move to the root. If supplied, `position` is a nonnegative
integer. A move retains the task's ID, descendants and history. The command
checks the task's `If-Match` and the target parent's version and refuses moves
of actively claimed tasks.

For exact ordering, pass
`relative: { "task_id": "<anchor UUID>", "version": 3, "side": "before" }`
with the target parent fields. Use either `relative` or `position`. The
anchor must be a live task in the same destination parent and lifecycle with
the given version. The project transaction places the subject before or after
the anchor in manual order. It can shift nearby unclaimed siblings when a
tie requires it, versioning and auditing each revised position. A stale
source, destination parent or anchor rejects the move. A placement that
already matches current order can return the existing task.

Use `cancel` or `reopen` with an empty body. Cancellation preserves assignment
and requires the direct live children to be closed or moved. Reopening restores
the task to `open` and requires every ancestor to be live and unfinished.
Reopen ancestors explicitly from the root down.

Creating, moving or restoring an unfinished subtask requires an unfinished
ancestor chain. A live terminal child can remain under a live terminal parent.
The service rejects cross-project targets with `not_found`, and cycles,
invalid ancestors or trash of a task with live children with
`conflict_hierarchy`. Trash preserves the parent link. Restore also checks
that the direct parent has no active claim.

A child attachment, removal, restoration or move invalidates affected parent
versions. Closing or reopening a live child also advances the direct parent
version because it changes eligibility. The project lock covers both these
writes and claim acquisition. The first child either converts the parent to
a grouping task or loses to a claim on the leaf.

## Retry-sensitive commands

Project/task creation, trash, restore, hierarchy and execution actions require an `Idempotency-Key` of 8–128
ASCII letters/digits or `._:-`. Generate a fresh random key for a new intent and
retain it for retries of that same intent. The window is 24 hours by database
clock. Responses expose `Idempotency-Replayed: true|false`; creations return 201,
Location and ETag, including on replay; trash/restore and execution actions return
200 with ETag. Every execution action also requires its original submitted version
and parsed body on retry; an old generation is never silently replaced.

The database key scope is principal + operation + hashed key. A separate SHA-256
hash covers canonical parsed intent, including selectors and an action's expected
version. Field order and omitted/explicit schema defaults do not change intent.
An omitted position is allocation-dependent and remains distinct from an explicit
position.
The mutation, allocation, audit and response record commit atomically. Concurrent
duplicates execute once. Same key/different intent returns 409
`idempotency_conflict`; same intent returns the original response even after the
current record version or trash state changes. No extra number or audit row is
created. Failed operations roll back without reserving a successful response.

Authentication/session generation, credential lifetime, membership and current
project rights are rechecked before a recorded response is returned. Revoked
access never replays private data. Expired rows are removed in bounded separate
maintenance transactions; a reused expired key is a new operation. Ordinary
PATCH uses its expected version rather than this replay mechanism.

## Lists and basic readiness

`GET /tasks` requires project_id and supports limit 1–100 (default 25), opaque
cursor, lifecycle, assignee_id (UUID or `unassigned`), parent_id (UUID for
direct children or `root` for top-level tasks), trashed=true/false and
`sort=priority|manual`. Results contain tasks, returned and next_cursor.
Access and filters precede limits. The default orders urgent/high/normal/low,
then position, creation time and ID. Manual order uses position, creation
time and ID. Continuation preserves database timestamp microseconds and is
bound to caller, workspace, project, filters and manual sort. Reusing a
cursor for another scope is 400. An optional `milestone_id` (UUID) restricts
results to tasks assigned to that project-scoped milestone; it is evaluated in
SQL before pagination and, when omitted, leaves the default query shape and
cursor fingerprint exactly as before.

`GET /tasks/ready` accepts project_id, limit and cursor, requires write access
and adds `scope: eligible_flat_leaf` and a `selection_reason` per item. It excludes
grouping tasks, active claims and tasks with any effective blocker before limits and includes own open/resumable work, human explicit
unassigned candidates, or unassigned agent pull with both task and ACL flags.
Paused/archived projects return no candidates. In a strict project a candidate
also needs a nonblank value for each required description or acceptance
criteria field. The scope value is retained
for existing clients of the flat list. See [readiness](READINESS_API.md) for
dependencies, blockers and the checks repeated under lock at acquisition.
See the [execution contract](EXECUTION_API.md) for reasons and action rules.
Task projections include `blocking_question_count`; linked question changes
increment the task version. [Question/progress detail routes](QUESTIONS_API.md)
preserve answers and handoffs independently of bounded lists and claim release.

## Project and task labels

Projects own a reusable label set. `GET /api/v1/projects/{project_id}/labels`
requires `project:read` and returns the scoped labels. `POST
/api/v1/projects/{project_id}/labels` requires `project:write` and an
`Idempotency-Key`; it returns `201` with `Location`, `ETag` and
`Idempotency-Replayed`. Label names are unique case-insensitively per project;
a duplicate returns `409 conflict_label_exists`. `PATCH
/api/v1/projects/{project_id}/labels/{label_id}` requires a strong `If-Match`
and returns `409 conflict_stale_version` on a stale version or
`409 conflict_label_exists` on a name collision. `DELETE
/api/v1/projects/{project_id}/labels/{label_id}` requires `If-Match` and an
`Idempotency-Key`, and removes the label's assignments on tasks and ideas
atomically.

`PUT /api/v1/tasks/{task_id}/labels` requires `task:write`, `If-Match` and an
`Idempotency-Key`. It replaces the task's labels with at most 20 unique
`label_ids`; foreign or unknown label IDs return `404 not_found`. The write
bumps `task.version` and preserves active claims.

Task reads (`GET /api/v1/tasks`) return `label_id` and `triage`, where `triage`
is `ready_for_handoff`, `waiting_clarification` or `blocked`. Idea reads (`GET
/api/v1/projects/{project_id}/ideas`) return `label_id`. Task and idea creation
accept `label_ids`, and `POST /api/v1/ideas/{idea_id}/convert` carries the
source idea's labels to the new task.

Personal Saved Views store `label_ids` and `triage_bucket` as pure filter
selections; they never mutate project records.

## Lightweight GitHub links

The `/links` routes are the frozen legacy projection over `pull_request` and
`commit` rows only. New artifact kinds never appear in them, and explicit
`/sync` remains the only automatic GitHub status refresh.

`GET /api/v1/tasks/{task_id}/links` requires `task:read` and returns
`{ links, returned }`. Each link carries `kind` (`pull_request` or `commit`),
`repo_owner`, `repo_name`, `external_ref`, `url`, `title`, `cached_state`
(`open`, `draft`, `merged`, `closed` or `null`) and `cached_synced_at`.
`POST /api/v1/tasks/{task_id}/links` requires `task:write`, a strong `If-Match`
and an `Idempotency-Key`; it accepts `{ ref, progress_id?, title? }` and resolves
a GitHub pull request URL, `owner/repo#number`, bare `#number` or commit SHA
against the project's `repo_url`. It returns `201` with `Location`, rejects an
unknown reference with `400 validation_failed` and a duplicate with
`409 conflict_link_exists`. `DELETE /api/v1/tasks/{task_id}/links/{link_id}`
requires `task:write`, `If-Match`, an `Idempotency-Key` and an empty body. `POST
/api/v1/tasks/{task_id}/links/{link_id}/sync` requires `task:write` and an empty
body; it refreshes `cached_state` and `cached_synced_at` (and fills an empty
`title`) from the GitHub REST API. Add and remove bump `task.version`; sync
changes only the link's cached metadata. All links are informational: they do
not affect lifecycle, claims or readiness. Status refreshes use an optional
read-only `GITHUB_READONLY_TOKEN`; without one, GitHub rate limits apply, and a
GitHub failure returns `503 service_unavailable` without changing stored links.

## Structured artifact references

`GET/POST/DELETE /api/v1/tasks/{task_id}/references[...]` and
`GET /api/v1/projects/{project_id}/references` provide typed artifact pointers
(GitHub pull request, commit or CI run; document/report HTTPS link; generic
external reference) with optional immutable revision/commit/version metadata.
They are informational, perform no URL network request and store no secret.
Listings are bounded by keyset pagination with selector-bound cursors and the
project listing returns a project-scoped summary nested as `summary.summary`.
See [`ARTIFACTS_API.md`](ARTIFACTS_API.md).

## Transactions and the browser

Task creation and mutations of existing task/project records reuse the canonical
project advisory lock and current
credential → principal → membership → session fences. Decisive row/version/state
checks happen inside the transaction; proof lifetime is checked again before
commit. Fixed lock order, constraints and unique keys backstop concurrent writes.
Audit stores bounded field/version/selector metadata. The sole authored-text
exception is an explicit owner recovery reason retained with its actor and
generations; task descriptions and completion results stay out of audit metadata.

The browser offers project creation, short title-first task entry, detail/edit,
filters/pagination and flat trash/restore. It retains authored drafts, selection
and pending creation intent in session memory across language/settings navigation.
The same submitted intent retains its key across a failed request; a confirmed
response clears only the matching draft. New edits made while waiting survive.
Session changes abort old work and clear private draft stores. Private task text
is not persisted in localStorage. Stale metadata conflicts rebase only the caller's dirty fields onto the latest
version after an explicit choice. Uncertain trash/restore retries retain the
original key and submitted version; a definitive 4xx failure retires that intent,
so a deliberate retry after reloading uses a fresh key and version. The owner
can use Start, Release and Done or invoke a separate recovery action with a
reason. For grouping tasks the browser offers Done once the children are
closed or moved and the group is eligible for completion. Result and recovery
drafts and uncertain action intents use the same session-memory boundaries.

## Project decisions

Decisions are a bounded, project-scoped record of a proposed, accepted, rejected
or superseded choice. They are separate from questions, answers, comments and
tasks: promoting an answer to a decision is an explicit action that links the
decision to the originating answer revision and leaves the answer unchanged.

Proposing and revising a decision need current `project:write`; only the
original proposer may revise, and only while the decision is `proposed`.
Accepting, rejecting and superseding need a **human** workspace owner or
project maintainer: the command re-checks the owner shortcut and the current
maintainer role inside the same project-locked transaction, and it re-runs on
idempotent replay. A named agent with a write grant can therefore propose but
can never bind a decision. Revisions, revision task links and events are
append-only; supersession creates exactly one successor atomically and rejected
or superseded decisions are retained. There is no delete path.

`GET …/decisions` accepts `limit`, `cursor`, `state` and `task_id`. The task
filter is part of the project-scoped SQL predicate **before** pagination, so a
decision linked to a task beyond the first unfiltered page is still returned,
and the default list keeps its previous cursor fingerprint.

Full request/response shapes, error codes and the export/import behaviour are in
[DECISIONS_API.md](DECISIONS_API.md).

## Recurring series

A recurring series is a project-scoped schedule that materialises tasks from an
immutable planned template. The REST surface is
`/projects/{project_id}/recurrence-series`; reads are the ordinary project read
surface and writes are the ordinary project write surface, but the domain kernel
additionally requires a **live human session**, so a named agent or an owner API
token can read and preview yet can never enable, edit, pause, resume, end or
reauthorise a schedule. `GET …/recurrence-series` accepts a project-pinned
`limit` and `cursor` and returns a stable `created_at`/`id` keyset `next_cursor`;
the cursor is fingerprinted to the project and principal, so a foreign cursor
fails as an ordinary `validation_failed` rather than leaking another scope.
`GET …/recurrence-series/{series_id}` returns `{series, revision}` with the
series' current strong `ETag` for conditional edit. The bounded production pass
runs only inside the existing authenticated server lifecycle, reads the database
clock, and materialises at most the latest eligible slot per active series.

Full request/response shapes, cursor semantics, authority/pause behaviour and the
attribution model are in [RECURRENCE_API.md](RECURRENCE_API.md).

## Reusable templates

A reusable template is an inert, portable plan, separate from the versioned
project export bundle. The `arkebraid.template` v1 document carries only planned
task/project content and source-relative keys: its structured fields have no
task, project, workspace or principal UUIDs, no history, no attribution and no
authority. The REST surface is `/projects/{project_id}/templates`.

Reads are the ordinary project read surface, so a named agent with read access
may list, read or export. Every write is the ordinary project write surface and
the domain kernel additionally requires a **live human session**; a named agent
or an owner API token can therefore never capture, import, edit, archive or
apply. Capture and import are inert and return `201` with `Location`, a strong
`ETag` and `Idempotency-Replayed`. Listing uses a bounded project-principal-
archive-scoped keyset cursor and returns summaries only; archived rows are
strictly opt-in. Detail returns the immutable payload with the current metadata
version as its strong `ETag`. Export overlays the current name and description
on the payload and strictly revalidates before returning the standalone
document. Metadata edits and archive/restore take the current version from
`If-Match`; only allowed metadata or archive state changes, never the payload,
identity, kind or scope. Apply takes the version from `If-Match` and an empty
body, dispatches by the stored immutable kind, and returns the created target
with `Idempotency-Replayed`.

A task template applies only into its owning project and creates ordinary open,
unassigned tasks with copied authored pull intent, date-only due dates, sibling
order, mapped same-project labels, internal dependency references and
warning-only external markers. A project template creates one wholly new project
under the existing workspace-owner session fence with ordinary defaults, and
recreates only bounded project-local labels; it never copies grants, readiness,
review, reminder, repository settings, bindings or history. Readiness delivery
is deferred to the final graph, so a parent or blocked dependent is never
advertised early. A stale version, archived template, foreign scope or lost
authority is refused before any effect.

The standalone document and transport are documented in
[TEMPLATES.md](TEMPLATES.md). MCP exposes bounded planning/full reads only:
`list_project_templates` and `get_project_template`; standalone export and all
writes remain HTTP-only.

## Milestones

A milestone is an optional, project-scoped authored group with a nullable
date-only target. The REST surface is `/projects/{project_id}/milestones` for
the milestone itself and `/tasks/{task_id}/milestone` for the one optional
membership of an ordinary task. A task has at most one milestone; the
association lives in its own table, so no existing task column, response field
or patch shape changes.

Reads are the ordinary project read surface and task read surface. Every write
is the ordinary project or task write surface, and the domain kernel
additionally requires a **live human session**; a named agent or owner API
token can read but can never create, edit, archive, restore or assign. Create
returns `201` with `Location`, `ETag` and `Idempotency-Replayed`. Metadata
edits and archive/restore take the current version from `If-Match`; an
already-matching archive state is a version-preserving no-op. Archiving keeps
milestone identity and history, refuses new task additions and never changes
task lifecycle, claims, dependencies, reviews or readiness.

`PUT /tasks/{task_id}/milestone` takes the current task version from `If-Match`
and an `Idempotency-Key`, accepts `{milestone_id}` or `{milestone_id: null}` to
clear, and refuses a foreign, archived or missing milestone before any effect.
Only a genuine change advances the task `ETag`; the response carries the task
version from the same locked snapshot, so the read never re-locks. A
no-op/replay returns the stored identical result.

Listing accepts a project-pinned `limit` and `cursor` and returns summaries with
a stable keyset cursor; archived milestones are strictly opt-in. Each record
carries derived progress computed in SQL over assigned non-trashed tasks:
`total` counts open/in-progress/done, `cancelled` is reported separately and
never enters the denominator, and a group is `complete` only when it has at
least one member and all are done, so an empty group is never complete.

Full request/response shapes, cursor semantics and the progression rules are in
[MILESTONES_API.md](MILESTONES_API.md). MCP exposes bounded planning/full reads
only: `list_project_milestones`, `get_project_milestone`, `get_task_milestone`
and `list_milestone_tasks`; all writes remain HTTP-only.

## Verification and recovery

```bash
pnpm check
pnpm test:core
pnpm test:execution
pnpm test:questions
pnpm test:interface
pnpm test:runtime
```

The core suite uses real production HTTP and PostgreSQL in an isolated project,
including access matrices, SQL constraints, versions/races, idempotency, calendar
boundaries, microsecond pagination, audit rollback and current-proof tampering.
For image compatibility and database restore, see the [runtime guide](RUNTIME.md)
and [migration policy](DATABASE.md#ordered-migrations).

## Versioned project export and conservative import

`GET /api/v1/projects/{project_id}/export` requires `project:read` and returns one
JSON bundle read from a single `REPEATABLE READ` snapshot transaction that performs
no writes. The response is a private download: `Content-Disposition: attachment`
with an `arkebraid-project-<project_id>.json` filename and
`Cache-Control: no-store`. The bundle declares `format:
"arkebraid.project.export"` and `schema_version: 1`, and contains the project
metadata (name, description, objective, working_rules, status, `repo_url`,
`repo_default_branch`, `repo_monorepo_dir`, timestamps), `participants`,
`labels`, `ideas`, `tasks`, `dependencies`, `external_dependencies`,
`manual_blockers`, `task_completions`, `questions`, `answer_revisions`,
`question_events`, `task_progress`, `comments` and `external_links`.
`participants` carry only `id`, `kind` and `display_name`; credentials, API
tokens, sessions and notification bindings are never exported.

The default export is this frozen V1 shape. `GET …/export` also accepts
`format: "v2"`, which keeps every V1 field and adds `schema_version: 2` plus
`decisions`, `decision_revisions`, `decision_revision_links` and
`decision_events`; only a V2 export adds decision-derived participants. A V1
export never changes shape when new collections are added. Later explicit
formats are additive and opt-in: `v3` swaps the legacy link collection for
`artifact_references`, `v4` adds the evidence graph, `v5` adds the immutable
review graph and `v6` adds the bounded recurrence graph
(`recurrence_series`, `recurrence_series_revisions`,
`recurrence_occurrences`), `v7` adds the bounded milestone graph and `v8` adds
the optional task estimate in minutes (`estimate_minutes`, `null` for unknown)
on every task with all V7 collections. See
[project portability](PROJECT_PORTABILITY.md).

`POST /api/v1/projects/import` is owner-only (a current human workspace-owner
cookie session with CSRF) and takes `Idempotency-Key` from the header. It
accepts `strategy: "create_new"` (default), boolean `dry_run` (default
`false`), a `bundle`, and an optional `project_name`. The body limit is 10 MiB
(10,485,760 bytes). The bundle is validated before any database transaction:
unique ids and task numbers, case-insensitively unique label names, referential
integrity, and acyclicity of both the task parent tree and the dependency graph.
Source ids are remapped deterministically to fresh UUIDs, so repeated imports
are idempotent and distinct projects never share primary keys. Historical claims
are imported as `released`; no active ghost claims are created. `dry_run`
returns the same report without writing.

`POST /api/v1/projects/{project_id}/import` is owner-only (the same human
workspace-owner session) and requires a writable target project. It accepts
`strategy: "merge_append_only"` (default), boolean `dry_run` (default `false`)
and a `bundle`. The conservative merge never overwrites existing project, task,
idea or question fields. It inserts only missing entities and appends missing
append-only history (`answer_revisions`, `question_events`, `task_progress`,
`comments`) with plain `INSERT`; already-present rows are reported as skipped.

Both imports return `strategy`, `dry_run`, `project_id`, `created`/`skipped`
counts, `appended_history` counts and bounded `warnings`, plus the
`Idempotency-Replayed` header. `project_imported` is an audit event outside the
response JSON, carrying the actor, target project and strategy/count metadata
only; it is recorded on qualifying writes, and an unchanged V2 merge makes no
project or audit change (V1 merges keep their historical update and audit
behaviour). A V2 bundle also requires `restore_decisions: true`, with owner
authority re-checked inside the import transaction before preview, write and
replay; a V5 bundle additionally requires `restore_reviews: true` and a V6
bundle additionally requires `restore_recurrence: true`, each rejected as an
unknown scope on a bundle that cannot carry it. Only the V2–V6 import reports
explicitly carry `schema_version`; the V1 report keeps its exact legacy shape
without that field. Each report's `schema_version` matches the bundle and the
V1–V5 report shapes are frozen, so an older request never sees the newer
counters. `external_dependencies` cannot be linked during
a project-scoped import and are surfaced as warnings rather than imported.

## Task evidence

Task evidence is a separate, append-only record of what is known about a task and
where it came from. It never changes task lifecycle, claims or versions. The six
routes, their provenance classes and the human-only verification rule are
documented in [Evidence API](EVIDENCE_API.md). Project export and import preserve
the full evidence graph only under explicit `format=v4`; the V1–V3 bodies and
their reports are unchanged, as described in
[project portability](PROJECT_PORTABILITY.md).
