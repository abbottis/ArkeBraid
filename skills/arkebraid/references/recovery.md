# Handoff and recovery

## Claim and generation rules

- `start_task {task_id, expected_version, idempotency_key}` returns the claim
  `generation` and a new task `version`. The generation is bound to the claim
  holder.
- Every progress, handoff, release or completion write carries that
  `generation`, the current `expected_version`, and an `idempotency_key`.
- `release_task` and `complete_task` invalidate the generation. A later write
  with the old generation returns `409 claim_invalid_generation`.
- Another principal's claim returns `409 conflict_foreign_claim`; a claim that
  already exists returns `409 conflict_existing_claim`.
- A stale `expected_version` returns `409 conflict_stale_version`. Re-read the
  task and retry with the current version.

The generation is a holder-bound fence over claim-scoped writes to a task, not a
process identity, not proof of process liveness or a separate credential.
Sessions that use the same credential are the same principal and can act on its
current generation. Two operating patterns are permitted: a parent that is the
sole ArkeBraid writer, whose workers have no writer access and return findings
through their harness; or independently accountable named agents, each with a
distinct, correctly scoped credential. Do not share or inherit a parent's writer
credential. Workers without write access do not claim, report progress or
complete on the parent's behalf. Prompts and MCP profile visibility do not
enforce server authorization; the API enforces permissions for the
authenticated principal.

## Historical claim context

`get_task {task_id, claim_generation}` reads the bounded observation saved for
one past claim generation. Without `claim_generation` the tool keeps its exact
current-state behavior. Metadata is captured for every genuine fresh normal
claim; only a project owner can opt that project into also retaining the exact
working rules and acceptance criteria for new claims. A claim captured while
the policy was off still returns its captured metadata with
`text.state: "disabled"` for an entitled reader. Only a real scoped claim with
no metadata snapshot at all (for example a legacy, quick or recovery
generation) returns `state: "legacy"`; a nonexistent or wrong-task generation
returns `404 not_found`. Retained text is returned only to the original
claimant or to a current human owner or maintainer of that exact project;
everyone else gets a restricted state with no content. The snapshot never
grants authority, never reopens or completes work, and never replaces a fresh
`get_task` read.

## Resume after a restart or conflict

1. Re-read `get_me` and `get_project_context`.
2. Re-read `get_task {task_id}`. If `active_claim` is `null`, claim again with
   `start_task` and use the new generation. If `active_claim` belongs to the
   caller (the same authenticated principal), confirm the previous writer has
   stopped, then reuse its generation. A released, stale, foreign or
   inaccessible claim must not be reused.
3. Re-read `get_question {question_id}` when a blocking question exists. Task-linked
   question writes bump the task version, so a fresh task read is required
   before the next write.
4. Only then write `save_result`, `handoff` or `complete_task`.

After a structured handoff, pass the handoff progress ID as
`acknowledged_handoff_id` to `start_task` when resuming, and check the receipt's
`open_items` and `blockers` before continuing. The receipt is advisory metadata.

Never reuse a generation after a restart without confirming the claim state and
that the previous writer has stopped.
Never reuse an idempotency key for a different operation or payload.

## Handoff note

Use `handoff` with `note` (and optionally `release: true` and a blocking
`question`). The note must let another person or agent continue: task
identifier, reachable artefact, observed result with timestamp, and the next
action or open question. For code work include the branch or pull request and
the exact commit tested. Distinguish a running check from a passed check or an
unverified result.

> Task `<task-id>` · PR `<url>` · commit `<sha>`
>
> Markdown checks passed at 14:10 UTC. The runtime smoke check is pending.
> Next action is to run it in Pi and attach the result to this task.

For parallel writers, include the branch or pull request a reviewer can reach;
worktree and session names alone are not portable.

## Completion

`complete_task` requires the current `generation` for a claimed task, the
current `expected_version`, and an `idempotency_key`; `result` is optional.
After completion the task lifecycle is `done` and the generation is invalid.

## Cooperative outcome note

When a child or external run ends and the caller has existing scoped
collaboration write authority, record one short attributed comment on the actual
task rather than inventing a new event. Project write alone can be narrowed by
capability, so authority over the task does not by itself guarantee authority to
comment. If the caller cannot write a note, ask the owner to post it without
broadening grants or profiles. Re-read `get_task` and compare the project scope
and current `active_claim.generation` before posting about a claim. If the
generation changed, a permitted historical note may identify the earlier
observation on its original task, clearly labeled as historical; it must not
imply it describes the new claim. Do not post after losing task scope.

A comment has no generation fence and is neither verification nor a structured
event. It leaves the task version, claim, lifecycle and progress timing
unchanged, and it never releases a claim. Keep the child outcome, parent claim
status and human approval separate; uncertainty is not proof of death. Real work
still uses `save_result` or `handoff`; a stuck claim uses manual owner recovery,
and a pending review is not abandoned. This note does not replace ordinary
completion or `submit_task_review`.

See the operational sequence in the public repository:
https://github.com/abbottis/ArkeBraid/blob/main/docs/STARTUP_RECOVERY.md#cooperative-outcome-note-wp09b

## Questions

`get_question` reports `state`, `version`, `answer_revision` and the current
answer. `list_question_answers` returns the answer history. A blocking
question makes the task unclaimable until it is answered; report
`blocked_question` rather than working around it.
