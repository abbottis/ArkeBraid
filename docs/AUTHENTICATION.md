# Identity and credentials (P1.3)

P1.3 adds owner authentication and named agent credentials to the database
foundation. Registration is closed. Credential administration runs only through
trusted local commands with database access for setup and recovery; anonymous
and agent HTTP callers have no registration, credential or access administration,
and no audit deletion endpoint. A live human owner browser session may
administer named agents, their token metadata and explicit project grants under
the same Origin/CSRF enforcement as other owner mutations. Agents receive the
HTTPS API token, never database or server access. Project permissions and transactional audit enforcement are implemented in P1.4. The accessible browser login, translated errors and four-language shell are implemented in P1.5; see the [interface guide](INTERFACE.md).

## Runtime configuration

Startup requires `DATABASE_URL`, `APP_ORIGIN` and `SESSION_SECRET`. Migrations run
before listening. The metadata seed is separate and creates no credentials.

| Variable                | Meaning                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_ORIGIN`            | Exact public HTTP(S) origin, without path, query or credentials. HTTPS is required with `NODE_ENV=production`.                                                                                                                 |
| `NODE_ENV`              | Recognized values only: `development`, `test`, `production`. Unset defaults to `development`. An unrecognized value (for example `prod` or `Production`) fails startup instead of silently selecting the relaxed local policy. |
| `SESSION_SECRET`        | Generate a private random secret with at least 32 characters. The public `development-only-` example is rejected in production. Changing it invalidates existing signed cookies.                                               |
| `SESSION_COOKIE_SECURE` | Defaults to `true`; production rejects `false`. Local HTTP development explicitly uses `false`.                                                                                                                                |
| `TRUSTED_PROXIES`       | Empty by default. Explicit IP addresses or restricted IPv4/IPv6 CIDRs only. Set the actual immediate proxy addresses after target-host inspection; never use `true`, `*` or an all-address CIDR.                               |

The Compose example is explicitly local HTTP development. Do not copy its public
development secret into production. Generate the production value outside Git
and keep it in protected environment configuration. Plesk/nginx TLS and forwarded
header behavior must be verified on the real deployment host (P1.7).

Production cookies use `__Host-arkebraid-session`, `Secure`, `HttpOnly`,
`SameSite=Lax`, `Path=/` and no Domain attribute. Local HTTP uses
`arkebraid-session`. Authentication responses use `Cache-Control: no-store`.
Different supplied browser origins are rejected. Forwarded client IP/protocol
headers are ignored unless the connecting proxy is explicitly trusted.

## Owner setup and rotation

Build the workspace or production image, run migrations, then bootstrap the
metadata using [DATABASE.md](DATABASE.md). The fixed initial owner must be an
active human with the owner membership before any credential administration.

The packaged command is `node apps/server/dist/auth/admin-cli.js` in the runtime
image; the development equivalent after `pnpm build` is `pnpm auth:admin`.
Commands read `DATABASE_URL` from their environment. They do not load `.env`
themselves. Compose supplies the container environment.

For example, from a Bash terminal with the local Compose app running:

```bash
read -r -s -p 'Owner password: ' owner_password
printf '\n'
printf '%s\n' "$owner_password" | docker compose exec -T -e OWNER_LOGIN=owner app \
  node apps/server/dist/auth/admin-cli.js provision-owner
