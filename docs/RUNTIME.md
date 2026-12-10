# Local runtime, upgrade and recovery (P1.6–P2.3)

P1.6 established the local Stage 1 runtime and compatible image/configuration
rollback proof. P2.1 introduced a real task-schema upgrade; P2.2 added execution
claims/results. P2.3 advances the rehearsal for durable questions, answers,
progress and notification obligations. These local checks do not establish Plesk/vServer compatibility;
P1.7 inspects the actual host/proxy/TLS/secrets/resources and P8 completes
production hardening and recovery.

## Stack and health

Use the pinned toolchain and [README](../README.md) setup. `.env.example` holds
public local-development examples; protected configuration is required for real
use.

```bash
docker compose --env-file .env.example config --quiet
docker compose --env-file .env.example up --build --detach --wait
curl http://127.0.0.1:3000/health/live
curl http://127.0.0.1:3000/health/ready
docker compose --env-file .env.example ps
```

App and worker share `ARKEBRAID_IMAGE` (default `arkebraid:p2.3`), run as
non-root `node`, have read-only roots and no Docker socket. The default stack
supplies the app with database and session configuration and runs the worker in
idle mode. Deployments that enable a transport supply the worker's database and
origin settings separately. The app binds to host loopback port 3000 by default
(configurable with ARKEBRAID_PORT). The worker and PostgreSQL publish no ports.
PostgreSQL runs as `postgres` and retains its named `postgres-data` volume.
Normal startup applies ordered locked/checksummed migrations and never creates
owner credentials automatically. Both processes validate `NODE_ENV` against
`development`, `test` and `production`. The worker keeps SMTP
protocol and content logging off in production.

Set `DATABASE_MIGRATION_MODE=separate` to apply migrations with the database
owner before app startup. The runtime verifies the migration ledger using
read-only privileges. See [database privileges](DATABASE_PRIVILEGES.md).

| Signal                                                   | Meaning                                                                                                                                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App `/health/live`                                       | Process liveness independent of PostgreSQL                                                                                                                                                   |
| App `/health/ready`                                      | Reachable PostgreSQL and exact expected migration ledger; 503 during outage/drift                                                                                                            |
| Worker `127.0.0.1:3001/health/live` inside its container | Private lifecycle liveness; scope is `idle_lifecycle` with no transport or `outbox_transport` when either the SMTP or Telegram block is fully configured. It never claims delivery readiness |
| Compose probes                                           | App readiness, worker liveness and PostgreSQL pg_isready, bounded by their probe timeouts                                                                                                    |

The worker accepts bounded GET/HEAD liveness requests and runs its outbox
engine when either a complete, validated SMTP block or Telegram block plus
`DATABASE_URL`/`APP_ORIGIN` is supplied. P5.2 implements claims, leases,
retries and fenced completion; P5.3 registers the SMTP/Nodemailer transport and
P5.4 the Telegram transport, both from immutable captured payloads. With no
transport configured the deployed worker keeps idle lifecycle behavior and has
no database/session credentials. No worker port is proxied or published.

## Stop and restart

All three services use `restart: unless-stopped`. Docker restarts an unexpected
process exit; an explicit stop stays stopped. A failed health probe marks a
container unhealthy and does not itself trigger a restart. Initial
`depends_on: service_healthy` orders app startup, without restarting the app
whenever PostgreSQL stops or recovers.

```bash
# Keep containers and data:
docker compose --env-file .env.example stop
# Recreate containers while keeping the same named volume:
docker compose --env-file .env.example down
docker compose --env-file .env.example up --detach --no-build --wait
```

A normal shutdown must retain the database volume. `down --volumes` deletes it
and is used only by isolated disposable test cleanup. Keep the same project name
and protected configuration; APP_ORIGIN, cookie settings and the signing secret
also affect browser continuity. A database archive does not contain external
Compose configuration or the signing secret.

Container init delivers signals. Worker stop awaits bounded health-listener
cleanup; repeated stop calls share the same cleanup. The test proves clean idle
SIGTERM within the ten-second grace period. Some request/database/migration
limits are longer; complete in-flight draining remains deployment work. Restart
proof uses the same container ID, a higher restart count, a later start time and
a healthy response; a PID may be reused.

## Images and schema compatibility

