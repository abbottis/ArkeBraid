# Human inbox and notification preferences

The workspace Inbox provides explicit read state and independent email and
Telegram preferences. Every active human participant is a potential recipient:
the workspace owner and any `member` who still holds access to the project that
produced the event. External agents use the current task, question and answer
APIs. An answer does not start an agent or invoke any webhook.

This subsystem is human-facing: inbox, email and Telegram. It is separate from
the opt-in outgoing system webhooks that notify external harnesses and workers
about domain events. See [WEBHOOKS_API.md](WEBHOOKS_API.md) for webhook
endpoints, signing, delivery states and the decoupled webhook worker.

## API

All paths are under `/api/v1`. They require the current human session, owner or
`member` with project access, and respond with `Cache-Control: no-store`.
Mutations require the matching Origin and `X-CSRF-Token`. Active bearer
credentials for agents receive `403`.

| Method and path                                     | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /notifications`                                | Own workspace inbox. `state=all` is the default and `state=unread` filters before pagination. `limit` defaults to 25 and has a maximum of 100. Pass the returned opaque `next_cursor` with the same filter to continue. The two task-review events are an explicit projection: an omitted `review` selector returns exactly the legacy events and cursor scope, and only `review=true` also returns review rows the caller still holds authority over. Reminder events are a second independent projection: an omitted `reminders` selector returns exactly the legacy and review scope, and only `reminders=true` also returns reminder rows the caller still holds authority over. |
| `PUT /notifications/{notification_id}/read`         | Takes no body. Returns `{notification}` with the first read timestamp. Repeats return the existing timestamp and unknown or foreign IDs return `404`. A review event is reachable only with `review=true` and a reminder event only with `reminders=true`; without the selector it is indistinguishable from a missing record, so an unchanged legacy parser never receives one.                                                                                                                                                                                                                                                                                                     |
| `GET /notification-preferences`                     | Returns `{channels: {email, telegram}}`. Each channel has `enabled`, `verified` and `version`. An absent stored setting is disabled and unverified at version 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PATCH /notification-preferences/{channel}`         | Takes `{ "enabled": true }` or false with a strong quoted `If-Match`. Use `"0"` for the first save. Returns `{channel, preference}` and a strong ETag. A stale or invalid precondition returns `409 conflict_stale_version`.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /reminder-preferences`                         | Returns `{reminders, version}`: the current human's four opt-in flags (`due_tasks`, `unanswered_questions`, `review_pending`, `stale_progress`). Absent settings are all false at version 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PATCH /reminder-preferences`                       | Takes any subset of the four boolean flags with a strong quoted `If-Match`; use `"0"` for the first save. Omitted flags keep their previous value. Returns `{reminders, version}` and a strong ETag. A stale or invalid precondition returns `409 conflict_stale_version`. No audit payload is created.                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /notification-deliveries`                      | Own workspace delivery ledger. `state` defaults to `all` and accepts one of the five delivery states; `limit` defaults to 100 with maximum 100. Items expose IDs, channel, state, locale, template version, attempt and timing data, never destinations or message bodies.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /notification-deliveries/{delivery_id}/retry` | Takes no body. Explicitly retries one failed or dead-letter obligation after re-checking that the exact captured binding is still the current verified enabled owner destination. Other channels are independent. On success it returns `{delivery}` for the same obligation, queues it as pending, resets the bounded attempt counter and clears the error while preserving the captured locale, template revision, payload snapshot and notification link. A missing or changed binding returns `409 notification_binding_unavailable`; the action is attributed in the activity log. Repeating a retry against an already pending obligation returns `404`.                       |

## Owner delivery ledger interface

Settings renders the owner-only delivery card below notification preferences.
It localises titles, filters, states and actions in en/de/es/fr, loads through
the same trusted session/CSRF contract and shows loading, empty, error and
pending/retry states. Failed and dead-letter rows offer Retry; the row changes
state only after the server response confirms it. A single in-flight request
blocks duplicate clicks and prevents a stale filter/list response from
overwriting a newer retry result. The card never displays destinations,
credentials or message bodies.

Operational guidance for safe retry, dead-letter and rebinding decisions is in
the [operations runbook](operations-runbook.md).

The list returns `{notifications, returned, next_cursor}`. Items contain the
event, project ID and display name, task/question IDs as applicable, creation
time and a nullable read time. Question and assignment details load through
the ordinary protected routes. The list and link navigation leave read state
unchanged. Marking an item read neither answers a question nor moves an
external delivery.

## Events and recipient resolution

