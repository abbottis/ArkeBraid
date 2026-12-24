# Agent handoff use case

Status: WP06 bounded cross-harness handoff evidence implemented on main and
independently accepted in the PR #39 evidence. One isolated, controlled
completion between two distinct named writer clients is observed; the complete
matched comparison and broader client compatibility remain open. This document
describes the minimal disposable handoff fixture,
its walkthrough and the evidence status. Controlled partial record-store trials
exist for the Markdown files and GitHub Issues conditions, and a local
disposable PostgreSQL exercise of the ArkeBraid condition exists through
`scripts/test-work-record-demo.mjs`. The fixture and walkthrough are included
in the published
[`v0.3.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v0.3.0) release;
the handoff evidence here remains one isolated controlled run and is not
externally published evidence, a matched benchmark or a product claim.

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

| Category                        | Meaning                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observed_real_client_run`      | A real client (an owner browser or owner API session, and named writer clients) executed the ordered steps against the disposable instance under the runtime's normal approval settings; approval prompts and operator interventions are recorded, and no browser GUI claim is made for an owner API session. |
| `sdk_or_http_fixture_execution` | The records were exercised through the SDK or HTTP surface without a real client. It is fixture execution, not harness evidence.                                                                                                                                                                              |
| `unverified_capability`         | A capability described by the contracts but not executed in this tranche. Recorded as an explicit unknown.                                                                                                                                                                                                    |

One independently accepted `observed_real_client_run` is recorded: the exact
single Pi to Codex CLI cross-harness acceptance already passed in the PR #39
evidence. Two distinct named writers, a Pi client as writer A and a Codex CLI
client as writer B, each with its own credential, completed the write sequence
against a disposable instance; the Codex session ran under the runtime's
ordinary on-request and managed read-only controls. Writer A claimed, saved
intermediate progress, linked a same-task
artifact, opened a blocking question and explicitly released. An owner API
session observed the blocker, answered it and accepted the decision as the human
owner. Writer B reconstructed from persisted context, obtained a new generation,
recorded the result and a final artifact and completed the task with an exact
acknowledgement and record. This is one isolated, controlled run: it makes no
browser GUI claim for the owner API session and does not establish universal
client support or a matched benchmark completion.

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
- The one observed Pi to Codex CLI completion is a single isolated controlled
  run. An earlier limited Codex run and an earlier non-controlled run remain
  separate and do not extend it. It is not a matched series and does not prove
  universal client support.
- A private controlled clean install and upgrade/backup-restore rehearsal ran
  against candidate migration inputs identical to those of the published
  `v0.3.0`; the upgrade started from the published `v0.2.1` schema and applied
  migrations `0025` and `0026`. It is scoped equivalent-input evidence for the
  direct upgrade path, not a complete matched comparison and not an additional
  exact private trial on `v0.3.0`. The exact release verification is the
  separate hosted release smoke. The preserved `v0.2.1` baseline remains
  `3c00093261ce68c657ac8153b93e1ba33ae56d64`.
- The GitHub Issues condition has a controlled partial record-store trial only.
  The complete matched real-client comparison remains pending, and the condition
  is never simulated or inferred from the other two conditions.
- WP06 evidence is partial, not complete. The local disposable PostgreSQL
  exercise and the default direct-completion path are preserved, and the checks
  that apply to the default path are listed in the example README.
- The `v0.3.0` release is published at
  [GitHub](https://github.com/abbottis/ArkeBraid/releases/tag/v0.3.0), but this
  use case remains one isolated controlled run: the complete matched comparison
  and broader client support are not released claims. No matched benchmark or
  product claim is made here.

## Explicit unknowns

- Whether the controlled partial record-store trials in the Markdown files and
  GitHub Issues conditions generalise to complete matched real-client runs in
  the approved isolated venue.
- Whether harnesses other than Pi and Codex CLI can complete the full write
  sequence under their own approval rules.
- Whether reconstruction input tokens are observable in each condition. When
  they are not, the value is recorded as unknown rather than estimated.
