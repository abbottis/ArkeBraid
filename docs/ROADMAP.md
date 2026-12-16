# Roadmap

ArkeBraid is the structured collection, clarification, and handoff layer in
front of external harnesses. It is not an execution harness and does not start
or manage external agent runs.

The `0.2.0` milestone is feature-complete. A single instance owner can
coordinate work with external agents and with project-scoped human subusers
(`viewer`, `contributor` and `maintainer` roles) that carry their own
notification ownership.

## Implemented in 0.2.0

| Proposal                                         | Outcome                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task labels and triage                           | Labels on tasks and ideas with filtering across list, Kanban and saved views.                                                                                                                                                                     |
| Workspace export and import                      | Versioned JSON export with explicit project scope and conservative `create_new` / `merge_append_only` round-trip import.                                                                                                                          |
| Outgoing webhooks                                | Signed project and workspace event delivery with SSRF/DNS-rebinding protection, decoupled worker retries and observable delivery state.                                                                                                           |
| GitHub links                                     | Task and handoff links to pull requests and commits using project repository metadata, with optional status sync.                                                                                                                                 |
| Active claim visibility and handoff readiness    | Claim start and last saved progress timestamps on board cards and task detail, plus a verifiable handoff readiness summary.                                                                                                                       |
| Structured handoff receipts and task audit trail | Append-only per-task activity history and structured handoff acknowledgements.                                                                                                                                                                    |
| Streamlined MCP tool profiles                    | `core`, `planning` and `full` tool profiles, with `core` as the documented worker default and `full` as the `0.x` fallback.                                                                                                                       |
| Scoped human subusers and stronger sign-in       | Project-scoped `viewer`, `contributor` and `maintainer` roles under the single instance owner, invitations with atomic disable, per-human notification ownership, TOTP MFA with recovery codes and opt-in OIDC.                                   |
| Cross-project task dependencies                  | Prerequisites in other projects of the same workspace with source-read and target-write checks, canonical multi-project locking, workspace-wide cycle detection, archived-project immutability, read-scoped redaction, and separate export edges. |

## Later candidates

**Opt-in execution leases with heartbeats.** Consider this when unattended
agents leave enough stale claims to make manual recovery a recurring problem.
Start by making the last renewal and claim expiry visible to the owner.
Allow renewal only by the authenticated claimant for its current generation,
use server time and allow for short connectivity outages. Expiry should fence
late writes while preserving assignment and saved progress. Keep explicit
recovery and reassignment available. A lease cannot stop an external process,
so test lost connectivity, late renewal and concurrent takeover before
enabling expiry-based recovery.

**Recurring work, reminders, calendar and timeline views, milestones and
estimates.** These remain candidates for later work.

## Engineering follow-ups

- The automated OpenAPI contract matrix is implemented: it verifies status
  codes (including `409` and `413`), `$ref` integrity and error-code parity
  across the domain, contract and OpenAPI surfaces.
- Extract parts of the task view around stable user interactions, with
  component tests where they cover behavior that is costly to exercise
  through the existing browser suites.
