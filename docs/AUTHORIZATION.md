# Authorisation and audit enforcement

The server applies shared permission rules in `packages/domain`. The workspace
owner manages credentials and project access. Named agents receive explicit
read or write grants per project. Project write access covers scoped domain
operations but does not confer access administration or owner recovery of
another participant’s execution.

## Current project API

All paths below are under `/api/v1`. Authentication uses the existing owner session
or a named agent Bearer token; see [authentication](AUTHENTICATION.md).

| Request                                | Implemented contract                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /projects?limit=25&cursor=<uuid>` | Bounded keyset page: `{projects,returned,next_cursor}`; default 25, maximum 100. Unknown query keys reject.                                                       |
| `GET /projects/:project_id`            | A bare public project object and a strong quoted `ETag` containing its version.                                                                                   |
| `PATCH /projects/:project_id`          | Nonempty strict JSON with ordinary project and optional repository metadata. Current strong quoted `If-Match` required. Returns the updated bare object and ETag. |
| `POST /projects/:project_id/:action`   | Explicit `pause`, `resume`, `archive`, or `unarchive` command. Current project write authority and strong quoted `If-Match` required.                             |

Public project fields are `id`, `workspace_id`, `name`, `description`, `objective`,
`working_rules`, `repo_url`, `repo_default_branch`, `repo_monorepo_dir`, `status`,
`version`, `created_at`, `updated_at`. Dates are UTC ISO instants. Authentication
columns are private. `HEAD` uses
the same guards as `GET` and emits no body.

Names are nonblank and at most 200 Unicode code points; the other three fields
are at most 20,000 code points each. Authored whitespace is preserved. NUL and unpaired UTF-16
surrogates reject because PostgreSQL text cannot preserve them. Request bodies
are bounded to 1 MiB. Project rules/content are data and do not grant execution,
secret or publication authority.

PATCH never accepts actor/workspace IDs, status, version, membership/access,
audit or claim/generation fields. Those fields have separate authority and
checks. Missing, weak, wildcard, malformed, multiple or stale
`If-Match` versions return 409 `conflict_stale_version`. A valid example is
`If-Match: "3"`. Every accepted PATCH increments the version once, including a
same-value patch, and updates `updated_at`. Retrying the old version conflicts;
this endpoint does not implement a command idempotency-key ledger.

## Access matrix

| Caller                                                           | List and detail                                               | Descriptive PATCH                                          | Access/credential/audit administration over HTTP                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Active human owner                                               | Own workspace only, without needing individual project grants | Own nonarchived projects; browser CSRF required            | Owner-session agent, token, grant and workspace-user administration; audit deletion closed |
| Active named agent with `write` grant                            | Granted project only                                          | Granted nonarchived project; Bearer token, no browser CSRF | Closed                                                                                     |
| Agent with `read` grant                                          | Granted project only                                          | 403                                                        | Closed                                                                                     |
| Agent without a grant                                            | Empty scoped list; inaccessible detail 404                    | 404                                                        | Closed                                                                                     |
| Anonymous, revoked/expired token, disabled or invalid membership | 401                                                           | 401                                                        | Closed                                                                                     |
| Valid caller selecting another workspace's project               | Never listed; detail 404                                      | 404                                                        | Closed                                                                                     |

Unknown/inaccessible/foreign detail IDs share the same generic 404 envelope.
Client IDs select a resource; they never establish access or actor attribution.
List filtering precedes pagination. Cursors are UUID positions, not assertions
that a hidden row exists; continuation IDs come only from visible rows. There is
no count of hidden projects. Read grants never imply pull access; pull requires
write permission and its explicit flag. Archived projects reject ordinary content
writes with 409 `project_archived`. A writer can explicitly unarchive. Paused
projects permit planning and existing-claim handoff or release.

Every route must declare an access policy at registration. Missing policies,
accidental public API routes, project routes without project-level guards and
protected routes outside the authentication-hook scope cause startup to fail.
Known health/login/CSRF routes are the explicit public allowlist. Authentication
and Bearer rate-budget consumption happen once per request. Any Authorization
header selects the token path; invalid Bearer credentials never fall back to a
simultaneously supplied owner cookie. Cookie-authenticated writes require CSRF
and the configured Origin checks still apply.

The owner grant administration also exposes a distinct read of one agent's
grant: `GET /api/v1/projects/:project_id/grants/:agent_id` returns the stored
level, pull flag, capability preset and the capabilities available right now,
and is owner-session only. A missing grant is `404 not_found`. Every released
JSON route carries an explicit agent-route classification at startup: only
`GET`/`HEAD` may inherit a read class, and any mutating route under a read policy
must be classified explicitly, so a newly registered write can never inherit
agent reach by accident.

## Project role model

Human subusers are granted project access through `project_access.role`, one of
`viewer`, `contributor`, or `maintainer`. A database check keeps the role and
its effective level consistent: `viewer` maps to `read`, while `contributor`
and `maintainer` map to `write`. The single-owner invariant lives on
`memberships.role`: exactly one active workspace `owner` exists, and every
granted human project participant is a workspace `member` who never becomes a
workspace owner. `project:maintain` authority is reserved for the owner session
or a human member holding the `maintainer` project role, and it governs project
settings, lifecycle actions, labels, and project member administration;
`viewer` and `contributor` keep their read/write route scopes. Named agents
receive explicit `read` or `write` grants at most (`write` never implies pull),
and are never granted `maintainer`, so agent tokens cannot administer members,
project settings, labels, or lifecycle state.

## Capability presets

An agent grant may carry an optional capability preset (`planner`, `worker` or
`reviewer`) beside its level and pull flag. `NULL` is the legacy agent reach. A
preset narrows the legacy reach and never widens it; no preset reaches review
decisions, owner recovery, quick completion, project settings, labels, member
administration or lifecycle state. `reviewer` is nonbinding: it reaches only read
and collaboration, so it can read, comment and answer permitted questions but
cannot bind or recover work. Human-only and owner-only actions are re-checked
inside the locked transaction, so a coarse write grant never becomes one of them
through a preset.

The preset is enforced by the locked domain grant, not by the coarse route
precheck. A route policy such as `project:write` only decides whether a caller
reaches the handler; the domain action gate then decides whether the agent's
preset permits that specific action. This is why an owner-only route such as
project import stays closed to an agent even though its coarse precheck is a
project-level policy: the import command re-checks owner authority and a session
proof inside its transaction.

A read-level grant keeps a stored preset dormant: the grant read reports the
stored preset but only the `read` capability, and no shared write is possible
until the level is raised. A read grant cannot perform shared writes at all; the
read-level entry points expose either shared reads or caller-scoped personal
data, never shared writes. Saved-view and view-preference mutations are
caller-scoped even though their route policy is a read policy: they only ever
write the caller's own personal rows, never shared project data.

Owner grant writes send a preset only when the owner changes it. An omitted
preset preserves whatever is stored, an explicit `null` clears it to the legacy
reach, and an omitted preset on a brand-new grant defaults to legacy. A
concurrent owner change is never silently overwritten by a stale form.

## Transaction and revocation semantics

HTTP project middleware checks access before the handler. A write then rechecks
everything inside its own transaction. An HTTP precheck alone is not authority
for the eventual database change.

The server constructs a proof from the authenticated token ID/hash or the signed
session's hashed stable key, current generation and credential version. It is
copied and validated before asynchronous domain work. Domain transactions check
the current credential, active principal, membership and session generation/expiry.
They hold row locks through commit, with credential→principal→membership→session
ordering compatible with owner credential rotation. Database wall-clock expiry is
checked after lock waits and again before committing.

All project mutations, including grant/revoke, acquire the same canonical
`arkebraid:project:<uuid>` advisory transaction lock before decisive reads.
Project edits also lock/recheck their row and ACL, status and expected version.
If revocation wins first, the waiting write fails. If an authorised write wins
first, it may commit before the revocation completes. Read responses represent
their authorised query snapshot; revocation cannot recall bytes already read.
Later reads use current filtering. Transactions have bounded lock/statement
timeouts and release/discard clients safely after errors.

## Workspace user administration

Workspace user listing, invitation and disablement are owner-only. An active
human owner session can list human principals and pending invitations, create
invitations and disable a human subuser. A named agent token and a human
`member` session both receive `403`. Invitations are scoped to the owner's
workspace, and an invited project grant is validated against that workspace
before it is stored.

Disabling is atomic: the target principal's `status` becomes `disabled` and all
of its `auth_accounts` and `sessions` rows are revoked in the same transaction.
Every domain write fences the actor through `fenceActor`, so a disabled subuser
is rejected as `unauthenticated` on its next request, including a request that
is already in flight. Revocation therefore applies across server instances with
no authentication cache. The workspace owner cannot be disabled.

## Trusted local project-access commands

The initial owner must be an active human with the owner membership. Local
administration is separate from project-domain write rights. A live human owner
session can perform the same explicit grant/revoke in the browser; trusted local
database access remains available for setup and recovery. Agents and anonymous
callers have no HTTP access, credential, membership or audit administration.

After `pnpm build`, use `pnpm access:admin` or the packaged command:

```bash
docker compose exec -T \
  -e PROJECT_ID='existing-project-uuid' -e AGENT_ID='named-agent-uuid' \
  -e PROJECT_ACCESS_LEVEL=write -e PROJECT_PULL_ENABLED=true app \
  node apps/server/dist/authorization/admin-cli.js grant-project

