# Identity and credentials

ArkeBraid uses a private owner workspace, invited human subusers and named
agent credentials. Registration is closed. Initial setup, owner password
rotation and recovery use trusted local commands with database access. A live
human owner session can administer named agents, token metadata, explicit
project grants and human subuser invitations in the browser. Those actions have the same Origin and CSRF controls as other owner
mutations. Agents use scoped HTTPS API tokens. See the [interface guide](INTERFACE.md)
for browser login and [authorization](AUTHORIZATION.md) for access and auditing.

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
| `OIDC_ISSUER_URL`       | Optional HTTPS OIDC issuer base URL. OIDC stays disabled while unset. All four OIDC variables must be configured together.                                                                                                     |
| `OIDC_CLIENT_ID`        | Confidential client identifier registered at the issuer. Never logged or exposed to anonymous callers.                                                                                                                         |
| `OIDC_CLIENT_SECRET`    | Confidential client secret for the issuer. Keep it in protected environment configuration; never log, print or commit it.                                                                                                      |
| `OIDC_REDIRECT_URI`     | Exact redirect URI registered with the issuer. Must match the deployment origin and the path the browser returns to.                                                                                                           |

The Compose example is explicitly local HTTP development. Do not copy its public
development secret into production. Generate the production value outside Git
and keep it in protected environment configuration. Verify TLS and proxy
forwarding on the intended deployment.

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
read -r -p 'Owner login: ' owner_login
read -r -s -p 'Owner password: ' owner_password
printf '\n'
printf '%s\n' "$owner_password" | docker compose exec -T -e OWNER_LOGIN="$owner_login" app \
  node apps/server/dist/auth/admin-cli.js provision-owner
unset owner_login owner_password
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

| Method and route                                   | Contract                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/csrf`                                   | Creates a short-lived anonymous session and returns `{csrf_token}`. Retain its cookie.                                                                                                                                                                                                                                                       |
| `POST /auth/login`                                 | Strict JSON `{login,password}`, session cookie and `X-CSRF-Token` required. Returns `{principal,csrf_token}` and a rotated cookie/session generation, or `{mfa_required:true,csrf_token}` when the principal has MFA enabled.                                                                                                                |
| `GET /auth/mfa`                                    | Live human session. Returns `{enabled,verified_at,remaining_recovery_codes,oidc_linked,oidc_configured}`.                                                                                                                                                                                                                                    |
| `POST /auth/mfa/enroll`                            | Live human session, CSRF required. Starts TOTP enrollment and discloses the Base32 secret and `otpauth://` URI exactly once.                                                                                                                                                                                                                 |
| `POST /auth/mfa/confirm`                           | Live human session, CSRF required. Strict JSON `{code}`; confirms the factor with its first code and discloses the recovery codes exactly once. Returns `{enabled:true,recovery_codes}`.                                                                                                                                                     |
| `POST /auth/mfa/disable`                           | Live human session, CSRF required. Strict JSON `{code}`; disables the factor after a valid code. Returns `{enabled:false}`.                                                                                                                                                                                                                  |
| `POST /auth/mfa/verify`                            | Second step of a challenged login. Strict JSON `{code}`; accepts one TOTP or unused recovery code and returns `{principal,csrf_token}`.                                                                                                                                                                                                      |
| `GET /auth/oidc/config`                            | Public capability probe. Returns `{enabled}` so the login page can offer SSO without disclosing issuer details.                                                                                                                                                                                                                              |
| `POST /auth/oidc/start`                            | CSRF required. Creates the PKCE authorization request and returns `{authorization_url}`.                                                                                                                                                                                                                                                     |
| `POST /auth/oidc/callback`                         | Public redirect target. Strict JSON `{code,state}`; exchanges the authorization response for an already linked identity and returns `{principal,csrf_token}` or `{mfa_required:true,csrf_token}`.                                                                                                                                            |
| `POST /auth/oidc/unlink`                           | Live human session, CSRF required. Removes the explicit OIDC binding. Returns `{oidc_linked:false}`.                                                                                                                                                                                                                                         |
| `GET /me`                                          | Owner session or named agent Bearer token. Returns `{principal:{id,workspace_id,kind,display_name}}`.                                                                                                                                                                                                                                        |
| `POST /auth/logout`                                | Owner session cookie and the current CSRF token; revokes the session and clears its cookie; HTTP 204.                                                                                                                                                                                                                                        |
| `POST /users/invitations`                          | Live human owner session, CSRF required. Strict JSON `{login,display_name,project_id?,project_role?}`; the optional project grant fields must appear together. One-time token disclosure; client must not retry on ambiguous delivery. Returns `{invitation,invite_token}` with HTTP 201; the raw `ab_inv_` token is disclosed exactly once. |
| `POST /auth/accept-invite`                         | Public invitation redemption; does not authenticate an owner. Strict JSON `{token,password,display_name?}`. Redeems the one-time SHA-256 token and creates the human member, membership, preferences, password account and any invited project grant atomically. Returns `{principal,workspace_role}`.                                       |
| `POST /users/:principal_id/disable`                | Live human owner session, CSRF required. Atomically sets a human subuser's `status` to `disabled`, revokes all of its `auth_accounts` and `sessions`, and writes a `user_disabled` audit record. Returns `{principal_id,status:'disabled'}`.                                                                                                 |
| `GET /agents`                                      | Live human owner session. Lists named agents and returns the canonical API origin.                                                                                                                                                                                                                                                           |
| `POST /agents`                                     | Live human owner session, CSRF required. Creates a named agent; no token or project grant is implied.                                                                                                                                                                                                                                        |
| `GET /agents/{agent_id}`                           | Live human owner session. Agent detail with token and project-grant metadata.                                                                                                                                                                                                                                                                |
| `POST /agents/{agent_id}/tokens`                   | Live human owner session, CSRF required. Issues one token and discloses its raw value exactly once.                                                                                                                                                                                                                                          |
| `POST /agents/{agent_id}/tokens/{token_id}/revoke` | Live human owner session, CSRF required. Revokes one token; idempotent.                                                                                                                                                                                                                                                                      |
| `PUT /projects/{project_id}/grants/{agent_id}`     | Live human owner session, CSRF required. Explicit read/write grant with an optional pull flag.                                                                                                                                                                                                                                               |
| `DELETE /projects/{project_id}/grants/{agent_id}`  | Live human owner session, CSRF required. Revokes the grant; idempotent.                                                                                                                                                                                                                                                                      |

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
falls back to an owner cookie. Agent tokens can call the project API according
to their grants. Owner login, logout and credential administration require the
appropriate owner session or trusted local command.

