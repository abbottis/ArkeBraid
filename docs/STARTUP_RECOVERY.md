# ArkeBraid manual startup and recovery

This is the supported English manual startup and recovery procedure for an
ArkeBraid agent running in Pi against the ArkeBraid HTTP API and the existing
local stdio MCP adapter. It is the documentation deliverable for milestone
**P6.3** and covers:

- **REQ-09** — agents recover current work and answers on their next _manual_
  start; the application never starts agents automatically.
- **REQ-10** — documented, structured programmatic read/write access plus at
  least one verified integration with the external agent environment actually
  used.
- **AC-08** — the early browser/API/first-adapter loop succeeds, including manual
  restart and retrieval of the current answer before completion.

The procedure is documented for a human operator who starts Pi. It is **not** an
autostart, background agent, daemon or service. See
P6.2 evidence for the context contract this procedure uses,
[MCP_ADAPTER.md](MCP_ADAPTER.md) for the adapter surface, and
P6.4 evidence for the deferred second adapter / remote MCP /
CLI / event-feed decisions.

## Supported combination and explicit non-support

Verified combination:

- Pi `1.6.0` with the installed `pi-mcp-adapter` `7.0.1` (in-session MCP).
- The first local stdio MCP adapter in `adapters/mcp`.
- A real ArkeBraid server (`apps/server`) and PostgreSQL.

Not covered by this document: other agent clients such as OpenClaw or Hermes.
No examples for them are provided because they were not exercised. The adapter
is the existing local stdio adapter; a second adapter, remote MCP/OAuth, a CLI
and an incremental event feed are deferred (P6.4).

## Boundary rules

- The application **never starts an agent**. Recovery is a manual `pi` start by
  a human operator. There is no heartbeat, lease, autostart or background agent.
- Context reads **never** acknowledge a notification, mark inbox read, resolve or
  withdraw a question, claim work, save a result or complete a task. There is no
  event feed or acknowledgement protocol in V1 (P6.4).
- Every write goes through the versioned HTTP API: expected task versions,
  idempotency keys, claim generations and access checks. There is no agent write
  outside the API.
- A claim generation belongs to a **claim holder**, not to a credential or a
  process. Losing the process or the claim requires a fresh claim.
- The agent must verify identity, project status and access on every start. A
  wrong principal, project or role is refused by the API, not worked around.

## 1. Prerequisites

- A running ArkeBraid server and PostgreSQL. Production uses the HTTPS origin in
  `APP_ORIGIN`; loopback HTTP is allowed only for local checks. See
  [RUNTIME.md](RUNTIME.md), [DATABASE.md](DATABASE.md) and
  [AUTHENTICATION.md](AUTHENTICATION.md).
- The repository built: `pnpm install --frozen-lockfile && pnpm build`. The
  adapter entry point is `adapters/mcp/dist/index.js`.
- Pi installed (`pi --version`). The installed `pi-mcp-adapter` supplies
  in-session MCP; the shell `pi mcp` commands are administrative.

## 2. Credential setup (protected environment)

Agent credentials are issued by trusted local commands that have database
access. A live human owner can also create agents, issue/revoke token metadata
and manage explicit project grants from the browser under the same Origin/CSRF
enforcement; the raw token value is disclosed once and never retrievable.
Anonymous and agent HTTP callers have no registration, credential or access
administration, and audit deletion remains closed.

1. Bootstrap the workspace and owner metadata once:

   ```bash
   DATABASE_URL=... BOOTSTRAP_WORKSPACE_NAME="..." BOOTSTRAP_OWNER_NAME="..." \
     pnpm db:seed
   ```

2. Create the owner login. The password is read from protected standard input,
   never from the command line:

   ```bash
   DATABASE_URL=... OWNER_LOGIN=owner pnpm auth:admin provision-owner
   ```

3. Create a named agent credential. The raw `ab_…` token is returned **once**:

   ```bash
   DATABASE_URL=... AGENT_NAME="recovery-agent" TOKEN_LABEL="walkthrough" \
     TOKEN_EXPIRES_AT=2026-12-29T00:00:00Z pnpm auth:admin create-agent
   ```

   The command prints `principalId`, `tokenId`, `expiresAt` and the raw token.
   `pnpm auth:admin issue-token` adds a token to an existing agent;
   `pnpm auth:admin revoke-token` revokes by `TOKEN_ID`. There is no
   token-retrieval endpoint; only a SHA-256 hash is stored.

