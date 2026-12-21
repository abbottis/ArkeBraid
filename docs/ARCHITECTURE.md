# Architecture

ArkeBraid is a self-hosted application with a versioned HTTP API, a browser
workspace, a notification worker and a local stdio MCP adapter. This page is a
concise map of the current system and of the proposals that would extend it. The
[product contract](PRODUCT_CONTRACT.md) defines the boundaries; the
[roadmap](ROADMAP.md) owns the work.

## Components

| Component            | Responsibility                                                                                    | Status  |
| -------------------- | ------------------------------------------------------------------------------------------------- | ------- |
| `apps/server`        | Fastify `/api/v1` API, OpenAPI contract, fail-closed route policies, static SPA, local admin CLIs | Current |
| `apps/web`           | React + Vite + Tailwind browser workspace, packaged into the server's static assets               | Current |
| `apps/worker`        | Notification outbox worker for SMTP and Telegram delivery                                         | Current |
| `packages/domain`    | Authorization, advisory locking, state machines, transactions, idempotency, outbox and audit      | Current |
| `packages/db`        | Drizzle schema and strictly forward-only SQL migrations                                           | Current |
| `packages/contracts` | Shared Zod wire schemas and TypeScript types                                                      | Current |
| `packages/i18n`      | Bundled `en`, `de`, `es` and `fr` catalogues                                                      | Current |
| `adapters/mcp`       | Local stdio MCP adapter that calls the same versioned API with the caller's access                | Current |
| `skills/`            | Nine independent Agent Skills                                                                     | Current |
| PostgreSQL           | System-of-record datastore for projects, work state, claims and audit                             | Current |

## How the pieces connect

- The browser and the MCP adapter are clients of the same `/api/v1` API. Neither
  has a private write path.
- Every route declares an explicit access policy; a missing policy fails startup.
- Writes run in transactions under the canonical project lock, re-check current
  credentials, principal, membership, session and project permissions, and use
  `If-Match` / `ETag` versioning and 24-hour idempotency keys.
- Claims reserve a holder-bound generation for a task. The generation is a fence
  over writes to that task; it is not a process identity or a credential. See
  [EXECUTION_API.md](EXECUTION_API.md).
- Notifications go through an outbox worker. ArkeBraid never starts an agent or a
  harness process.

## Current product and proposals

| Capability       | Current state                                                                                       | Proposal                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Execution state  | Assignment, claims and generations, progress, handoffs, completion, audit                           | Delegated run records and an optional completion gate          |
| Readiness        | Advisory by default; strict opt-in policy                                                           | Reminders and escalation                                       |
| Agent access     | Named agents, project grants, `core` / `planning` / `full` MCP profiles                             | External termination reporting                                 |
| Claim timing     | Claim start and last saved progress timestamps                                                      | Relative claim and saved-progress timing                       |
| Work planning    | Lists, Kanban, subtasks, dependencies, labels, saved views, idea inbox                              | Recurring work, calendar, timeline, milestones, estimates      |
| External links   | Git pull request and commit links, optional GitHub status, signed webhooks, versioned export/import | Optional status and termination observations                   |
| Execution leases | Not present; claims have no automatic expiry                                                        | Conditional opt-in leases with heartbeats, subject to evidence |

## Where the current product differs from proposals

The proposals add records, observations and optional policy. They do not change
the claim fence, the advisory-by-default readiness model or the boundary that
ArkeBraid never starts, supervises or stops agents. In particular:

- A lease would fence late writes after an opt-in expiry, but it would not stop
  an external process or undo an external side effect.
- Delegated run records would attribute worker outcomes to the authenticated
  parent or to a separately authorised principal; a run identifier alone would
  never authorise a write.
- Termination reporting would record an observation by default and would not
  close a claim, reset progress, complete a task or unblock a dependency.

Until a proposal is approved and implemented, the current behaviour in the
[product contract](PRODUCT_CONTRACT.md) and the API documents remains
authoritative.

## External boundaries

External harnesses, Git, CI and document systems interact with ArkeBraid only
through references, observations and the versioned API. ArkeBraid records what
it is told and what it can read; it does not manage those systems. The
[ADR index](adr/README.md) records the boundary decision.
