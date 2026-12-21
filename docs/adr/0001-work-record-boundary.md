# 0001 — Work record boundary

- Status: Proposed — pending owner wording, release and default-policy decision
- Date: 2026-12-21

## Context

ArkeBraid is used by people and by AI agents that run in external harnesses. The
product had to decide where its authority ends. It can store task state, links,
progress and audit history, but it cannot see into a Git repository, a CI
pipeline, a document system or an agent process, and it cannot control them.

Treating those systems as extensions of the work record would require a separate
integration, a trust model and a lifecycle contract for each one. It would also
blur responsibility: a deployment, a build result or an agent session would
appear to be part of ArkeBraid's state when it is not.

## Decision

ArkeBraid is a self-hosted, harness-independent **system of record for
organisational work state**. It owns its own domain:

- projects, tasks, dependencies, questions and answers, labels, saved views,
  claims, progress, handoffs, completion, readiness and audit history.

It treats Git, CI, document systems and external harnesses as **external
authorities** and stores only references and cached link details about them:

- a link to a pull request or commit is a reference, not the code;
- a pull request's cached state or a commit title is a cached link detail, not
  the build result; CI build and test results are not recorded today;
- a document reference is a pointer, not the document;
- an agent run is external; ArkeBraid records assignment, claims, progress and
  completion, never the process itself.

ArkeBraid validates its own domain state — invariants, versions, permissions and
audit integrity. It does not validate or control external state.

Execution authority follows the same boundary:

- A claim generation is a **holder-bound fence** over claim-scoped writes to a
  task. The holder is the authenticated principal; the generation value is not
  a process identity, not proof of process liveness and not a separate
  credential.
- Sessions that share a credential are the **same principal**; the generation
  does not distinguish them.
- Workers without write access return findings to the parent through their
  harness and do not claim, report progress or complete on the parent's behalf.
- For distinct accountable writers, use separately named agents with distinct,
  correctly scoped credentials, or make the parent the sole ArkeBraid writer.
- Prompts and MCP profile visibility do not enforce server authorization; the
  API enforces permissions for the authenticated principal.
- ArkeBraid never starts, supervises or stops agents and does not guarantee
  external deploy prevention.

## Alternatives considered

- **Control external processes from ArkeBraid.** Rejected: it would require
  per-harness lifecycle APIs, would not be portable, and would create a false
  guarantee of deploy prevention.
- **Replace Git, CI and document systems.** Rejected: those systems are
  authoritative for code, build results and documents; duplicating them would
  produce two competing records.
- **Make the claim generation a process identity or credential.** Rejected: a
  generation must remain a fence over a task write, not an authentication token,
  so that sharing a credential and its consequences stay explicit.

## Consequences

- Integrations are additive and reference-only. Recording CI build or test
  observations would require separately shipped support and is not part of the
  current product.
- External harnesses, Git and CI remain independently operable. ArkeBraid can be
  down without stopping them.
- A claim never proves which process is running; write authority is always the
  authenticated principal holding the current generation.
- The roadmap proposals — conditional leases, delegated run records and
  termination reporting — must remain proposals until approved and implemented.
  Claim expiry would fence late writes, not control an external process.
  Termination reporting is observe-only by default and would not close a claim,
  reset progress or complete work. None of these is shipped.
- Documentation must state current behaviour and label proposals as proposals;
  `docs/ROADMAP.md` is the sole roadmap.
