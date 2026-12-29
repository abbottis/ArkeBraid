# Orca webhook recipe (WP16)

Status: **proposed recipe, not activated.** This document describes how one
signed ArkeBraid `task.ready` delivery can reach an Orca bot through an
operator-owned raw-body gate. It claims no runtime, no Orca activation, no
tested end-to-end bot behaviour and no native Orca verification of the
ArkeBraid signature. Nothing here starts a service, sends a request, installs a
helper or grants authority. External activation stays pending until the
conditional prerequisite below is met and separately reviewed.

Reconciled against ArkeBraid source at `2ea09a31613d9874075dd84009cd3af2c463a304`
and the pinned Orca connector contract at revision
`f672d2bebe16af3f567dcbcfa20e8c2304b3fda3`.

## Scope and authority

| Concern                             | Owner                                   |
| ----------------------------------- | --------------------------------------- |
| Task state, readiness, claim fence  | ArkeBraid                               |
| Bot sessions, workers, run caps     | Orca                                    |
| Pull requests, review, merge        | Git host                                |
| Secret custody, forwarding decision | The operator who owns the raw-body gate |

ArkeBraid remains the only authority for what a task is and who may claim it.
An Orca call never creates, claims, completes or approves work by itself, and a
pull request never implies that work was claimed.

## The trigger ArkeBraid can send