## Multi-factor authentication

MFA is opt-in per human principal and adds a second sign-in step. Enrollment,
status and removal live under **Settings → Security** through `GET /auth/mfa`,
`POST /auth/mfa/enroll`, `POST /auth/mfa/confirm` and `POST /auth/mfa/disable`.

The factor is an RFC 6238 TOTP secret: 20 random bytes encoded as Base32 with
SHA-1, six digits and a 30-second step, verified with a one-step window.
Secrets are encrypted at rest with AES-256-GCM; the key is derived with
HKDF-SHA-256 from `SESSION_SECRET` (an explicit 32-byte deployment key may
override it) and each ciphertext is stored as `v1:iv:tag:ciphertext`.
`last_used_step` rejects replay of a code at or below the last accepted step.

Confirming enrollment discloses eight single-use recovery codes in `XXXXX-XXXXX`
form. The alphabet excludes `0`, `O`, `1` and `I`. Only SHA-256 digests are
stored. Codes are disclosed exactly once, kept in component state only and
never written to browser storage.

When a principal has MFA enabled, `POST /auth/login` returns
`{mfa_required:true,csrf_token}` instead of a session. The browser keeps the
rotated CSRF token and shows the second-step prompt. `POST /auth/mfa/verify`
accepts one TOTP or unused recovery code and returns the usual
`{principal,csrf_token}` success envelope; no authenticated session exists
until that call succeeds. A failed second step leaves the visitor in the
anonymous challenge state and produces the same generic authentication failure
envelope as login. Logout and session invalidation clear the challenge.

Local recovery uses the trusted auth admin CLI described in the
[operations runbook](operations-runbook.md):

- `reset-mfa` clears a principal's TOTP factor and recovery codes.
- `unlink-oidc` removes a principal's explicit OIDC binding.
- `link-oidc` explicitly binds an issuer and subject pair to an existing human
  principal.

