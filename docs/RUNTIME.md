# Runtime, upgrade and recovery

## Stack and health

Follow the [README setup](../README.md) with the pinned toolchain.
`.env.example` provides local development values. Use protected configuration
with an HTTPS origin, secure cookies and a generated session secret for a real
deployment.

```bash
docker compose --env-file .env.example config --quiet
docker compose --env-file .env.example up --build --detach --wait
curl http://127.0.0.1:3000/health/live
curl http://127.0.0.1:3000/health/ready
docker compose --env-file .env.example ps
```

App and worker share `ARKEBRAID_IMAGE` (default `arkebraid:local`), run as
non-root `node`, have read-only root filesystems and mount no Docker socket.
The app binds to port 3000 on host loopback by default. When changing
`ARKEBRAID_PORT`, update `APP_ORIGIN` to match the browser-facing address.
The worker and PostgreSQL publish no ports. PostgreSQL uses the named
`postgres-data` volume.

The app applies ordered, locked and checksummed migrations before listening.
Set `DATABASE_MIGRATION_MODE=separate` to apply migrations with a separate
identity and let the app verify the resulting ledger. See
[database privileges](DATABASE_PRIVILEGES.md). Startup never creates owner
credentials automatically.

| Signal                                                   | Meaning                                                                                                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| App `/health/live`                                       | Process liveness independent of PostgreSQL                                                                                                |
| App `/health/ready`                                      | PostgreSQL is reachable and the migration ledger matches. Returns HTTP 503 during an outage or schema mismatch.                           |
| Worker `127.0.0.1:3001/health/live` inside its container | Private liveness with an `idle_lifecycle` or `outbox_transport` scope. Provider acceptance and database readiness are outside this probe. |
| PostgreSQL `pg_isready`                                  | The database accepts connections.                                                                                                         |

The default worker remains idle without database or provider credentials. Use the
[notification setup](operations-runbook.md#setup-and-binding-in-the-protected-runtime)
to enable email or Telegram.

## Stop and restart

All services use `restart: unless-stopped`. Docker restarts an unexpected
exit, while an explicit stop stays stopped. A failed health probe marks a
container unhealthy. It does not trigger a restart on its own.

```bash
# Keep containers and data.
docker compose --env-file .env.example stop
# Recreate containers while keeping the same named volume.
docker compose --env-file .env.example down
docker compose --env-file .env.example up --detach --no-build --wait
```

Keep the same Compose project name and protected configuration for each
operation. `down --volumes` deletes the database volume. Keep the signing secret
and browser-facing origin stable across normal restarts. Back up the Compose
and secret configuration separately from the database.

The worker waits for in-flight dispatch up to its configured transport bound
plus a cleanup margin. If you increase transport timeouts, increase the
Compose worker's `stop_grace_period` to cover that bound and cleanup. The SMTP
bound is the sum of its connection, greeting and socket timeouts. For Telegram,
use its request timeout. When both are enabled, use the larger bound.

## Images and schema compatibility

Retain the immutable image, the matching Compose configuration and its secrets
for each version you deploy. Older images can require a different health probe,
environment or schema. Test the actual candidate and rollback image against
disposable data before an upgrade.

1. Stop app and worker before a pre-upgrade checkpoint. Leave PostgreSQL
   available for the [backup helper](DATABASE.md#backup-and-isolated-restore).
2. Save the private checkpoint and its matching configuration. Copy them to
   protected storage off the host.
3. Deploy the candidate and apply its migrations. Confirm app readiness and key
   workflows before accepting traffic again.
4. If the previous image rejects the new ledger, restore the checkpoint into a
   separate database and use the matching previous image/configuration. Keep the
   changed source database until recovery is accepted.

Migrations are forward-only. Never edit applied migrations or delete ledger
entries to force an older image to start. A checkpoint restore can reintroduce
old credential and revocation state. Reconcile revocations and invalidate restored
sessions before exposing the service. Run only one live copy of a workspace to
avoid duplicate notification delivery. See the [backup schedule and recovery
checks](operations-runbook.md#schedule-and-verify-backups).

## Upgrade rehearsal fixture

Run `pnpm test:runtime` with Docker and a free loopback port. The public
`schema-15-test-baseline` tag contains the source used to build the older image.
The test pins the fixture commit and fetches the tag when its object is missing.
It starts both images in a disposable Compose project, verifies the migration
prefix, exercises process and database recovery, and checks that the old image
rejects the upgraded schema. It then verifies recovery against a distinct
database restored from the pre-upgrade checkpoint.

`pnpm test:outbox` exercises binding rechecks, independent channel failures,
lease recovery and fenced completion using separate disposable data and local
transport doubles. These checks cover application behavior. To validate a
deployment, exercise the actual image, configuration and restore procedure in
your target environment with a dedicated mailbox or bot chat.

## Optional runtime variables

These variables are opt-in and unset in the default Compose configuration. Each
one stays in protected environment configuration; never commit real values.

| Variable                | Used by        | Purpose                                                                                                                                                                                                |
| ----------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WEBHOOK_SECRET_KEY`    | App and worker | Enables webhook signing and delivery. Requires at least 32 bytes or 64 hex characters. The worker validates it independently, so a present but invalid value fails startup instead of silently idling. |
| `GITHUB_READONLY_TOKEN` | App            | Optional read-only GitHub token for pull request and commit link synchronization. Without it, GitHub rate limits apply.                                                                                |
| `MFA_SECRET_KEY`        | App            | Encrypts TOTP MFA secrets and recovery codes. Requires at least 32 bytes or 64 hex characters.                                                                                                         |
| `OIDC_ISSUER_URL`       | App            | Optional OIDC issuer base URL. OIDC stays disabled while unset; issuer and client ID must be configured together, and production requires HTTPS.                                                       |
| `OIDC_CLIENT_ID`        | App            | Confidential OIDC client identifier registered at the issuer. Never logged or exposed to anonymous callers.                                                                                            |
| `OIDC_CLIENT_SECRET`    | App            | Confidential OIDC client secret for the issuer. Keep it in protected configuration; never log, print or commit it.                                                                                     |
| `OIDC_REDIRECT_URI`     | App            | Exact redirect URI registered with the issuer. Defaults to the deployment origin when unset.                                                                                                           |
| `ARKEBRAID_MCP_PROFILE` | MCP adapter    | Optional tool profile: `core`, `planning` or `full` (the default). Selects the tool surface the adapter registers.                                                                                     |

See [authentication](AUTHENTICATION.md) for OIDC and MFA recovery details,
[webhooks](WEBHOOKS_API.md) for webhook operation, and
[notifications](operations-runbook.md#setup-and-binding-in-the-protected-runtime)
for the worker transports.
