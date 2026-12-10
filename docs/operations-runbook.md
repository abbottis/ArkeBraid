# ArkeBraid operations runbook

This runbook covers the owner notification delivery operations added in P5.2–P5.5:
trusted channel binding, worker health and restart, safe manual retry, dead-letter
and rebinding decisions, and the difference between provider acceptance and a
recipient actually reading a message.

It is an operator guide, not deployment evidence. Nothing here was validated
against a live SMTP provider, Telegram bot or production host. Deployment,
live credentials and target-host checks remain gated by P1.7 and explicit owner
authorisation.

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

1. Run the app, worker and PostgreSQL through the protected Compose stack with
   a complete `.env`. Secrets stay in the protected environment; never commit
   them and never paste them into tickets or chat.

   The base `docker-compose.yml` deliberately passes no worker environment:
   Docker Compose does not inject `.env` values into a service unless the
   Compose file references them. Complete SMTP/Telegram values in `.env`
   therefore do not reach the worker container, which stays idle. To enable a
   transport, supply a protected, non-committed Compose override containing the
   worker `environment:` block (or `env_file:`), and invoke both files, for
   example:

   ```sh
   docker compose -f docker-compose.yml -f /protected/docker-compose.outbox.yml \
     --env-file .env up --build --detach --wait
   ```

   The override is part of protected configuration and follows the same rule as
   `.env`: never commit it. Without it the worker keeps the idle lifecycle even
   though the host `.env` is complete.

2. Configure transports only as complete validated blocks:
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_ADDRESS`,
     plus TLS/timeouts as needed. A partial block fails startup instead of
     falling back to an open relay or insecure defaults.
   - `TELEGRAM_BOT_TOKEN`, valid `APP_ORIGIN` and bounded `TELEGRAM_TIMEOUT_MS`.
     A partial or malformed block fails startup. The token is never logged.
   - With neither block configured the worker keeps the P5.2 idle lifecycle and
     obligations remain pending. This is a supported configuration, not a fault.
3. Establish each binding through the trusted admin path:
   - Email: the mailbox owner confirms control of the exact address out of
     band, then record the attestation with
     ```sh
     pnpm notification:admin bind-verified email < "$ARK_EMAIL_DESTINATION_FILE"
     ```
   - Telegram: on a protected terminal run the dedicated bot's interactive
     `pnpm notification:verify-telegram` flow. The one-shot challenge/offset flow
     completes locally and the command records the attestation itself through
     the same trusted owner-admin binding write used by `bind-verified`; it
     needs a TTY and prints `{ ok: true }` on success. Use
     `pnpm notification:admin bind-verified telegram <
"$ARK_TELEGRAM_CHAT_FILE"` only for a chat already verified out of band
     (a preverified destination) where the interactive challenge must not be
     repeated.

   In the runtime image use
   `node apps/server/dist/notifications/admin-cli.js ...` with the workspace ID
   and protected database configuration in the environment. For
   `bind-verified`, provide the single destination line on protected standard
   input; `verify-telegram` reads the workspace/database configuration from the
   environment and takes no destination argument. These commands record
   operator attestation of an out-of-band check; they do not prove live
   provider deliverability.

4. Enabling a channel in Settings is separate from verification. The channel
   must be enabled and have the captured binding before the worker will send.
5. Keep the UI free of destination edits. Owners opt in/out; operators attest.

## Worker health and restart

- App liveness/readiness: `/health/live` and `/health/ready`. Readiness includes
  PostgreSQL reachability and the exact expected migration ledger.
- Worker liveness is `127.0.0.1:3001/health/live` inside its container. Its
  scope is `idle_lifecycle` when neither the SMTP nor Telegram block is
  configured, and `outbox_transport` when either configured transport block is
  fully configured. It never claims that a provider accepted or a recipient read
  anything.
- All Compose services use `restart: unless-stopped`. An unexpected process exit
  restarts; an explicit stop stays stopped. A failed health probe alone does not
  trigger a restart.
- Stop order matters during maintenance: stop writers first, then take a
  checkpoint, upgrade, migrate, start PostgreSQL and verify readiness, then
  start app and worker. See [RUNTIME.md](RUNTIME.md) for the checked upgrade and
  checkpoint recovery procedure.
- After any restart, obligations left `processing` stay fenced until their
  5-minute lease expires; a later worker reclaims them under a fresh attempt
  token. Do not manually rewrite delivery rows to “fix” a stuck job; use the
  documented restart and reclaim path or an explicit manual retry where the
  binding is unchanged.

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

## Evidence and limits

- Automated regression evidence uses deterministic provider doubles and a
  disposable PostgreSQL fixture. It proves independent channel failure,
  captured-locale survival across retry, fenced completion, reclaim and the
  owner API/browser retry behaviour.
- It does not prove live provider acceptance, DNS/TLS reputation, deliverability,
  Telegram privacy configuration or any production deployment.
- Live acceptance and deliverability must be verified by the owner against a
  dedicated test mailbox/bot chat in the protected runtime before production
  reliance. Target-host feasibility, production secrets and rollout remain
  gated by P1.7 and an explicit deployment decision.

See P5.5 evidence, [NOTIFICATIONS_API.md](NOTIFICATIONS_API.md)
and [RUNTIME.md](RUNTIME.md).
