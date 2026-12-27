# 0002 — Optional human review boundary

- Status: Accepted
- Date: 2026-12-26

## Context

WP08 made a task submission an immutable, server-attributed snapshot that never
changes lifecycle. WP09 asks whether a task may require a human review before
its result becomes authoritative, without forcing that step onto work that does
not need it.

The product owner accepted Option A of the WP09 design review: the active human
Workspace Owner alone activates the optional project policy, and a different
current active human Workspace Owner or human Maintainer of the affected project
decides. Direct completion stays the default, and the existing manual owner
recovery in direct mode is unchanged. The decision is recorded in the WP09
accepted technical specification; this ADR records the boundary it creates.

## Decision

Review is an opt-in project policy, and the policy is the only thing that can
make a submission binding.

- **Absent policy is `direct`.** No policy revision means the existing
  completion, recovery and replay behaviour, byte for byte. Nothing about the
  default changes.
- **Only a human Workspace Owner activates or removes the policy**, with the
  current owner session, a strong revision fence and the ordinary idempotency
  replay. There is no agent grant, no reviewer designation and no implicit
  override.
- **Binding authority is a current human permission, not a role label.** The
  reviewer must be a different principal from the submitter, hold the target
  project's `maintainer` role (or be the Workspace Owner), and act in a live
  human session. The same fence as an accepted decision or a local evidence
  verification applies, inside the canonical project lock.
- **Review is pinned per execution, not per policy.** A claim generation records
  whether it is review-bound. An existing direct claim keeps completing and
  recovering normally after the policy flips, and a review-bound rework series
  stays review-bound until it is reviewed, even if the policy is switched back
  to `direct`.
- **A pending review is a state, not a flag on history.** The submission closes
  the claim without completing, keeps the former assignee and leaves the task
  `in_progress` with no active claim. That state is excluded from the ready
  queue, from reassignment, from claim-free completion and from owner recovery
  takeover until it is decided.
- **Acceptance completes; a change request reopens.** Acceptance records the
  immutable decision, the normal completion and the audit in one transaction and
  reuses the existing re-version, readiness and outbox rules. A change request
  preserves the submission and decision history and returns the task to a
  claimable `open` state with a new legitimate generation.
- **History is append-only.** Policy revisions, review requests and decisions
  are immutable rows with database triggers; only the one-pending-per-task
  pointer is mutable, and it is maintained atomically with the records it
  points at.
- **Review never resurrects imported authority.** A restored request or decision
  is provenance only and can never be decided or promoted by an import.

## Alternatives considered

- **Named reviewers granted per project.** Rejected for this decision: it adds a
  new right, its revocation rules and its UI, and it creates an availability
  case when no reviewer is named. The current project role already expresses
  who may decide, and it is the same population WP04 and WP08 already use.
- **A separate owner override for review.** Rejected: the owner already holds
  the maintain permission and is subject to the same self-review, version and
  status checks. A second override would create a bypass with no independent
  witness.
- **Agent review authority.** Rejected: no agent preset grants the review or
  human capability, and review commands stay excluded from every agent profile.
  A preset that could accept its own work would defeat the boundary.
- **A new lifecycle value such as `awaiting_review`.** Rejected: the lifecycle
  enum is a public contract and strict clients parse it. Review state is a
  separate projection, so the enum stays stable.
- **Deriving acceptance from evidence or CI status.** Rejected: an evidence
  attestation or an external status is a statement about evidence, not an
  acceptance of the task. Acceptance is its own immutable decision.

## Consequences

- Direct mode is untouched: no policy row, no review row, no new code path.
- Review mode adds one pending state per task and one immutable decision per
  request. Competing decisions are serialized by the pending pointer, and a
  stale revision is refused by the task version and the pinned criterion digest.
- The owner remains the only principal who can change the policy, so a change of
  workspace ownership changes review activation for every enabled project. That
  is accepted; it is the same authority the owner already holds.
- Review commands are local in this slice. HTTP routes, the reviewer queue, the
  browser flow, notification/outbox events and V5 portability are later slices
  and must keep the old REST, MCP, context and V1–V4 transfer shapes frozen.
- Deferred sibling guards (PATCH, cancel/reopen, trash, move, hierarchy,
  blocker/dependency writes, archive) are not yet fenced against a pending
  review; they are recorded as acceptance gaps until a later slice closes them.
