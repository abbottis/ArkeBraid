# Outgoing webhooks

ArkeBraid can notify external harnesses and workers about domain events through
opt-in HTTPS webhooks. An endpoint belongs to the workspace or to one project
and subscribes to a set of event types. Webhooks are a purely event-driven
notification signal: ArkeBraid delivers a signed HTTP request and never starts,
drives or waits for a process on the receiver side.

Human-facing delivery (workspace inbox, email, Telegram) is a separate
subsystem; see [NOTIFICATIONS_API.md](NOTIFICATIONS_API.md).

## Event types

Events are enqueued inside the source mutation's transaction, so endpoint
visibility and delivery creation commit atomically. Every delivery payload is a
JSON object with this envelope:

```json
{
  "event_id": "uuid",
  "event_type": "task.created",
  "occurred_at": "2026-01-01T00:00:00.000Z",
  "workspace_id": "uuid",
  "project_id": "uuid-or-null",
  "data": {}
}
```

| Event type          | `data` fields                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `task.created`      | `task_id`, `number`, `lifecycle`, `origin_idea_id`                                                         |
| `task.ready`        | `task_id`, `number`, plus `unblocked_by_task_id` or `unblocked_by_question_id` when a dependency opened it |
| `task.claimed`      | `task_id`, `generation`, `assignee_id`                                                                     |
| `task.released`     | `task_id`, `generation`                                                                                    |
| `task.handed_off`   | `task_id`, `generation`, `progress_id`, `question_id`, `released`                                          |
| `task.completed`    | `task_id`, `generation`, `mode`                                                                            |
| `question.created`  | `question_id`, `task_id`, `blocking`, `addressee_id`                                                       |
| `question.answered` | `question_id`, `task_id`, `answer_revision`                                                                |
| `question.reopened` | `question_id`, `task_id`                                                                                   |
| `idea.converted`    | `idea_id`, `task_id`, `task_number`                                                                        |
| `webhook.ping`      | `ping: true`, `endpoint_id` (synthetic ping queued by the ping route)                                      |

A workspace-scoped endpoint (`project_id: null`) receives every workspace event.
A project-scoped endpoint receives the events of that project. Disabled
endpoints receive nothing; their queued deliveries are dead-lettered.

## Authentication and routes

All paths are under `/api/v1`. Every route is owner-only: it requires a live
human owner session, and agent bearer credentials receive `403`. Responses are
`Cache-Control: no-store`. Cookie-authenticated mutations additionally require
the exact `Origin` and `X-CSRF-Token`; the domain layer re-checks the live owner
session and, for project-scoped endpoints, current project write access inside
the write transaction.

Without `WEBHOOK_SECRET_KEY` the signing subsystem is unconfigured. Mutations
that need a signing key fail closed with `503 webhook_not_configured`; the read
routes still answer and report `configured: false`.

