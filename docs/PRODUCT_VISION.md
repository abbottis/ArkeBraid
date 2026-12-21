# Product vision

ArkeBraid is a self-hosted, harness-independent system of record for human and
AI work. It keeps the organisational state of a project — what is planned, what
is being worked on, what is blocked, what was decided and what was handed off —
in one authoritative place that people and agents can both read and write.

ArkeBraid is not an execution harness. It does not run models, start agent
sessions, supervise agent processes or stop them, and it does not guarantee that
an external deployment is prevented. External harnesses own their own runs;
ArkeBraid records the work state around them.

See the [product contract](PRODUCT_CONTRACT.md) for the authoritative
boundaries, the [architecture](ARCHITECTURE.md) for the current system and the
[roadmap](ROADMAP.md) for shipped and proposed work.

## The problem

Work that involves both people and AI agents is usually spread across several
systems: code and history in Git, build and test results in CI, discussion in
chat or documents, and task state in an issue tracker or a harness. None of
these is a shared organisational record. A task can be described in a document,
implemented in a branch, tested in CI and handed off in a chat message, with no
single place that answers: what is the current work state, who is responsible,
what is blocking it and what has already been decided?

Agents make this worse. A harness can run many sessions, but it does not know
which task a session is working on, whether another session already claimed it,
or what the last durable progress was. Conversely, a planning system that tries
to control harness processes would have to understand every client, which is
not a boundary a self-hosted work record should cross.

## What ArkeBraid provides

ArkeBraid is the authoritative record for its own domain:

- **Projects and work items** — projects with lists or Kanban boards, tasks and
  subtasks, dependencies, labels, saved views and an idea inbox.
- **Clarification and decisions** — addressed questions with versioned answers,
  so a decision is re-readable after a restart.
- **Execution state** — assignment, claims with a saved generation, progress,
  handoffs and completion, with an append-only per-task audit trail.
- **Readiness** — derived readiness that reports missing prerequisites, open
  blockers, questions and required description or acceptance criteria.
- **Boundaries to external systems** — structured links to Git pull requests
  and commits, optional GitHub pull-request state and commit title caching,
  manual references that people or agents include in task and handoff text,
  signed outgoing webhooks and versioned export/import.
- **Access** — a single instance owner, project-scoped human subusers
  (`viewer`, `contributor`, `maintainer`) and explicitly scoped named agents.

ArkeBraid records **references and cached link details** about external systems.
It stores a link to a pull request or commit, optionally caches the pull
request's state or a commit title, and records a webhook delivery or an imported
record. Git and CI remain sources of truth for code and build results; recording
CI observations would require separately shipped support. It does not become the
source of truth for code, build results or documents. It validates its own domain
state — invariants, versions, permissions and audit integrity — not the state of
the systems it points at.

## What ArkeBraid does not do

- It does not start, supervise or stop agents, and it has no agent lifecycle
  hooks. A harness that wants to run work does so itself.
- It does not guarantee external deploy prevention. A claim does not control a
  process, a shell, a Git worktree or a deployment.
- It does not replace Git, CI, document systems or external harnesses. It links
  to them and records references or cached link details; they remain
  authoritative for their own state. It does not record CI build or test results
  today.
- It does not force a single workflow. The default is direct: a participant
  claims work, records progress and completes it. Grouping tasks use a separate
  claim-free completion path, and readiness is advisory by default with an
  opt-in strict policy.

## Current workflows

- **Claim and complete.** A participant claims a task, which acquires a holder-
  bound execution generation. Progress, handoffs and completion use the current
  task version and generation. Humans can use quick completion for their own or
  unassigned eligible work; agents must claim first.
- **Advisory readiness.** Projects default to advisory readiness. A strict
  policy is opt-in and rejects a new claim that is missing required description
  or acceptance criteria; it does not change the ready queue itself.
- **MCP access.** A local stdio MCP adapter exposes the domain over the same
  versioned HTTP API, with `core`, `planning` and `full` tool profiles. `core`
  is the documented worker default; `full` is the `0.x` fallback.
- **People and agents.** Human subusers carry their own notification ownership
  and project roles. Agents are named principals with explicitly granted
  project access.

## Optional and proposed capabilities

Some capabilities are proposals, not shipped behaviour. The
[roadmap](ROADMAP.md) owns the candidate list and sequencing; every proposal is
subject to owner approval before implementation.

## Boundaries in one table

| System             | Owns                                          | ArkeBraid records                                                                               |
| ------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Git                | Code, branches, history                       | Task and handoff links to pull requests and commits, with optional cached state or commit title |
| CI                 | Build and test results                        | Not recorded today; would require separately shipped support                                    |
| Document systems   | Documents and their contents                  | Manual references in task and handoff text; no document becomes the work record                 |
| External harnesses | Agent processes, sessions and their lifecycle | Assignment, claims, progress, handoffs and completion for the work record                       |

The [ADR index](adr/README.md) records the architectural decision behind this
boundary.