unset owner_password
```

Use a protected pipe for the password, as shown above. The command rejects
interactive terminal input before it reads anything, avoiding terminal echo.
Pass the password through standard input and keep it out of command arguments
and the exported environment. The command accepts one optional final line delimiter, rejects
additional lines and invalid UTF-8, and bounds input before decoding. All command
errors are generic JSON on stderr. Passwords are never printed. Setup and rotation
use the same command: rotation increments the credential version and revokes all
existing owner sessions atomically with its audit record. No default password or
automatic account activation exists.

Login names are trimmed and lowercased, then must be 3–128 ASCII characters from
`a-z`, `0-9`, `.`, `_`, `@`, `+`, `-`. Passwords are 15–128 Unicode code points,
up to 512 UTF-8 bytes. Passwords retain spaces and Unicode representation; there
is no trimming, normalization or truncation. Unpaired UTF-16 surrogates reject.

## HTTP authentication

All routes are under `/api/v1`; machine fields and errors are English.

| Method and route                                   | Contract                                                                                                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/csrf`                                   | Creates a short-lived anonymous session and returns `{csrf_token}`. Retain its cookie.                                                                |
| `POST /auth/login`                                 | Strict JSON `{login,password}`, session cookie and `X-CSRF-Token` required. Returns `{principal,csrf_token}` and a rotated cookie/session generation. |
| `GET /me`                                          | Owner session or named agent Bearer token. Returns `{principal:{id,workspace_id,kind,display_name}}`.                                                 |
| `POST /auth/logout`                                | Owner session cookie and the current CSRF token; revokes the session and clears its cookie; HTTP 204.                                                 |
| `GET /agents`                                      | Live human owner session. Lists named agents and returns the canonical API origin.                                                                    |
| `POST /agents`                                     | Live human owner session, CSRF required. Creates a named agent; no token or project grant is implied.                                                 |
| `GET /agents/{agent_id}`                           | Live human owner session. Agent detail with token and project-grant metadata.                                                                         |
| `POST /agents/{agent_id}/tokens`                   | Live human owner session, CSRF required. Issues one token and discloses its raw value exactly once.                                                   |
| `POST /agents/{agent_id}/tokens/{token_id}/revoke` | Live human owner session, CSRF required. Revokes one token; idempotent.                                                                               |
| `PUT /projects/{project_id}/grants/{agent_id}`     | Live human owner session, CSRF required. Explicit read/write grant with an optional pull flag.                                                        |
| `DELETE /projects/{project_id}/grants/{agent_id}`  | Live human owner session, CSRF required. Revokes the grant; idempotent.                                                                               |

All owner-administration routes use `Cache-Control: no-store`, reject a foreign
`Origin`, and require the current human owner session. A Bearer agent credential
is valid authentication but never satisfies the owner policy. Every mutation is
re-checked inside its database transaction; the browser never sends a stored
credential.

The CSRF token is supplied only in `X-CSRF-Token`, never in a URL. Regeneration
replaces the pre-login CSRF secret and session generation. Old cookies and tokens
cannot restore the previous generation. CSRF hooks run before password processing.
Missing/invalid credentials return the same generic 401 envelope; validation,
forbidden, throttled, storage-unavailable and unexpected failures use stable
400/403/429/503/500 error codes with `request_id`.

Any Authorization header selects Bearer authentication. An invalid header never
falls back to an owner cookie. Agent tokens cannot perform owner login/logout or
local credential administration. No project/domain endpoint exists yet.

## Password storage and measurement