Retain each trusted immutable image with its matching Compose and protected
configuration. An old worker may lack a newer probe. Changing only the image
selector in the current Compose file cannot establish configuration or schema
compatibility.

The current driver builds the actual merged P7.2 source at
`628498cd942f091eba9da7fd4f1a2d78f8d03079` with its own Dockerfile, lockfile,
Compose and environment example. It also builds the candidate, records different
immutable image IDs and switches app/worker with private image-ID overrides,
`pull_policy: never` and `--no-build --no-deps`. It does not relabel a current
image as a fictitious previous release.

That previous source has fifteen migrations. The candidate applies the
sixteenth entry `0015_project_saved_views`. The original manifest entries,
SQL and snapshots must
remain byte-identical; unreviewed further migrations fail the rehearsal. Source
rebuild compatibility does not imply byte-identical image reproducibility.
Retain trusted immutable release images for actual operations.

The older app intentionally rejects the newer ledger, even for additive SQL.
Image rollback alone therefore cannot run the old app against schema 16. Do not
delete ledger entries, edit applied migrations or silently drop new tables to
force startup. P1.6's earlier same-schema compatible-image evidence remains
historical in P1.6 evidence.

## Real upgrade and checkpoint recovery

The current rehearsal covers the following operations.

1. Build actual previous/candidate images and verify the reviewed migration prefix.
2. Start a clean previous-release Compose stack with schema 15.
3. Provision private metadata/credentials through the packaged CLIs, insert
   project, task, active and completed claim, result, collaboration and idea fixtures with SQL,
   exercise old-runtime login and profile/project reads, and save a project view
   plus task and question comments through production HTTP.
4. Stop old app/worker and create a private complete non-overwriting checkpoint.
5. Start the candidate and apply schema 15 to 16. Verify prior hierarchy,
   readiness, claims/results, collaboration, sessions, linked idea provenance,
   comments, project views and the migration prefix. Verify inbox read state,
   channel preferences, pending delivery obligations and the new empty personal saved-view table. Mark an entry read and save an independent
   notification preference through production HTTP.
6. Verify candidate users, roots, ports, image IDs and worker secret separation.
7. Prove clean idle stop, explicit-stop persistence and manual start.
8. Crash the actual app process and prove automatic durable recovery.
9. Crash the actual worker process and recover its private liveness.
10. Stop/start PostgreSQL: readiness fails/recovers while liveness remains available.
11. Recreate the whole stack without deleting its volume. Retain all 27 business tables,
    including the explicit read marker, channel preference, delivery lease/attempt
    columns and prior rows.
12. Prove the actual old image rejects the schema 16 source without changing it.
13. Restore the pre-upgrade archive into a new schema 15 database, retaining the
    changed source database and refusing existing restore destinations.
14. Start the actual old image/config against that restored database and verify
    recovered schema/data/session/profile/project/static delivery.

The checkpoint is taken before the upgrade while application writers are stopped.
The source retains schema 16, inbox and channel preferences, the saved view,
comments, its idea and linked task, dependencies,
blocker history, hierarchy, execution, collaboration and channel obligations,
plus result/counter state and a deliberate later fixture edit. Recovery targets a separate database; there is no in-place SQL downgrade.
Released task/command behaviour is covered separately by `pnpm test:core` and
`pnpm test:execution` and `pnpm test:questions`; runtime task/claim/completion and
collaboration/notification rows are explicit SQL retention fixtures.
See the P5.2 evidence and the
historical P5.1 receipt.

