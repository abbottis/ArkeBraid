# Roadmap

ArkeBraid is the structured collection, clarification, and handoff layer in
front of external harnesses. It is not an execution harness and does not start
or manage external agent runs.

Current releases focus on one human owner coordinating work with external
agents. Project-scoped human subusers (`viewer`, `contributor` and
`maintainer` roles under the single instance owner) with per-human
notification ownership are planned under Next below.

## Proposed improvements

| Priority | Proposal                                         | Intended outcome                                                                                                                                                                                 |
| -------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First    | Task labels and triage                           | Filter, label and triage tasks and ideas across list, Kanban and saved views.                                                                                                                    |
| First    | Workspace export and import                      | Versioned JSON export with clear project scope and conservative round-trip import (`create_new` and `merge_append_only`).                                                                        |
| First    | Outgoing webhooks                                | Deliver selected project and workspace events with signed delivery, SSRF/DNS-rebinding protection, decoupled worker lifecycle and observable retries.                                            |
| Next     | GitHub links                                     | Explicit task and handoff links to pull requests and commits using existing project repository metadata.                                                                                         |
| Next     | Active claim visibility and handoff readiness    | Show claim start and last saved progress timestamps on board cards and task detail, plus a verifiable handoff readiness summary.                                                                 |
| Next     | Structured handoff receipts and task audit trail | Append-only per-task activity history and structured handoff acknowledgements.                                                                                                                   |
| Next     | Streamlined MCP tool profiles                    | `core`, `planning` and `full` tool profiles (with `core` as the documented worker default and `full` as the `0.x` fallback) to reduce worker LLM context overhead.                               |
| Next     | Scoped human subusers and stronger sign-in       | Project-scoped `viewer`/`contributor`/`maintainer` roles under the single instance owner, per-human notification ownership with pre-dispatch access checks, and TOTP/OIDC sign-in with recovery. |

Recurring work, reminders, calendar and timeline views, milestones and
estimates are candidates for later work.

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

**Cross-project task dependencies.** Consider this when multi-agent workflows
need separate projects for least-privilege write isolation while automatically
unblocking downstream tasks once an upstream task finishes. Before allowing
edges across projects in the same workspace, define workspace-wide cycle
detection and canonical multi-project locking, preserve archived-project
immutability when upstream tasks change state, enforce read-scoped privacy on
dependency lists so one-sided project grants do not leak peer titles or state,
and account for cross-project references in project-scoped exports.

## Engineering follow-ups

- The automated OpenAPI contract matrix is implemented: it verifies status
  codes (including `409` and `413`), `$ref` integrity and error-code parity
  across the domain, contract and OpenAPI surfaces.
- Extract parts of the task view around stable user interactions, with
  component tests where they cover behavior that is costly to exercise
  through the existing browser suites.
