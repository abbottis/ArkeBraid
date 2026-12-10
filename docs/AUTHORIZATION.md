# Authorisation and audit enforcement

P1.4 establishes the shared server-side permission boundary in `packages/domain`
and applies it to a small real project API. Project list/detail reads and ordinary
metadata edits were brought forward from P2.1 so the boundary can be exercised
over HTTP. P2.1 adds owner project creation and scoped flat task operations.
P3.4 adds [project lifecycle and repository metadata](CORE_API.md#project-lifecycle)
under the same scoped authority. P1.5 supplied the initial read-only browser project surface and separate own-profile preferences. P2.1 extends it with the [flat-task core](CORE_API.md); see [interface](INTERFACE.md). This
does not claim that the complete AC-09 route matrix exists yet. P2.2 adds
[execution commands](EXECUTION_API.md) under the same current-access fences;
project write access does not grant owner recovery of another execution.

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

| Caller                                                           | List and detail                                               | Descriptive PATCH                                          | Access/credential/audit administration over HTTP                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| Active human owner                                               | Own workspace only, without needing individual project grants | Own nonarchived projects; browser CSRF required            | Owner-session agent, token and grant administration; audit deletion closed |
| Active named agent with `write` grant                            | Granted project only                                          | Granted nonarchived project; Bearer token, no browser CSRF | Closed                                                                     |
| Agent with `read` grant                                          | Granted project only                                          | 403                                                        | Closed                                                                     |
| Agent without a grant                                            | Empty scoped list; inaccessible detail 404                    | 404                                                        | Closed                                                                     |
| Anonymous, revoked/expired token, disabled or invalid membership | 401                                                           | 401                                                        | Closed                                                                     |
| Valid caller selecting another workspace's project               | Never listed; detail 404                                      | 404                                                        | Closed                                                                     |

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
`true`/`false`. A read grant cannot enable pull.

Targets must be named agents in the initial workspace. New grants require an
active agent; existing access can be revoked while the agent is disabled without
reactivating it. Repeating an identical grant/revoke returns `changed:false` and
does not append another event. Access changes take effect on the next request
and are serialised with domain writes. The foundation does not seed sample
projects or grants; P2.1 supplies separate owner-only HTTP project creation without automatic agent grants. These administrative commands
are not the external domain adapter planned for Stage 2.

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
P2.2 explicitly records a bounded owner recovery reason with its actor and
invalidated/new generations. This narrow exception preserves every intervention
in append-only history; completion results and other task content remain separate.
This is attribution/version evidence, not a full content-undo store.

Custom forward migration `0002_audit_integrity.sql` installs row guards against
`UPDATE`/`DELETE` and a statement guard against `TRUNCATE` on `activity_log`.
They raise SQLSTATE 55000 with a generic message. Normal application paths cannot
modify audit history. A trusted privileged database administrator can explicitly
disable/drop guards for maintenance; this is not protection from a compromised
database administrator. No audit write/delete HTTP endpoint is exposed.

## P2.1 task boundary

The [core API](CORE_API.md) adds owner-only workspace project creation and scoped
flat task CRUD/trash/restore. Agents with write access can assign work to the
human owner or another active authorised agent; they cannot create their own
project access. Direct task selectors resolve and fence their actual project.
All list/ready/continuation queries filter within current scope; ready requires
write access. Cached idempotent responses recheck current credentials, session
and project rights. Archive denies new task writes; pause permits planning.
Generic task lifecycle/claim/parent/actor/version/access fields stay closed.

## P2.2 execution boundary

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

## P2.3 collaboration boundary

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
No notification transport or automatic agent execution is introduced.

P2.4 exposes two read-only collaboration lists under the selected project.
`question-recipients` requires project write access and returns the active owner
and eligible agent writers with display names. `inbox-preview` requires current
project read access and the human owner, and filters by the authenticated
recipient. Both recheck current credentials, membership and project authority.

## Verification and remaining work

Run `pnpm check`, `pnpm test:db`, `pnpm test:auth`, `pnpm test:access` and the
documented Compose smoke. The access suite exercises real PostgreSQL and HTTP,
permission/privacy matrices, row/advisory-lock races, stale versions, audit failure
rollback, immutable audit rows and the deployed local CLI. Exact executed outcomes,
clean-checkout evidence and remote CI are in P1.4 evidence.

P1.5 implements the [four-language browser/design shell](INTERFACE.md), including independently versioned own-profile preferences. Project ACLs do not grant preference access to other principals. Future project/task/search/
export/context commands must use these shared rules and extend their real
route/principal matrix; their absence today is not an AC-09 completion claim.
[P1.6 runtime/restart/recovery](RUNTIME.md) is implemented separately from
P1.7 actual-host/proxy/secret validation. No production deployment is implied by package tests.
