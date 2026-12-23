# Work coordination measurement protocol

Status: WP06 tranche 1 protocol. This is an operational plan, not a result. It
predeclares the scenarios, order, repeats, timing points, controls and evidence
rules for comparing Markdown files, GitHub Issues and ArkeBraid on the same
synthetic handoff. No claim about productivity, reliability or product fitness
may be made until the matched runs are executed and independently assessed.

The graph being coordinated is
[`examples/agent-handoff/fixture.json`](../../examples/agent-handoff/fixture.json).
The executable disposable verification for the ArkeBraid condition is
[`scripts/test-work-record-demo.mjs`](../../scripts/test-work-record-demo.mjs).
The use case and its evidence categories are in
[`docs/use-cases/agent-handoff.md`](../use-cases/agent-handoff.md).

## 1. Fixed task and state

Every condition runs the identical graph, so the comparison is like for like.

- One task (`campaign-brief`), one blocking question (`audience-question`), one
  answer revision, one accepted decision (`audience-decision`), one
  intermediate progress record, one handoff progress record, one linked
  intermediate artifact and one final result artifact.
- The owner is a synthetic human with a session and CSRF. Writer A and writer B
  are two distinct, legitimately provisioned named agent write principals. A
  fourth named agent is the outsider.
- The initial state is created fresh for each trial. No task, claim, question,
  decision or artifact carries over between trials or conditions.
- `fixture.json` is hashed before each trial and the hash is recorded. A
  different hash means a different fixture and invalidates the comparison.
- The reference URLs under `never_fetch` are never fetched by any condition.
  The host is `https://example.com` and the server never validates them.

## 2. Conditions and order

- Conditions: `markdown`, `github_issues`, `arkebraid`.
- Each condition runs the same predeclared scenarios in the same order
  (section 4).
- Run at least three exploratory repeats per condition when safely executed.
  Three repeats are descriptive, not statistical proof.
- Counterbalance the condition order across repeats so a fixed condition order
  cannot confound the result (for example `markdown → github_issues →
arkebraid`, then `arkebraid → markdown → github_issues`).
- The `github_issues` condition requires an approved, isolated venue and makes
  no external writes outside that venue. Until a trial is executed there, the
  condition is `unmeasured`, never simulated and never inferred from the other
  two conditions.

## 3. Reset and equivalent isolation

- Reset between trials: delete or rebuild the disposable instance and database
  so the next trial starts from the same seed. Record the reset method and the
  seed hash.
- Git isolation is equivalent only if each condition gets its own worktree or
  clone at the same base commit. A task claim does not isolate a worktree; a
  shared parent workspace is not isolation. Record the base commit for every
  trial.
- The `arkebraid` condition is run against a Judge-provisioned disposable
  database over a private unix socket with `ARKEBRAID_TEST_DATABASE=1`. The
  verification script refuses to touch the database without that flag, a
  private owned socket and the expected disposable database, and it never
  provisions roles, opens a listener or uses TCP.
- The disposable instance is seeded only with synthetic data. Never use
  production data, real credentials or unconsented telemetry.

## 4. Predeclared scenarios and order

Each trial executes these scenarios in order and records the outcome of each.

1. **Setup.** Create the project, the task (unassigned, agent pull enabled) and
   the three named principals. Record the task `version`.
2. **Writer A claim.** Writer A claims the eligible work. Record the generation
   and the task `version`.
3. **Intermediate progress.** Writer A saves the intermediate result and links
   the same-task artifact to that progress. Record the progress id and the task
   `version`.
4. **Blocking handoff.** Writer A opens the blocking question to the owner and
   releases in one atomic write. Record the question id, the handoff progress
   id and the task `version`.
5. **Blocker observation.** Observe the blocker before it is answered. Confirm
   the task is not eligible, that writer A's own claim attempt while blocked
   fails with `409 blocked_question`, and that writer B's foreign claim attempt
   fails with `409 conflict_foreign_claim`. Do not answer as an agent.
6. **Owner answer and decision.** The owner answers the exact question,
   promotes that exact answer revision to a proposed decision, and accepts it.
   A named agent may propose but can never accept, reject or supersede. Record
   the answer revision, the decision id and the decision `version`.
7. **Contention and access.** Before reassignment, writer B cannot claim the
   foreign assignment (`409 conflict_foreign_claim`). The outsider's read is
   denied with the actual status (commonly `404 not_found` with no project
   access row). A read-only grant attempting a write is `403 forbidden`.
8. **Reassign.** The owner reassigns the released task to writer B. Record the
   task `version`.
9. **Writer B reconstruction.** Writer B reads bounded current project context
   and the exact records (question, accepted decision, progress artifact) and
   derives the final result from its own fresh answer read. It does not receive
   copied chat or answer text in its prompt and does not copy the observer's
   expected value.
10. **Writer B completion.** Writer B claims with a new generation, records the
    result and the final artifact, and completes. Record the generation, the
    final result, the final artifact and the task `version`.
11. **Legacy path.** Separately confirm the pre-existing default direct
    completion path still works for the owner with no decision and no artifact,
    and that no new field is required there.

