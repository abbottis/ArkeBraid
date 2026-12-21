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
- Writes run in transactions and re-check current credentials, principal,
  membership, session and project permissions. State-changing task commands take
  the canonical project advisory lock; the optional GitHub link sync performs
  its HTTP call outside the lock. Retry-sensitive commands use `If-Match` /
  `ETag` task versioning and 24-hour idempotency keys.
- Claims reserve a holder-bound generation for a task. The holder is the
  authenticated principal; the generation value is a fence over claim-scoped
  writes to that task, not a process identity, not proof of process liveness and
  not a credential. See [EXECUTION_API.md](EXECUTION_API.md).
- Notifications go through an outbox worker. ArkeBraid never starts an agent or a
  harness process.

## Current product and proposals

| Capability       | Current state                                                      | Proposal                                              |
| ---------------- | ------------------------------------------------------------------ | ----------------------------------------------------- |
| Execution state  | Assignment, claims and generations, progress, handoffs, completion | Delegated run records and an optional completion gate |
| External links   | Git pull request and commit links, optional cached state or title  | External termination reporting (observe-only)         |
| Execution leases | Not present; claims have no automatic expiry                       | Conditional opt-in leases, subject to evidence        |

The [roadmap](ROADMAP.md) owns the full candidate list and sequencing; the rows
above are illustrative, not a competing roadmap.

## Where the current product differs from proposals

The proposals add records, observations and optional policy. They do not change
the claim fence, the advisory-by-default readiness model or the boundary that
ArkeBraid never starts, supervises or stops agents. In particular:

- Claim expiry would fence late writes after an opt-in expiry; it would not
  control an external process or undo an external side effect.
- The minimal proposed model for delegated work is parent-mediated attribution:
  the parent alone claims, writes and completes. Separately authenticated
  worker reporting is a separate, contingent design decision, not assumed. A run
  identifier alone would never authorise a write.
- Termination reporting is observe-only by default and would not close a claim,
  reset progress, complete a task or unblock a dependency.

Until a proposal is approved and implemented, the current behaviour in the
[product contract](PRODUCT_CONTRACT.md) and the API documents remains
authoritative.

## External boundaries

External harnesses, Git, CI and document systems interact with ArkeBraid only
through manual references that people or agents include in task and handoff
text, the structured GitHub pull-request and commit link integration, cached
link details and the versioned API. ArkeBraid records what it is told and what it
can read; it does not manage those systems. The [ADR index](adr/README.md)
records the boundary decision.
