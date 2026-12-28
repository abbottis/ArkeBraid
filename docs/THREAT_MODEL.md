# Threat model and known limits

This is the current source-backed threat model for ArkeBraid. It names the
trust boundaries, the fences that exist in the code and the schema, and the
limits of the evidence behind them. It is not a formal verification, it makes
no promise about the npm ecosystem, the host operating system, the container
runtime or the network below the application, and it does not describe attack
workflows. The compatible public shapes are documented separately in
[agent compatibility](AGENT_COMPATIBILITY.md) and
[project portability](PROJECT_PORTABILITY.md).

## Trust boundaries

| Boundary     | Principal                        | Authority that applies                                                                               |
| ------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Browser      | authenticated human owner/member | cookie session, CSRF on writes, workspace role or project maintainer; owner for agent administration |
| Named agent  | project-scoped Bearer credential | project `read`/`write` grant plus optional capability preset, enforced in the domain gate            |
| Worker       | server process                   | notification and webhook outbox, bounded retries and leases                                          |
| Database     | runtime role and migration role  | scoped grants, append-only triggers, no application bypass                                           |
| Supply chain | CI and release workflow          | SHA-pinned actions, immutable image digest                                                           |

## Browser sessions and human authority

Human authentication uses hashed credentials, server-side sessions and
revocation tombstones; API token secrets are stored only as SHA-256 hashes.
Session lookup keys are hashed and revocation prevents a stale save from
recreating a logged-out session. Writes from a browser carry a CSRF token and an
Origin check. Human-only and owner-only actions are re-checked inside the
locked transaction, so a coarse route policy cannot confer them. See
[authentication](AUTHENTICATION.md), [authorisation](AUTHORIZATION.md) and the
`test:auth` and `test:access` suites.

## Named project agents

An agent credential identifies one named principal in one workspace. It reaches
only the projects explicitly granted to it, and a capability preset
(`planner`, `worker`, `reviewer`) can narrow but never widen that reach. The
preset is enforced by the locked domain grant, not by the coarse route
precheck, so a project-level write policy still cannot turn a grant into an
owner-only action. A read-level grant keeps any stored preset dormant. Named
agents are created and granted by a live human owner session or a trusted local
command; a new agent receives no project access automatically. See
[agent administration](AGENT_ADMINISTRATION.md) and
[authorisation](AUTHORIZATION.md).

## Membership and project access changes

Ordinary project-member administration — listing members, setting a human
member's project role and removing a human member — is performed by an active
human workspace owner **or** that project's active human maintainer, under the
`project:maintain` policy and a live human session. The target is limited to
human workspace members; an agent principal cannot be granted or removed this
way. Agent credential and grant administration (creating a named agent, issuing
or revoking its token, changing its project grant or capability preset) is
owner-only and separate. Composite foreign keys keep projects, people and
memberships inside one workspace, and deletes are restrictive rather than
cascading. See [authorisation](AUTHORIZATION.md) and
[agent administration](AGENT_ADMINISTRATION.md).

## Direct completion versus binding review, evidence and decisions