These commands read `DATABASE_URL` like every other local command, accept their
target through protected environment input rather than terminal arguments, and
never print secrets.

## Single sign-on (OIDC)

OIDC is opt-in and requires all of `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`,
`OIDC_CLIENT_SECRET` and `OIDC_REDIRECT_URI`; leaving them unset disables SSO.
The issuer must be an HTTPS base URL whose `/.well-known/openid-configuration`
document is reachable, and `OIDC_REDIRECT_URI` must exactly match the redirect
URI registered with the issuer. `/auth/oidc/config` reports only `{enabled}`,
so the login page can offer SSO without disclosing issuer or client details.

`POST /auth/oidc/start` creates an authorization request using PKCE with the
S256 challenge method and a fresh `state`, then redirects the browser with
`window.location.assign`. The callback query parameters are removed from the
address bar before `POST /auth/oidc/callback` exchanges them, and the response
is either the normal login success envelope or an MFA challenge. An unusable
callback falls back to the ordinary identity probe instead of stranding the
visitor on the boot gate.

Binding is explicit and there is no auto-provisioning: an unlinked issuer and
subject pair cannot create or silently match a workspace account. An operator
links an existing human principal with `link-oidc`; the browser can only
unlink through Settings. Issuer URLs are constrained to HTTPS, subjects are
non-space values bounded like other machine fields, and only the issuer,
subject and workspace/principal linkage are persisted — no provider tokens or
claims are retained.

## Human subuser invitations

A live human owner invites another human into the workspace. The invitation
login follows the same rules as an owner login name, the display name is
authored text, and an optional project grant is validated against the owner's
workspace; `project_id` and `project_role` must be supplied together. The
issuer generates a 32-byte `ab_inv_` token, stores only its SHA-256 digest, and
returns the raw token exactly once with a seven-day expiry. A pending
invitation for the same login blocks a new one; an expired one is revoked and
replaced. Repeating an identical request under the same idempotency key replays
the original invitation instead of issuing a new token.

`POST /auth/accept-invite` redeems the token. It is public and does not
authenticate an owner. The token is one-time: accepted, revoked, expired or
unknown tokens reject. Acceptance creates the active human principal, the
workspace `member` membership, default preferences, the password account and
any invited project access in one transaction, then marks the invitation
accepted and records `user_invitation_accepted` audit. The new human signs in
with the invited login and the password chosen at acceptance.

`POST /users/:principal_id/disable` is owner-only. It atomically disables a
human subuser, revokes all of that principal's password accounts and sessions,
and records `user_disabled` audit with the target principal id. The workspace
owner cannot be disabled. A disabled principal fails the actor fence on its next
request, so revocation applies across server instances without an
authentication cache.

## Password storage and measurement

Argon2id v19 uses 64 MiB (`m=65536` KiB), three iterations and one lane. Each hash
has a fresh random salt. This exceeds the current [OWASP minimum](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
The process permits two active expensive password operations and eight waiting
operations; overload fails with retriable 503. Unknown accounts verify a prepared
dummy hash to avoid a cheap account-existence timing path.

Run `pnpm check:password-policy` after building. It reports three sequential hash
times, a two-operation burst and peak process RSS without printing passwords or
hashes. Benchmark the intended deployment and size each replica for its available
memory.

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
| Authenticated agent, per token            |                    120 |

IPv6 client limits group a /64. Route scopes are isolated. Only explicitly
trusted proxies can supply a forwarded client IP. A login attempt consumes the
source's allowance independently of the submitted login. A rate-limited response
includes `Retry-After`. Authentication storage failures fail closed with a
generic error.

Each running server sweeps expired rate-limit rows and sessions once a minute, at
most 1,000 rows per table per pass. It skips records locked by another transaction.
The sweep keeps sessions for at least 24 hours after expiry and keeps revocation
tombstones for at least 24 hours after revocation. Live sessions and activity
history are outside the sweep. Cleanup failures produce a warning and the server
tries again at the next interval.

Provisioning, agent creation, token issuance and revocation write audit records
in their administration transactions. Successful login and logout also record
events. Rejected credentials produce a generic operational warning at most once
per minute per server process. The warning is unattributed and contains no
submitted login, IP address or secret. No password, token or credential hash
enters activity metadata.