docker compose exec -T \
  -e PROJECT_ID='existing-project-uuid' -e AGENT_ID='named-agent-uuid' app \
  node apps/server/dist/authorization/admin-cli.js revoke-project
```

Replace the quoted selectors with actual UUIDs. The equivalent host command
needs `DATABASE_URL` and those variables in its environment. Commands validate
their arguments before opening a pool, never read stdin, return generic JSON
errors with a nonzero exit status and close the database pool. Grants accept
`read` or `write`; `PROJECT_PULL_ENABLED` defaults to false and accepts only
`true`/`false`. A read grant cannot enable pull. The local commands grant the
legacy reach and do not set a capability preset; on an existing grant an omitted
preset preserves whatever is stored, so a local regrant never clears a browser
preset.

Targets must be named agents in the initial workspace. New grants require an
active agent; existing access can be revoked while the agent is disabled without
reactivating it. Repeating an identical grant/revoke returns `changed:false` and
does not append another event. Access changes take effect on the next request
and are serialised with domain writes. Workspace setup creates no sample
projects or grants. The owner creates projects, then grants agent access
explicitly.

## Audit integrity

Project edits and ACL changes append their server-attributed activity in the same
transaction. Browser owner administration attributes the session owner principal
and writes `agent_created`, `agent_token_issued`, `agent_token_revoked`,
`project_access_granted` and `project_access_revoked` in the same transaction as
the credential or access change. Login/logout session changes now share a connection and transaction
with their required audit record as well. If audit insertion fails, the project,
access or session change rolls back. Existing credential provisioning/token
administration keeps its transactional audit behavior.

Project events store the actual actor, subject project, timestamp, changed-field
names and previous/new versions. ACL events store the target principal and
allowlisted before/after level/pull state. Audit metadata does not copy descriptions,
project rules, request bodies, credentials, token hashes or signing secrets.
Owner execution recovery records a bounded reason with its actor and
invalidated/new generations. This narrow exception preserves every intervention
in append-only history; completion results and other task content remain separate.
This is attribution/version evidence, not a full content-undo store.

Custom forward migration `0002_audit_integrity.sql` installs row guards against
`UPDATE`/`DELETE` and a statement guard against `TRUNCATE` on `activity_log`.
They raise SQLSTATE 55000 with a generic message. Normal application paths cannot
modify audit history. A trusted privileged database administrator can explicitly
disable/drop guards for maintenance; this is not protection from a compromised
database administrator. No audit write/delete HTTP endpoint is exposed.

## Task permissions

The [core API](CORE_API.md) adds owner-only workspace project creation and scoped
flat task CRUD/trash/restore. Agents with write access can assign work to the
human owner or another active authorised agent; they cannot create their own
project access. Direct task selectors resolve and fence their actual project.
All list/ready/continuation queries filter within current scope; ready requires
write access. Cached idempotent responses recheck current credentials, session
and project rights. Archive denies new task writes; pause permits planning.
Generic task lifecycle/claim/parent/actor/version/access fields stay closed.

## Execution permissions

All four [execution actions](EXECUTION_API.md) use task write scope plus current
version and idempotency headers. Generation checks bind claimed release and
completion to the authenticated holder. Owner recovery additionally checks
current owner authority, reason and the expected generation or explicit absence.
Agent project write rights never grant this recovery authority. The current
browser session belongs to the single human owner; the server remains the
permission authority. Full-write agents cannot use human quick completion.

Decisive state/generation checks follow current authorization and historical
replay lookup. The same recorded outcome can be replayed after later state changes;
this performs no new mutation. Final credential expiry checks run on both new
commands and replays. Scoped SQL and foreign keys retain containment independently
of the unsigned read cursor.

## Collaboration permissions

[Question and progress operations](QUESTIONS_API.md) use the same current
project/access fences. Question selectors resolve their actual project inside
the authenticated workspace. The addressed participant or human owner may answer;
requester or human owner may withdraw, reopen or reassign. All require current
write access, and those participant/owner checks precede historical replay.
Separate question versions protect answer revisions and reassignment. Task-linked
question writes update the current task version under the shared project lock.

Intermediate results and handoffs require the actual holder's current generation,
assignment and task version, even while newly blocked or paused. Owner recovery
start/complete cannot bypass open question blockers. An atomic handoff stores
progress, an optional question/blocker, optional release, human inbox/two pending
channel obligations, audit and ledger together; release preserves assignment.
New authored content remains in dedicated history records, with no additional
authored-text audit exception. Current proof runs after lock waits and replay.
Notification delivery operates independently of agent execution.

Two read-only collaboration lists are scoped to the selected project.
`question-recipients` requires project write access and returns the active owner
and eligible agent writers with display names. `inbox-preview` requires current
project read access and the human owner, and filters by the authenticated
recipient. Both recheck current credentials, membership and project authority.

## Decision permissions

[Decisions](DECISIONS_API.md) are project-scoped and reuse the same lock, ACL,
idempotency and audit constructs. Proposing and revising a decision require
current `project:write`; only the original proposer may revise, and only while
the decision is `proposed`.

Accepting, rejecting and superseding are reserved for a **human** workspace
owner or human project `maintainer`. The generic `project:maintain` precheck is
not sufficient on its own: the binding command additionally requires a session
proof (`proof.kind === 'session'`), because the generic helper accepts a bearer
actor that holds project write. The owner shortcut and the current maintainer
role are re-checked inside the same project-locked transaction and again before
an idempotent replay, so a revoked session or a lost maintainer role cannot take
effect through a replayed key. A named agent with a `write` grant may therefore
propose a decision but can never accept, reject or supersede one.

Decision list/detail/history/revisions/activity and scoped search require
current `project:read`. An archived project keeps decision reads and rejects new
writes with `project_archived`, exactly like the rest of the project model.

## Verification

Run `pnpm check`, `pnpm test:db`, `pnpm test:auth`, `pnpm test:access` and the
documented Compose smoke. The access suite exercises real PostgreSQL and HTTP,
permission/privacy matrices, row/advisory-lock races, stale versions, audit failure
rollback, immutable audit rows and the deployed local CLI. The
[browser interface](INTERFACE.md#own-profile-api) also exposes independently
versioned own-profile preferences. Project grants do not permit editing another
participant’s preferences. For deployment safety checks, see the [runtime
guide](RUNTIME.md).

## Evidence verification

Evidence writes are scoped like any other task write, with one extra rule for
verification. `POST /tasks/{task_id}/evidence/verifications` requires an active
authenticated human session that is either the workspace owner or a maintainer of
that project, and the verifier must differ from the submitter. The rule is
re-checked inside the project lock before replay, and the operation records the
immutable submitted version rather than the current task revision. Restored
history is never a verification subject and never grants local authority; a
restored attestation is exposed as `restored_verified` history only. Agents and
non-maintainer project roles are refused. See
[Evidence API](EVIDENCE_API.md#verification).
