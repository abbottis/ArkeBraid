# 0003 — Harness outcome trust boundary

- Status: Accepted
- Date: 2026-12-27

## Context

WP09A asked whether ArkeBraid needs immutable delegated-run records and a sealed
completion gate for parallel workers. WP09B asked how an external harness reports
that a run ended. Available evidence does not establish a recurring need: the
only controlled handoff (WP06) was one sequential two-principal reassignment, and
the current product already has ordinary attributed comments plus holder-bound
claim generations. A generation fences claim-scoped writes; it is not a process
identity, a liveness proof or a credential. A run or worker ID is correlation
metadata. Pi 1.10.0 documents `agent_end`, `agent_settled` and
`session_shutdown`, but those are documented events, not a verified callback and
not proof that a process is dead. See the [roadmap](../ROADMAP.md),
[startup recovery](../STARTUP_RECOVERY.md) and
[agent compatibility](../AGENT_COMPATIBILITY.md).

## Decision

**Keep the sole-parent-writer workflow.** The parent alone claims, writes
progress and completes or submits; workers report through their harness with no
ArkeBraid write authority. For distinct accountable writers, use separately
named agents with distinct, correctly scoped credentials. A run ID never
authorises a write. WP09A's delegated-run records and completion gate are
deferred.

**Cooperative outcome notes are ordinary comments.** An authenticated parent, or
a human with existing scoped collaboration write authority, may post one short
attributed comment on the actual task. The comment API has no generation
precondition: a comment is a note, not verification and not a structured event.
It leaves the task version, claim, lifecycle and `last_progress_at` unchanged,
and it does not release a claim. `add_comment` is exposed in the `planning` and
`full` MCP profiles only; a `core` worker or a grant that cannot write asks the
owner to post the note, without broadening grants or profiles. Operational
re-read and retry guidance is in
[startup recovery](../STARTUP_RECOVERY.md#cooperative-outcome-note-wp09b).

**Record source honestly.** Keep the child/run outcome, the parent claim status
and any human approval separate. Include no raw output, tokens, transcripts or
unrelated identifiers. Uncertainty, a missing report or an unreachable host is
not evidence of process death.

**Defer structured observation and external integration.** No new endpoint,
event, credential, heartbeat, callback or automatic release. Structured,
observe-only reporting may be reconsidered on repeatable operator demand plus a
bounded disposable fixture that proves source and delivery without new
authority. Automatic release, a trusted external callback and independent direct
worker credentials are separate consequential changes: they require their own
ADR and owner decision, and are never reopened or approved merely by that
fixture.

## Alternatives considered

- **Add run/event records and a sealed gate now.** Deferred: it adds state,
  joins, routes, a completion precondition and compatibility cost without
  repeatable evidence of recurring required-work loss, duplicate effort or
  premature completion under sole-writer mode.
- **Direct worker reporting with a run capability.** Rejected for now: it needs
  verified harness credential isolation and a material credential/trust
  decision. A leaked shared parent token cannot be made safe by a run ID.
- **Treat a skill or documented harness event as confirmed death.** Rejected: a
  skill cannot run after `SIGKILL`, power loss or lost tool access, and Pi's
  documented events are not a verified delivery contract.

## Consequences

- No product surface, migration, route, MCP tool or profile, credential or
  authority changes.
- Claims still have no automatic expiry; manual owner recovery remains the
  recovery path.
- A synthetic local fixture observed that a normal attributed note and its
  replay left the claimed task and active claim byte-equal, and that a separate
  no-report case left the claim live until explicit owner recovery. Those are
  server-behaviour observations, not a harness callback, scheduler or incidence
  measurement.
- Structured, observe-only reporting may be reopened on repeatable operator
  demand plus a bounded disposable fixture that proves source and delivery
  without new authority; that work starts with a new ADR.
- Automatic release, a trusted external callback and independent direct worker
  credentials remain separate consequential decisions. The observe-only fixture
  neither reopens nor approves them; each needs its own ADR and owner decision.
- The WP09A gate reopens only on repeatable evidence of recurring required-work
  loss, duplicate effort or premature parent completion despite
  sole-parent-writer mode.
