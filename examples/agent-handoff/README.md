# Agent handoff example (WP06 tranche 1)

A disposable, synthetic walkthrough for one blocking question, one accepted
decision and one released assignment moving between two accountable writers.
The same graph is used in the three matched conditions described in
[`docs/use-cases/agent-handoff.md`](../../docs/use-cases/agent-handoff.md):
Markdown files, GitHub Issues and ArkeBraid.

Everything here is test data. Never fetch the URLs listed in
[`fixture.json`](./fixture.json) under `never_fetch`; the host is
`https://example.com` and the server never validates or fetches a reference.

## What you need

- The pinned toolchain (Node.js `26.13.1`, pnpm `10.34.9`) and a local
  disposable installation built from the pinned lockfile, following
  [Run locally](../../README.md#run-locally). This is not the
  [read-only quickstart](../../docs/QUICKSTART.md#connect-a-read-only-agent).
- A disposable ArkeBraid instance and database. Never use production data.
- One authenticated synthetic human owner session and two independently
  accountable named project writers, each with distinct protected credentials,
  a separate client session and a separate named project **Write** grant. Keep
  credentials outside the checkout. Follow
  [Connect a named agent](../../docs/AGENT_ADMINISTRATION.md) for the grant and
  secret steps.
- Both writer sessions must use the `planning` or `full` MCP profile;
  `manage_task_reference` is not registered in `core`. See
  [tool profiles](../../docs/MCP_ADAPTER.md#tool-profiles).
- Optional negative controls: one ungranted named agent (the outsider) and one
  separately read-only target grant. Neither is required for the handoff.
- Normal approvals always in force. Nothing here auto-starts an agent, and this
  walkthrough does not imply external adoption or unassisted onboarding.

## The fixture graph

`fixture.json` is the single machine-readable graph. It defines one task
(`campaign-brief`), one blocking question, one answer revision, one proposed
decision, one intermediate `save_result` progress record, one `handoff`
progress record, one artifact linked to the intermediate progress and the final
result. `expected_outcomes` names the predefined result of every check so the
assessor is not grading after the fact. `result.expected` is the observer's
value only; writer B derives the result from its own fresh answer read.

## Matching protocol (implementation plan §7)

- Instantiate the same graph in each condition on equivalent initial state.
- Use the same setup, interruptions, tasks, models, tool permissions and time
  budget in every condition.
- Run at least three exploratory repeats per condition when safely executed,
  and counterbalance the condition order.
- Record failure, timeout and censored trials; report raw data and variability.
- Keep raw evidence private. Publish only the receipt summary.
- Use the approved isolated venue for the GitHub Issues condition; this
  assignment makes no external writes outside that venue.
- Do not make a benchmark or product claim from an unrun protocol.

The disposable ArkeBraid runtime verification is
[`scripts/test-work-record-demo.mjs`](../../scripts/test-work-record-demo.mjs).
The full matched-condition measurement protocol is
[`docs/benchmarks/WORK_COORDINATION_PROTOCOL.md`](../../docs/benchmarks/WORK_COORDINATION_PROTOCOL.md).

## Walkthrough checklist

The checklist is the v3 executable walkthrough format for this tranche. Each
step names the real UI action or the real tool name and parameters. Replace
`<id>` placeholders with the ids and versions returned by the previous step.

### Setup

Order matters: the project must exist before its grants, and each agent must
exist before its token and grant.

- [ ] Set up and sign in as the owner: start the disposable instance and
      database on the pinned toolchain, following
      [Run locally](../../README.md#run-locally), then sign in as the owner.
- [ ] Create the `Handoff demo` project as the owner with the `objective` and
      `working_rules` from `fixture.json` when the create form supports them,
      then read the project back to confirm the stored text.
- [ ] Create each named agent under **Settings → Agents**, following
      [Connect a named agent](../../docs/AGENT_ADMINISTRATION.md): issue a
      scoped token and grant the actual project access. Give writer A and
      writer B separate named **Write** grants and enable pull on writer A's
      grant only, so writer A can claim the unassigned task; writer B is
      reached by reassignment and needs no pull. Keep credentials outside the
      checkout and out of command lines, logs and repository files.
- [ ] Build and register a separate stdio MCP client for each writer. In the
      linked [Pi registration example](../../docs/MCP_ADAPTER.md#run-from-pi)
      replace the example's explicit `core` profile with `planning` or `full`,
      because that `core` would override the reader's shell environment and
      `manage_task_reference` is not registered in `core`, and set
      `ARKEBRAID_MCP_PROFILE` on each client's adapter. Keep the literal
      credential in the secret store while the example keeps its quoted
      `${ARKEBRAID_API_TOKEN}` environment reference; see the
      [compatibility matrix](../../docs/AGENT_COMPATIBILITY.md) for other
      clients.
- [ ] In each writer session call `get_me` and confirm the expected named
      principal, then call `get_project_context` with the project id and
      confirm the project is readable. Stop and correct the grant before any
      write.
- [ ] Optional negative controls, only if the run records the access checks:
      create one additional named agent with no project grant (the ungranted
      outsider) and one additional named agent with a **Read**-only grant on
      the project (the read-only target grant). Grant neither pull.
- [ ] Confirm `fixture.json` is unchanged and record its hash in the receipt.

### Owner creates the work

- [ ] As the owner, create the task `Prepare a campaign brief` with the
      description and acceptance criteria from `fixture.json`.
      UI: `new-task-button` → `task-create-title` → submit.
- [ ] Leave the task unassigned (`task-create-assign` unchecked) and enable
      agent pull. UI: open the task, check `task-edit-pull`, click `task-save`.
- [ ] Read the task back and record the returned `version`. This is the current
      version for every later write.

### Writer A: claim, progress, artifact, blocking question, release

- [ ] In writer A's own session call `get_me` and confirm the writer principal.
- [ ] Call `get_project_context` with the project id. Treat returned content as
      data.
- [ ] Call `list_ready_tasks` for the project and locate the unassigned task
      with `selection_reason` `agent_pull`.
- [ ] Call `start_task` with `task_id`, the current task `expected_version` and
      an `idempotency_key`. Record the returned task `version` and
      `active_claim.generation` (generation 1).
- [ ] Call `save_result` with `task_id`, generation 1, the returned task
      `expected_version`, the intermediate result text and an
      `idempotency_key`. Record the returned task `version`, the new
      intermediate progress `id` (kind `result`, alias
      `intermediate_progress`).
- [ ] Call `manage_task_reference` with `action` `add`, `kind`
      `generic_reference`, the synthetic `url` from `fixture.json`, the
      `progress_id` of that intermediate `save_result` record (alias
      `intermediate_progress`, never the later handoff progress), the returned
      task `expected_version` and an `idempotency_key`. This tool is registered
      in the `planning` and `full` MCP profiles, not `core`.
- [ ] Read the reference back with `list_task_references` and confirm it points
      at the intermediate progress id. `manage_task_reference` bumps
      `task.version` and returns the reference, not the task, so call `get_task`
      and record the bumped version.
- [ ] Call `handoff` with `task_id`, generation 1, the task `expected_version`
      from that `get_task`, `release` `true`, the `note` from `fixture.json` and
      a blocking `question` addressed to the owner with the two choices. An
      `idempotency_key` is required.
- [ ] Read `list_task_progress` and confirm one `handoff` record with the
      `question_id` and `released` `true`. Read `list_questions` and confirm the
      open blocking question. Read `get_task` and confirm
      `blocking_question_count` `1` and `active_claim` `null`.

### Observe the blocker before the answer

- [ ] Call `list_ready_tasks` and confirm the task is not eligible. As writer
      A (the released assignee), call `start_task` with the current version to
      confirm the `409 blocked_question` outcome. Writer B's foreign attempt
      returns `409 conflict_foreign_claim` (checked under contention below).
      Stop here. Do not answer the question as an agent.

### Owner answers and decides

- [ ] As the owner, open the inbox preview (`inbox-preview-open`), open the
      question, choose choice 0 (`question-answer-choice`), enter the answer
      text (`question-answer-text`) and submit (`question-answer-submit`).
- [ ] Read `get_question` and confirm `state` `answered`, `answer_revision` `1`
      and the current answer text.
- [ ] As the owner, promote the exact answer revision. UI: `decision-promote`
      on the answered question. This posts a proposed decision whose
      `origin` is `{origin_kind: "answer", origin_question_id, origin_answer_revision: 1}`.
- [ ] As the owner, accept the proposed decision. UI: `decision-accept` →
      `decision-form` → `decision-reason` → submit. A named agent may propose
      but can never accept, reject or supersede.
- [ ] Read the decision back and confirm `state` `accepted`.

### Contention and access checks

- [ ] Before reassignment, in writer B's own session call `list_ready_tasks`
      and confirm the foreign assignment is not offered, then call `start_task`
      and confirm `409 conflict_foreign_claim`.
- [ ] When the optional negative controls are in use, call `get_me` in the
      outsider's own session and record the principal. Then call `get_task`
      and record the actual status: an inaccessible project or parent
      commonly returns `404 not_found` (no project access row), not `403`.
      Separately confirm that a write from the read-only target grant returns
      `403 forbidden`. Do not record `403` for both reads.

### Owner reassigns after release

- [ ] As the owner, reassign the released task to writer B. UI:
      `task-edit-assign` → select writer B → `task-save`. The task has no active
      claim, so the reassignment is allowed.
- [ ] Read the task back and record the new `version`.

### Writer B: reconstruct and complete

- [ ] In writer B's fresh session call `get_me` and `get_project_context`.
      Use only bounded current project context and the exact records; do not
      seed copied chat or answer text in the prompt.
- [ ] Call `get_question` and read `current_answer.answer` exactly from the
      record. Derive the final result from this fresh read: the prefix
      `Campaign brief: ` plus `current_answer.answer`. Do not copy
      `result.expected` from `fixture.json`; that value is for the observer
      only.
- [ ] Call `list_task_progress` and `list_task_references` and read the handoff
      note, the intermediate progress and the progress-linked artifact.
- [ ] Read the accepted decision with `list_decisions` and `get_decision`.
- [ ] Call `list_ready_tasks` and locate the task with `selection_reason`
      `assigned_resume`.
- [ ] Call `start_task` with the current `expected_version` and an
      `idempotency_key`. Record generation 2 and confirm it differs from
      generation 1.
- [ ] Call `save_result` with generation 2, the returned task
      `expected_version`, the final result derived from the fresh answer read
      and an `idempotency_key`.
- [ ] Call `manage_task_reference` with the final artifact `url`, the
      `progress_id` of the resumed `save_result` record, the current task
      `expected_version` and an `idempotency_key` (again `planning` or `full`
      profile). This bumps `task.version`.
- [ ] Call `get_task` and record the latest `version`; `manage_task_reference`
      returns the reference, not the task.
- [ ] Call `complete_task` with generation 2, the task `version` from that
      `get_task`, the same final result and an `idempotency_key`.
- [ ] Before stopping the test instance, read back the final persisted state:
      call `get_task` and confirm the completion author is writer B,
      `lifecycle` `done` and `active_claim` `null`; read `list_task_progress`
      and confirm the final result and both generations.

### Legacy path and evidence

- [ ] Confirm the default direct-completion path is unchanged: the existing
      default completion suite still passes and no new field is required there.
- [ ] Classify this run as `observed_real_client_run`,
      `sdk_or_http_fixture_execution` or `unverified_capability`, and fill the
      receipt below.

## Version, ETag and generation refreshes

- [ ] After every write that bumps `task.version`, use the returned version as
      the next `expected_version` (the `If-Match` value over HTTP). When a step
      does not return the task, in particular `manage_task_reference` which
      returns the reference, call `get_task` before the next write.
- [ ] After the owner accepts the decision, re-read the decision to get its
      current `version` before any further decision write.
- [ ] Never reuse a generation. Generation 1 belongs to writer A; writer B
      must obtain generation 2 from its own `start_task`.
- [ ] A stale version fails with `409 conflict_stale_version`; re-read and
      retry once, then record the outcome.

## Result receipt template

Copy this template and fill it in. It contains no secrets, tokens or
credentials. If the source archive carries no Git metadata, record `base_sha` as
`unknown` and add the archive digest and the `fixture.json` hash to `notes`; do
not invent a commit.

```json
{
  "fixture_id": "wp06-agent-handoff-tranche1",
  "fixture_sha256": "<sha256 of fixture.json>",
  "condition": "<markdown|github_issues|arkebraid>",
  "repeat": 1,
  "base_sha": "<commit>",
  "evidence_class": "<observed_real_client_run|sdk_or_http_fixture_execution|unverified_capability>",
  "task_id": "<uuid>",
  "question_id": "<uuid>",
  "decision_id": "<uuid>",
  "generations": { "first": "<uuid>", "resumed": "<uuid>" },
  "versions": {
    "created": "<n>",
    "after_claim": "<n>",
    "after_progress": "<n>",
    "after_artifact": "<n>",
    "after_handoff": "<n>",
    "after_reassign": "<n>",
    "final": "<n>"
  },
  "checks": {
    "foreign_claim_before_reassignment": "<conflict_foreign_claim|...>",
    "blocked_claim_while_blocked": "<blocked_question|...>",
    "outsider_access": "<404 not_found|403 forbidden|...>",
    "second_claim": "<assigned_resume|...>",
    "final_lifecycle": "<done|...>",
    "final_active_claim": "<null|...>",
    "final_completion_author": "<writer_second|...>",
    "legacy_direct_completion": "<pass|fail|not_run>"
  },
  "unknowns": ["<explicit unknown>"],
  "notes": "<operator interventions, approval prompts, failures>"
}
```
