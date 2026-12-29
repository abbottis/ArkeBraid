# Eve OpenAPI recipe

How to connect [Eve](https://www.npmjs.com/package/eve) to the ArkeBraid API as a
real OpenAPI connection, with the smallest tool authority that still covers the
task lifecycle. The recipe is verified against a local, loopback-only fixture and
Eve `1.30.0`; it is not a hosted or billable agent configuration.

Everything below runs from the checked-in example in `examples/eve/`, which is
self-contained and deliberately outside the pnpm workspace.

## Pinned inputs

| Input                      | Value                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Eve                        | `1.30.0` (npm pin; the SHA-512-verified tarball is retained in the WP16 evidence record), `ai` `7.1.22`                                   |
| Node.js                    | `26.13.1` (matches `.nvmrc`)                                                                                                              |
| ArkeBraid OpenAPI document | 2,287,712 bytes, SHA-256 `24bec4529c2eadf08d1d0f737f196a7503d0c11fa3d654a04bf677711c081811`, `openapi: 3.1.0`, 145 paths / 190 operations |
| Subset module              | 7 paths / 10 operations, 4 component parameters, 15 component schemas, 198,595 bytes (generated, not committed)                           |
| Exposed to Eve             | exactly the 7 operations in `operations.allow`; the other 3 stay unreachable                                                              |

The document embeds the venue's own origin in `servers[0].url`, so its byte
length stays fixed for a revision (2,287,712 bytes here) while its SHA-256 changes
with the loopback port. Two captures exist for this work — an earlier fixture
origin (`24bec45…`) and the final fixture origin (`e23764c…`, the value recorded in
the generated module's header) — and they differ only in that `servers` entry.
Neither hash is a universal pin: the stable facts are `openapi: 3.1.0`, 145 paths
and 190 operations, plus the seven-operation subset with its transitive `$ref`
closure. A header hash is evidence for the capture that produced that module and
nothing more.

## Why the local stdio adapter is not used

An Eve connection is defined by a spec plus a URL; it has no field for an
existing stdio command. Passing the ArkeBraid MCP adapter's `stdio` transport is
therefore not possible. The supported path is the REST/OpenAPI surface: Eve
discovers the operations from the document and calls them over HTTP, and the
credential is obtained at call time from a private server-side function rather
than being stored in the connector definition.

## Extract the operation subset

`scripts/extract-subset.mjs` reads a saved `/api/v1/openapi.json` and keeps the
seven **paths** the recipe needs, resolving the transitive `$ref` closure so the
generated module is a complete, valid 3.1 document. Those paths declare ten
operations; `operations.allow` exposes only the seven the work needs, so Eve
cannot reach the extra methods (`PATCH`/`DELETE` on the task, the reference list)
even though they are present in the subset:

```sh
set +x   # never trace the request that carries the token
printf 'Authorization: Bearer %s\n' "$ARKEBRAID_API_TOKEN" |
  curl -sS --header @- "$ARKEBRAID_API_URL/api/v1/openapi.json" \
    -o /tmp/arkebraid-openapi.json
node scripts/extract-subset.mjs /tmp/arkebraid-openapi.json
```

The header is supplied on curl's standard input (`--header @-`) so the token never
appears in `argv`, in a shell trace or in a process listing.

The module is **generated output and is gitignored** (`agent/spec/`), so a fresh
checkout runs the generator once before `eve eval`. The generated header records
the source hash, which is the evidence that the pinned subset matches the
document that was tested:

```
{"sourceSha256":"e23764c873e8bc927623304c9c10c6f77e062782a40ae3052319f2518468c204",
 "paths":7,"components":{"parameters":4,"schemas":15},"outputBytes":198595}
```

| Operation                  | Method and path                              | Notes                                                                       |
| -------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `getIdentity`              | `GET /api/v1/me`                             | Confirms which principal the credential resolved to                         |
| `getTask`                  | `GET /api/v1/tasks/{task_id}`                | Returns `version`, `active_claim`, `lifecycle`                              |
| `claimTask`                | `POST /api/v1/tasks/{task_id}/claim`         | Body optional; response is the task with `active_claim.generation`          |
| `saveTaskResult`           | `POST /api/v1/tasks/{task_id}/results`       | Body `{generation, result}`; response `{task, progress}`                    |
| `addTaskArtifactReference` | `POST /api/v1/tasks/{task_id}/references`    | Body `{kind, url, …}`; 201 with the stored reference                        |
| `submitTaskReview`         | `POST /api/v1/tasks/{task_id}/review/submit` | Body `{mode, generation, result}`; direct-mode tasks refuse                 |
| `handoffTask`              | `POST /api/v1/tasks/{task_id}/handoff`       | Body `{generation, note?, release?}`; response `{task, progress, question}` |

Every request body is `application/json`; every response is `application/json`.
Request bodies are nested under `body` in the tool input.

## Define the connection

`agent/connections/arkebraid.ts`:

```ts
import { defineOpenAPIConnection } from 'eve/connections';
import { resolveOrigin } from '../../lib/origin.js';
import { RUN_ID } from '../../lib/run-id.js';
import { arkebraidOpenApi } from '../spec/arkebraid-openapi.js';

// Throws at definition time when the origin is unset or is not the one the
// generated document was captured from — before any token can be handed out.
const origin = resolveOrigin({
  envOrigin: process.env.ARKEBRAID_API_URL,
  documentServers: arkebraidOpenApi.servers,
});

const token = (): string => {
  const value = process.env.ARKEBRAID_API_TOKEN;
  if (value === undefined || value.length === 0) {
    throw new Error('ARKEBRAID_API_TOKEN is not set.');
  }
  return value;
};

export default defineOpenAPIConnection({
  description: 'ArkeBraid /api/v1 surface, limited to the task lifecycle',
  spec: arkebraidOpenApi,
  baseUrl: origin,
  operations: {
    allow: [
      'getIdentity',
      'getTask',
      'claimTask',
      'saveTaskResult',
      'addTaskArtifactReference',
      'submitTaskReview',
      'handoffTask',
    ],
  },
  auth: { getToken: async () => ({ token: token() }) },
  toolCall: {
    providedArguments: {
      'Idempotency-Key': ({ callId }) => `arkebraid-${RUN_ID}-${callId}`,
    },
  },
});
```

Points that are easy to get wrong:

- **`operations.allow` bounds what the model can reach, not what the credential
  may do.** Eve exposes only the listed operations as tools, so the model cannot
  even see the rest of the document. Authority is enforced independently: the
  named ArkeBraid credential and the API's per-route policies decide what a call
  is allowed to do, whatever the connector lists. Keep the list to what the work
  needs — `completeTask` is intentionally absent so this connector never closes a
  task directly, even though the same credential could do so over plain HTTP.
- **`spec` may be the parsed document object**, not only a URL. Inlining the
  subset keeps the connection offline-capable and makes the tested bytes explicit.
- **The origin is mandatory and checked against the capture.** `lib/origin.ts`
  throws when `ARKEBRAID_API_URL` is unset or when it does not equal the generated
  document's `servers[0].url`, and the result is passed as `baseUrl`, so Eve has no
  fallback target at all. The check runs at definition time, before `auth.getToken`
  can attach a token to a request for an unintended venue. The value is validated
  as an HTTP(S) origin first — opaque schemes, userinfo, query and fragment are
  refused, and plain `http` is accepted only for the loopback test — so two invalid
  targets cannot compare equal and no rejected value is repeated in an error.
- **Environment contract.** `ARKEBRAID_API_URL`, `ARKEBRAID_API_TOKEN` and
  `ARKEBRAID_TASK_ID` are required; `ARKEBRAID_PRINCIPAL_ID` is asserted by the
  eval when it is set. The token is read only inside `getToken`, at call time.
- **`auth.getToken` runs server-side at call time.** The token is read from the
  private connection environment and never appears in the definition, the model
  context, a log or the repository. `principalType` defaults to `"app"`, so the
  cached token is shared by all sessions of this connection.
- **`providedArguments` applies to every operation of the connection**, and the
  keys are removed from the model-facing schema. `Idempotency-Key` is safe on
  reads because the API ignores it there, but anything assertion-like must not be
  configured this way.
- **`If-Match` must not be a provided argument.** It changes on every write, so
  the caller supplies it per call.

## Tool call shape

Connection tools are not top-level model tools. Eve exposes them through the
`eve__tool` dispatcher, so a scripted or real model calls:

```json
{
  "name": "eve__tool",
  "input": {
    "name": "arkebraid__claimTask",
    "input": { "task_id": "…", "If-Match": "\"9\"" }
  }
}
```

The recorded `turn.toolCalls` entries are already unwrapped: `name` is the
connection tool name and `input` is the operation input. Assuming a top-level
`arkebraid__…` tool produces `AI_NoSuchToolError` listing the real tool set.

## Contract rules the connector must satisfy

- **Strong quoted version fences.** Every write declares `If-Match` as a required
  header matching `^"[1-9][0-9]{0,9}"$`. Read the task, quote the `version` you
  were just given, write. The recorded fixture task began at version 1, a
  preceding attempt on the same task (whose artifact body failed validation)
  advanced it to 4, and the accepted turn started from live version 4 with
  fences `"4"`, `"5"`, `"6"`, `"7"`, `"7"`; the final read-back showed version 8.
  Every write used a fence taken from a read in the same turn.
- **A fresh version per write.** A single read cannot fence two writes; the
  example re-reads between steps. `saveTaskResult`, the reference and the handoff
  each used a different fence in the same run.
- **Distinct `Idempotency-Key` per write.** Keys are replayed for 24 hours per
  principal, operation and key. Eve's `callId` is unique per session only, and the
  scripted model reuses ids across runs, which surfaces as
  `409 idempotency_conflict` ("The idempotency key was already used for different
  input"). Prefix the key with a per-process nonce (`lib/run-id.ts`) so it stays
  stable for a retry of one call and unique across runs.
- **Artifact references are GitHub or HTTPS only.** The HTTPS kinds are
  `document_url`, `report_url` and `generic_reference`; `ref` is refused for them
  and a non-`https` URL is rejected, so a loopback URL cannot be recorded. The
  example uses `document_url`, the most descriptive kind for a specification
  link, against a reserved TLD, with no `ref`:
  `https://example.invalid/arkebraid-eve-recipe/<run-nonce>/openapi.json`.
- **Uniqueness must be a path segment.** The contract's HTTPS normalization
  returns `null` when the URL carries a search or hash part, so a
  `?run=<nonce>` variant fails with `400 validation_failed` ("Invalid
  request."). Encode the nonce in the path instead.
- **A link is unique per task.** Re-sending the same URL yields
  `409 conflict_link_exists` ("This GitHub link is already attached to the task.").
  This is also the proof that an earlier run persisted: a repeat with an identical
  URL is refused even when the surrounding run is otherwise correct.
- **Optionally bind the reference to a result.** `progress_id` must be a progress
  row of the same task, otherwise `404 not_found`. Passing the `id` from the
  `saveTaskResult` response links the reference to the result it documents, and
  the eval asserts that equality against the returned objects.

## Direct completion versus review mode

A project's review policy is `direct` or `review`. On a `direct` task the claim is
already bound for completion, so `submitTaskReview` in `claimed` mode is refused
with `409 review_not_required` ("This task is not in review mode."). The policy is
owner-only (`setProjectReviewPolicy`), so a connector cannot switch it.

Consequences for the recipe:

- The review call is exercised as an **asserted refusal**, which is the honest
  evidence that the direct/review boundary is enforced.
- The direct counterpart, `completeTask`, is deliberately **not** in
  `operations.allow`. Completing work is a separate authority decision.
- `quick` review mode requires a human session; an agent principal is refused.

## Native acceptance run

The example runs Eve's own harness with a scripted model and the real connection,
so every call is an authentic HTTP request against the API under test:

```sh
cd examples/eve
npm install --no-package-lock --no-audit --no-fund --legacy-peer-deps
node_modules/.bin/eve eval            # EVE_EVAL_DEBUG=<path> dumps every call
```

`package.json` declares the two pinned packages exactly (`eve` `1.30.0`, `ai`
`7.1.22`), so that single command installs the whole dependency set and nothing
rewrites the manifest.

- `mockModel` only scripts the turn sequence (`agent/mock-scenario.ts`); it never
  answers for the server. `eve eval` serves the agent in-process on a random
  `127.0.0.1` port, so the connection is live while the model is deterministic and
  free of provider cost.
- A plain `npm install` can fail against a stale cached packument
  (`ETARGET … @ai-sdk/provider@4.0.43`), hence the flags above; `ai` is an
  explicit dependency because Eve imports it at runtime and peer dependencies are
  not installed.
- The eval asserts the exact call sequence, the five quoted fences, the claim
  generation, the persisted reference fields (`id`, `task_id`, `kind`, `url`,
  `progress_id`) and the review refusal. Substring checks alone were not
  considered sufficient: the reference is verified field by field against the
  object the API returned.

A verified run on a version-1 fixture produced nine calls and 17 passing gates:
`getIdentity (200), getTask (200), claimTask (200), saveTaskResult (200),
addTaskArtifactReference (201), getTask (200), submitTaskReview (409
review_not_required), getTask (200), handoffTask (200)`, with the five write
fences `"4"`, `"5"`, `"6"`, `"7"`, `"7"`.

The stored reference came back with its own `id`, `kind: document_url`,
`provider: https` and a `progress_id` equal to the progress id of the result the
same run saved, and an independent `GET /api/v1/tasks/{task_id}/references`
readback returned exactly that row with `next_cursor: null`. Fixture task,
project and principal identifiers from the run are kept out of this document and
live only in the private evidence record.

## Authority and security limits

- The connector never holds an owner credential. It uses one scoped synthetic
  principal and the operations listed above.
- The token exists only in the private connection environment. It is not read by
  the model, not written to logs, not part of the committed example.
- The documented origin is loopback only. A hosted Preview deployment, a Vercel
  credential or a cloud-registered agent is not part of this recipe and gives no
  evidence for one; a scripted local model is not a hosted agent run.
- Fixtures are disposable: one task, one project, one principal, synthetic
  content, torn down after the run.

## Verification checklist

```sh
cd examples/eve
node scripts/extract-subset.mjs /tmp/arkebraid-openapi.json   # regenerate (ignored output)
node_modules/.bin/eve eval                                    # native acceptance
env -u ARKEBRAID_API_URL node_modules/.bin/eve eval           # exit 1, origin is mandatory
ARKEBRAID_API_URL=http://127.0.0.1:1 node_modules/.bin/eve eval  # exit 1, origin mismatch
npx prettier --check . && npx eslint .                        # repository gates
```

The origin checks abort the eval with exit 1 and make no HTTP request. Validated
cases: `file:///…` and `mailto:…` (`must be an http or https origin`),
`http://192.0.2.10:8080` (`must use https outside the loopback test`),
`http://u:p@127.0.0.1:<port>` (`must not carry userinfo`) and
`http://127.0.0.1:<port>/?x=1` (`must not carry a query or fragment`). The two
baseline failures read `ARKEBRAID_API_URL is not set; the connection refuses to
fall back to the generated document origin.` and `ARKEBRAID_API_URL
"http://127.0.0.1:1" does not match the generated document origin "…"; regenerate
the subset for the intended venue.` A positive case with the matching origin loads
the connection and fails later, on the missing fixture selectors — no origin
error.

`node --check` cannot be used on the authored modules: they are TypeScript with
`.js` import specifiers, and Eve bundles them itself.

- `agent/instructions.md` is required; without it Eve fails with
  `Expected authored instructions at "instructions.md", …`.
- `evals/evals.config.ts` must default-export the `defineEvalConfig` value; a
  named export only fails with `must default-export a defineEvalConfig() value`.
- `examples/eve` is intentionally not a pnpm workspace member and is excluded
  from the release-version check, so it pins Eve independently of the repository
  release cadence.
