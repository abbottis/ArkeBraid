# Roadmap

ArkeBraid focuses on one human owner coordinating work with external agents.
Additional human accounts and invitations would require a product decision,
including access boundaries and notification ownership.

## Proposed improvements

| Priority | Proposal                    | Intended outcome                                                                                                                                      |
| -------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| First    | Task labels                 | Filter and organize tasks across list and Kanban views.                                                                                               |
| First    | Workspace export and import | Start with a versioned JSON export with clear project scope, then evaluate round-trip imports, CSV and GitHub Issues.                                 |
| First    | Outgoing webhooks           | Deliver selected project events to opt-in destinations, with signed delivery and observable retries.                                                  |
| Next     | Stronger owner sign-in      | Evaluate TOTP and OIDC with recovery, account ownership and self-hosted setup in mind.                                                                |
| Next     | GitHub links                | Start with explicit task links to pull requests and commits using the existing project repository metadata.                                           |
| Next     | Active claim visibility     | Show when an active claim started and when progress was last saved on board cards and task detail so stalled claims stand out without needing leases. |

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

- Extract parts of the task view around stable user interactions. Add
  component tests where they cover behavior that is costly to exercise
  through the existing browser suites.
- Extend API contract verification for important status codes and route
  schema assignments. The OpenAPI document already reuses shared schemas
  and checks that its paths match registered API routes.
