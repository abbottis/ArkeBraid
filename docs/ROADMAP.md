# Roadmap

Arkebraid is the self-hosted, harness-independent collection, clarification and
handoff layer in front of external harnesses. It is not an execution harness and
does not start or manage external agent runs. This document is the sole product
roadmap: it owns shipped outcomes, candidate scope and proposed sequencing.
Other documents link here instead of maintaining a competing candidate list.

The `0.2.0` milestone is feature-complete and is the latest published release:
`v0.2.1` at commit `3c00093261ce68c657ac8153b93e1ba33ae56d64`, published
2026-12-18. A single instance owner can coordinate work with external agents and
with project-scoped human subusers (`viewer`, `contributor` and `maintainer`
roles) that carry their own notification ownership.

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

These outcomes shipped in the published `v0.2.1` release.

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

These changes are merged and independently verified on `main` and are **not**
part of the published `v0.2.1` release. They become `Released` only when a
published release includes them.

| Proposal                                         | Outcome                                                                                                                                                                                                                                                                              | Evidence                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Strict readiness alignment (WP02)                | A `strict` readiness policy filters a task that is missing a required description or acceptance criteria out of the executable ready queue before pagination and ordering, using the same rule as the claim check. The advisory default and claim-time authority are unchanged.      | PR 31, merge `91a9b4444d79d868bb5bf427857290906b18bfbe` |
| Task-view extraction with component tests (WP03) | The task detail component is extracted into its own module behind the same props, component identity and render order, with focused component regression coverage. No behavioural change.                                                                                            | PR 32, merge `70a7feba710e3c2af5ffc6fc81a105ec653baa10` |
| Relative claim and saved-progress timing (WP03A) | Board cards and task detail show the age of an active claim and the age of the last recorded progress, with an accessible exact local time and timezone. A single shared, visibility-aware clock updates at minute boundaries. No extra requests, no liveness inference, no polling. | PR 33, merge `47c9df8fbd31b189226574fcf1d8b8fe3e976f47` |

## Package inventory

| Package                                                     | Area             | Status                 |
| ----------------------------------------------------------- | ---------------- | ---------------------- |
| WP01 Product contract and roadmap reconciliation            | Documentation    | Implemented on main    |
| WP02 Strict readiness alignment                             | Work record      | Implemented on main    |
| WP03 Extract task UI seams                                  | Cross-cutting QA | Implemented on main    |
| WP03A Relative claim timing                                 | Work record      | Implemented on main    |
| WP04 Decision records                                       | Governance       | Approved               |
| WP05 Structured artifact references                         | Work record      | Proposed               |
| WP06 Cross-harness baseline demo and v0.3 release candidate | Validation       | Evaluation             |
| WP07 Granular agent permissions                             | Governance       | Proposed               |
| WP08 Evidence and provenance                                | Work record      | Proposed               |
| WP09 Optional review and approval                           | Governance       | Proposed               |
| WP09A Delegated execution records and completion gate       | Work record      | Proposed               |
| WP09B External run termination reporting                    | Interoperability | Proposed               |
| WP10 Reminders and escalation                               | Management       | Proposed               |
| WP11 Conditional leases and heartbeats                      | Governance       | Proposed (conditional) |
| WP12 Recurring work and templates                           | Work record      | Proposed               |
| WP13 Milestones and calendar                                | Management       | Proposed               |
| WP14 Context snapshots                                      | Governance       | Proposed               |
| WP15 Timeline and estimates                                 | Management       | Proposed               |
| WP16 Interoperability and onboarding                        | Interoperability | Proposed               |
| WP17 Reliability and 1.0 release candidate                  | Cross-cutting    | Proposed               |
| WP18 Marketing, communication and external validation       | Validation       | In progress            |

WP18's README and roadmap documentation tranche is the active piece; the website
draft, pilot evidence and public campaigns require separate owner approval under
the autonomous-mandate rules.

## 1:1 reconciliation