4. Grant the agent explicit project access:

   ```bash
   DATABASE_URL=... PROJECT_ID=... AGENT_ID=<principalId> \
     PROJECT_ACCESS_LEVEL=write PROJECT_PULL_ENABLED=false \
     pnpm access:admin grant-project
   ```

   `write` is required to claim and complete work. `read` is a read-only
   observer. `PROJECT_PULL_ENABLED=true` additionally allows human-unassigned
   pull work.

5. Store the API URL and raw token in a protected environment file (mode `0600`,
   never committed):

   ```bash
   umask 077
   cat > ~/.config/arkebraid/agent.env <<'EOF'
   ARKEBRAID_API_URL=https://arkebraid.example.com
   ARKEBRAID_API_TOKEN=ab_...
   EOF
   chmod 600 ~/.config/arkebraid/agent.env
   ```

   The repository `.gitignore` already ignores `.env*`.

## 3. Register the adapter with Pi

From the directory that holds the Pi project (a fresh checkout or a working
directory):

```bash
pi mcp add -l arkebraid \
  --env ARKEBRAID_API_URL='${ARKEBRAID_API_URL}' \
  --env ARKEBRAID_API_TOKEN='${ARKEBRAID_API_TOKEN}' \
  --exposure deferred \
  --description 'ArkeBraid domain tools' \
  -- node /absolute/path/to/adapters/mcp/dist/index.js
```

Single quotes keep the `${…}` references literal; Pi resolves them from the
environment when the server connects. `-l` writes `.pi/mcp.json` in the current
directory. `--exposure deferred` keeps the tools unloaded until the agent
searches for them.

Start Pi with the protected environment exported:

```bash
set -a; . ~/.config/arkebraid/agent.env; set +a
pi
```

In the session the agent discovers the tools with `tool_search` (for example
`arkebraid`) and then calls the `mcp__arkebraid__*` tools. Because the installed
`pi-mcp-adapter` replaces built-in MCP in the session, a shell `pi mcp list` is
**not** the authoritative check; verify discovery and a live call in the session.
See [MCP_ADAPTER.md](MCP_ADAPTER.md) and P6.4 evidence. For a
controlled run, pass `--mcp-config <path>` and `--mcp-project-servers allow` to
the exact registered file.

## 4. Manual start: identity, project, scoped context

These first actions are read-only and must be repeated on **every** process
start:

1. `get_me` — confirm `principal.kind` is `agent`, the id matches the intended
   agent, and the workspace matches. A wrong, revoked or expired token returns
   `401`; a token belonging to a different principal means stop and fix the
   environment.
2. `get_project` with `project_id` — read `name`, `status`, `version`,
   `objective` and `working_rules`. `status` must be `active` for ready work;
   `paused` or `archived` blocks claims.
3. `get_project_context` with `project_id` and `limit` (`1`–`10`, default `5`) —
   the bounded startup snapshot.

### Interpreting the context response

- `freshness.as_of` is the single read time. `mode: repeatable_read_snapshot`,
  `consistency: single_read_transaction` and `read_only: true` state the
  guarantee: all sections, counts, item versions and cursors come from one
  `REPEATABLE READ` transaction that performs no writes. Repeating the read with
  no intervening mutation returns the same snapshot. A multi-query summary may
  observe concurrent changes; every mutation still revalidates server-side.
- `limits.items_per_section` (default `5`) and `preview_code_points` (`600`)
  bound the response.
- Each variable section carries `returned`, `truncated`, `continuation` and item
  `detail` references. `continuation` is `{tool, arguments}`; `detail` is a URI
  (`arkebraid://task/{id}`) or `{tool, arguments}`. Follow them with `get_task`,
  `get_question`, `list_task_progress`, `list_assigned_tasks` (with `cursor`) and
  `list_questions` (with `requester_id: "me"` or `addressee_id: "me"`).
- `assigned_work` is the caller's own assigned/resumable work;
  `ready_work.status` is `available` or `forbidden`; `addressed_questions` are
  questions addressed to this agent; `requested_questions` are questions this
  agent asked; `recent_handoffs` are recent progress/handoffs;
  `prerequisites_blockers` covers open questions, unsatisfied prerequisites and
  active manual blockers.
- Previews are truncated at 600 code points. The full record is always reachable
  through the reference; nothing is silently dropped.
- `identity.principal` identifies the caller. The compact MCP context carries
  the principal; the full HTTP context also reports `access.level` and
  `pull_enabled`.
- The read does not acknowledge, resolve, claim or complete anything.

## 5. Claim, execute, hand off