The [backup/restore helpers](DATABASE.md#backup-and-isolated-restore) use the
pinned PostgreSQL clients, owner-only archives and a new-database transaction.
Failed restores clean up only their own new destination. Verify schema/data and
intended credentials before selecting a restored database, and keep the changed
source until recovery is accepted. Trust the archive source: dumps contain SQL.

The private fixture retains its signing secret solely to prove continuity. Real
restoration can reinstate old credential/revocation state: invalidate restored
sessions and reconcile token/credential revocations before exposing the service.
Do not run the restored database as a second live copy. Dumps include credential
hashes and session/CSRF data. Cluster roles, protected external configuration,
encryption, off-host storage, scheduling and retention remain operational work.

### Development-host rollback drill and acceptance boundary

`pnpm test:runtime` remains the authoritative integrated rehearsal: it builds the
actual previous and candidate images, applies schema 15 to 16, proves the old
image rejects the newer ledger, restores a pre-upgrade archive into a new
schema-15 database, refuses a second restore into that destination, and runs the
matching old image/config against the restored database. CI runs it on every
pull request and on pushes to `main`/`feat/**`.

This host has no Docker daemon, so the raw backup/restore operations were also
exercised independently with the account-private PostgreSQL 18 tooling and a
private temporary Unix socket. The bounded drill
`docs/evidence/p8.2/drill.sh` proves one custom-format
`pg_dump` and one transactional `pg_restore` between separate synthetic databases,
verifies the restored migration ledger and representative project/task/audit rows,
and proves that a restore into an existing disposable destination is refused
without modifying it. Exact transcript:
`docs/evidence/p8.2/drill-output.txt`.

Acceptance boundary: the synthetic drill establishes the forward-only ledger and
the dump/restore/refusal semantics. It does not prove a release-specific
compatible image rollback, a staging rehearsal or a real P8.2/P8.3 operation;
those require P8.1 deployment hardening, the actual release images/config and
owner-controlled staging.

## Repeat and interpret

```bash
pnpm test:runtime
# Maintainer-only public non-secret receipt refresh:
pnpm test:runtime --capture-evidence
```

The driver needs the previous Git commit, Docker and a free loopback port. CI
fetches history; the driver can fetch the exact baseline if absent. Its random
private Compose project, new volume, temporary old-image tag, source archive and
database backup are removed without touching manual projects. Test drivers
explicitly select the candidate image instead of inheriting an unrelated image
selector.

Previous snapshots cover all 26 business tables, full project rows and counters,
and the migration ledger. Candidate snapshots include all 27 tables.
The cross-schema comparison uses the 26 shared tables and verifies the new
`project_saved_views` table separately. Normalised continuity
comparisons omit request-driven rate counters and session-cookie bookkeeping.
Raw checkpoint/restore and unchanged-source comparisons keep complete data. Receipt hashes never contain credentials or raw snapshot rows.

## P5.2 outbox integration rehearsal

`pnpm test:outbox` builds the candidate image, starts its own disposable
PostgreSQL Compose project and applies the migrated schema. Deterministic SQL
fixtures cover enabled/verified current bindings, legacy null bindings, missing,
disabled and wrong-destination rows, non-owner recipients and an expired lease.
Compiled worker fixtures exercise claim fencing, pre-call binding rechecks,
transport rejection, crash-after-claim reclaim, crash-after-acceptance, a
live destination change (never redirected) and two concurrent lease winners.
All provider calls use local transport doubles; no SMTP/Telegram call is made.
The suite creates and removes only its own project/volume and fails hard on
Docker absence unless `ARKEBRAID_OUTBOX_ALLOW_NO_DOCKER=1` records a skip.

Current executed outcomes belong in the P5.2 evidence.

## P5.3 email transport rehearsal

Migration `0014_notification_delivery_payload` adds one nullable `jsonb`
column to `notification_deliveries`. Existing P5.2 fixtures that insert explicit
column lists keep working: their payload is null, the P5.3 renderer then falls
back to the localized event summary with an inbox link. A real retry after a
future project/author rename is only stable for obligations written by this
milestone or later; older rows remain deliverable through that documented
fallback.

The SMTP acceptance path is proven here only with deterministic local
transport doubles (rendered bytes, single-mailbox acceptance and rejection,
timeout/error mapping). The Docker-dependent end-to-end outbox/runtime
rehearsals remain for the GitHub milestone check; no live provider is called
from this branch.

No Docker-daemon restart,
host reboot, production deployment or notification send is performed. Future
schema changes require another deliberate baseline/compatibility/recovery update.

## Upgrade rehearsal fixture

The runtime suite compares the current build with a source fixture carrying
schema 15. The public `schema-15-test-baseline` tag contains the files needed
to build and run that older application in a disposable Compose project.
The test pins the fixture commit and fetches the tag from ArkeBraid only when
the object is missing. This also supports shallow clones and contributor
forks. The rehearsal checks the migration prefix, boots both versions, and
exercises upgrade and recovery with synthetic test data.

The fixture exists for compatibility testing. Run the current release for
your workspace.