`task.ready` is an ordinary workspace event in the
[outgoing webhook contract](WEBHOOKS_API.md#event-types). One event has one
stable `event_id`; every matching endpoint receives its own delivery row.

```json
{
  "event_id": "uuid, stable for one event across endpoints",
  "event_type": "task.ready",
  "occurred_at": "2026-01-01T00:00:00.000Z",
  "workspace_id": "uuid",
  "project_id": "uuid",
  "data": { "task_id": "uuid", "number": 3 }
}
```

Nine transitions across seven emission sites reach
`enqueueTaskReadyIfEligible` or `enqueueWebhookEvent`:

| Transition                               | Site                                                    | `data`                                        |
| ---------------------------------------- | ------------------------------------------------------- | --------------------------------------------- |
| Task created                             | `packages/domain/src/core.ts:923`                       | `{task_id, number}`                           |
| Scheduled or recurring task materialised | `packages/domain/src/core.ts:923`                       | `{task_id, number}`                           |
| Idea converted                           | `packages/domain/src/ideas.ts:512` → `core.ts:923`      | `{task_id, number}`                           |
| Task instantiated from a template        | `packages/domain/src/templates.ts:1128` (after `:1025`) | `{task_id, number}`                           |
| Task reopened                            | `packages/domain/src/execution.ts:827`                  | `{task_id, number}`                           |
| Dependency removed                       | `packages/domain/src/dependencies.ts:337`               | `{task_id, number}`                           |
| Manual blocker cleared                   | `packages/domain/src/dependencies.ts:456`               | `{task_id, number}`                           |
| Dependent unblocked by a completion      | `packages/domain/src/execution-store.ts:261`            | `{task_id, number, unblocked_by_task_id}`     |
| Blocking question answered               | `packages/domain/src/questions.ts:672`                  | `{task_id, number, unblocked_by_question_id}` |

Creation, scheduled materialisation and idea conversion reach
`enqueueTaskReadyIfEligible` from the shared insert path
(`packages/domain/src/core.ts:923`) and emit the bare `{task_id, number}` shape.
Template instantiation is not that path: it materialises every row first with
readiness deferred (`packages/domain/src/templates.ts:1025` calls `insertTask`
with `deferReady`), then enqueues each materialised task only after the whole
graph and its dependencies exist (`emitDeferredReady`,
`packages/domain/src/templates.ts:1128`, called from `templates.ts:1181` and
`templates.ts:1260`). The payload is still the bare `{task_id, number}`, but it
is enqueued after separate materialisation, so a template that materialises
nothing emits no `task.ready` at all. Idea conversion additionally emits
`idea.converted` (`packages/domain/src/ideas.ts:524`) with
`{idea_id, task_id, task_number}`, which is a different event type and is not
`task.ready`. `unblocked_by_task_id` appears only on the completion path and
`unblocked_by_question_id` only on the blocking-question path; the
dependency-removed, blocker-cleared, reopened and converted transitions never
carry either.

The event is **structural**: it means the task is now a ready leaf. It is not
emitted by assignment, by a read or pull of the ready queue, or by a change of
review policy, and it is not a promise that a claim will succeed. It is
suppressed while the project is not active and while the task is trashed, is not
`open`, has a live claim, has children, or still has a blocking question, a
blocking prerequisite or a manual blocker. A missing event never means the task
is unavailable; read the task instead.

## The signed ingress boundary

Every delivery is an HTTPS `POST` with `Content-Type: application/json;
charset=utf-8`, `X-ArkeBraid-Event`, `X-ArkeBraid-Delivery-Id`, a stable
`Idempotency-Key` and:

```
X-ArkeBraid-Signature-256: t=<unix-seconds>,v1=<hex hmac-sha256>
```

**Only message authentication codes travel in that header.** The endpoint
secret itself is never sent: ArkeBraid returns it exactly once at endpoint
creation and again at rotation, and the operator provisions it out of band to
the gate. During the 24-hour rotation window the header also carries
`,v0=<hex hmac-sha256 under the previous secret>`, so a receiver verifies with
whichever secret matches.

The signed bytes are `t + "." + rawBody`, where `rawBody` is the exact body as
received. The MAC covers the timestamp and the body and **nothing else**: no
delivery header is signed, so `X-ArkeBraid-Event`, `X-ArkeBraid-Delivery-Id` and
`Idempotency-Key` are unauthenticated transport metadata. A receiver must, in
this order:

1. Reject a `t` outside the accepted clock skew before touching the body.
2. Recompute the HMAC over `t + "." + rawBody` with the current secret, then the
   previous secret while it is inside its grace window.
3. Compare both digests with `timingSafeEqual` and reject on a length mismatch.
4. Only then parse JSON.
5. Dedupe on the parsed `event_id`, then acknowledge.

Hash the received bytes, not a re-serialised object: `.update(t + ".")` followed
by `.update(rawBodyBuffer)` keeps the length and encoding exact. Verifying the
parsed object, or comparing digests with `===`, breaks this contract. The
verified helper in [`examples/orca-webhook`](../examples/orca-webhook/README.md)
shows the order; it binds no listener, forwards nothing and is checked against
the production signer.

## Conditional prerequisite: an operator-owned raw-body gate

Orca's documented caller authentication is its own key, not the ArkeBraid
signature. A hook is called at `<base>/hooks/<hookId>` with the key as a
`Bearer` token, or at `<base>/hooks/<hookId>/<key>`. Orca also supports a fixed
adapter list — `standard`, `github`, `sentry`, `linear`, `pagerduty`, `stripe` —
with a pasted or generated secret, and a hook without an adapter is key-only;
`lastCall.signatureValid` records the result of an adapter check.

Two facts keep a native ArkeBraid check unproven:

- ArkeBraid is not one of Orca's adapters, so no documented Orca path verifies
  `X-ArkeBraid-Signature-256` over `t + "." + rawBody`.
- Orca stores a call as an envelope of `receivedAt`, `contentType`, `headers`,
  `body` and `truncated`, and keeps every header **except credential, signature,
  cookie and proxy-added ones**. An ArkeBraid signature header would not survive
  into that envelope even if the payload did.

Both facts are read from the pinned upstream connector contract at revision
`f672d2bebe16af3f567dcbcfa20e8c2304b3fda3`:
`cloud/packages/connector-contract/src/webhook-names.ts` (adapter list, hook URL
forms, `lastCall.signatureValid`), `webhook-envelope.ts` (envelope fields,
`maxBodyBytes`, `maxHeaderValueLength`) and `webhook-routes.ts`. The readback is
kept in the private evidence directory for this task; where the live Orca
documentation and that revision disagree, the revision is what this recipe
claims.

The prerequisite is therefore concrete: **an existing operator-owned gate that
verifies the raw body and timestamp before forwarding**, or no external
activation. This recipe adds no relay, dispatcher or ArkeBraid component that
performs that check, and it does not treat an Orca key as proof of ArkeBraid
origin. A keyed URL alone means anyone holding it can start the automation.

## What crosses the boundary

Orca Cloud, its connectors and the bot's app and model boundaries mean only the
minimum non-secret trigger data should cross. Forward the smallest projection
that lets the callee act:

```json
{ "event_id": "uuid", "event_type": "task.ready", "task_id": "uuid" }
```

Do not forward `workspace_id`, `project_id`, `number`, `occurred_at`, the
`unblocked_by_*` details, task titles, authors or any task body. The callee
resolves `task_id` with its own credential, so that id is a reference, not a
capability. No secret, token or credential is ever forwarded.

## ArkeBraid endpoint settings

| Setting                  | Value                                                           |
| ------------------------ | --------------------------------------------------------------- |
| Endpoint URL             | The operator gate's absolute HTTPS URL, no userinfo or fragment |
| Event types              | `task.ready` only                                               |
| Scope                    | Workspace-wide, or one project                                  |
| `WEBHOOK_SECRET_KEY`     | A 32-byte hex key or a passphrase of at least 32 bytes          |
| `WEBHOOK_TIMEOUT_MS`     | Default `10000`, bounded to 1000–60000                          |
| `WEBHOOK_ALLOW_LOOPBACK` | `false` outside a disposable fixture                            |

The endpoint secret is disclosed exactly once at creation
(`POST /api/v1/webhooks`, which takes `Idempotency-Key` and CSRF but no
`If-Match`, because it creates the row) and again at rotation
(`POST /api/v1/webhooks/{webhook_id}/rotate-secret`, which additionally takes a
current strong quoted `If-Match`). Both are owner-session routes and neither is
reachable with an agent token. Provision that value to the gate out of band and
record only its `secret_prefix`.

## Orca bot setup (documented, not executed here)

The steps below follow the Orca connector documentation. They were **not
executed** for this recipe, and no Orca account, bot or hook was created.

```sh
# 1. In the Orca bot's settings, add a webhook and copy its URL and key.
#    The key is shown once; treat it like a password.
#    Documented forms:  <base>/hooks/<hookId>          (Authorization: Bearer <key>)
#                       <base>/hooks/<hookId>/<key>
#
# 2. Point the ArkeBraid endpoint at the operator gate, never at Orca directly.
#    ArkeBraid sends exactly these headers and no others: Content-Type,
#    Content-Length, User-Agent (ArkeBraid-Webhook/1.0), X-ArkeBraid-Event,
#    X-ArkeBraid-Delivery-Id, Idempotency-Key and X-ArkeBraid-Signature-256.
#    It sends no Authorization header and no other credential, and it refuses a
#    destination URL that carries credentials, so this leg is authenticated by
#    the MAC alone plus whatever network control the operator owns.
#
# 3. Optional hardening on the Orca side: set an adapter secret and require the
#    fixed adapter Orca can verify, or rotate the key and let the overlap expire.
```

### Conditional: a synthetic call to the Orca hook (template only)

Nothing here was executed. This is the one call the operator can make **after**
their durable verifier has verified `X-ArkeBraid-Signature-256` over the
original raw ArkeBraid body. The gate then forwards only the projection from
[What crosses the boundary](#what-crosses-the-boundary) — `event_id`,
`event_type` and `task_id` — so `workspace_id`, `project_id`, `occurred_at` and
`number` never cross. This is a transport check only: it proves nothing about
ArkeBraid delivery and it is not native ArkeBraid HMAC support.

```sh
# Prerequisite: the durable verifier has verified the MAC over the original raw
# body, and this file holds the derived minimal projection. Synthetic values
# only; this recipe makes no live request and echoes no secret.
projection_file=/run/secrets/orca-webhook-projection.json  # exactly:
#   {"event_id":"<uuid>","event_type":"task.ready","task_id":"<uuid>"}
key_file=/run/secrets/orca-webhook-key                     # Orca's own hook key
orca_key=$(cat "${key_file}")                              # shell variable, never echoed

{
  printf 'url = "https://example.com/hooks/<hookId>"\n'
  printf 'header = "Authorization: Bearer %s"\n' "${orca_key}"
  printf 'header = "Content-Type: application/json"\n'
  printf 'data-binary = "@%s"\n' "${projection_file}"
} | curl --silent --show-error --config -
```

The key travels in a shell variable and reaches curl on standard input, so it
appears in no `ps` output and no shell history, and in no log **provided shell
tracing and verbose output are off**: `set -x`, `bash -x` or `curl -v` prints the
very `printf` lines above, so run the template untraced. The pinned Orca form is
`<base>/hooks/<hookId>` with the key as the Bearer token; `--config -` needs
curl 7.55.0 or later.

`200` is an **HTTP receipt**, not execution. The JSON body carries
`{callId, status}`, and `status` is one of `queued`, `duplicate`, `ignored` or
`paused`; that field is Orca's own accounting and no value of it is a run, a
claim or a task change. Any non-`2xx` response is an **HTTP transport failure**:
acceptance was **not confirmed**, and a remote commit may still have happened
before the failure surfaced — the same duplicate case as the retry section
above. So retry or dead-letter as the gate decides, and reconcile on the
MAC-verified `event_id` rather than on the response. Neither outcome is evidence
about the task.

Orca bounds that matter for the design: a call body is at most 1 MiB, a hook is
rate-limited per rolling hour, and rotation raises `keyGeneration` while
`previousKeyExpiresAt` states when the overlap ends. A caller's `200` is the
receipt described above; none of its `status` values means the run is done.

## Delivery success is not execution success

| Layer      | Evidence                                                         | Meaning                                    |
| ---------- | ---------------------------------------------------------------- | ------------------------------------------ |
| Delivery   | `2xx` from the receiver                                          | The bytes arrived; nothing more.           |
| Acceptance | `{callId, status}` in `queued`, `ignored`, `duplicate`, `paused` | Orca recorded the call, not a run.         |
| Execution  | A claim generation held by a named identity                      | One actor currently owns the work.         |
| Completion | `POST /tasks/{task_id}/complete` accepted                        | The result is stored and the task is done. |
| Review     | A human `review/accept` by a different principal                 | The work is accepted.                      |

## Idempotency, dedupe and retry

ArkeBraid gives at-least-once delivery, not exactly-once. One event has one
stable `event_id`, shared by every matching endpoint. Each endpoint gets its own
delivery id and `Idempotency-Key`, both stable across retries of that delivery.
The outbox claims due rows under a lease and a per-attempt token, renews the
lease during the call and fences every post-call update by delivery id, state
and lease token. The domain defaults are 8 attempts with a 30-second base
backoff capped at 24 hours; a disabled endpoint and a blocked destination
dead-letter immediately without a retry.

A crash after the receiver accepted can duplicate one delivery. Orca likewise
counts refused, over-budget and duplicate requests together and reports a
`duplicate` receipt status, which is coarse accounting rather than a stable
event contract.

The MAC covers only `t + "." + rawBody`. It does not cover any delivery header,
so `X-ArkeBraid-Event`, `X-ArkeBraid-Delivery-Id` and `Idempotency-Key` are
unauthenticated and a caller can set, drop or replay any of them. None of them
may be the sole durable dedupe authority: dedupe on the MAC-verified `event_id`
(plus the endpoint, when one gate serves several) and keep the set durable
across restarts. The example's set is in memory and test-only.

A failed or dead-lettered delivery can be requeued by its owner with
`POST /api/v1/webhook-deliveries/{delivery_id}/retry`, which resets the attempt
counter and clears the lease and error fields. Recovery is per delivery; there
is no automatic replay of a whole project.

## Read, then claim

A webhook is a hint, never a grant. The callee reads the current task and
claims it through the existing versioned scoped route under its own named
agent identity:

1. `GET /api/v1/tasks/{task_id}` with the agent's bearer credential.
2. `POST /api/v1/tasks/{task_id}/claim` with `{}` (or
   `{acknowledged_handoff_id}`), a current strong quoted `If-Match` and a fresh
   `Idempotency-Key`.
3. Confirm the claim: the response is the task itself with a new `ETag`, so
   compare `active_claim.generation` in that response with the generation you
   will send on every later command. A response without a matching
   `active_claim` is not a claim.
4. If the claim fails because another actor holds the generation, or because
   the task is no longer eligible, stop. A lost claim stops the work; it does
   not queue a retry and it does not fall back to an owner session.

Readiness alone never reserves work, and `GET /api/v1/tasks/ready` reserves
nothing either. The claim is the only point at which work is owned.

## Supported result, artifact, handoff and review commands

Every command below is a `POST /api/v1/tasks/{task_id}/…` write that requires
project write access (`task:write`, or `maintain` for the two human review
decisions), a current strong quoted `If-Match` carrying the task's current
version, and a fresh `Idempotency-Key`. The claim-scoped commands additionally
carry the live claim `generation` in the body; the two reference routes do not.
Every route answers `200` with a new `ETag` **except**
`POST /tasks/{task_id}/references`, which answers `201` with `Location` and
`Idempotency-Replayed` and no `ETag`. Read the returned `ETag` and send that
same value on the next write; a reference write does not change the task
version, so the `ETag` you already hold stays current after one.

| Purpose                | Route and body                                                               | Who                                                      |
| ---------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------- |
| Read progress          | `GET /tasks/{task_id}/progress` — a read, not a command                      | project read                                             |
| Store a result         | `POST /tasks/{task_id}/results` `{generation, result}`                       | current claim holder                                     |
| Hand off               | `POST /tasks/{task_id}/handoff` `{generation, note, release, receipt}`       | current claim holder                                     |
| Link a pull request    | see the reference shape below                                                | project write, no generation                             |
| Link an HTTPS artifact | same route, an HTTPS `kind` and `url`                                        | project write, no generation                             |
| Direct completion      | `POST /tasks/{task_id}/complete` `{mode:"claimed", generation, result}`      | current claim holder                                     |
| Submit for review      | `POST /tasks/{task_id}/review/submit` `{mode:"claimed", generation, result}` | current claim holder, in a `review`-policy project       |
| Accept a review        | `POST /tasks/{task_id}/review/accept` `{request_id, reason?}`                | workspace owner or human `maintainer`, not the submitter |
| Request changes        | `POST /tasks/{task_id}/review/changes` `{request_id, reason}`                | workspace owner or human `maintainer`, not the submitter |

Concrete shapes, copied from the contracts:

```jsonc
// Handoff receipt — the supported structured receipt.
{ "generation": "<uuid>", "note": "Handing off the open question.",
  "release": true,
  "receipt": { "summary": "Draft is ready for review.",
               "open_items": ["Confirm the target date."],
               "blockers": [],
               "suggested_next_actor_id": null } }

// Pull-request reference.
{ "kind": "pull_request", "ref": "abbotttest/arkebraid-example#12",
  "title": "Example change", "progress_id": null }

// Direct completion.
{ "mode": "claimed", "generation": "<uuid>", "result": "Merged and verified." }
```

The reference body is a strict object: unknown fields are rejected. `kind` is
one of six values — `pull_request`, `commit` and `ci_run` are GitHub kinds and
take `ref` **or** `url`; `document_url`, `report_url` and `generic_reference`
are HTTPS kinds and take `url`, and `ref` is refused for them. `title`
defaults to `""`, `label`, `revision`, `commit` and `version` to `null`,
`source` to `"user"`, and `progress_id` to `null`; a non-null `progress_id`
must be a progress row of that same task, or the write fails with `not_found`.
A GitHub `ref` is normalised against the project's repository, and a `kind`
that does not match the resolved link fails with `validation_failed`.

A direct completion closes the generation and stores the result as a `result`
progress entry. A review submission closes the claim without completing, opens
one immutable pending request and leaves the task `in_progress` with no active
claim, so it stays out of the ready queue and dependents stay blocked. A
pending handoff instead closes the generation, keeps the task claimable and
records the receipt as a durable `handoff` progress entry carrying
`handoff_receipt`, readable with `GET /api/v1/tasks/{task_id}/progress`; it is
not held in memory or in the gate.

Review acceptance and change requests are human-only: both routes run under the
project `maintain` authority, which is the workspace owner session or a human
member holding the `maintainer` project role. They require a live human session
(`current.proof.kind === 'session'`), refuse a principal that is the requester
or the submitter even across two tokens of the same principal, and both are
excluded from MCP. `review/submit` is the exception: it is available to an agent
token as the MCP tool `submit_task_review`. No webhook, agent token or Orca run
can replace a human decision, and where the project policy requires review,
human review remains required. `reason` is optional on `accept` and required
non-blank on `changes`.

## Failure and outage handling

| Condition                          | ArkeBraid behaviour                                       |
| ---------------------------------- | --------------------------------------------------------- |
| Receiver returns `3xx`             | Rejected without following the redirect.                  |
| Receiver returns another non-`2xx` | `transport_rejected`, retried while attempts remain.      |
| Receiver stalls                    | `transport_timeout` after the configured timeout.         |
| Destination blocked or malformed   | `ssrf_blocked` or parse failure; dead-letter, no retry.   |
| Endpoint disabled                  | Queued deliveries dead-letter immediately.                |
| Attempts exhausted                 | `failed`; the owner may requeue one delivery.             |
| Orca `409` or `410` on `start`     | That run already holds the grant, or the call is settled. |

The Orca side keeps its own coarse accounting: refused, over-budget and
duplicate requests of one minute are counted together
(`cloud/packages/connector-contract/src/webhook-routes.ts` at the pinned
revision), which is why a `duplicate` receipt status is not a stable event
contract and must not be used as the dedupe authority.

## Verification performed for this recipe

This slice is documentation plus a synthetic example. It ran no Orca request, no
Docker, no listener and no external send. What actually ran, on Node 26.13.1
with the pinned toolchain:

- `packages/domain/src/webhooks.test.ts` — signature with and without a previous
  secret, key parsing and stretching, fail-closed secret decryption, `200` to
  `sent`, immediate SSRF dead-letter, retry scheduling, exhaustion.
- `apps/worker/src/webhook-transport.test.ts` — blocked address ranges, blocking
  before a socket opens, single-answer resolution and pinning, the signed `POST`
  with its required headers, redirect rejection, bounded diagnostic snippets,
  stalled-response timeout.
- `packages/domain/src/templates.test.ts` — exactly one `task.ready` event with
  the bare `{task_id, number}` payload on the template path.
- `packages/contracts/src/webhooks.test.ts` — the supported event-type list.
- `examples/orca-webhook/verify.mjs` — ten synthetic checks. It first proves
  the fixture declares no listener, no forwarding and only the reserved
  synthetic `example.com` hosts, then builds the header from the exact wire
  bytes and compares it byte for byte with the built production signer in
  `packages/domain/dist/webhook-crypto.js`, then exercises the verifier: one
  changed body byte, a stale timestamp, a wrong secret, the rotation overlap, a
  duplicate verified `event_id`, a malformed header and a digest of the wrong
  length. The dedupe set in that runner is an in-memory array held for one run
  and is labelled test-only; a real receiver needs a durable set shared by every
  acknowledging instance.

Result: 68 tests passed across those four test files, and the synthetic runner
passed its ten checks. The Docker-backed outbox suite (`pnpm test:outbox`) and
every Orca-side behaviour remain unrun and are recorded as unverified.

### Reconciliation run for this revision

The four files were re-checked against the current source at
`2ea09a31613d9874075dd84009cd3af2c463a304` and the pinned Orca contract at
`f672d2bebe16af3f567dcbcfa20e8c2304b3fda3`. The synthetic runner was executed
again after the reconciliation and passed its ten checks on Node 22.22.1, using
the signer built by the documented `pnpm --filter @arkebraid/domain build`. The
four Vitest files above were not re-run in that pass and remain the evidence of
the earlier run.

## Boundaries

No Orca activation, no new relay, dispatcher or service, no new authority, no
secret in a document or fixture, and no change to the runtime, the event
contract, the migration set or the deployment. Reconsider activation only with a
proven raw-body gate, its own review and an owner decision.
