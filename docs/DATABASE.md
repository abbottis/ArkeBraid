# Database, execution and collaboration (P1.2–P2.3)

The database package uses PostgreSQL 18.7, `pg@8.23.1`,
`drizzle-orm@0.45.4` and development-only `drizzle-kit@0.31.11`.
Use the exact Node/pnpm baseline in the root README.

## Schema and boundaries

The schema source is `packages/db/src/schema.ts`. The immutable initial
`0000_foundation.sql`, subsequent `0001_authentication.sql` and custom
`0002_audit_integrity.sql`, followed by `0003_preference_versions.sql`, with their Drizzle snapshots/journal, are maintained
under `packages/db/migrations/`. P1.2 merged in
PR #4 at `9056e36`; P1.3 merged in
PR #5 at `f1e4f1c`. P1.4 added audit triggers without table/column changes. P1.5 adds a positive own-profile preference version defaulting to 1 while preserving earlier choices and immutable migrations. See [interface preferences](INTERFACE.md) and P1.5 evidence.

P2.1 appends `0004_core_tasks`: flat tasks, scoped idempotency records and the internal per-project visible-number allocator. P2.2 appends `0005_execution_claims` with historical `claims` and durable
`task_completions`. P2.3 appends `0006_questions_handoffs`. P3.1 appends
`0007_task_hierarchy`. P3.2 appends `0008_task_readiness`. P3.3 appends
`0009_idea_inbox`. P3.4 uses that same schema. P3.5 appends
`0010_comments_activity`, preserving the ten prior migrations byte-for-byte.
P4.4 appends `0011_project_view_preferences`, preserving the eleven prior
migrations. P5.1 appends `0012_inbox_notifications` and preserves the twelve
prior migrations. P5.2 appends `0013_outbox_delivery_state` and preserves the
thirteen prior migrations. P5.3 appends `0014_notification_delivery_payload`
and preserves the fourteen prior migrations. P7.6 appends
`0015_project_saved_views` and preserves the fifteen prior migrations. The
schema has 27 business tables and sixteen ordered migrations. A scoped parent
foreign key confines the hierarchy to each workspace/project.
A grouping completion may have a null generation and still references its
task and author. IDs and numbers survive soft trash and restore.
Dependency endpoints and blocker attribution use scoped foreign keys. A
partial unique index enforces at most one active manual blocker per task.
Ideas have scoped creator, converter and trash attribution. A scoped task
origin foreign key and unique index enforce at most one task per idea,
including a task in trash. The conversion marker survives response ledger
expiry. See [idea API](IDEAS_API.md) and P3.3 evidence.
The comments table binds exactly one task or question target and the author
within the project/workspace scope. Database triggers protect comment rows
from update, delete and truncate. The project timeline index makes historical
domain rows readable through the scoped activity projection without rewriting
existing audit rows. See the [collaboration API](COLLABORATION_API.md).
Project view preferences use composite membership and project keys within the
same workspace. Stored records have a positive version and a bounded expansion
array. Version 0 is the API default before a row exists. See the
[interface guide](INTERFACE.md#project-view-preferences).
Personal saved views store a per-person/project scalar filter selection and
list/board presentation with a positive version, a case-insensitive per-project
name uniqueness index and scoped membership/project foreign keys. They store no
task contents or result rows.

| Table                    | Foundation purpose                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workspaces               | Isolation boundary; initial private workspace                                                                                                                     |
| principals               | Workspace-scoped human/agent identities, display name and active/disabled state                                                                                   |
| memberships              | Owner/member roles; at most one owner per workspace                                                                                                               |
| preferences              | Versioned own-profile en/UTC/system defaults; locale/theme checks                                                                                                 |
| project_view_preferences | Private per-person/project view, sort, list mode, expanded groups and version                                                                                     |
| project_saved_views      | Private per-person/project saved filter and list/board presentation selection with version                                                                        |
| projects                 | Versioned active/paused/archived project metadata; repository fields optional                                                                                     |
| project_access           | Scoped read/write access and explicit pull eligibility                                                                                                            |
| auth_accounts            | Owner password hashes or per-agent token hashes, version, expiry and revocation                                                                                   |
| sessions                 | Hashed stable session keys, bounded JSON state, generation and revocation data                                                                                    |
| auth_rate_limits         | Hashed throttle buckets with atomic counters and expiry                                                                                                           |
| activity_log             | Append-only workspace/actor-attributed authentication, access, project, task and preference changes                                                               |
| tasks                    | Flat task identity/visible number, metadata, assignment, lifecycle/version and recoverable trash                                                                  |
| idempotency_records      | Principal/operation/hashed-key scope, canonical request hash, recorded response and 24-hour expiry                                                                |
| claims                   | Historical participant-bound execution generations; one active per task, closure and recovery attribution                                                         |
| task_completions         | One durable completion result per generation, scoped to its task and author                                                                                       |
| questions                | Task/project origin, authenticated requester, addressed participant, choices, state and versions                                                                  |
| answer_revisions         | Append-only attributed answers, selected choice snapshot and monotonically increasing revision                                                                    |
| question_events          | Append-only state/reassignment history with authored reasons                                                                                                      |
| task_progress            | Append-only generation-bound intermediate results and handoffs                                                                                                    |
| comments                 | Append-only authored text for exactly one scoped task or question                                                                                                 |
| notifications            | Scoped human inbox and read markers for a versioned question or assigned task                                                                                     |
| notification_deliveries  | Durable channel obligations: pending/processing/sent/failed/dead_letter, expiring lease, attempt/backoff/error state and captured binding/locale/template version |
| notification_channels    | Private recipient settings and verified destination bindings, keyed by workspace, person and channel                                                              |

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

P2.3 adds scoped question/answer/history relationships and claim-bound progress.
Its SQL helper validates bounded distinct choices; answer, question-event and
progress guards reject ordinary update/delete/truncate with SQLSTATE 55000.
Human inbox records and each eligible channel obligation commit with the
source mutation. Assignment notifications share the same table, with a
versioned task source. Private bindings use scoped membership keys and keep
verified destination, binding UUID and verification time together. Existing
pending obligations retain a null binding and are ineligible for dispatch.
P5.2 adds delivery state, bounded attempts, backoff timing, an expiring lease
token/owner and fenced completion/error updates. The worker claims jobs in a
short transaction and commits before any provider call; transport packages
register per-channel adapters in later stages. See the [notification API](NOTIFICATIONS_API.md).

This is the implemented foundation/authentication, flat execution and collaboration
schema, not the complete V1 domain. Hierarchy/dependencies/manual blockers and
notification transports remain their feature packages. P1.4 brings forward minimal scoped project list/detail reads
and versioned metadata edits from P2.1. Project edits recheck the current
credential, session generation, membership and ACL inside a transaction under the
shared project advisory lock and row locks, then commit the update and attributed
audit record together. Owners are confined to their own workspace and agents
require explicit project access. Public registration and HTTP credential/access
administration remain closed. Login/logout/CSRF and the authenticated identity
read remain available. P1.5 supplies the [four-language browser shell](INTERFACE.md).
See [authorisation](AUTHORIZATION.md) for the current endpoint and permission
boundary.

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
App and worker share the `arkebraid:p2.3` image. The example is for local
development, and changing the published port also requires updating `APP_ORIGIN`.

At startup the app migrates before listening. Production deployments can set
`DATABASE_MIGRATION_MODE=separate` to run migrations beforehand with a dedicated
admin identity; the app then only verifies the migrated schema and never writes
to it at start-up. See [database privileges](DATABASE_PRIVILEGES.md).
`/health/live` checks the process;
`/health/ready` checks database connectivity and the exact current migration
ledger. It returns HTTP503 on unavailable/pending/drifted schema state. Responses
do not expose connection strings or raw database errors. The worker remains an
idle lifecycle service and has no database credentials. Its private liveness probe
does not check PostgreSQL or notification readiness; see [runtime](RUNTIME.md).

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

Production migrations remain forward-only. Use expand/contract changes and a
verified pre-migration backup. P1.6's [local runtime rehearsal](RUNTIME.md) tests
compatible image/config rollback and a new-database checkpoint restore. Its
synthetic ahead-ledger fault contains no DDL and does not prove arbitrary schema
downgrade. Production approval/update/recovery remains P1.7/P8.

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

These local helpers do not implement encryption, approved off-host storage,
scheduling or retention. Those remain P8.3 deployment/operation work.

Authentication tables are part of the database backup. Archives therefore
contain credential hashes, session/CSRF state and activity metadata; keep them
private with the same care as the source database. A restore can reinstate old
credential/revocation state. Recovery procedures must account for token revocation
and invalidate restored browser sessions before real use; do not expose a restored
copy as an additional live service. The session-signing secret belongs to protected
configuration and is not supplied by the database archive.

### Development-host drill and acceptance boundary

CI exercises the Docker helpers: `pnpm test:runtime` proves an owner-only
custom-format checkpoint that refuses overwrite, an isolated restore into a new
database that preserves the source, and a refused second restore;
`node scripts/smoke-compose.mjs` proves the container health and network
boundaries. This host has no Docker daemon, so the same raw operations were
exercised independently with the account-private PostgreSQL 18 tooling under
`~/.local/state/arkebraid/pg-tools` and a private temporary Unix socket, using the
existing `check-p5.2-postgres` cluster pattern.

The bounded drill `docs/evidence/p8.2/drill.sh` applies
the existing 16 migrations to a synthetic source database, inserts a
representative project, task and append-only audit row, performs one custom-format
`pg_dump`, restores it into a separate synthetic database with `pg_restore
--single-transaction --exit-on-error --no-owner --no-acl`, and compares the
restored migration ledger and representative rows. It then repeats the restore
against a disposable throwaway destination that already exists and verifies the
refusal leaves that destination unchanged. Exact transcript:
`docs/evidence/p8.2/drill-output.txt`.

Acceptance boundary: this is synthetic PostgreSQL evidence for the forward-only
ledger, the custom-format dump/restore path and destination-refusal safety. It
does not exercise the pinned container wrappers, encryption, an approved off-host
destination, scheduling, retention, a release-specific compatible image rollback
or a real staging/P8.3 operation. Those remain owner-controlled.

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
channel isolation with local transport doubles. Completed P1.4 outcomes belong in
P1.4 evidence. Completed foundation results remain in
P1.2 evidence; authentication results and remaining measurement
limits are in P1.3 evidence. A local measurement is not proof of
the actual Plesk/vServer resource or TLS/proxy setup. P1.6 established the integrated
runtime rehearsal. P2.1's schema4→5 proof remains historical.
The current P3.5 rehearsal upgrades schema 10 to 11, retains earlier task,
execution, readiness and idea provenance, and checks HTTP-authored task and
question comments after process crashes and stack recreation. It restores the pre-upgrade checkpoint
into a new database with the actual previous image/configuration. Run
`pnpm test:runtime` separately. `pnpm test:core`, `pnpm test:execution` and
`pnpm test:questions` verify current task/execution/collaboration behaviour
against actual production HTTP/PostgreSQL. Runtime SQL fixtures prove retention
rather than command behaviour. The earlier P2.2 schema5→6 proof remains historical.
