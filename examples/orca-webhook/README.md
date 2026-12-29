# Orca webhook example (WP16, synthetic)

Test-only synthetic material for the
[Orca webhook recipe](../../docs/ORCA_WEBHOOK_RECIPE.md). Nothing here is a
service, a relay or a credential. `verify.mjs` binds no listener, opens no
socket, sends no request and reads no environment variable; it exercises the
receiver-side verification order with disposable bytes.

Everything is fake. Never fetch the URLs listed in `fixture.json` under
`never_fetch`, and never reuse these identifiers, secrets or URLs anywhere real.

## Files

| File           | Purpose                                                                              |
| -------------- | ------------------------------------------------------------------------------------ |
| `fixture.json` | One synthetic signed `task.ready` delivery, its offline guarantees and eight checks. |
| `verify.mjs`   | The verification function plus the check runner.                                     |

## Run

```sh
pnpm --filter @arkebraid/domain build
node examples/orca-webhook/verify.mjs
```

The build step is required because the runner compares its header against the
built production signer in `packages/domain/dist/webhook-crypto.js` rather than
against a second hand-written implementation.

Expected output is one `PASS` line for the fixture's offline guarantee, one for
the signer comparison, one per fixture check, then
`PASS synthetic signed-ingress checks (10 checks, no listener, no send)`. The
script exits non-zero if the fixture names a host outside the reserved
`example.com` domain, if the helper differs from the production signer, or if
any observed result differs from the fixture's `expect` value, so it is safe to
run in a normal test sweep.

## What the checks cover

| Check                                   | Property under test                                           |
| --------------------------------------- | ------------------------------------------------------------- |
| Fixture stays offline, synthetic hosts  | The fixture names no real host and never listens or forwards. |
| Reproduces the production signer header | The helper models the real signer, not a guess.               |
| Valid signature over the exact bytes    | The happy path of `t + "." + rawBody`.                        |
| One changed byte in the body            | The signature is bound to the exact wire bytes.               |
| Stale timestamp                         | Rejected before the body is parsed.                           |
| Signature made with the wrong secret    | A foreign secret cannot pass.                                 |
| Previous secret inside its grace window | Rotation overlap verifies.                                    |
| Duplicate verified event id             | Dedupe happens after the MAC and before acknowledgement.      |
| Unparseable signature header            | Fails closed without throwing.                                |
| Digest of the wrong length              | Length is validated before any comparison.                    |

## Dedupe is test-only and in-memory

`seen_event_ids` in `fixture.json` is an array that lives for one run of one
process. A real receiver needs a durable set keyed by the MAC-verified
`event_id`, shared by every instance that acknowledges a delivery, because the
outbox retries a delivery after a crash that happened once the receiver had
already accepted it.

`X-ArkeBraid-Delivery-Id` is a transport header. It is not covered by the body
MAC, any caller can set or replay it, and it must not be the only dedupe key.

## Import

`verify.mjs` exports `signRawBody`, `buildSignatureHeader`,
`parseSignatureHeader` and `verifyArkeBraidDelivery`. The last returns
`{ok: true, timestamp, eventId}` or `{ok: false, reason}` where `reason` is one
of `malformed_header`, `clock_unavailable`, `stale_timestamp`,
`signature_mismatch`, `malformed_body`, `missing_event_id` or `duplicate_event`.
Use it only against synthetic bytes; a real receiver must keep its secret in its
own protected configuration and must not accept a secret from this repository.