- **Claim** — `start_task {task_id, expected_version, idempotency_key}`. Use the
  `version` from a fresh read, not from the context snapshot. The response
  returns `active_claim.generation` and the new task version. Concurrent claims
  have one winner; a loser receives `conflict_existing_claim` or
  `conflict_foreign_claim`.
- **Save progress** — `save_result {task_id, generation, expected_version,
idempotency_key, result}`.
- **Blocked** — `handoff {task_id, generation, expected_version,
idempotency_key, note, release: true, question: {addressee_id, text,
blocking: true}}`. This atomically records the progress, creates the blocking
  question and releases the claim while preserving the assignment. Do **not**
  call `complete_task` for blocked work.
- **Idempotency** — an `Idempotency-Key` is scoped to the caller, operation and
  payload and is valid for 24 hours. Retry the same operation with the same key,
  version and payload to replay the original response; the same key with a
  different intent returns `idempotency_conflict`.
- Every write requires the current task version (`If-Match`) and the current
  generation. `release_task` and `complete_task` additionally require the
  current generation.

## 6. Recovery after losing a process or claim

There is no session replay and no automatic restart. Start a new Pi process and
repeat §4:

1. `get_me`, `get_project`, `get_project_context`.
2. The task is still assigned to the agent. After a `release`, `active_claim` is
   `null` and the task remains `in_progress`. `recent_handoffs` shows the
   handoff; `requested_questions` shows the open or answered question.
3. Read the durable answer: `get_question {question_id}` returns `state`,
   `version`, `answer_revision` and `current_answer.answer`. Answer revisions
   are durable; `list_question_answers` returns them oldest first. A task-linked
   question or answer bumps the task version, so re-read the task.
4. Revalidate: `get_task {task_id}` returns the current `version`,
   `active_claim` (expected `null` after a release) and
   `blocking_question_count`.
5. Reclaim: `start_task {task_id, expected_version: <current version>,
idempotency_key}` returns a **new** generation. The old generation is
   invalid.
6. Continue: `save_result`, then `complete_task {task_id, generation,
expected_version, idempotency_key, result}`.

If the owner used the owner-only recovery operation
(`POST /tasks/{id}/recover`, excluded from the agent MCP surface) to
force-release, start or complete, the agent must re-read and use the new
generation. A stale generation is rejected on every route, including generic
`PATCH`.

## 7. Wrong generation, version or role

- **Stale task version** → `409 conflict_stale_version`. Reload the task and
  retry with the current version.
- **Stale or foreign generation** → `409 claim_invalid_generation` (or
  `conflict_foreign_claim`). Claim again to obtain a new generation.
- **Read-only agent** → writes return `403 forbidden`; `get_project_context`
  reports `ready_work.status: "forbidden"`.
- **No project access** → `404` or `403`. Never guess IDs.
- **Revoked or expired token** → `401`. Re-run `issue-token` or `create-agent`
  and update the protected environment.
- **Paused project** → claims are refused with `project_paused`.

## 8. Durable questions and handoff

- A question is durable and versioned; answering creates an `AnswerRevision`.
  The answer is re-readable by the requester after a restart.
- `handoff` is the atomic "progress + optional question + optional release"
  operation. `release` defaults to `true`; use `release: false` only to keep the
  claim while recording progress.
- The agent never marks its own question resolved. Only the addressee or owner
  answers or withdraws; comments do not resolve.
- The human owner answers in the protected browser. No notification triggers an
  agent start.

## 9. Verification actually performed

This section records the commands and examples **genuinely exercised** on the VPS
for P6.3. Environment: Pi `1.6.0`, Node `v26.13.1`, pnpm `10.34.9`,
`pi-mcp-adapter` `7.0.1`, model `longcat/LongCat-2.5` (the only configured
provider on this host). The host has no Docker daemon, so the disposable
PostgreSQL 18 tooling under `~/.local/state/arkebraid/pg-tools` was reused.

### 9.1 Disposable environment

- `pnpm install --frozen-lockfile` and `pnpm build` succeeded.
- Private PostgreSQL 18 cluster: `~/.local/state/arkebraid/pg-tools/usr/lib/postgresql/18/bin`,
  temp dir `/tmp/arkebraid-p63`, socket directory mode `0700`,
  `initdb -A trust -U agent -N --locale=C`,
  `pg_ctl -o "-h '' -k /tmp/arkebraid-p63/socket -p 55432 -c unix_socket_permissions=0700 -c io_method=worker" -w start`.
