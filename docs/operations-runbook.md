# ArkeBraid operations runbook

Use this runbook to configure notification delivery, recover terminal deliveries
and operate backups for a self-hosted workspace.

## Scope and invariants

- Destinations, bindings and credentials are private. The browser ledger shows
  IDs, channel, state, locale, template revision, attempt and timing data only;
  it never receives destinations, bodies or tokens.
- Every ledger read and retry is owner-session authorised with CSRF and Origin
  checks. Agent bearer credentials receive `403`; anonymous requests receive
  `401`.
- A retry targets one terminal (`failed` or `dead_letter`) obligation. The
  first accepted retry transitions that row to pending, resets its bounded
  attempt counter and clears the last error without creating a second delivery
  record. Repeating the retry while the row is already pending returns
  `404 not_found`; it never returns an existing pending row and never creates
  a duplicate obligation.
- Sending is at-least-once. Provider acceptance followed by a crash before the
  completion update can duplicate a message after lease reclaim. There is no
  cross-provider exactly-once guarantee.
- Email and Telegram obligations are independent. One channel's transport
  failure never changes another channel's sent state.

## Setup and binding in the protected runtime

1. Set a production `.env` with the database URL, public HTTPS origin and
   session settings. Protect the file and keep provider credentials out of
   repository history, logs and support tickets.
