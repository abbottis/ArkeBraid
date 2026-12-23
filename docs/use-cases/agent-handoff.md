# Agent handoff use case

Status: WP06 tranche 1. This document describes the minimal disposable handoff
fixture, its walkthrough and the evidence plan. The evidence is planned, not
complete. No benchmark or product claim may be based on the protocol until the
matched runs have actually been executed and assessed.

The executable walkthrough, the ordered steps and the result receipt template
live in
[`examples/agent-handoff/README.md`](../../examples/agent-handoff/README.md).
The machine-readable graph lives in
[`examples/agent-handoff/fixture.json`](../../examples/agent-handoff/fixture.json).
The disposable ArkeBraid runtime verification is
[`scripts/test-work-record-demo.mjs`](../../scripts/test-work-record-demo.mjs),
and the matched-condition measurement protocol is
[`docs/benchmarks/WORK_COORDINATION_PROTOCOL.md`](../benchmarks/WORK_COORDINATION_PROTOCOL.md).
This document explains why the fixture exists, what it records and transfers,
and what the resulting evidence does and does not prove. It does not repeat the
walkthrough steps.

## Purpose

The use case demonstrates the smallest truthful handoff: one synthetic task, one
blocking question, one accepted decision, one released assignment and one
resumed completion between two independently accountable writers. It is
deliberately disposable. It exists to be run under three matched conditions and
compared on equivalent state, not to be shipped as product behaviour.

## Prerequisites

- A local checkout of this repository and its pinned toolchain.
- A disposable ArkeBraid instance and database, seeded only with synthetic
  data. Never use production or real project data.
- One authenticated synthetic human owner and two independently accountable
  named project writers. Each writer has distinct protected credentials and a
  separate client session. A fourth named agent acts as the outsider.
- Normal approvals always in force. Nothing in this use case starts, supervises
  or auto-approves an agent.

## The record and transfer

The owner creates the task and enables agent pull. Writer A claims the eligible
work, saves intermediate progress, links a same-task artifact to that progress,
opens a blocking question to the owner and explicitly releases. The blocker is
observed before it is answered. The owner answers, deliberately promotes the
exact answer revision to a proposed decision, accepts it as the human owner and
only then reassigns the released task. Writer B reconstructs from bounded
current project context and the exact records — the question, the accepted
decision and the progress artifact — without copied chat or answer text seeded
in its prompt. Writer B obtains a new generation, records the result and a final
artifact, completes the task and leaves no active claim.

Two checks are load-bearing. Before reassignment, writer B still cannot claim
the foreign assignment. The resumed claim is an `assigned_resume` with a new
generation, not a reuse of writer A's generation.

The same graph is also described in the condition-neutral form of
`fixture.json`, so the Markdown, GitHub Issues and ArkeBraid conditions
instantiate the same initial state and the same predefined outcomes.

## Evidence categories and limitations

Classify every run into exactly one category:

| Category                        | Meaning                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observed_real_client_run`      | A real client (owner browser and named writer client) executed the ordered steps against the disposable instance; approval prompts and operator interventions are recorded. |
| `sdk_or_http_fixture_execution` | The records were exercised through the SDK or HTTP surface without a real client. It is fixture execution, not harness evidence.                                            |
| `unverified_capability`         | A capability described by the contracts but not executed in this tranche. Recorded as an explicit unknown.                                                                  |

Read-compatible evidence means a harness can read the current records. It is not
end-to-end harness evidence, which requires the same harness to execute the
write sequence under its own approval rules. Keep the two apart in every report.

Carried-forward limitations:

- The earlier Codex run found the skill and parsed the MCP configuration and
  passed scoped reads, but its write approval stopped the earlier claim test. A
  read-only result is not a completed workflow.
- The existing two-Pi-session recovery test uses one writer. It is not
  cross-harness proof. Two real Pi sessions with different identities still
  exercise the same harness.
- The v0.2.1 baseline `3c00093261ce68c657ac8153b93e1ba33ae56d64` is preserved.
  The separate exact clean, upgrade and restore test is future work and was not
  executed here.
- The GitHub Issues isolated venue is approved, but this assignment makes no
  external writes, so the condition remains unmeasured. It is never simulated.
- WP06 evidence is planned, not complete. The default direct-completion path is
  preserved, and the checks that apply to it are listed in the example README.
- The v0.3.0 reference is a candidate plan only, not a release decision.

## Explicit unknowns

- Whether a GitHub Issues trial has been executed in the approved isolated
  venue. The venue is approved; this assignment makes no external writes.
- Whether a non-Pi harness can complete the full write sequence under its own
  approval rules.
- Whether reconstruction input tokens are observable in each condition. When
  they are not, the value is recorded as unknown rather than estimated.