- Server: `node apps/server/dist/index.js` with
  `DATABASE_URL=postgresql://agent@localhost:55432/postgres?host=/tmp/arkebraid-p63/socket`,
  `APP_ORIGIN=http://127.0.0.1:3100`, a 64-hex `SESSION_SECRET`,
  `SESSION_COOKIE_SECURE=false`, `PORT=3100`. `/health/live` and `/health/ready`
  returned `200`.
- `pnpm db:seed` (workspace `P63 Disposable Workspace`, owner `P63 Owner`);
  `pnpm auth:admin provision-owner` (`OWNER_LOGIN=p63-owner`, password via
  protected stdin).
- `pnpm auth:admin create-agent` returned `principalId 4df035d6-…` and a raw
  token written only to a `0600` env file.
- `pnpm access:admin grant-project` with `write`/`pull=false`; a second `read`
  agent was created for the role check.
- The owner created a project and a task through the real HTTP API (CSRF +
  `Idempotency-Key`) and answered the agent's question through the real HTTP API.

### 9.2 Pi registration and in-session discovery

- `pi mcp add -l arkebraid --env ARKEBRAID_API_URL='${ARKEBRAID_API_URL}'
--env ARKEBRAID_API_TOKEN='${ARKEBRAID_API_TOKEN}' --exposure deferred
--description 'ArkeBraid disposable P6.3 walkthrough' -- node
/path/to/arkebraid/adapters/mcp/dist/index.js`.
  `.pi/mcp.json` contained the `${…}` references and no `ab_` token.
- Pi run: `pi --model longcat/LongCat-2.5 --thinking off --mode json
--no-session --no-skills --no-context-files --approve --mcp-config <cfg>
--mcp-project-servers allow --tools
tool_search,mcp,mcp__arkebraid,mcp__arkebraid__* -- "<prompt>"`.
- `tool_search` loaded 8 ArkeBraid tools; `mcp__arkebraid__get_me` returned the
  agent principal.

### 9.3 Fresh-agent walkthrough (two Pi processes)

**Session 1 — startup.** Tool sequence: `get_me`, `get_project`,
`get_project_context`, `get_task`, `start_task`, `update_task` (pre-claim version
→ `409 conflict_stale_version`), `get_task`, `save_result`, `handoff` (blocking
question + release), `complete_task` with the released generation →
`409 claim_invalid_generation`.

- `get_project_context` returned `freshness.as_of`, `mode
repeatable_read_snapshot`, `consistency single_read_transaction`, `read_only
true`; `limits{items_per_section: 5, preview_code_points: 600}`;
  `assigned_work.returned 1`; `ready_work.status available`;
  `requested_questions.returned 0`.
- `start_task` returned generation `4efb8ff8-…`, version `2`, lifecycle
  `in_progress`.
- `handoff` created question `3f6b9175-…` (open, blocking) and progress
  `99b52c8d-…` (kind `handoff`, `released: true`); task version `4`,
  `active_claim: null`, `blocking_question_count: 1`.

**Session 2 — recovery after the owner answered via HTTP.** Tool sequence:
`get_me`, `get_project_context`, `get_question`, `get_task`, `start_task`,
`save_result`, `complete_task`.

- `requested_questions` returned the answered question (`state: answered`,
  `answer_revision: 1`); `recent_handoffs` returned the released handoff.
- `get_task`: `active_claim: null`, version `5` (the answer bumped the task
  version), `blocking_question_count: 0`.
- `start_task` → new generation `04d5e96a-…`, version `6`; `save_result` →
  version `7`; `complete_task` → `lifecycle: done`, version `8`, completion
  `8d51afc9-…`.

**Session 3 — wrong role.** A `read` agent ran `get_me`,
`get_project_context`, `start_task`: `ready_work.status forbidden`,
`assigned_work.returned 0`, and `start_task` returned
`403 {"error":{"code":"forbidden","status":403}}`.

### 9.4 Not exercised

- Docker Compose runtime, production stdio suite, browser suite, remote
  MCP/OAuth, second adapter, CLI and event feed: not exercised here (no Docker;
  deferred by P6.4).
  See the [agent compatibility matrix](AGENT_COMPATIBILITY.md) for verified
  runtime capabilities and documented client setup.

## 10. Limits and deferred options

- The procedure is manual and human-started. There is no autostart, heartbeat,
  lease or background agent.
- Context reads never acknowledge or resolve anything; there is no event feed or
  acknowledgement protocol in V1 (P6.4).
- The compact MCP context carries the caller principal; the full HTTP context
  additionally reports `access.level` and `pull_enabled`.
- Production configuration, TLS, deployment and external activation are out of
  scope for this document.