Question creation, reopening and reassignment notify the current eligible
human addressee. An answer or new answer revision notifies the eligible human
requester. Task creation with a direct assignment and a change to a new
assignee notify the eligible human assignee. Unchanged assignments and
self-notifications create no records. A task assigned to an agent remains
available through the agent's normal task reads.

Two further events belong to the opt-in human task review (see
[REVIEW_API.md](REVIEW_API.md)). `task_review_requested` notifies the current
human reviewers of the project — the workspace owner and human maintainers
with write access — inside the submission transaction, excluding the
submitter. `task_review_decided` notifies the human submitter of the outcome.
Neither payload carries the criterion text, the submitted result or a reason;
only the ordinary immutable snapshot is captured. Review rows stay out of the
default inbox projection and of the default read marker: both require an
explicit `review=true`. Reads re-check the live project ACL before any
projection, so a demoted maintainer or removed member loses a pending review
notification immediately, and the outbox re-checks the same authority before a
review request is handed to a provider.

The inbox record and any delivery obligations commit in the same transaction
as the source change. Each independently enabled and verified channel gets
one pending obligation with the recipient locale, template version and binding
identity at creation. An inbox item still exists when zero channels qualify.
Opening a link requires an ordinary login and current project scope. The
inbox payload omits authored task/question content and recipient destinations.

Four system reminders are opt-in per human and never attributed to a person.
`task_due_reminder` reports an open task still assigned to the recipient and
due on or before the recipient's local date; `question_unanswered_reminder`
reports an open question still addressed to them; `task_review_pending_reminder`
reports a live pending review of another principal's submission that the
recipient currently has authority to review;
`task_progress_stale_reminder` reports an active claim on an in-progress task
whose saved progress (or, before any progress, acquisition) is at least seven
24-hour days old with no pending review. A reminder is emitted once per
recipient, kind, subject and local date. Its inbox item carries the truthful system
provenance, the lowest useful source reference (task or question) and the
ordinary read state; it never implies a human author, a claim identity or
process state. Reminder rows are returned only with `reminders=true` and are
re-read against the live project ACL before any projection. Delivery is still
inbox-only unless the recipient independently opted in and holds a current
verified, enabled, already authorized matching binding for that channel.

## Reminder delivery scope

Reminder obligations are revalidated twice without weakening the existing
binding or recipient checks. At claim time and again at the pre-provider
fence the outbox repeats the current scope: an active human recipient whose
current project authority still permits the reminder (write access unless
owner for due and question reminders; owner or write maintainer for review
and stale-progress reminders), an active project, the recipient's current
opt-in flag, the captured occurrence and its exact captured source. A due or
question reminder is suppressed when the source is reassigned, finished,
trashed or the question is answered or its linked task is gone; a review
reminder requires the same project, the live pending pointer and the captured
request revision, while the live task ETag may legitimately advance; a stale
reminder is suppressed unless the same active claim is still older than the
seven 24-hour-day threshold with no pending review. A binding denial already present
is preserved as the terminal reason instead of being replaced. A suppressed
reminder is dead-lettered with a typed internal reason (`reminder_optout`,
`reminder_recipient_inactive`, `reminder_project_inactive` or
`reminder_source_ineligible`) and never reaches a provider; errors and
ledger rows never expose source content, message bodies or destinations.
Provider starts remain the cancellation boundary and no recall is promised.
An explicit manual retry repeats the same live scope recheck before it can
revive a terminal obligation.

## Trusted binding setup

Destinations are private. The browser reports whether each channel has a
verified binding and can opt in or out. The HTTP API accepts only the opt-in
choice. A trusted operator can attest an already verified mailbox or an
already verified private Telegram chat through the packaged local command.
Provide the workspace ID, the protected database configuration and the single
destination line on protected standard input.

```sh
pnpm notification:admin bind-verified email < "$ARK_EMAIL_DESTINATION_FILE"
pnpm notification:admin bind-verified telegram < "$ARK_TELEGRAM_CHAT_FILE"
pnpm notification:admin unbind telegram
```

In the runtime image, use `node apps/server/dist/notifications/admin-cli.js`
with the same arguments. Attestation stores the binding identity and time.
A repeated attestation of the same destination is idempotent. Changing or
unbinding a destination invalidates the previous identity. Enabling a channel
does not itself verify a destination. The CLI records operator attestation
based on prior verification. The transport packages add email verification and
private bot-chat binding flows.

## Delivery execution, retries and recovery

The durable outbox worker claims each pending obligation in a short PostgreSQL
transaction under an expiring lease and a per-attempt token. The claim commits before any transport call; provider calls
never hold database locks. A claim resolves the captured binding against the
current verified, enabled owner channel immediately before dispatch. Legacy
null-binding rows carry no attestation and are marked `dead_letter`; they are
never sent or retried. Past inbox events are not backfilled when a channel is
enabled.