2. Add the values for each desired transport to the protected `.env`:
   - **Email.** Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`
     and an approved `SMTP_FROM_ADDRESS`. For port 465 use `SMTP_SECURE=true`.
     For port 587 with STARTTLS use `SMTP_SECURE=false` and
     `SMTP_REQUIRE_TLS=true`. Keep certificate verification enabled.
   - **Telegram.** Set the dedicated bot's `TELEGRAM_BOT_TOKEN`.
     `TELEGRAM_TIMEOUT_MS` is optional and defaults to 30000.
   - Leave every variable for an unused channel unset. A partial channel
     configuration fails worker startup. Both transports use `APP_ORIGIN`
     for links back to ArkeBraid.

   Load the [notifications Compose file](../docker-compose.notifications.yml)
   alongside the base file. It passes the selected environment to the worker
   and waits for app readiness. It publishes no worker port and omits the
   session secret. Keep this same pair of Compose files on future deployments
   to retain the transport settings.

   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.notifications.yml config --quiet
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.notifications.yml up --build --detach --wait
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.notifications.yml exec -T worker \
     node -e "fetch('http://127.0.0.1:3001/health/live').then(r => r.json()).then(console.log)"
   ```

   The startup command above builds from source. For a [published image](RELEASE.md#install-a-published-version)
   set `ARKEBRAID_IMAGE` in `.env` and use `up --no-build --detach --wait` instead.

   Expect `outbox_transport` in the worker response when at least one transport
   loaded. The base Compose file alone leaves the worker idle, and inbox
   messages stay available in the app. For automated configuration checks,
   keep `config --quiet` to avoid printing resolved credentials.

3. Establish each binding through the trusted admin path. Set and export
   `WORKSPACE_ID` in the operator shell to the owner workspace UUID.

   For email, confirm control of the exact mailbox out of band. Record the
   attestation from a protected file containing that address on one line.

   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.notifications.yml \
     exec -T -e WORKSPACE_ID app node apps/server/dist/notifications/admin-cli.js \
     bind-verified email < "$ARK_EMAIL_DESTINATION_FILE"
   ```

   For Telegram, open an interactive terminal and use the worker, which
   already has the configured bot token. Follow the printed challenge in a
   private chat with the dedicated bot. On success the command records the
   binding and reports `{ ok: true }`.

   ```sh
   docker compose --env-file .env -f docker-compose.yml -f docker-compose.notifications.yml \
     exec -e WORKSPACE_ID worker node apps/server/dist/notifications/admin-cli.js verify-telegram
   ```

   For a chat verified out of band, the same non-interactive command as
   email also accepts `bind-verified telegram` and the chat ID on protected
   standard input. Binding attests control of a destination. Verify live
   delivery separately.

4. Enabling a channel in Settings is separate from verification. The channel
   must be enabled and have the captured binding before the worker will send.
5. Keep the UI free of destination edits. Owners opt in/out; operators attest.

## MFA and OIDC recovery

If a human principal loses a TOTP device or an SSO binding must be corrected,
use the trusted local auth admin CLI with the deployment's `DATABASE_URL`:

- `pnpm auth:admin reset-mfa` clears that principal's TOTP factor and recovery
  codes so password sign-in works again.
- `pnpm auth:admin unlink-oidc` removes the explicit OIDC binding without
  touching the password account.
- `pnpm auth:admin link-oidc` explicitly binds an issuer and subject pair to an
  existing human principal. OIDC never auto-provisions accounts.

Run these from the protected operator shell against the live database. They do
not read interactive terminal credentials and never print secrets; confirm the
target principal out of band before changing sign-in state.

## Worker health and restart

- App liveness/readiness: `/health/live` and `/health/ready`. Readiness includes
  PostgreSQL reachability and the exact expected migration ledger.
- Worker liveness is `127.0.0.1:3001/health/live` inside its container. Its
  scope is `idle_lifecycle` when neither notifications nor webhooks are
  configured, and `outbox_transport` when at least one subsystem is fully
  configured. It never claims that a provider accepted or a recipient read
  anything.
- All Compose services use `restart: unless-stopped`. An unexpected process exit
  restarts; an explicit stop stays stopped. A failed health probe alone does not
  trigger a restart.
- Stop app and worker before a pre-upgrade checkpoint and leave PostgreSQL
  available for the dump. Start the new worker after the app verifies schema
  readiness. Follow the [upgrade and recovery procedure](RUNTIME.md).
- After any restart, obligations left `processing` stay fenced until their
  lease expires. The default lease is at least five minutes. A later worker
  reclaims the obligation under a fresh attempt token. Use the documented
  restart and reclaim path or an explicit manual retry where the binding is
  unchanged.

## Outgoing webhooks

Outgoing webhooks are opt-in and independent of the human notification
transports. The worker runs the webhook outbox only when `WEBHOOK_SECRET_KEY`
is set; otherwise the webhook subsystem stays idle while notifications may
still run, and vice versa. A present but invalid webhook configuration fails
worker startup instead of silently idling.

- `WEBHOOK_SECRET_KEY` is required for webhook administration and delivery. It
  is either 64 hex characters or any passphrase of at least 32 bytes (stretched
  with SHA-256). It encrypts the per-endpoint signing secrets at rest and is
  never logged. Keep it out of repository history and support tickets. When it
  is unset, webhook mutations fail closed with `503 webhook_not_configured` and
  the read routes report `configured: false`.
- `WEBHOOK_TIMEOUT_MS` bounds one delivery request. It defaults to `10000` and
  must be between `1000` and `60000`. `WEBHOOK_ALLOW_LOOPBACK` defaults to
  `false`; enable it only for local testing so loopback targets are rejected in
  normal operation.
- The [notifications Compose file](../docker-compose.notifications.yml) forwards
  `WEBHOOK_SECRET_KEY` and `WEBHOOK_TIMEOUT_MS` to the worker. Load it together
  with the base Compose file as shown above so webhook settings reach the worker.
- Webhook signing, SSRF protection, delivery states and retry bounds are
  documented in [WEBHOOKS_API.md](WEBHOOKS_API.md).

## Safe retry versus dead-letter and rebinding

Owner UI/API retry rules:

- Only `failed` and `dead_letter` obligations offer Retry.
- Retry re-checks that the exact captured binding is still the current enabled,
  verified owner destination. On success it queues the original obligation and
  preserves its captured locale, template revision, payload snapshot and
  notification link. It resets attempts and clears the error code.
- If the binding is missing, disabled, unverified or changed, retry returns
  `409 notification_binding_unavailable` and changes nothing. The row remains
  visible so the owner can decide what to do.
- The UI confirms every state change from the server response; a delayed or
  rejected response never optimistically marks a row pending, and one in-flight
  request prevents duplicate retries or a stale list overwriting a newer result.
  On success, a row leaves a state-filtered view when its new state no longer
  matches the filter, while the live success notice remains visible.

Operational decision table:

| Situation                                                         | Safe action                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Transient provider rejection, same binding still enabled/verified | Use Retry in Settings. The accepted retry moves that obligation to pending; a repeat while it is already pending returns `404` and creates nothing.                                                                            |
| Binding was unbound, disabled or re-bound                         | Retry is refused with `409`. Do not try to redirect the old obligation; a new source event creates a new obligation with the new binding. Treat old rows as history unless an explicitly authorised recovery procedure exists. |
| Legacy null-binding row                                           | Already `dead_letter`; never sent or retried. History only.                                                                                                                                                                    |
| Provider accepts but recipient has not read                       | Delivery state is `sent`. Acceptance is not a read receipt; absence from the inbox/unread state is not a delivery signal either because read markers belong to the inbox, not the transport.                                   |

Changing a destination while a claim is live marks that obligation
`dead_letter`/`binding_changed`; the worker never redirects it to the new
destination. This is intentional: captured bindings prevent silent retargeting.

## Provider acceptance versus recipient read

- `sent` means the configured provider transport returned an acceptance for the
  exact captured destination: SMTP accepted one intended mailbox; Telegram
  returned a private-chat message whose chat id equals the captured binding.
- It does not mean the recipient opened, read or acted on the message.
- Inbox read markers are a separate human inbox feature and are unaffected by
  delivery processing.
- A legitimate recipient may also miss a message because of spam filtering,
  mailbox rules, bot privacy settings or an incorrect previously attested
  destination. Such conditions are outside the delivery state machine and
  require owner-run live verification.

## Schedule and verify backups

The [backup and restore helpers](DATABASE.md#backup-and-isolated-restore)
create a consistent PostgreSQL archive and restore it transactionally into a
new database. The archive includes private application data. Store it in an
account-private directory and encrypt its off-host copy. Keep the matching
Compose configuration, database administration settings, image version and
secret material in protected storage separately. The database archive does
not include that configuration or cluster roles.

A daily job at 02:15 operator local time with 18 days of retention is one
starting policy. Choose the schedule and expiry window for the amount of data
loss your workspace can tolerate. Run the job as the operator account with
access to the intended Docker project. Give the scheduler the paths for the
pinned Node binary and Docker CLI, set its working directory to the deployment
checkout and configure failure alerts.

For example, use the following as the daily job from that checkout. Replace
the archive path with an absolute path on protected storage. Add the same
Compose project options used to start the deployment if they differ.

```sh
set -eu
umask 077
backup_dir=/srv/arkebraid-backups
mkdir -p "$backup_dir"
container=$(docker compose --env-file .env -f docker-compose.yml ps -q postgres)
node scripts/backup-database.mjs --container "$container" \
  --output "$backup_dir/arkebraid-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Save the job outside the checkout and schedule it with your service manager
or cron. An example crontab entry is `15 2 * * * /bin/sh /srv/ops/arkebraid-backup.sh`.
Ensure the wrapper sets its working directory and tool paths before the
commands above.

After the backup succeeds, replicate it to encrypted off-host storage and
verify the replica. Expire old copies only after a successful backup and
replication. On a Linux host with GNU find, the following lists files eligible
for the example policy. Review the list before changing `-print` to `-delete`
in the scheduled job. Apply the same retention window at the off-host storage
provider.

```sh
find /srv/arkebraid-backups -maxdepth 1 -type f -name 'arkebraid-*.dump' -mtime +17 -print
```

Restore a downloaded, decrypted copy into an isolated PostgreSQL instance and
a fresh database name. Verify the migration ledger and representative projects,
tasks and audit rows with the matching image. Repeat the drill on a fixed
schedule and before major upgrades. If a restore becomes the live database,
reconcile revocations and invalidate restored sessions first. Keep the
original database until recovery is accepted.

For project-level portability without a full database dump, `GET
/api/v1/projects/{project_id}/export` returns a versioned JSON snapshot
(`schema_version: 1`). It can be re-imported with `POST
/api/v1/projects/import` (`create_new`) or `POST
/api/v1/projects/{project_id}/import` (`merge_append_only`); both imports
support a `dry_run` preview and never overwrite existing records. JSON exports
deliberately contain no credentials, API tokens, sessions or notification
bindings.

## Verify delivery

The [outbox integration suite](RUNTIME.md#upgrade-rehearsal-fixture) uses local
provider doubles. Before relying on external delivery, trigger an ordinary
notification to a dedicated test mailbox or bot chat in the target environment.
Check that the ledger shows the correct channel and acceptance state, then
confirm receipt in that destination. See [the notification API](NOTIFICATIONS_API.md)
for delivery and retry behavior.
