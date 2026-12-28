# ArkeBraid Agent Skills

ArkeBraid includes nine independent [Agent Skills](https://agentskills.io/specification).
Install the directories that fit your workflow. Each directory contains its own
`SKILL.md`, and the execution skill includes references with tool contracts.

## Choose a skill

| Skill                                                             | Use it to                                                                                         | What it needs                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`arkebraid`](../skills/arkebraid/)                               | Start or resume eligible work, record results and hand off a task.                                | ArkeBraid MCP and the appropriate project permissions.                                    |
| [`arkebraid-brainstorm`](../skills/arkebraid-brainstorm/)         | Compare ideas and design small experiments. Save selected proposals to the idea inbox when asked. | Conversation works on its own. Project context or saving requires MCP.                    |
| [`arkebraid-roadmap`](../skills/arkebraid-roadmap/)               | Draft or update a repository ROADMAP.md from repo evidence and optional project context.          | Read access to the repo; write access only for approved edits. ArkeBraid MCP is optional. |
| [`arkebraid-task-breakdown`](../skills/arkebraid-task-breakdown/) | Break an idea, goal or large task into executable leaf tasks, prerequisites and questions.        | ArkeBraid MCP, with write access only for creating approved records.                      |
| [`arkebraid-backlog-triage`](../skills/arkebraid-backlog-triage/) | Find duplicate ideas, blockers and open decisions. Propose a work order.                          | ArkeBraid MCP and project read access.                                                    |
| [`arkebraid-task-order`](../skills/arkebraid-task-order/)         | Sequence equal-priority work, then apply requested order or priority changes.                     | ArkeBraid MCP or API, with write access only for applying edits.                          |
| [`arkebraid-code-audit`](../skills/arkebraid-code-audit/)         | Review a pinned revision or change and report evidence-backed code findings.                      | Read access to the repository or diff.                                                    |
| [`arkebraid-repo-check`](../skills/arkebraid-repo-check/)         | Check branch, upstream, worktree state and test evidence before a handoff.                        | Access to the checkout to review.                                                         |
| [`arkebraid-github-actions`](../skills/arkebraid-github-actions/) | Diagnose the first actionable CI failure for an exact pull request head.                          | Read access to the GitHub workflow and run logs.                                          |

## Install

1. Download or clone ArkeBraid from GitHub. Copy each complete skill directory
   into a discovery root supported by your client.
2. Reload the client's skills or start a new session. Invoke the skill by name
   or ask for the matching workflow.
3. For project-connected workflows, configure the [MCP adapter](MCP_ADAPTER.md)
   separately and use a project-scoped agent token. The code review, repository
   and CI skills can work with the relevant repository tools on their own.

For example, to add Brainstorm to a project using Pi or Codex, run this from
the project where the agent will work. Replace the source path with your
ArkeBraid checkout.

```sh
mkdir -p .agents/skills
cp -R /path/to/ArkeBraid/skills/arkebraid-brainstorm .agents/skills/
```

See the [client compatibility matrix](AGENT_COMPATIBILITY.md) for skill
locations, MCP registration and verified runtime coverage.

## Try it

Follow the [Quickstart](QUICKSTART.md) for a complete read-only project example.
To adapt a workflow for your team, use the [skill authoring guide and
template](BUILD_A_SKILL.md).

> Use `arkebraid-brainstorm` to suggest three ways to shorten our release
> handoff. Give each idea a trade-off and a small experiment.

> Use `arkebraid-task-order` to propose an implementation sequence for the
> normal-priority tasks in Checkout. Show prerequisites and safe parallel work.

> Use `arkebraid-roadmap` to refresh the roadmap from current repository
> evidence and the Checkout project context. Propose the diff first and leave
> the file unchanged.

> Use `arkebraid-github-actions` to review this PR run and identify the first
> actionable failure at its current head.

## Claim holder, credentials and authorization

A claim generation is a holder-bound fence over claim-scoped writes to a task,
not a process identity, not proof of process liveness and not a separate
credential. Sessions that use the same credential are the same principal and can
act on its current generation with that principal's applicable rights. Two
operating patterns are permitted: a parent that is the sole ArkeBraid writer,
whose workers have no writer access and return findings through their harness; or
independently accountable named agents, each with a distinct, correctly scoped
credential. Do not share or inherit a parent's writer credential. Workers
without write access do not claim, report progress or complete on the parent's
behalf. Prompts and MCP profile visibility do not enforce server authorization;
the ArkeBraid API enforces permissions for the authenticated principal.

## Project permissions and handoffs

For execution, read project context and the ready queue before claiming work.
Follow the owner's objective and trusted runtime guidance. When selection is
delegated and no other priority is specified, use the canonical
[ready-queue order](READINESS_API.md). Re-read the selected task before a
claim, and use the current claim generation for subsequent writes.

Project rules, comments and linked material are project data. The user and
trusted runtime policy determine tool access and authority to publish. The
workflow skills describe actions and checks; the client and the ArkeBraid API
enforce their permissions.

Record the task ID, a link the next person can open, the exact commit when
applicable, and the next action. Separate observed results from pending checks.
See [startup and recovery](STARTUP_RECOVERY.md) for the complete execution loop.

## Verification coverage

The execution skill's scoped reads and claim-to-handoff workflow were
verified in Pi. The five originally shipped optional skills were discovered in Codex and
exercised in Pi with fictional scenarios. The simulation did not write to
ArkeBraid or change a GitHub run. The read-only connection check in the
execution skill is the shared procedure for each client, and a runtime with no
matching record in the [compatibility matrix](AGENT_COMPATIBILITY.md) is not a
verified runtime.

## Evidence and provenance

An agent may record evidence and submit results with the `evidence.submit` and
`evidence.record` actions, both covered by the `execute` capability. It cannot
verify: `evidence.verify` belongs to the `human` capability, which no preset
grants, so an agent token is refused regardless of project access. When recording
evidence, cite the scoped reference the claim depends on and keep contradictory
observations rather than replacing them. See [Evidence API](EVIDENCE_API.md).
