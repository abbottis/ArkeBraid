# Roadmap

ArkeBraid is the self-hosted, harness-independent collection, clarification and
handoff layer in front of external harnesses. It is not an execution harness and
does not start or manage external agent runs. This document is the sole product
roadmap: it owns shipped outcomes, candidate scope and proposed sequencing.
Other documents link here instead of maintaining a competing candidate list.

The `0.2.0`, `0.3.0` and `1.0` outcomes are released. The implemented `1.0`
scope listed below shipped in the opt-in beta prerelease and then in the stable
`1.0.0` release, while the deferred and evaluation items stay open. The current
GitHub **Latest** stable release is the entry
linked from [GitHub Releases](https://github.com/abbottis/ArkeBraid/releases/latest),
which is `v1.0.0` until the `v1.0.1` patch release is finalised. The verified
stable [`v1.0.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0) was
published for `linux/amd64` at commit
`e2c687e064ce7ff533ca1dc134b6814a4200c1a9` on 2026-12-29 by
[release workflow run 52607837775](https://github.com/abbottis/ArkeBraid/actions/runs/52607837775),
with immutable image digest
`ghcr.io/abbottis/arkebraid@sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e`.
That dated record stays the pin for `v1.0.0` whatever the latest entry becomes.
The beta-first record below is historical: the opt-in prerelease
[`v1.0.0-beta.1`](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0-beta.1)
was published for `linux/amd64` on 2026-12-29 from the tagged commit
`d9d9307db4438653e7602d64d4c627c9ec6caf42` by
[release workflow run 52564371309](https://github.com/abbottis/ArkeBraid/actions/runs/52564371309),
is not marked latest and moves no stable tag or alias. The earlier stable
[`v0.3.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v0.3.0) at commit
`96084a2cebba82901d7e505b30958ea7292db044`, verified and published on
2026-12-24, was the GitHub **Latest** stable release until `v1.0.0`. The prior
published release,
[v0.2.1](https://github.com/abbottis/ArkeBraid/releases/tag/v0.2.1) at commit
`3c00093261ce68c657ac8153b93e1ba33ae56d64`, published on 2026-12-18, contained the
`0.2.0` outcomes; the `0.3.0` release adds the accepted slices listed in
[Implemented on main after 0.2.1](#implemented-on-main-after-021). A single
instance owner can coordinate work with external agents and with project-scoped
human subusers (`viewer`, `contributor` and `maintainer` roles) that carry
their own notification ownership.

Any later release candidate becomes `Released` only after a published release
with actual publication evidence.

## Status legend

| Status              | Meaning                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| Proposed            | Candidate or evaluation awaiting an implementation decision.             |
| Approved            | In-scope work authorised and ready to be scheduled.                      |
| In progress         | An implementation or verification is actively underway.                  |
| Implemented on main | The independently accepted change is merged, with pull-request evidence. |
| Released            | A verified published release includes the change.                        |
| Deferred            | The decision to wait, and its reason or trigger, is recorded.            |
| Rejected            | The decision and rationale are recorded.                                 |

## Implemented in 0.2.0

These nine outcomes shipped in the published `v0.2.1` release.

| Proposal                                         | Outcome                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task labels and triage                           | Labels on tasks and ideas with filtering across list, Kanban and saved views.                                                                                                                                                                     |
| Workspace export and import                      | Versioned JSON export with explicit project scope and conservative `create_new` / `merge_append_only` round-trip import.                                                                                                                          |
| Outgoing webhooks                                | Signed project and workspace event delivery with SSRF/DNS-rebinding protection, decoupled worker retries and observable delivery state.                                                                                                           |
| GitHub links                                     | Task and handoff links to pull requests and commits using project repository metadata, with optional pull-request state and commit title sync.                                                                                                    |
| Active claim visibility and handoff readiness    | Claim start and last saved progress timestamps on board cards and task detail, plus a verifiable handoff readiness summary.                                                                                                                       |
| Structured handoff receipts and task audit trail | Append-only per-task activity history and structured handoff acknowledgements.                                                                                                                                                                    |
| Streamlined MCP tool profiles                    | `core`, `planning` and `full` tool profiles, with `core` as the documented worker default and `full` as the `0.x` fallback.                                                                                                                       |
| Scoped human subusers and stronger sign-in       | Project-scoped `viewer`, `contributor` and `maintainer` roles under the single instance owner, invitations with atomic disable, per-human notification ownership, TOTP MFA with recovery codes and opt-in OIDC.                                   |
| Cross-project task dependencies                  | Prerequisites in other projects of the same workspace with source-read and target-write checks, canonical multi-project locking, workspace-wide cycle detection, archived-project immutability, read-scoped redaction, and separate export edges. |

## Implemented on main after 0.2.1

These changes were merged and independently verified on `main` after the
`v0.2.1` release and are included in the published
[`v0.3.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v0.3.0) release at
commit `96084a2cebba82901d7e505b30958ea7292db044`. Their pull-request evidence
is preserved below.

| Proposal                                         | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Evidence                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Strict readiness alignment (WP02)                | A `strict` readiness policy filters a task that is missing a required description or acceptance criteria out of the executable ready queue before pagination and ordering, using the same rule as the claim check. The advisory default and claim-time authority are unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | [PR 31](https://github.com/abbottis/ArkeBraid/pull/31), merge `91a9b4444d79d868bb5bf427857290906b18bfbe` |
| Task-view extraction with component tests (WP03) | The task detail component is extracted into its own module behind the same props, component identity and render order, with focused component regression coverage. No behavioural change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | [PR 32](https://github.com/abbottis/ArkeBraid/pull/32), merge `70a7feba710e3c2af5ffc6fc81a105ec653baa10` |
| Relative claim and saved-progress timing (WP03A) | Board cards and task detail show the age of an active claim and the age of the last recorded progress, with an accessible exact local time and timezone. A single shared, visibility-aware clock updates at minute boundaries. No extra requests, no liveness inference, no polling.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | [PR 33](https://github.com/abbottis/ArkeBraid/pull/33), merge `47c9df8fbd31b189226574fcf1d8b8fe3e976f47` |
| Decision records (WP04)                          | A project-scoped decision carries an immutable revision and event history, an explicit origin (prose, a question or an answer revision), links to tasks in the same project, and one atomic supersession with a single successor. Human workspace owners and human project maintainers can accept, reject or supersede; project writers, including named agents with a write grant, can propose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | [PR 35](https://github.com/abbottis/ArkeBraid/pull/35), merge `d270853feccf1d1ec282697a516a38ca4c4f51a0` |
| Structured artifact references (WP05)            | A single typed reference records an external artifact's provider, kind, repository identity, external ref and bounded optional metadata instead of a free-text link. Legacy GitHub pull-request and commit URLs keep their exact stored form, and the structured shape is opt-in through export/import schema version 3. See [`ARTIFACTS_API.md`](ARTIFACTS_API.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | [commit](https://github.com/abbottis/ArkeBraid/commit/8be26d3006b136d8c19b66766061f31f13dd8a6c)          |
| Bounded cross-harness handoff (WP06)             | One isolated, controlled handoff completion between two distinct named writers: a Pi 1.10.0 writer A client and a Codex CLI writer B client, each with its own credential; the independently accepted Codex session ran under ordinary on-request and managed read-only controls. Writer A claimed, saved progress, linked a same-task artifact, opened a blocking question and released; an owner API session observed the blocker, answered it and accepted the decision as the human owner; writer B reconstructed from persisted context, obtained a new generation, recorded the result and a final artifact and completed the task with an exact acknowledgement and record. This is one observed run: the complete matched Markdown/GitHub Issues/ArkeBraid comparison and universal client support remain unproven. See [`use-cases/agent-handoff.md`](use-cases/agent-handoff.md). | [PR 39](https://github.com/abbottis/ArkeBraid/pull/39), merge `310d2c160ad3b8ff4fd97ebf9f2ca3cea49a9389` |

The relative-timing change is UI-only: it reuses the existing
`active_claim.acquired_at` and `last_progress_at` values with no migration, REST,
MCP or server heartbeat, and updates while visible at minute granularity in `en`,
`de`, `es` and `fr`. A null `last_progress_at` means no progress has been
recorded, and no active claim means no timer. The exact timestamp remains
accessible. The indication is an observation only: it must not infer a crash,
activity, expiry or release, and it adds no polling.

## 1:1 reconciliation

Every outcome in the `0.2.0` table and every candidate or engineering follow-up
that followed it is accounted for below. An item is either implemented, still a
candidate, or an engineering follow-up. No item is dropped or silently
reclassified.

| Roadmap item                                      | Origin                | Status                      | Where it lives                                     |
| ------------------------------------------------- | --------------------- | --------------------------- | -------------------------------------------------- |
| Task labels and triage                            | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Workspace export and import                       | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Outgoing webhooks                                 | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| GitHub links                                      | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Active claim visibility and handoff readiness     | `0.2.0` outcome       | Released                    | `0.2.0` table; relative timing implemented on main |
| Structured handoff receipts and task audit trail  | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Streamlined MCP tool profiles                     | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Scoped human subusers and stronger sign-in        | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Cross-project task dependencies                   | `0.2.0` outcome       | Released                    | `0.2.0` table                                      |
| Strict readiness alignment (WP02)                 | Engineering follow-up | Released                    | Implemented on main after 0.2.1                    |
| Task-view extraction with component tests (WP03)  | Engineering follow-up | Released                    | Implemented on main after 0.2.1                    |
| Relative claim and saved-progress timing (WP03A)  | Later candidate       | Released                    | Implemented on main after 0.2.1                    |
| Opt-in execution leases with heartbeats           | Later candidate       | Deferred                    | Governance, below                                  |
| Recurring work                                    | Later candidate       | Released in `v1.0.0-beta.1` | Work Record, below                                 |
| Reminders                                         | Later candidate       | Released in `v1.0.0-beta.1` | Management, below                                  |
| Calendar views                                    | Later candidate       | Released in `v1.0.0-beta.1` | Management, below                                  |
| Timeline views                                    | Later candidate       | Released in `v1.0.0-beta.1` | Management, below                                  |
| Milestones                                        | Later candidate       | Released in `v1.0.0-beta.1` | Work Record, below                                 |
| Estimates                                         | Later candidate       | Released in `v1.0.0-beta.1` | Work Record, below                                 |
| Delegated run records and completion gate (WP09A) | Later candidate       | Deferred                    | Work Record, below                                 |
| External termination reporting (WP09B)            | Later candidate       | Deferred                    | Interoperability, below                            |
| Decision records (WP04)                           | Later candidate       | Released                    | Implemented on main after 0.2.1                    |
| Structured artifact references (WP05)             | Later candidate       | Released                    | Implemented on main after 0.2.1                    |
| Granular agent capabilities (WP07)                | Later candidate       | Released in `v1.0.0-beta.1` | Governance, below                                  |
| Context snapshots (WP14)                          | Later candidate       | Released in `v1.0.0-beta.1` | Governance, below                                  |
| Automated OpenAPI contract matrix                 | Engineering follow-up | Released                    | Cross-cutting QA, below                            |
| Bounded cross-harness handoff completion (WP06)   | Engineering follow-up | Released                    | Implemented on main after 0.2.1                    |
| Matched cross-harness comparison (WP06)           | Later candidate       | Proposed                    | Cross-cutting QA, below                            |
| Accepted integration recipes (WP16)               | Engineering follow-up | Released in `v1.0.0-beta.1` | Interoperability, below                            |
| Internal onboarding and guide repair (WP18)       | Engineering follow-up | Released in `v1.0.0-beta.1` | Interoperability, below                            |
| Private candidate qualification (WP17)            | Release follow-up     | Implemented on main         | Cross-cutting QA, below                            |
| Beta publication                                  | Release follow-up     | Released in `v1.0.0-beta.1` | Cross-cutting QA, below                            |
| Stable `1.0.0` publication                        | Release follow-up     | Released                    | Cross-cutting QA, below                            |
| `v0.3.0` version alignment                        | Release follow-up     | Released                    | Top of this roadmap                                |

## Proposed work

The headings below organise candidate work by area. Each entry carries its own
status: Released once a published release includes it, Implemented on main when
the change is merged and publication is pending, Proposed while it remains an
undecided candidate, and Deferred when the decision to wait is recorded with its
reason or trigger. None of the optional changes is enabled by default.
Ordinary work is completed directly: a person or named agent claims a task,
records progress and completes it. The governance proposals below are additive
and optional; final release and publication remain owner-approved.

### Work Record

- **Evidence and provenance (WP08).** Released in `v1.0.0-beta.1`. Append-only evidence
  records with explicit provenance (self-reported,
  server-attributed provider observation, local human verification and restored
  history), immutable result submissions, and a human-only verification of
  another principal's submission. Evidence is separate from task completion and
  never changes lifecycle, claims or versions. Project portability carries the
  full evidence graph only under explicit `format=v4`; the V1–V3 bodies and
  reports are unchanged. Product PR:
  [PR 45](https://github.com/abbottis/ArkeBraid/pull/45). See
  [Evidence API](EVIDENCE_API.md).
- **Review and approval policies (WP09).** Released in `v1.0.0-beta.1`.
  Optional, opt-in human review before a defined transition.
  Completion stays direct by default; a claim keeps the mode it was pinned to.
  Only the active human workspace owner enables or removes the `review`
  policy; only a different current human workspace owner or the affected
  project's current human maintainer decides in a live human session, while
  agents with current scoped access may submit via `submit_task_review`.
  A submission freezes an immutable request and stays incomplete, unclaimed
  and out of the ready queue; acceptance completes it and a change request
  records the decision and returns it to an `open` state for rework. Explicit V5
  portability carries review history as provenance, never authority.
  Product [PR 47](https://github.com/abbottis/ArkeBraid/pull/47); see
  [Review API](REVIEW_API.md).
- **Recurring work (WP12).** Released in `v1.0.0-beta.1`. Repeat a task on a
  schedule from an immutable planned template. Every series is
  project-scoped, and every write is the ordinary project write surface, so
  scoped agents with read access can preview, while only human project writers
  perform recurrence writes: enable, edit, pause, resume, end or reauthorise a
  schedule. The bounded pass materialises at most the latest eligible slot per
  active series inside the existing server lifecycle, with no new service and no
  hidden execution. Existing default REST, project export and import report
  shapes are unchanged; recurring work is portable only through an explicit
  `format=v6` export. See [Recurrence API](RECURRENCE_API.md).
- **Reusable task and project templates (WP12).** Released in `v1.0.0-beta.1`;
  product [PR 53](https://github.com/abbottis/ArkeBraid/pull/53). Capture an
  inert portable `arkebraid.template` v1 plan
  from a task subtree or a project plan, import/export it explicitly, and apply
  it later: task templates create ordinary open work only in their owning
  project, while project templates create a wholly new project for the workspace
  owner. Templates are separate from recurring work and from the versioned
  project export/backup formats; they carry no runtime state, authority or
  system identifiers in structured fields. See [TEMPLATES.md](TEMPLATES.md).
- **Project milestones (WP13).** Released in `v1.0.0-beta.1`. An optional
  project-scoped group with an authored name and description and a nullable
  date-only target, plus one optional assignment per task kept in a separate
  scoped association table. Only ordinary active human project writers change a
  group: creating one uses an idempotency key, metadata and archive use a real
  `If-Match`, and a task membership write uses both. Derived progress counts the
  group's non-trashed members and reports cancelled work separately, so an empty
  group is never shown as complete. Archiving keeps the group and its members
  readable and only refuses new assignments; it changes no task lifecycle, claim,
  dependency, review or readiness state, and the existing task create/patch/response
  shapes are unchanged. A bounded Milestones project view and an optional task-detail
  membership editor are the only UI surface, and the project task list gains one
  optional `milestone_id` planning selector whose default fingerprint is unchanged.
  V7 project portability carries the group and its links explicitly under
  `restore_milestones: true`; V1 stays the default and V1–V6 stay byte-identical.
  See [Milestones API](MILESTONES_API.md) and
  [Project portability](PROJECT_PORTABILITY.md#v7-milestone-provenance-and-bounded-export).
- **Estimates (WP15).** Released in `v1.0.0-beta.1`. Record authored planned
  effort in whole minutes as an explicitly opened task-detail control backed by a
  separate scoped planning projection (`GET`/`PATCH /tasks/:id/planning`) with the
  ordinary task version fence, CSRF and idempotency replay. Unknown (`null`) stays
  distinct from a known zero and nothing is inferred about actual effort,
  scheduling or readiness. A single additive nullable `tasks.estimate_minutes`
  column, no default and no backfill, leaves every existing projection unchanged;
  an explicit V8 project transfer carries it with inherited consents and
  dry-run/applied reporting while V1–V7 stay frozen. See
  [Task planning API](TASK_PLANNING_API.md) and
  [Project portability](PROJECT_PORTABILITY.md#v8-task-estimates).
- **Delegated run records and an optional completion gate (WP09A).** Deferred.
  Keep the sole-parent-writer workflow: the parent alone claims, writes progress
  and completes or submits, while workers have no ArkeBraid write authority. A
  run identifier is correlation metadata, not authority. Reopen only on
  repeatable evidence of recurring required-work loss, duplicate effort or
  premature parent completion under that workflow, with a new ADR first. See
  [ADR 0003](adr/0003-harness-outcome-trust.md).

### Management

- **Reminders and escalation (WP10).** Released in `v1.0.0-beta.1`
  via [PR 50](https://github.com/abbottis/ArkeBraid/pull/50), merge
  `dd0dbd6ea546cdce22547773bed17a3ab8bc1162`. Four
  independently opt-in, per-human reminders: a due task still assigned to
  the recipient, an unanswered question still addressed to them, a pending
  review of another principal's submission that the recipient currently has
  authority to review, and stale progress on an active claim at least seven
  24-hour days old with no pending review. Reminders are system-attributed,
  emitted once per recipient/kind/subject/local date, and returned only through
  explicit
  `reminders=true` inbox and read selectors; the legacy and review projections,
  cursors and default transport shapes are unchanged. A reminder is inbox-only
  unless the recipient independently opted in and still holds a current
  verified, enabled, already authorized matching channel binding. The outbox
  rechecks the live scope and exact captured binding at claim time and again
  before dispatch, dead-lettering a withdrawn, relinked, archived or stale
  source with a typed internal reason instead of sending. There is no new
  service, transport, binding administration, automatic release or claim/process
  identity. The opt-in beta publication that includes it is recorded under
  [Cross-cutting QA and validation](#cross-cutting-qa-and-validation); this entry
  claims no release of its own.
- **Project calendar (WP13).** Released in `v1.0.0-beta.1`. An optional,
  read-only project view of days that already exist: a non-trashed task's due date
  and an active milestone's target date inside an explicit inclusive range of at
  most 366 days, ordered by ascending date and then milestone before task and id.
  It adds one scoped `project:read` endpoint with a cursor bound to caller, project,
  range and projection, and a project Calendar tab with localized month navigation
  and a compact day-grouped list whose entries link to the existing task and
  milestone destinations. It writes nothing, emits no audit, sync, scheduling or
  notification, changes no readiness, execution, date, preference or lifecycle
  state, and includes no other resource detail or other project's data. It is
  deliberately excluded from the MCP tool registry because the existing planning
  tools already expose scoped task dates and milestone targets. See
  [Calendar API](CALENDAR_API.md).
- **Timeline views (WP15).** Released in `v1.0.0-beta.1`. An optional,
  read-only project view of the same authored days the calendar already reads: a
  non-trashed task's due date and an active milestone's target date inside an
  explicit inclusive range of at most 366 days, ordered by ascending date and
  then milestone before task and id. It adds one scoped `project:read` endpoint
  with a cursor bound to caller, project, range and an optional lifecycle filter,
  plus a bounded same-project dependency hint: the visible task page's
  prerequisite edges are selected with both endpoints restricted to that page
  and capped, off-page same-project prerequisites raise an explicit incomplete
  flag without serializing any off-page or foreign identifier, and an undated
  task raises an explicit absent hint instead of a span. It adds a project
  Timeline tab with localized month navigation, a compact day-grouped list, a
  lifecycle filter reusing the existing vocabulary, and read-only reuse of a
  saved view only when that view stores nothing the timeline cannot express;
  any other active filter is reported explicitly and applied not at all. It
  writes nothing, emits no audit, sync, scheduling or notification, changes no
  readiness, execution, date, preference or lifecycle state, invents no span,
  duration, estimate, priority, critical path or readiness rule, and includes no
  other resource detail or other project's data. It is deliberately excluded
  from the MCP tool registry because the existing planning tools already expose
  scoped task dates, milestone targets and dependency links. See
  [Timeline API](TIMELINE_API.md).

### Governance

- **Conditional opt-in execution leases with heartbeats (WP11).** Deferred. Real
  unattended runs do not yet establish recurring stale claims that need material
  manual recovery after cooperative reporting. Reconsider only on evidence from
  an actual unattended-work cohort: its size and observation window, missed or
  unavailable reports, repeated residual stale claims after ordinary cooperative
  reporting, and measured interventions and recovery times, distinguishing
  missing reports, absent callbacks, host loss and network gaps. Manual recovery
  and reassignment stay available, and the holder-bound generation still fences
  claim-scoped writes. Saved progress, reminders and other records do not by
  themselves establish process liveness, and a possible future renewal would be
  a server-time decision, never a revival of a hard-expired claim. If the
  evidence arrives, stage it: first expose the last renewal time and claim expiry
  to the owner, then evaluate automatic expiry, allowing renewal only by the
  authenticated claimant for its current generation, using server time and
  tolerating short connectivity outages. Expiry would fence late writes while
  preserving assignment and saved progress, not control an external process, so
  test lost connectivity, late renewal and concurrent takeover before enabling
  expiry-based recovery; claims have no automatic expiry today.
- **Granular agent capabilities (WP07).** Released in `v1.0.0-beta.1`,
  product [PR 43](https://github.com/abbottis/ArkeBraid/pull/43),
  merge `8f9d6940e96f155afae7bce55b7f45805c3e4a84`. An optional capability
  preset
  (`planner`, `worker`, `reviewer`) beside the existing read/write grant and pull
  flag; `NULL` stays the legacy reach. A preset narrows but never widens the
  legacy reach, no preset reaches review decisions, owner recovery, quick
  completion or project administration, and `reviewer` is nonbinding (read and
  collaboration only). The owner grant administration gains a distinct
  owner-session read, `GET /api/v1/projects/:project_id/grants/:agent_id`,
  returning the stored preset and the capabilities available now; `PUT` preserves
  an untouched preset and clears on an explicit `null`. Every released JSON route
  carries an explicit agent-route classification at startup, and only `GET`/`HEAD`
  may inherit a read class. Broader client support and performance work remain
  open.
- **Context snapshots (WP14).** Released in `v1.0.0-beta.1`. Optional,
  default-off per-project retention of the exact working rules and acceptance
  criteria that were in force for a task claim, beside an always-captured,
  bounded metadata observation. Every genuine fresh normal claim records
  metadata (accepted decisions, local dependency edges with their observed
  satisfied state, the acknowledged handoff, same-task artifact and evidence
  ids, a boolean redacted cross-project marker, and explicit truncation and
  missing lists) inside the existing claim transaction; only an owner-enabled
  project policy additionally retains the two authored texts, up to 256 claims,
  8 MiB of retained text per project and 160,000 bytes per claim, with no
  pruning and an explicit capacity state. The policy is read through the
  ordinary `project:read` route; only the versioned write requires a current
  active human workspace-owner session. Retained text is returned only to the
  original claimant with current task access, or to a current active human
  workspace owner or a current human maintainer of that exact project; every
  other reader receives a restricted state with no content or sizes. The existing `get_task` tool gains one
  optional `claim_generation` for the historical read; there is no policy
  mutation tool, no new MCP resource, and snapshots are excluded from the
  read-only startup context, MCP resources and V1–V7 project transfer. See
  [Context snapshots](CONTEXT_SNAPSHOTS.md).

### Interoperability

- **External termination reporting (WP09B).** Deferred for structured and
  automatic reporting; cooperative manual guidance is in
  [startup recovery](STARTUP_RECOVERY.md#cooperative-outcome-note-wp09b). A
  structured observe-only report may be reconsidered on repeatable operator
  demand plus a bounded disposable fixture that proves source and delivery
  without new authority. Automatic release, a trusted external callback and
  independent direct credentials remain separate decisions requiring their own
  ADR and owner approval; that fixture alone does not reopen or approve them.
  See [ADR 0003](adr/0003-harness-outcome-trust.md) and
  [agent compatibility](AGENT_COMPATIBILITY.md#cooperative-outcome-notes-wp09b).
- **Simplified local stdio onboarding (WP16).** Released in `v1.0.0-beta.1`.
  The [Quickstart](QUICKSTART.md) builds only the pinned
  adapter and its contracts dependency from a clean frozen install, registers
  the `planning` profile for the read-only example, and verifies identity and
  project read access before any write. The executable Ready queue requires
  Write. The `core`, `planning` and `full` profiles, the nine skills and the
  existing tool and response contracts are unchanged. The
  [compatibility matrix](AGENT_COMPATIBILITY.md) separates the protocol-level
  SDK verification from the native client records.
- **Accepted integration recipes (WP16).** Released in `v1.0.0-beta.1`.
  Three recipe documents record connection paths that were accepted with the
  verification actually observed, and each states the responsibility that stays
  outside ArkeBraid.
  The [Orca webhook recipe](ORCA_WEBHOOK_RECIPE.md) covers a signed
  `task.ready` delivery reaching an Orca bot only through a verified
  operator-owned raw-body boundary: ArkeBraid keeps current claim authority and
  the durable work state, Orca keeps bot sessions, workers and run caps, and the
  observed scope is the repository's own webhook tests plus a local, offline
  synthetic runner with no listener and no forwarding. No Orca request was made,
  and native ArkeBraid signature verification in Orca and end-to-end bot
  behaviour remain unproven. The
  [T3 Code recipe](T3_CODE_RECIPE.md) covers the local stdio adapter and the
  nine Agent Skills against the pinned T3 Code `0.1.18` and Codex CLI `0.178.0`:
  the pinned binary and its CLI surface, one loopback-only gateway, the nine
  canonical skills discovered from the isolated project, native `get_me`, and
  one claim, one saved result and one structured releasing handoff, each write
  approved by a genuine per-call native Approve under the read-only/untrusted
  policy and confirmed by independent API and database readback. That is one
  bounded synthetic run; the **Settings → Tools** adapter registration and
  refresh path, other providers and tool/policy configurations, hosted networks
  and a replacement worker claiming the released handoff remain documented
  behaviour or uncovered, with the runtime prompt, the API scopes and the claim
  generation stated as separate limits. The
  [Eve OpenAPI recipe](EVE_OPENAPI_RECIPE.md) covers a real OpenAPI connection
  from an isolated Eve release, observed as a deterministic local run with read
  and write coverage and independently persisted receipt, claim, reference and
  handoff evidence; that is distinct from a hosted Preview and from a billed
  model run, and no hosted route is claimed.
- **Internal onboarding and guide repair (WP18).** Released in `v1.0.0-beta.1`:
  the beta includes the corrected handoff guide. The internal rehearsal verified
  the workflow, and external feedback remains a follow-up; no hosted or
  third-party acceptance is claimed.
- **Additional client interoperability (WP16).** Documented. Six further native
  clients are recorded with their own version, reported model, scope,
  interventions and measured gaps in the
  [native client trials](NATIVE_CLIENT_TRIALS.md), linked from the
  [compatibility matrix](AGENT_COMPATIBILITY.md#client-setup-and-evidence). That
  chain is one bounded synthetic run with different retries and times, not
  matched repeated evidence, so the remaining native and interoperability
  evaluations stay open and no runtime is claimed without a matching record.
- **Remote MCP evaluation (WP16).** Proposed, evaluation only. Assess remote MCP
  transport before committing to it.
- **ARM64 onboarding evaluation (WP16).** Proposed, evaluation only. The release
  workflow publishes a Linux x86-64 image; no ARM64 base image, runner or digest
  has been tested.
- **API and MCP compatibility policy (WP16, WP17).** Documented and shipped.
  The [policy](AGENT_COMPATIBILITY.md#compatibility-and-deprecation-policy)
  records stable V1 defaults, explicit versioned opt-ins, human-owner restores
  and no scheduled removal, and promises no future rule or immutable boundary.
  The published v0.3.0 default V1 export shape stays frozen as the
  `packages/contracts/src/fixtures/v030-project-export.v1.json` fixture,
  re-parsed by `packages/contracts/src/portability.compat.test.ts`.
  `apps/server/src/openapi.test.ts` checks the OpenAPI document against the
  exact fail-closed policy inventory, and
  `apps/server/src/mcp-coverage.test.ts` maps every released JSON API operation
  to a tool or a documented exclusion in
  [MCP_ADAPTER.md](MCP_ADAPTER.md); neither claims blanket runtime parity.
  Keeping the HTTP API and the MCP surface aligned as both evolve remains the
  ongoing goal. Broader native-client evaluation stays separate and unverified.
  The [client records](AGENT_COMPATIBILITY.md#client-setup-and-evidence) cover
  only the specific clients and versions with their own observed runs, implying
  no universal client support.

### Cross-cutting QA and validation

- **Automated OpenAPI contract matrix.** Released in `v0.2.1`. It verifies
  status codes (including `409` and `413`), `$ref` integrity and error-code
  parity across the domain, contract and OpenAPI surfaces, and remains the CI
  standard.
- **Bounded cross-harness handoff completion and matched comparison (WP06).**
  The minimal isolated handoff completion between two distinct named writers
  is implemented on `main` and included in the published `v0.3.0` release; see
  the implemented table. The complete matched comparison across Markdown,
  GitHub Issues and ArkeBraid and any universal client-support claim remain
  open, evaluation only, with client versions, measured interventions and known
  limits.
- **Empirical workflow benchmarks.** Proposed, evaluation only. The benchmark
  compares Markdown, GitHub Issues and ArkeBraid with reproducible data. The
  six-client chain in the [native client trials](NATIVE_CLIENT_TRIALS.md) is one
  bounded run with different retries and times, so it is not matched repeated
  evidence and no comparative cost or productivity conclusion is drawn. No
  unmeasured benefit or exclusivity claim is made.
- **CSV and GitHub Issues interchange evaluation.** Proposed, evaluation only.
  The historical evaluation at `17952aae` was lost when `b18f340` narrowed
  portability. Any evaluation starts from the synthetic WP06 trials and their
  stated limitations and commits no ownership mapping, sync design or
  publication. It remains an evaluation, not a feature commitment.
- **Reliability and 1.0 release gate (WP17).** Completed; stable
  [`v1.0.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0)
  verified. The threat model and its known limits are documented in
  [THREAT_MODEL.md](THREAT_MODEL.md), and the first frozen-client compatibility
  regression is committed. Already executed evidence: hosted worker
  crash/restart and lease reclaim, a private
  two-cluster PostgreSQL backup/restore from the published v0.3.0 baseline to
  the current runtime, and bounded controlled performance reads. The first
  combined disposable image rehearsal also ran in hosted CI linked to PR 62:
  the published amd64 v0.3.0 image seeded a synthetic source, its operational
  checkpoint was restored into an independent disposable instance, exactly the
  twelve current forward migrations were applied there, and the exact candidate
  image served the preserved state with the 27+12 ledger, scoped reads and
  denial, leaving no containers, volumes or networks behind. The private
  qualification run then built and signed a separate private image on
  equivalent runtime inputs to that restore, with an exact keyless signature
  over its digest, a signed SPDX attestation of that image and signed build
  provenance; the observed controls rejected a wrong signer identity and a
  wrong digest, and the destination stayed private with anonymous denial. The
  private candidate qualification workflow is implemented on main and privately
  verified; it is not a public release. The stable `v1.0.0` release that follows
  it is now published and current, from protected `main` commit
  `e2c687e064ce7ff533ca1dc134b6814a4200c1a9` via
  [release workflow run 52607837775](https://github.com/abbottis/ArkeBraid/actions/runs/52607837775);
  that exact protected source passed
  [source CI run 52603101335](https://github.com/abbottis/ArkeBraid/actions/runs/52603101335).
  External feedback remains a follow-up. The candidate-only qualification
  workflow (`.github/workflows/qualify-oci.yml`) publishes no version, public
  package or release; the signed public beta artifact is a separate publication
  from the release workflow.
- **Beta publication.** Released in `v1.0.0-beta.1` as the opt-in
  `linux/amd64` prerelease, from tagged commit
  `d9d9307db4438653e7602d64d4c627c9ec6caf42` by
  [release workflow run 52564371309](https://github.com/abbottis/ArkeBraid/actions/runs/52564371309).
  It published exactly one image digest,
  `sha256:c2bc224c66b1dbebb44d5eeb9acbc91b4769927ba0ba1f11e2eaeeee819def03`,
  signed with a keyless Sigstore identity bound to that workflow, repository, tag
  and commit, with SLSA build provenance and an image-derived SPDX attestation
  for that same digest, both verified separately in a read-only job before the
  prerelease was created. The privately verified candidate qualification above
  is a separate private image, not evidence about this published digest and not
  about the stable release. This beta-first record stays historical: the beta
  remained an opt-in prerelease that never moved GitHub **Latest**, and the
  stable `v1.0.0` release replaced `v0.3.0` as the GitHub **Latest** stable
  release at that time.
- **Stable publication.** Released as a GitHub **Latest** stable release,
  `v1.0.0`, from the verified protected `main` commit
  `e2c687e064ce7ff533ca1dc134b6814a4200c1a9` (annotated tag object
  `1ff6933b081c9a52f97ff5eced28f716a1bb971c`) by
  [release workflow run 52607837775](https://github.com/abbottis/ArkeBraid/actions/runs/52607837775)
  on 2026-12-29. It published the immutable `linux/amd64` image digest
  `sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e`,
  signed with a keyless Sigstore identity bound to `v1.0.0`'s own workflow,
  repository, tag ref and source commit, with signed SLSA build provenance and a
  signed
  image-derived SPDX attestation for that same subject, each verified separately
  in a read-only job before the release was created, and it moved the GitHub
  **Latest** release from `v0.3.0` at that time without changing the beta
  prerelease or the earlier stable identities.

## Rejected and deferred approaches

- **Process control from ArkeBraid.** Rejected. ArkeBraid never starts,
  supervises or stops agents, and it does not guarantee external deploy
  prevention.
- **Duplicate authority for Git, CI or documents.** Rejected. Those systems own
  their state; ArkeBraid stores references and cached link details only.
- **The claim generation as a process identity or credential.** Rejected. It is
  a holder-bound fence over claim-scoped writes; sessions that share a
  credential are the same principal.

See [ADR 0001](adr/0001-work-record-boundary.md) for the accepted boundary and
the reasoning behind these rejections.