States are `pending`, `processing`, `sent`, `failed` and `dead_letter`. Bounds:
8 attempts, exponential backoff from 30 seconds capped at 24 hours, and a
5-minute lease. A crash leaves `processing` fenced until lease expiry, then a
worker reclaims it. Completion and failure updates are fenced by delivery ID,
state and lease token, so a stale owner cannot overwrite a newer outcome.
Transport acceptance followed by a crash is at-least-once and may duplicate on
reclaim. A job is eligible when its retry time has arrived and its channel
has a configured transport. Waiting for either condition consumes no attempt.
Reminder jobs additionally carry the scope rechecks above; a reminder that
is suppressed after a claim is dead-lettered before any transport call.
An expired lease at the attempt limit leaves a visible failed job. Each channel
has independent state and failures. Changing or unbinding a destination during
a live claim marks that obligation `dead_letter` with reason
`binding_changed`; it is never redirected to the new destination. Human read
state and agent execution are unchanged by delivery processing. Provider
acceptance means only that the transport accepted the message for the exact
captured destination; it is not a recipient read receipt. Inbox read markers
are a separate human feature.

### SMTP transport

The worker registers exactly one email transport and only when every `SMTP_*`
value is present, validated and protected. A partial block fails startup; it
never falls back to an open relay or implicit insecure settings. `secure=true`
is implicit TLS, `requireTLS=true` with `secure=false` is STARTTLS, and
certificate verification stays enabled unless explicitly disabled. Connection,
greeting and socket waits are bounded, file/URL access is disabled in the
renderer, and debug/logger output remains off by default. `SMTP_DEBUG` and
`SMTP_LOGGER` are development-only: production always keeps them off even if
they are set, because enabling them would write message bodies and the SMTP
dialogue (including AUTH) to the logs. Their syntax is still validated, so a
misspelled boolean fails startup rather than being silently ignored.

Each obligation stores the captured payload, locale and template version at
creation. The worker renders localized plain text and escaped HTML from that
immutable snapshot on every attempt, so retries cannot observe later project,
task or author renames. Links point at authenticated project/task/question
routes or the private inbox; they carry no content or credential. Provider
acceptance counts as success only for the single intended mailbox captured at
binding; any rejection, extra acceptance or different address is a transport
failure and is retried under the existing lease/backoff rules. Notifications
never trigger agent execution.

Only the destination previously verified through the owner's trusted binding
is sendable. The browser-supplied address is an attestation input, never an
authority: rebinding, unbinding or disabling the channel dead-letters an
in-flight job instead of redirecting it. `pnpm test:outbox` uses deterministic
local transport doubles.

### Telegram transport

The worker registers exactly one Telegram transport and only when both
`TELEGRAM_BOT_TOKEN` and a valid `APP_ORIGIN` are present with a bounded,
valid `TELEGRAM_TIMEOUT_MS`; any other partial or malformed block fails startup.
The bot token is validated locally, never logged and never echoed in an error.

Only the chat id captured from the owner's verified binding is sendable. The
transport posts one short HTML message through an injected fetch boundary to
the official HTTPS Bot API with `link_preview_options: {is_disabled: true}`.
Provider acceptance counts as success only when the returned message is in a
private chat whose id equals the captured destination; a different chat,
group/private mismatch, rejected HTTP status or malformed response is a
structured transport failure and follows the outbox retry and dead-letter rules.
There are no retries inside the transport, no token-bearing URLs in logs, and email
and Telegram failures remain independent. With no channel configured the
worker runs in idle mode.

Owner-operated chat verification uses a one-shot bounded local flow: an
interactive `verify-telegram` admin command generates a fresh high-entropy
`/start <code>` challenge only on the local terminal, then anchors a fresh
`getUpdates` offset with one successful scan and announces the challenge only
after that anchor. Later ordinary batches are scanned for the exact fresh
private-chat message whose sender id equals the chat id; a matched reply
advances the acknowledged offset in order, while a stale, forwarded, group or
bot-authored message is rejected rather than silently retried. This avoids the
race where the challenge is shown before the scan and a fast reply arrives in
the first batch used only to anchor the offset.
An ordinary acknowledged `offset` confirms and removes earlier inbox updates;
the flow does not call `drop_pending_updates`, delete a webhook, retain a
persistent listener, expose an inbound webhook, mutate a queue or write through
an unauthenticated endpoint. The operator uses a dedicated bot.

For setup and operations, see the [notification runbook](operations-runbook.md).