Every outcome in the `0.2.0` table and every candidate or engineering follow-up
that followed it is accounted for below. An item is either implemented, still a
candidate, or an engineering follow-up. No item is dropped or silently
reclassified.

| Roadmap item                                      | Origin                | Status                 | Where it lives                                     |
| ------------------------------------------------- | --------------------- | ---------------------- | -------------------------------------------------- |
| Task labels and triage                            | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Workspace export and import                       | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Outgoing webhooks                                 | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| GitHub links                                      | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Active claim visibility and handoff readiness     | `0.2.0` outcome       | Implemented            | `0.2.0` table; relative timing implemented on main |
| Structured handoff receipts and task audit trail  | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Streamlined MCP tool profiles                     | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Scoped human subusers and stronger sign-in        | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Cross-project task dependencies                   | `0.2.0` outcome       | Implemented            | `0.2.0` table                                      |
| Strict readiness alignment (WP02)                 | Engineering follow-up | Implemented on main    | Implemented on main after 0.2.1                    |
| Task-view extraction with component tests (WP03)  | Engineering follow-up | Implemented on main    | Implemented on main after 0.2.1                    |
| Relative claim and saved-progress timing (WP03A)  | Later candidate       | Implemented on main    | Implemented on main after 0.2.1                    |
| Opt-in execution leases with heartbeats           | Later candidate       | Proposed (conditional) | Governance, below                                  |
| Recurring work                                    | Later candidate       | Proposed               | Work Record, below                                 |
| Reminders                                         | Later candidate       | Proposed               | Management, below                                  |
| Calendar views                                    | Later candidate       | Proposed               | Management, below                                  |
| Timeline views                                    | Later candidate       | Proposed               | Management, below                                  |
| Milestones                                        | Later candidate       | Proposed               | Work Record, below                                 |
| Estimates                                         | Later candidate       | Proposed               | Work Record, below                                 |
| Delegated run records and completion gate (WP09A) | Later candidate       | Proposed               | Work Record, below                                 |
| External termination reporting (WP09B)            | Later candidate       | Proposed               | Interoperability, below                            |
| Automated OpenAPI contract matrix                 | Engineering follow-up | Implemented            | Cross-cutting QA, below                            |

## Proposed work

The headings below organise proposals by area. They are proposals, not shipped
behaviour. Any milestone sequence is proposed and subject to owner approval;
nothing here is enabled or released by default without that approval.

### Work Record

- **Decision records (WP04).** Approved candidate, not yet implemented. A
  project-scoped decision would have an immutable revision and event history,
  an explicit origin (prose, a question, or an answer revision), links to tasks
  in the same project, and one atomic supersession with a single successor.
  Human workspace owners and human project maintainers may accept, reject or
  supersede; project writers, including named agents with a write grant, may
  propose. This is a proposal: there is no merged implementation and no release
  claim. An ordinary task answer or handoff can already preserve a decision as
  work context; that is distinct from these structured records.
- **Structured artifact references (WP05).** Proposed. First-class references
  to external artifacts with their own lifecycle, rather than free-text links.
- **Evidence and provenance (WP08).** Proposed. Recorded evidence with explicit
  provenance for claims made about external systems.
- **Review and approval policies (WP09).** Proposed. Optional human review and
  approval steps before defined transitions.
- **Recurring work, workflow and task templates (WP12).** Proposed. Repeat a
  task on a schedule, and reuse task structures as templates. Recurring work
  would repeat a task on a schedule; templates would capture a reusable task
  shape. Each needs its own design and owner approval.
- **Milestones and estimates (WP13, WP15).** Proposed. Milestones would group
  work against a target; estimates would record planned effort.
- **Delegated run records and an optional completion gate (WP09A).** Proposed,
  default-off and additive. The immediate safe mode is parent-mediated
  attribution: the parent alone claims, writes and completes, and workers report
  findings through their harness with no Arkebraid write authority.
  Parent-mediated attribution is the minimal proposed model; separately
  authenticated worker reporting is a separate, contingent design decision. For
  distinct accountable writers, configure separately named agents with distinct,
  correctly scoped credentials; do not share or inherit a parent's writer
  credential. A run identifier is correlation metadata and never authorises a
  write, and no external agent is automatically completed or handed off. A
  design gate and ADR are required before implementation.

