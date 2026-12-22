# Roadmap

ArkeBraid is the self-hosted, harness-independent collection, clarification and
handoff layer in front of external harnesses. It is not an execution harness and
does not start or manage external agent runs. This document is the sole product
roadmap: it owns shipped outcomes, candidate scope and proposed sequencing.
Other documents link here instead of maintaining a competing candidate list.

The `0.2.0` milestone is feature-complete. A single instance owner can
coordinate work with external agents and with project-scoped human subusers
(`viewer`, `contributor` and `maintainer` roles) that carry their own
notification ownership.

## Implemented in 0.2.0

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

## 1:1 reconciliation

Every outcome in the `0.2.0` table and every candidate or engineering follow-up
that followed it is accounted for below. An item is either implemented, still a
candidate, or an engineering follow-up. No item is dropped or silently
reclassified.

| Roadmap item                                      | Origin                | Status                  | Where it lives                                     |
| ------------------------------------------------- | --------------------- | ----------------------- | -------------------------------------------------- |
| Task labels and triage                            | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Workspace export and import                       | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Outgoing webhooks                                 | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| GitHub links                                      | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Active claim visibility and handoff readiness     | `0.2.0` outcome       | Implemented             | `0.2.0` table; relative timing below is a proposal |
| Structured handoff receipts and task audit trail  | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Streamlined MCP tool profiles                     | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Scoped human subusers and stronger sign-in        | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Cross-project task dependencies                   | `0.2.0` outcome       | Implemented             | `0.2.0` table                                      |
| Opt-in execution leases with heartbeats           | Later candidate       | Candidate (conditional) | Governance, below                                  |
| Recurring work                                    | Later candidate       | Candidate               | Work Record, below                                 |
| Reminders                                         | Later candidate       | Candidate               | Management, below                                  |
| Calendar views                                    | Later candidate       | Candidate               | Management, below                                  |
| Timeline views                                    | Later candidate       | Candidate               | Management, below                                  |
| Milestones                                        | Later candidate       | Candidate               | Work Record, below                                 |
| Estimates                                         | Later candidate       | Candidate               | Work Record, below                                 |
| Relative claim and saved-progress timing (WP03A)  | Later candidate       | Candidate               | Work Record, below                                 |
| Delegated run records and completion gate (WP09A) | Later candidate       | Candidate               | Work Record, below                                 |
| External termination reporting (WP09B)            | Later candidate       | Candidate               | Interoperability, below                            |
| Automated OpenAPI contract matrix                 | Engineering follow-up | Implemented             | Cross-cutting QA, below                            |
| Task-view extraction with component tests         | Engineering follow-up | Candidate               | Cross-cutting QA, below                            |

## Proposed work

The headings below organise proposals by area. They are proposals, not shipped
behaviour. Any milestone sequence is proposed and subject to owner approval;
nothing here is enabled or released by default without that approval.

### Work Record

- **Relative claim and saved-progress timing (WP03A).** Show a relative
  `Claim active for … · Last progress … ago` indication on board cards and task
  detail. This is a UI-only change: reuse the existing
  `active_claim.acquired_at` and `last_progress_at` values, with no migration,
  REST, MCP or server heartbeat. Update while visible, at minute granularity,
  in `en`, `de`, `es` and `fr`. A null `last_progress_at` means no progress has
  been recorded; no active claim means no timer. The exact timestamp remains
  accessible. The indication is an observation only and must not infer a crash,
  activity, expiry or release, and must not add polling.
- **Recurring work, milestones and estimates.** Candidates for later work.
  Recurring work would repeat a task on a schedule; milestones would group work
  against a target; estimates would record planned effort. Each needs its own
  design and owner approval before implementation.
- **Delegated run records and an optional completion gate (WP09A).** Optional,
  default-off, additive records of delegated runs and an optional completion
  gate. The immediate safe mode is parent-mediated attribution: the parent alone
  claims, writes and completes, and workers report findings through their
  harness with no ArkeBraid write authority. Parent-mediated attribution is the
  minimal proposed model; separately authenticated worker reporting is a
  separate, contingent design decision. For distinct accountable writers,
  configure separately named agents with distinct, correctly scoped credentials;
  do not share or inherit a parent's writer credential. A run identifier never
  authorises a write, and no external agent is automatically completed or
  handed off. A design gate and ADR are required before implementation.

### Management

- **Reminders, calendar and timeline views.** Candidates for later work.
  Reminders would notify about upcoming or stale work; calendar and timeline
  views would present scheduled work visually. Each needs its own design and
  owner approval.

### Governance

- **Project decision records (WP04).** An explicit, project-scoped record of
  a proposed, accepted, rejected or superseded choice, with immutable
  revisions, revision task links and append-only events. A decision is
  separate from a question, an answer, a comment or a task: promoting an answer
  is an explicit action that links the decision to the originating answer
  revision and leaves the answer unchanged. Proposing and revising need current
  project write and are limited to the original proposer; accepting, rejecting
  and superseding need a human workspace owner or project maintainer, rechecked
  inside the project-locked transaction and again before an idempotent replay.
  A named agent with a write grant may propose but never bind. Supersession is
  atomic with exactly one successor; rejected and superseded decisions are
  retained and there is no delete path. The default project export remains the
  frozen V1 shape; an explicit V2 export carries the decision collections and a
  V2 import requires explicit owner consent. See
  [DECISIONS_API.md](DECISIONS_API.md).

- **Conditional opt-in execution leases with heartbeats.** Evaluate this only
  when unattended agents leave enough stale claims to make manual recovery a
  recurring problem. Manual recovery and reassignment remain available. If
  implemented, stage it: first make the last renewal time and claim expiry
  visible to the owner, then evaluate automatic expiry. Allow renewal only by
  the authenticated claimant for its current generation, use server time, and
  tolerate short connectivity outages. Expiry would fence late writes while
  preserving assignment and saved progress. Claim expiry would fence writes, not
  control an external process, so test lost connectivity, late renewal and
  concurrent takeover before enabling expiry-based recovery. This remains a
  proposal; claims have no automatic expiry today.

### Interoperability

- **External termination reporting (WP09B).** A bounded, structured observation
  of an external run termination, tied to a task and its current generation.
  Observe-only by default: it must not close a claim, reset progress, mark a
  task done, unblock a dependency or replace `last_progress_at`. A skill can
  teach reporting and handoff, but it cannot reliably run after a crash,
  `SIGKILL` or disconnect, so prefer an external trusted parent or controller.
  Do not assume a generic lifecycle hook API. This remains a proposal.

### Cross-cutting QA

- **Automated OpenAPI contract matrix.** Implemented. It verifies status codes
  (including `409` and `413`), `$ref` integrity and error-code parity across the
  domain, contract and OpenAPI surfaces, and remains the CI standard.
- **Task-view extraction with component tests.** Extract parts of the task view
  around stable user interactions, with component tests where they cover
  behaviour that is costly to exercise through the existing browser suites.
