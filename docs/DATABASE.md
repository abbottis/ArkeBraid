# Database schema, migrations and recovery

The database package uses PostgreSQL 18.7, `pg@8.23.1`,
`drizzle-orm@0.45.4` and development-only `drizzle-kit@0.31.11`.
Use the exact Node/pnpm baseline in the root README.

## Schema and boundaries

The schema source is `packages/db/src/schema.ts`. Applied SQL migrations,
their journal and their snapshots live under `packages/db/migrations/`.
The checked-in main line defines 59 tables, with forward-only SQL migrations
from `0000_foundation.sql` through `0038_task_estimate_minutes.sql`; an applied
migration is never edited. The published `v0.3.0` source defines 42 tables and
27 migrations through `0026_artifact_references.sql`. The checked-in main line
is that same 39-migration line, newer than the `v0.3.0` baseline and shipped in
both the opt-in `v1.0.0-beta.1` prerelease and the published `v1.0.0` stable
release. Scoped foreign keys bind task hierarchies to their workspace and
project.
A grouping completion may have a null generation and still references its
task and author. IDs and numbers survive soft trash and restore.
Dependency endpoints and blocker attribution use scoped foreign keys. A
partial unique index enforces at most one active manual blocker per task.
Ideas have scoped creator, converter and trash attribution. A scoped task
origin foreign key and unique index enforce at most one task per idea,
including a task in trash. The conversion marker survives response ledger
expiry. See the [idea API](IDEAS_API.md).
The comments table binds exactly one task or question target and the author
within the project/workspace scope. Database triggers protect comment rows
from update, delete and truncate. The project timeline index makes historical
domain rows readable through the scoped activity projection without rewriting
existing audit rows. See the [collaboration API](COLLABORATION_API.md).
The review kernel (`0029_task_review_kernel.sql`) keeps project policy revisions,
review requests and decisions append-only behind
`reject_task_review_history_mutation`, and every one of those rows carries a
`restored` flag plus its source actor and source instant, so a portability
restore keeps source attribution apart from the local one. A restored revision is
never the current policy and a restored request is never a live pending pointer;
only the mutable `task_review_pending` row carries live authority. Review
notifications (`0030_review_notifications.sql`) extend the notification event
shape without touching the projection, read marker or cursor. See the
[review API](REVIEW_API.md) and [project portability](PROJECT_PORTABILITY.md).
Project view preferences use composite membership and project keys within the
same workspace. Stored records have a positive version and a bounded expansion
array. Version 0 is the API default before a row exists. See the
[interface guide](INTERFACE.md#project-view-preferences).
Personal saved views store a per-person/project scalar filter selection and
list/board presentation with a positive version, a case-insensitive per-project
name uniqueness index and scoped membership/project foreign keys. They store no
task contents or result rows.

| Table                           | Foundation purpose                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workspaces                      | Isolation boundary; initial private workspace                                                                                                                     |
| principals                      | Workspace-scoped human/agent identities, display name and active/disabled state                                                                                   |
| memberships                     | Owner/member roles; at most one owner per workspace                                                                                                               |
| preferences                     | Versioned own-profile en/UTC/system defaults; locale/theme checks                                                                                                 |
| project_view_preferences        | Private per-person/project view, sort, list mode, expanded groups and version                                                                                     |
| project_saved_views             | Private per-person/project saved filter and list/board presentation selection with version                                                                        |
| projects                        | Versioned active/paused/archived project metadata; repository fields optional                                                                                     |
| project_access                  | Scoped read/write access, explicit pull eligibility and an optional capability preset                                                                             |
| project_labels                  | Project-scoped label definitions with colour, description and positive version                                                                                    |
| task_labels                     | Task-to-label assignments within the owning project                                                                                                               |
| idea_labels                     | Idea-to-label assignments within the owning project                                                                                                               |
| auth_accounts                   | Owner password hashes or per-agent token hashes, version, expiry and revocation                                                                                   |
| sessions                        | Hashed stable session keys, bounded JSON state, generation and revocation data                                                                                    |
| auth_rate_limits                | Hashed throttle buckets with atomic counters and expiry                                                                                                           |
| activity_log                    | Append-only workspace/actor-attributed authentication, access, project, task and preference changes                                                               |
| ideas                           | Idea inbox entries with scoped creator/converter/trash attribution and conversion markers                                                                         |
| tasks                           | Flat task identity/visible number, metadata, assignment, lifecycle/version and recoverable trash                                                                  |
| task_dependencies               | Scoped prerequisite edges within and across projects of one workspace                                                                                             |
| manual_blockers                 | At most one active manual blocker per task with set/clear attribution                                                                                             |
| idempotency_records             | Principal/operation/hashed-key scope, canonical request hash, recorded response and 24-hour expiry                                                                |
| claims                          | Historical participant-bound execution generations; one active per task, closure and recovery attribution                                                         |
| task_completions                | One durable completion result per generation, scoped to its task and author                                                                                       |
| questions                       | Task/project origin, authenticated requester, addressed participant, choices, state and versions                                                                  |
| answer_revisions                | Append-only attributed answers, selected choice snapshot and monotonically increasing revision                                                                    |
| question_events                 | Append-only state/reassignment history with authored reasons                                                                                                      |
| task_progress                   | Append-only generation-bound intermediate results and handoffs                                                                                                    |
| comments                        | Append-only authored text for exactly one scoped task or question                                                                                                 |
| notifications                   | Scoped human inbox and read markers for a versioned question, assigned task or human task-review request/outcome                                                  |
| notification_deliveries         | Durable channel obligations: pending/processing/sent/failed/dead_letter, expiring lease, attempt/backoff/error state and captured binding/locale/template version |
| notification_channels           | Private recipient settings and verified destination bindings, keyed by workspace, person and channel                                                              |
| webhook_endpoints               | Workspace/project-scoped HTTPS endpoints with encrypted current and rotating previous secret, event types and version                                             |
| webhook_deliveries              | Durable endpoint obligations with pending/processing/sent/failed/dead_letter state, bounded attempts, lease, retry and error state                                |
| task_external_links             | GitHub pull request and commit links on a task, optional progress attribution and cached pull request state                                                       |
| user_invitations                | Hashed one-use workspace invitations with optional project role, expiry, acceptance and revocation                                                                |
| notification_channel_challenges | One open hashed email/Telegram verification challenge per person and channel, with attempts and expiry                                                            |
| mfa_totp_factors                | Per-principal encrypted TOTP secret with verification time and last used step                                                                                     |
| mfa_recovery_codes              | Hashed per-principal MFA recovery codes with one-time use markers                                                                                                 |
| oidc_identities                 | Explicit OIDC issuer/subject bindings per principal within a workspace                                                                                            |

Composite foreign keys prevent mixing projects, people and memberships from
different workspaces. Database checks enforce allowed values, nonblank names,
positive project versions and pull eligibility requiring write access. Deletes
are restrictive rather than cascading. Project metadata PATCH explicitly updates
`updated_at` and the version; a timestamp default only handles insertion. Future
domain writes must preserve that rule.

Claims use a partial unique index for one active generation per task, scoped
containment foreign keys and explicit active/closed/recovery shape checks.
Completions reference the same workspace/project/task generation and keep results
out of the audit metadata. Explicit owner recovery reasons are retained in the
append-only audit history as well as claim recovery fields. See [execution](EXECUTION_API.md).

Questions, answers, history and claim-bound progress use scoped relationships.
A SQL helper validates bounded distinct choices; answer, question-event and
progress guards reject ordinary update/delete/truncate with SQLSTATE 55000.
Human inbox records and each eligible channel obligation commit with the
source mutation. Assignment notifications share the same table, with a
versioned task source. The two human task-review events share it as well:
`task_review_requested` targets the current owner/maintainer audience and
`task_review_decided` the human submitter, both on the same versioned task
source, and neither payload carries the criterion, result or reason. Review
rows stay outside the default inbox projection and the default read marker
until the caller opts in with `review=true`, and their reads re-check the live
project ACL. Private bindings use scoped membership keys and keep
verified destination, binding UUID and verification time together. Existing
pending obligations retain a null binding and are ineligible for dispatch.
Delivery records hold state, bounded attempts, a retry schedule and an expiring
lease. Fenced completion checks the lease token. The worker commits its claim
transaction before dispatch. See the [notification API](NOTIFICATIONS_API.md).

Project writes check current credentials, session generation, membership and
project permission inside a transaction, under project advisory and row locks.
The change and attributed audit event commit together. Owners are confined to
their own workspace and agents need explicit project grants. See
[authorisation](AUTHORIZATION.md) for the endpoint and permission boundaries.

An agent grant may carry an optional capability preset (`planner`, `worker` or
`reviewer`) beside its read/write level and pull flag. A `NULL` preset is the
legacy agent reach and is never migrated; migration `0027_agent_capability_presets`
only adds the nullable column and a `CHECK` that admits those three values, with
no backfill, no new table and no privilege change. A preset narrows the legacy
reach and never widens it, and a read-level grant keeps any stored preset
dormant rather than rewriting it.

Decisions add a project-scoped current record plus three append-only history
tables. `decisions` keeps the state, the bounded title/body, the typed origin
(`prose`, `question` or `answer`), the predecessor/successor pair and the
positive version. Database checks keep a `superseded` decision paired with a
successor, forbid self references, require a predecessor only on
`accepted`/`superseded`, keep the title nonblank and bound the body. Two partial
unique indexes enforce at most one current successor and one predecessor per
decision. `decision_revisions` is consecutive per decision and foreign-keys its
answer origin to a real `(question, answer_revision)` pair;
`decision_revision_links` binds one exact revision to tasks; `decision_events`
records the state transitions with the actor, reason and server time. Three
`reject_*_mutation()` triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on the
history tables with SQLSTATE 55000, and the runtime role is granted
`SELECT, INSERT` only. See [DECISIONS_API.md](DECISIONS_API.md).

Password and token credentials have distinct database shapes. API token secrets
are stored only as SHA-256 hashes; sessions hash their stable lookup keys and
retain the public generation metadata required for atomic compare-and-set.
Revocation tombstones prevent stale saves from recreating logged-out sessions.
See [authentication](AUTHENTICATION.md) for policy, limits and maintenance.

## Configuration and startup

The server requires an explicit PostgreSQL `DATABASE_URL`, including a database
name. Configure it in the protected environment. The Compose example connects
to the private `postgres` service; the database has no published host port.
Percent-encode reserved URI characters in credentials and keep the URI aligned
with the database user/password/name. The app also requires explicit
`APP_ORIGIN` and `SESSION_SECRET`; production requires HTTPS, a generated secret
and secure cookies. `NODE_ENV` accepts only `development`, `test` or
`production`; unset defaults to `development` and an unrecognized value fails
startup. `.env.example` explicitly enables local HTTP development.
Trusted proxies default to none; list only verified proxy IP addresses/CIDRs.
App and worker share the local image tagged `arkebraid:local`. The example is for
local development. If you change the published port, update `APP_ORIGIN` too.

At startup the app migrates before listening. Production deployments can set
`DATABASE_MIGRATION_MODE=separate` to run migrations beforehand with a dedicated
admin identity; the app then only verifies the migrated schema and never writes
to it at start-up. See [database privileges](DATABASE_PRIVILEGES.md).
`/health/live` checks the process;
`/health/ready` checks database connectivity and the exact current migration
ledger. It returns HTTP503 on unavailable/pending/drifted schema state. Responses
do not expose connection strings or raw database errors. The worker runs in
idle mode by default. Its private liveness probe reports the process state. See the [runtime guide](RUNTIME.md) for notification configuration.

```bash
docker compose --env-file .env.example up --build --detach --wait
curl http://127.0.0.1:3000/health/ready
```

## Ordered migrations

```bash
pnpm db:generate --name describe_the_change
pnpm build
# With DATABASE_URL supplied by the environment:
pnpm db:migrate
```

Review and commit generated SQL, the journal and the snapshot together. Do not
edit an applied migration. Each journal entry must identify its ordered SQL file;
SHA-256 is calculated over the exact file bytes. One dedicated connection and a
transaction advisory lock protect ledger creation, prefix validation, pending
DDL and ledger insertion. Failed DDL rolls back with its ledger entries.
`arkebraid_migrations` records index, tag, checksum, time, actor and app version.

Applied migrations must match the known ordered prefix. A changed/missing
migration, malformed journal, unexpected SQL file or ahead/unknown ledger fails
closed. A rerun applies only pending entries. Health never migrates implicitly.
The infrastructure ledger is managed by the migration runner, outside Drizzle's
business schema; use the repository runner rather than `drizzle-kit push/migrate`.
The checked-in main head is `0038_task_estimate_minutes`; its runtime inventory
entry is asserted by the runtime suite so the checked-in list cannot drift from
the separate migration-runner ledger.

Production migrations remain forward-only. Use expand/contract changes and a
verified pre-migration backup. Before updating a live deployment, rehearse
checkpoint restoration to a fresh database and start the matching application
image and configuration. See the [runtime guide](RUNTIME.md).

### Audit integrity

`0002_audit_integrity.sql` is a Drizzle custom migration. It adds one trigger
function, a row trigger for `UPDATE`/`DELETE` and a statement trigger for
`TRUNCATE` on `public.activity_log`. Mutations fail with SQLSTATE `55000` and the
generic message `Activity log is append-only.` Inserts remain available for
server-attributed changes. The migration adds no tables or columns; its generated
snapshot preserves the existing schema, and ordinary schema generation remains
unchanged. Applied `0000` and `0001` migrations remain immutable.

There is no application DML/session flag that bypasses these guards. Trusted
database administrators can explicitly disable or replace triggers for controlled
maintenance. This protects normal application audit writes, not a privileged
database attacker. Retention and recovery remain part of the documented
operational work; production runtime/migration privilege separation is specified
in [database privileges](DATABASE_PRIVILEGES.md).

## Explicit owner seed

The seed creates the initial workspace, active human owner, owner membership and
default preferences in one separately locked transaction. It creates **no
password, token, login or other credential**. Initial fixed UUIDs are selectors,
not access secrets. Repeating the seed preserves edited names/preferences;
conflicting identity/kind/status/role is rejected instead of taking ownership.

```bash
# Host execution requires DATABASE_URL and these explicit seed inputs:
export BOOTSTRAP_WORKSPACE_NAME=ArkeBraid
export BOOTSTRAP_OWNER_NAME='Local owner'
pnpm db:seed

# With the local Compose app already running:
docker compose --env-file .env.example exec -T \
  -e BOOTSTRAP_WORKSPACE_NAME=ArkeBraid \
  -e 'BOOTSTRAP_OWNER_NAME=Local owner' app \
  node apps/server/node_modules/@arkebraid/db/dist/cli.js seed
```

The seed is opt-in; normal server startup does not create/reset the owner. After
seeding, use the separate trusted local credential provisioning command from the
[authentication guide](AUTHENTICATION.md). It accepts the owner password through
protected standard input. Neither seed nor startup supplies a default password,
login or session secret. Named-agent creation, token issuance/revocation and
explicit project grants are also available to a live human owner browser session
under the same CSRF/Origin enforcement as other owner mutations; anonymous and
agent HTTP callers have no administration endpoint. Local commands remain for
setup and recovery. Newly created agents receive no project access automatically.

## Trusted local project access

After building the application, use the local administrative CLI with
`DATABASE_URL`, `PROJECT_ID` and `AGENT_ID` supplied in the protected environment.
These are environment inputs, not positional command arguments. The project and
agent must belong to the same workspace.

```bash
PROJECT_ACCESS_LEVEL=read PROJECT_PULL_ENABLED=false pnpm access:admin grant-project
pnpm access:admin revoke-project
```

`PROJECT_ACCESS_LEVEL` is `read` or `write`. `PROJECT_PULL_ENABLED` is `true` or
`false` (default `false`); enabling pull requires write access. Grant/revoke
commands share the project locking and audit path with project changes.
Project-domain write access does not grant access administration. A live human
owner browser session can grant/revoke explicit project access under CSRF and
Origin enforcement; agents and anonymous callers cannot. See [authorisation](AUTHORIZATION.md) for
policy, command details and the limited project API.

## Backup and isolated restore

The helpers invoke the pinned PostgreSQL container's own clients, avoiding a host
client/version requirement. They use its protected environment for credentials.
An explicit container ID/name is required; no ambient Compose file is selected.

```bash
arkebraid_pg_container="$(docker compose --env-file .env.example ps --quiet postgres)"
node scripts/backup-database.mjs --container "$arkebraid_pg_container" \
  --output backups/foundation.dump
node scripts/restore-database.mjs --container "$arkebraid_pg_container" \
  --input backups/foundation.dump --database arkebraid_restore_manual
```

Backup uses custom-format `pg_dump`, a private temporary file and atomic
publication without overwriting an existing archive. Files are owner-only and
backup artefacts are ignored by Git. Restore first creates a new empty database;
it refuses existing destinations and uses one `pg_restore` transaction with
error-stop, no owner restoration and no ACL restoration. Failed restores remove
only the database that this invocation created. The source database is untouched.
Restore trusted archives only: PostgreSQL dumps contain executable SQL.

Configure encryption, off-host storage, scheduling and retention
for your deployment. See the [operations runbook](operations-runbook.md).

Authentication tables are part of the database backup. Archives therefore
contain credential hashes, session/CSRF state and activity metadata; keep them
private with the same care as the source database. A restore can reinstate old
credential/revocation state. Recovery procedures must account for token revocation
and invalidate restored browser sessions before real use; do not expose a restored
copy as an additional live service. The session-signing secret belongs to protected
configuration and is not supplied by the database archive. See the
database role and backup responsibilities in the [threat model](THREAT_MODEL.md#database-roles-and-backup-responsibility).

## Verification

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm check:password-policy
pnpm test:db
pnpm test:auth
pnpm test:access
pnpm test:outbox
node scripts/smoke-compose.mjs
```

`test:db` builds both images and starts its own randomly named Compose project,
private database and volume. It checks empty-database concurrent migrations,
idempotent bootstrap, real FK/check failures, checksum/journal/ahead rejection,
DDL rollback, exact backup/restore data, no-overwrite behaviour and live database
health failure/recovery. It removes only its own test resources and archives.
The separate smoke retains the non-root/loopback/clean-shutdown baseline checks.
The authentication suite uses its own disposable PostgreSQL database for the
HTTP, credential, session, token and throttling checks. `test:access` adds the
project permission matrix, access/credential changes, version conflicts and audit
mutation guards. `test:outbox` builds the candidate image, runs its own disposable
PostgreSQL project and deterministic fixtures, and exercises eligibility,
current-binding dispatch, pre-call fencing, crash-after-claim reclaim, crash-after-
acceptance, destination changes during a live claim, concurrent lease winners and
channel isolation with local transport doubles. Run
`pnpm test:runtime` for the image upgrade and recovery rehearsal. The
[runtime guide](RUNTIME.md) describes the checks and their scope.