A task completion recorded by a worker is a **direct completion**. In direct
mode — the default — an ordinary claimed completion closes the claim and sets
the done state with the immutable result. Work under a review-required policy
instead uses the separate review fence, where the submission is frozen as an
immutable request that only a human owner or maintainer of that project may
accept. A direct completion does not bind review, create evidence or change
project policy. A binding review, an evidence record and a decision are separate
record types, each with its own authority check and its own trigger-protected
append-only table; they are not global feature flags that govern every change,
and a direct completion is never promoted into one of them. A cooperative
outcome note is an ordinary attributed task comment and is not verification, not
a structured event and not a release of the claim. See [execution](EXECUTION_API.md),
[review](REVIEW_API.md), [evidence](EVIDENCE_API.md),
[decisions](DECISIONS_API.md), [ADR 0003](adr/0003-harness-outcome-trust.md) and
[startup recovery](STARTUP_RECOVERY.md#cooperative-outcome-note-wp09b).

## Claim generations and transactional replay

A claim generation is a holder-bound fence over claim-scoped writes, not a
process identity and not proof of process liveness. A partial unique index
(`claims_one_active_per_task`) keeps at most one active generation per task. Writes carry the generation and the
expected version, and an atomic compare-and-set rejects a stale holder. An
idempotency record binds a principal, operation and hashed key to a canonical
request hash and a recorded response with a bounded replay window (24 hours), so
a retry with an equivalent request inside that window returns the recorded
result instead of repeating the effect, and a request that is not equivalent is
not treated as a replay. A replayed write re-checks current authority inside the
transaction, so a stale key cannot restore decisions, evidence or review history
without a currently valid owner session. See [execution](EXECUTION_API.md).

## Export, import and restore provenance

Project export is a credential-free projection. Project import — the portability
project-bundle restore, not the operational database restore — requires a current
human workspace-owner cookie session, validates the whole bundle before any
write, remaps identities deterministically and never creates users, memberships
or authority. Restored rows keep their source attribution separate from the
local restore attribution, and a restored review or recurrence row is history
only — it never becomes a live pending pointer or a schedulable series. Import
into an archived project is refused by the shared `writable(project)` check.
See [project portability](PROJECT_PORTABILITY.md).

## Hidden dependencies

Dependency endpoints and blocker attribution use scoped foreign keys. A partial
unique index (`manual_blockers_one_active_per_task`) keeps at most one active
manual blocker per task, and cross-project dependencies stay inside one
workspace. A live review request fences the
topology a merge could re-author, so an import that would attach a guarded
parent, prerequisite or blocker is refused with `review_required` rather than
re-authoring readiness under a pending decision. See
[task planning](TASK_PLANNING_API.md).

## Optional captured context

Every genuine fresh normal claim captures bounded context-snapshot metadata
inside the claim transaction; the optional copy of working rules and acceptance
criteria is captured only while the project's context policy is enabled, which
is off by default. Context snapshots, their retained text and the per-project
context policy are deliberately absent from every transfer format, project clone
and template flow, so an export never reads those tables and an import never
creates or changes them.

Retained text is returned only to the original claimant with current task
access, or to a current active human workspace owner or a current human
maintainer of that exact project; the owner and maintainer shortcuts require a
live human session, and every other reader gets a restricted state with no
content or sizes. Cross-project upstream status is a boolean redaction marker,
not a scoped read. Retention is bounded (256 captured claims and 8 MiB of
retained text per project, 160,000 bytes per claim pair) with no pruning, and
existing local copies and backups can persist after the policy is disabled. See
[context snapshots](CONTEXT_SNAPSHOTS.md).

## Untrusted authored records and references

Authored text is bounded by the contract schemas and the database checks.
Artifact references are validated: new typed references follow strict canonical
URL rules while legacy GitHub links are preserved verbatim so a project's own
export merges back unchanged. External link state is a cached projection owned
by the referenced system, never authority in ArkeBraid. Imported and authored
records are treated as untrusted data: they are remapped, validated and
attributed, and they never confer authority, create principals or bypass a
lock. ArkeBraid makes no rendering or browser-safety promise beyond its own
templates.

## Worker and outbound boundaries

Notification and webhook deliveries are durable obligations with bounded
attempts, an expiring lease and dead-letter state; the worker commits its claim
transaction before dispatch, and a fenced completion checks the lease token. A
crash after provider acceptance can therefore replay a delivery — the outbox is
at-least-once, not exactly-once, and no real provider trial is claimed. Webhook
secrets are stored encrypted with a rotating previous secret, and recipient
bindings are private. Webhook delivery targets opt-in HTTPS destinations only:
each send validates an absolute URL, resolves and pins the address once, blocks
private and reserved ranges, and never follows a redirect, so a stored reference
never causes an automatic arbitrary fetch. Delivery tests use local transport
doubles. See
[notifications](NOTIFICATIONS_API.md), [webhooks](WEBHOOKS_API.md),
[runtime](RUNTIME.md) and the `test:outbox` suite.

## Secret minimisation

The session-signing secret, application keys and other master keys live in
protected configuration and are not part of a database archive or a project
bundle. That is a different statement from "the database holds no secrets": the
database archive contains hashed password and token credentials, hashed session
lookup keys and CSRF/session state, encrypted webhook endpoint secrets (with a
rotating previous secret) and encrypted MFA TOTP secrets, plus any opted-in
retained context text. A backup must therefore be handled as sensitive data with
the same care as the source database, and a restore can reinstate old credential
and session state. Raw agent tokens are disclosed exactly once and stored only
as hashes. The MCP adapter's invalid-configuration startup has been verified not
to echo a credential; this is not a blanket claim about every runtime service's
startup or request logging. See [authentication](AUTHENTICATION.md).

## Database roles and backup responsibility

Applied migrations are forward-only and immutable; the runtime role holds
scoped grants and append-only triggers reject `UPDATE`, `DELETE` and `TRUNCATE`
on the audit and history tables with SQLSTATE `55000` (`reject_update_delete`,
`reject_truncate` and per-surface guards such as `reject_activity_log_mutation`,
`reject_collaboration_history_mutation`, `reject_decision_event_mutation`,
`reject_task_evidence_history_mutation` and `reject_task_review_history_mutation`).
There is no application DML or session flag that bypasses these guards. The guards protect normal
application writes, **not** a privileged database attacker; a trusted
administrator can disable or replace triggers for controlled maintenance.
Backup uses the pinned PostgreSQL client's custom-format `pg_dump`; restore
creates a new empty database and uses one transaction with error-stop, no owner
restoration and no ACL restoration. Archives contain credential hashes,
session and CSRF state, encrypted webhook endpoint secrets (with a rotating
previous secret), encrypted MFA TOTP secrets,
activity metadata and any opted-in retained context text, and a restore can
reinstate old credential and revocation state, so restored sessions must be
invalidated before real use. See [database privileges](DATABASE_PRIVILEGES.md),
[database](DATABASE.md) and the [operations runbook](operations-runbook.md).

## Supply chain: a digest is not provenance

The release workflow uses SHA-pinned actions, verifies the tag and the baseline
CI, builds an image with source, revision and version labels, runs the Compose
smoke test, pushes the image and records the immutable image digest in the
release notes. It does **not** publish an SBOM, an image signature or a build
provenance attestation, and the base image is referenced by a version tag. The
installed package notices are a dependency licence record, not a security
attestation. Image content, digest verification and provenance are therefore
separate facts: a verified digest proves which bytes were published, not how or
by whom they were built. See [release](RELEASE.md).

## Known limits

- The evidence is source and disposable-fixture evidence; there is no formal
  verification and no production or real-provider trial.
- The runtime and portability suites run under the existing runtime role and a
  single small host; they do not establish production backup recovery, capacity
  or a specific threat resistance.
- The append-only triggers and owner re-checks protect the documented
  application paths, not a compromised host, a privileged database role or a
  malicious workspace owner acting inside their own authority.
- A restored archive can reinstate old credentials and sessions, as described
  above.
- Vulnerability reports use the private GitHub security advisory form described
  in [SECURITY.md](../SECURITY.md).