### Management

- **Reminders and escalation (WP10).** Proposed. Notify about upcoming or stale
  work.
- **Calendar and timeline views (WP13, WP15).** Proposed. Present scheduled work
  visually on a calendar or a timeline.

### Governance

- **Conditional opt-in execution leases with heartbeats (WP11).** Evaluate this
  only when unattended agents leave enough stale claims to make manual recovery a
  recurring problem. Manual recovery and reassignment remain available. If
  implemented, stage it: first make the last renewal time and claim expiry
  visible to the owner, then evaluate automatic expiry. Allow renewal only by
  the authenticated claimant for its current generation, use server time, and
  tolerate short connectivity outages. Expiry would fence late writes while
  preserving assignment and saved progress. Claim expiry would fence writes, not
  control an external process, so test lost connectivity, late renewal and
  concurrent takeover before enabling expiry-based recovery. This remains a
  proposal; claims have no automatic expiry today.
- **Granular agent capabilities (WP07).** Proposed. Finer-grained agent
  permissions than the current project grant.
- **Context snapshots (WP14).** Proposed. Captured, reproducible views of project
  context for an agent session.

### Interoperability

- **External termination reporting (WP09B).** Proposed. A bounded, structured
  observation of an external run termination, tied to a task and its current
  generation. Observe-only by default: it must not close a claim, reset
  progress, mark a task done, unblock a dependency or replace
  `last_progress_at`. A skill can teach reporting and handoff, but it cannot
  reliably run after a crash, `SIGKILL` or disconnect, so prefer an external
  trusted parent or controller. Do not assume a generic lifecycle hook API.
- **Extended client interoperability and simplified onboarding (WP16).**
  Proposed. Support more clients and reduce setup effort.
- **Remote MCP evaluation (WP16).** Evaluation. Assess remote MCP transport
  before committing to it.
- **API and MCP compatibility policy (WP16, WP17).** Proposed. A documented
  policy for keeping the HTTP API and the MCP surface aligned as both evolve.

### Cross-cutting QA and validation

- **Automated OpenAPI contract matrix.** Implemented. It verifies status codes
  (including `409` and `413`), `$ref` integrity and error-code parity across the
  domain, contract and OpenAPI surfaces, and remains the CI standard.
- **Cross-harness baseline demo and v0.3 release candidate (WP06).** Evaluation.
  Reproducible demo evidence comparing Markdown, GitHub Issues and Arkebraid
  under the empirical validation protocol, with client versions, measured
  interventions and known limits.
- **Empirical workflow benchmarks.** Evaluation. The benchmark compares Markdown,
  GitHub Issues and Arkebraid with reproducible data. No unmeasured benefit or
  exclusivity claim is made.
- **CSV and GitHub Issues interchange evaluation.** Evaluation. The historical
  evaluation at `17952aae` was lost when `b18f340` narrowed portability. It
  remains an evaluation, not a feature commitment.
- **Reliability and 1.0 release candidate (WP17).** Proposed. Regression,
  security, migration, portability and compatibility evidence before a 1.0
  release, subject to owner readiness.

## Rejected and deferred approaches

- **Process control from Arkebraid.** Rejected. Arkebraid never starts,
  supervises or stops agents, and it does not guarantee external deploy
  prevention.
- **Duplicate authority for Git, CI or documents.** Rejected. Those systems own
  their state; Arkebraid stores references and cached link details only.
- **The claim generation as a process identity or credential.** Rejected. It is
  a holder-bound fence over claim-scoped writes; sessions that share a
  credential are the same principal.

See [ADR 0001](adr/0001-work-record-boundary.md) for the accepted boundary and
the reasoning behind these rejections.