## 5. Timings and start/stop points

Record every timing with an explicit start and stop event, not a single
elapsed number.

- `setup`: start when the instance and seed are ready; stop when the task and
  all three principals exist.
- `first_claim`: start when the task is created; stop when writer A's claim is
  accepted.
- `handoff`: start when writer A begins the intermediate progress write; stop
  when the handoff response is accepted.
- `owner_decision`: start when the question is answered; stop when the decision
  is accepted.
- `reconstruction`: start when writer B's fresh session begins; stop when
  writer B has the context, the exact records and the derived result.
- `completion`: start when writer B's claim is accepted; stop when the task is
  `done` with no active claim.
- `recovery`: start when a failure or interruption is detected; stop when the
  task is back to a known state.

Controlled script elapsed times and human/agent measurements are reported
separately and never summed:

- **Controlled script elapsed time** is the wall-clock duration of a phase in
  the disposable `sdk_or_http_fixture_execution` run, measured with a monotonic
  clock and labelled `evidence_class: sdk_or_http_fixture_execution`. It is
  machine timing only and says nothing about a human or a real client.
- **Human/agent measurement** is the operator's recorded wall-clock or
  coordination time for a real client run (`observed_real_client_run`), measured
  with the operator's own start/stop events and labelled as such. It is not
  comparable to the script timing and must not be presented as a speedup.

Manual coordination minutes are recorded separately from machine timings.

## 6. Duplicate claims and external duplicate work

Report these as distinct quantities; they are not the same failure.

- **Duplicate claims** are repeated claim attempts against the same task
  through the same coordination system. Count them, and record whether each was
  rejected (`conflict_existing_claim`, `conflict_foreign_claim`,
  `blocked_question`) or accepted.
- **External duplicate work** is work performed outside the coordination
  system that duplicates the assigned work (for example a second writer
  producing the same artifact independently). Count it separately and record
  whether it was detected, wasted or reconciled.
- Never combine the two into one "duplicate" number.

## 7. Decisions, recovery and approvals

- A decision is recorded only for the exact answer revision it was promoted
  from (`origin_answer_revision`). Record whether the decision was accepted,
  rejected or left proposed.
- Recovery is exercised by an interruption (for example a lost callback, a
  stale context or a terminated writer). Record the failure, the recovery path,
  the time to a known state and whether the final state matched the
  predeclared expected outcome.
- A claim is a holder-bound fence, not a process identity. A stale claim is
  never evidence of a live worker.
- Approvals are always in force. Nothing in this protocol auto-starts,
  supervises or auto-approves an agent. Record every approval prompt and every
  operator intervention.

## 8. Independent acceptance

- The outcome assessor is independent of the worker and of the harness under
  test. A model must not grade its own completion.
- The assessor uses the predeclared `expected_outcomes` in `fixture.json` and
  the predeclared order in section 4. It does not grade after the fact.
- The assessor records each check as pass, fail or not run, with the observed
  value.

## 9. Authorization, access and approvals evidence

- The outsider's read is denied with the actual status; record `404 not_found`
  and `403 forbidden` separately and never for both reads.
- A read-only grant attempting a write is `403 forbidden`.
- A stale `If-Match` is `409 conflict_stale_version`; a stale generation is
  `409 claim_invalid_generation`.
- Never bypass an approval and never weaken access to make a trial pass.

## 10. Token unknowns

- Reconstruction input tokens are recorded only when the condition exposes
  them. When they are not observable, the value is `unknown`; it is never
  estimated and never inferred from the other conditions.
- Do not report a token total for a condition that does not expose it.

## 11. Failures and censoring

- Record every failed, timed-out or censored trial. A censored trial is one
  that did not complete for a reason unrelated to the coordination behaviour
  (for example an approval stop or an environment failure).
- Do not drop a failed trial from the report. Report the raw data and the
  variability across repeats.
- Report explained and unexplained stale claims separately, and time to
  recovery separately from time to completion.

## 12. Cross-harness claims and receipts

- Two Pi sessions with different identities evidence separate identities under
  the same harness. They are not cross-harness proof.
- A cross-harness claim requires a different harness to execute the write
  sequence under its own approval rules. Until then, record the limitation.
- Real client receipts are captured only under ordinary approvals. A receipt
  produced after a bypassed approval is invalid and is not recorded.
- The receipt template is in
  [`examples/agent-handoff/README.md`](../../examples/agent-handoff/README.md).
  It contains no secrets, tokens or credentials.
- Keep raw evidence private. Publish only the receipt summary, the fixture
  hash, the base commit, the evidence class and the explicit unknowns.

## 13. What this protocol does not establish

- It does not establish a productivity lift, a return on investment, a
  product-market fit or enterprise readiness.
- It does not establish that a real client completed the workflow unless an
  `observed_real_client_run` receipt exists for that condition.
- It does not establish that the `github_issues` condition works until a trial
  is executed in an approved isolated venue.
- It does not establish cross-harness equivalence until a different harness
  completes the sequence under its own approval rules.