Argon2id v19 uses 64 MiB (`m=65536` KiB), three iterations and one lane. Each hash
has a fresh random salt. This exceeds the current [OWASP minimum](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
The process permits two active expensive password operations and eight waiting
operations; overload fails with retriable 503. Unknown accounts verify a prepared
dummy hash to avoid a cheap account-existence timing path.

Run `pnpm check:password-policy` after building. It reports three sequential hash
times, a two-operation burst and peak process RSS without printing passwords or
hashes. Actual local/macOS and Linux-container measurements are in
P1.3 evidence. These are development measurements. Repeat on
the Plesk host and size every process/replica against available memory before
deployment; no target-host performance claim is made.

## Named agent tokens

```bash
docker compose exec -T -e AGENT_NAME=research-agent -e TOKEN_LABEL=local-development \
  -e TOKEN_EXPIRES_AT=2026-11-15T12:00:00Z app \
  node apps/server/dist/auth/admin-cli.js create-agent
```

Choose a real future expiry within 90 days; the date above is only illustrative.
Success returns the named principal ID, token metadata ID, expiry and the raw
`ab_` token **once**. Capture stdout in the intended secret store; do not paste it
into Git, logs or task content. There is no token-retrieval endpoint. Agent names
are unique case-insensitively per workspace and new agents have no project grants.

Issue another independent token using `issue-token` with `AGENT_ID`, `TOKEN_LABEL`
and `TOKEN_EXPIRES_AT`. Revoke one token using `revoke-token` with `TOKEN_ID`.
Revoke is idempotent: the first call returns `revoked:true`, later calls return
`false` without duplicate audit events. These commands never read standard input.

## Owner-browser agent administration

A live human owner can also perform the agent lifecycle in **Settings → Agents**
in the browser. The section lists named agents, shows token metadata (never the
raw value) and project grants, and offers create, issue, revoke and explicit
grant/revoke actions. It displays the canonical `APP_ORIGIN` and connection
instructions for the HTTPS API.

Creating an agent does not issue a token. Issuing a token generates 32 random
bytes, stores only its SHA-256 digest, and returns the raw `ab_` value exactly
once in a transient disclosure dialog. The browser keeps it only in component
state, marks the response `no-store`, and never retries the issuance mutation: an
ambiguous or failed response is treated as unknown, the metadata list is
refreshed, and an unwanted token is revoked by its token ID. Copying is
best-effort; the operator records the value in the intended secret store.

Grants are explicit: `read` or `write`, with pull allowed only together with
`write`. New agents start with no project access. Revocation and grant changes
take effect on the agent's next request.

Tokens contain 32 random bytes encoded as base64url. Only SHA-256 of the entire
raw token is stored. Every authenticated request rechecks the unexpired,
nonrevoked credential, active agent and workspace membership in PostgreSQL.
Revocation and principal disablement therefore apply to the next request across
server instances. There is no authentication cache.

## Persistence, limits and maintenance

`0001_authentication.sql` adds `auth_accounts`, `sessions`, `auth_rate_limits` and
`activity_log`. The existing foundation migration remains unchanged. Backups now
include credentials, session data and audit records: keep archives private and
perform the documented isolated restore rehearsal.

Session lookup keys and rate-limit keys are SHA-256 hashes. Stored session data
is an allowlist of cookie, CSRF and identity/version data plus the session
library's required generation metadata. Sessions expire in PostgreSQL: anonymous
sessions within 10 minutes and authenticated sessions within 12 hours of creation,
also bounded by cookie expiry. Every owner request rechecks role, status and
credential version. Atomic compare-and-set on the session generation prevents
stale saves after regeneration. Logout retains a revocation tombstone; insert-only
creation and conditional updates prevent delayed requests from resurrecting it.

Limits use atomic PostgreSQL-clock windows and survive process restart:

| Scope                                     | Maximum per 60 seconds |
| ----------------------------------------- | ---------------------: |
| General authentication API, per client IP |                    300 |
| CSRF bootstrap, per client IP             |                     30 |
| Login route, per client IP                |                     10 |
| Login processing, per normalized account  |                     10 |
| Authenticated agent, per token            |                    120 |

IPv6 client limits group a /64. Route scopes are isolated; spoofed forwarded IP
headers do not bypass the default limit.429 includes `Retry-After`. Storage
failures fail closed with a generic error. Request logs omit bodies, headers and
query values; secrets must never be added to application logs.

Expired session/rate rows are not automatically deleted in this package. A
trusted maintenance operation may delete expired rate rows and sessions expired
for more than 24 hours; retain revocation tombstones for at least 24 hours after
`revoked_at`. The bounded request/store query lifetime is much shorter than that
retention. Do not purge live sessions or activity history. Scheduling/retention,
off-host backups and operational monitoring are later operations work.

Provisioning, agent creation, token issuance and revocation write audit records
in their administration transaction. Login/logout also record events. No password,
token or credential hash enters audit metadata. This is the authentication audit
foundation; P1.4 completes shared authorisation and domain audit enforcement.