| Method and path                                | Behaviour                                                                                                                                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /webhooks`                                | List workspace endpoints, optionally filtered by `project_id`. Returns `{configured, endpoints, returned}`; secret ciphertexts are never returned.                                                                                                                       |
| `POST /webhooks`                               | `Idempotency-Key` and CSRF required. Creates an endpoint and returns `{endpoint, secret}` with the signing secret disclosed exactly once. `201` with `Location`, `ETag` and `Idempotency-Replayed`. Body limit 16384 bytes.                                              |
| `PATCH /webhooks/{webhook_id}`                 | Strong quoted `If-Match` and CSRF required. Updates `name`, `url`, `event_types` or `enabled`; returns the endpoint with a fresh `ETag`. Enabling an endpoint fails closed with `503 webhook_not_configured` when the key is absent.                                     |
| `DELETE /webhooks/{webhook_id}`                | Strong quoted `If-Match`, `Idempotency-Key` and CSRF required. Deletes the endpoint and all of its deliveries; returns the deleted endpoint (or the stored replay result).                                                                                               |
| `POST /webhooks/{webhook_id}/rotate-secret`    | Strong quoted `If-Match`, `Idempotency-Key` and CSRF required. Stores a new secret, returns it once, and keeps the previous secret valid for a 24-hour dual-signing window.                                                                                              |
| `POST /webhooks/{webhook_id}/ping`             | `Idempotency-Key` and CSRF required. Queues one synthetic `webhook.ping` delivery to that endpoint and returns `{delivery}`.                                                                                                                                             |
| `GET /webhook-deliveries`                      | Owner-only delivery ledger. Filters: `endpoint_id`, `state` (`all` default), `event_type`; `limit` defaults to 50 with a maximum of 100. Returns `{configured, deliveries, returned}`; payloads and secrets are never exposed.                                           |
| `POST /webhook-deliveries/{delivery_id}/retry` | CSRF required. Requeues one `failed` or `dead_letter` delivery on an enabled endpoint as `pending`, resets its attempt counter, clears the lease and error fields, and returns `{delivery}`. Other states, a missing endpoint or a disabled endpoint return `404`/`409`. |

## Signature and delivery headers

Each endpoint has its own signing secret, generated by ArkeBraid and returned
only at creation or rotation. The server-side `WEBHOOK_SECRET_KEY` encrypts
those secrets at rest; it is not the delivery signing key. A delivery is an
HTTPS `POST` with `Content-Type: application/json; charset=utf-8` and:

| Header                      | Value                                                                          |
| --------------------------- | ------------------------------------------------------------------------------ |
| `X-ArkeBraid-Event`         | Event type, for example `task.completed`.                                      |
| `X-ArkeBraid-Delivery-Id`   | Delivery UUID; stable across retries.                                          |
| `Idempotency-Key`           | Delivery idempotency UUID; stable across retries.                              |
| `X-ArkeBraid-Signature-256` | `t=<unix-seconds>,v1=<hmac_sha256_hex>`; during rotation also `,v0=<old-hmac>` |

The signature is computed over the ASCII string `t + "." + rawBody`, where
`rawBody` is the exact request body bytes. `v1` uses the current endpoint
secret; `v0` is added for 24 hours after a rotation so the receiver can verify
with either secret. Any `2xx` response marks the delivery `sent`; redirects are
rejected and other statuses are transport failures.

Receiver verification example:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifySignature(header, rawBody, secret) {
  const parts = new Map(header.split(',').map((part) => part.split('=')));
  const timestamp = parts.get('t');
  const provided = parts.get('v1') ?? parts.get('v0');
  if (timestamp === undefined || provided === undefined) return false;
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
```

## Security and worker lifecycle

**At rest.** Endpoint secrets are encrypted with AES-256-GCM under the
server-side key and stored as `v1:<iv>:<tag>:<ciphertext>` (base64url, 12-byte
IV, 16-byte tag). A 64-character hex key is used directly; any other passphrase
of at least 32 bytes is stretched with SHA-256 so the cipher always receives 32
bytes. Only the non-secret `secret_prefix` is returned for identification.

**Transport.** Every send parses an absolute HTTPS URL without userinfo,
fragments, whitespace or control characters, resolves the hostname exactly once,
pins the first allowed address for that single request, and verifies TLS against
the original hostname. Redirects are never followed and no connection agent is
reused. Private, loopback, link-local, multicast, reserved and documentation
ranges are blocked (IPv4-mapped IPv6 is reduced to its IPv4 form first), which
prevents SSRF and DNS-rebinding/TOCTOU; loopback is allowed only when
`WEBHOOK_ALLOW_LOOPBACK=true`. The default timeout is 10 seconds
(`WEBHOOK_TIMEOUT_MS`, 1000-60000).

**Worker.** The webhook outbox runner is independent of the notification
transports. Either subsystem can run without the other, and each idles when its
own configuration is absent; the worker process stays up while at least one
subsystem is active. A present but invalid webhook configuration fails startup
instead of silently idling. The runner claims due deliveries in a short
transaction under an expiring lease and a per-attempt token, renews the lease
during the call, and fences every post-call update by delivery ID, state and
lease token.

**Retries.** Delivery is at-least-once: a crash after the receiver accepted a
request can produce one duplicate. Bounds are 8 attempts, exponential backoff
from 30 seconds capped at 24 hours, and a 5-minute lease. `ssrf_blocked` and
disabled endpoints go straight to `dead_letter`; other transport errors are
retried. Delivery states are `pending`, `processing`, `sent`, `failed` and
`dead_letter`. A crash leaves `processing` fenced until lease expiry, after
which a worker reclaims it under a fresh token.

Operational configuration (`WEBHOOK_SECRET_KEY`, `WEBHOOK_TIMEOUT_MS`, the
Compose worker and its independent idle mode) is documented in the
[operations runbook](operations-runbook.md).
