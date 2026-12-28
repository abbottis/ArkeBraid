# ArkeBraid manual startup and recovery

Use this procedure to start Pi against ArkeBraid’s HTTP API via the local stdio
MCP adapter, recover current work and find answers after a restart. An operator
starts Pi and selects work. ArkeBraid stores questions, handoffs and results
between sessions.

## Verified client setup

Verified combination:

- Pi `1.6.0` with the installed `pi-mcp-adapter` `7.0.1` (in-session MCP).
- The local stdio MCP adapter in `adapters/mcp`.
- A real ArkeBraid server (`apps/server`) and PostgreSQL.

See the [agent compatibility matrix](AGENT_COMPATIBILITY.md) for other
clients and their verification status.

## Boundary rules

- The application **never starts an agent**. Recovery is a manual `pi` start by
  a human operator. There is no heartbeat, lease, autostart or background agent.
- Context reads **never** acknowledge a notification, mark inbox read, resolve or
  withdraw a question, claim work, save a result or complete a task. There is no
  event feed or acknowledgement protocol.
- Writes go through the versioned HTTP API: expected task versions and
  idempotency keys for retry-sensitive commands, claim generations for
  claim-scoped commands, and access checks. There is no agent write outside the
  API.
- A claim generation is a **holder-bound fence** over claim-scoped writes to a
  task, not a process identity, not proof that a process is alive and not a
  separate credential. Sessions that share a credential are the same principal
  and can act on its current generation with that principal's applicable rights.
  Losing the process does not by itself require a fresh claim: a replacement
  process using the same authenticated principal may resume the current claim
  after a fresh state read and confirmation that the previous writer has
  stopped. A released or invalidated claim requires a fresh eligible acquisition;
  a stale, foreign or inaccessible claim must not be used.
- A context snapshot is a bounded historical observation for one past claim,
  not part of this read-only startup context. Metadata is captured for every
  genuine fresh normal claim; an optional project policy adds the exact working
  rules and acceptance criteria. A claim captured while the policy was off still
  returns its captured metadata with `text.state: "disabled"` for an entitled
  reader; only a real scoped claim with no metadata snapshot at all (for
  example a legacy, quick or recovery generation) returns `state: "legacy"`.
  Read it on demand with the optional `get_task` selector plus
  `claim_generation`, or with `GET /tasks/:task_id/claim-context/:generation`;
  it is read-only, never grants authority and never replaces a fresh read. See
  [context snapshots](CONTEXT_SNAPSHOTS.md).
- For distinct accountable writers, configure separately named agents with
  distinct, correctly scoped credentials. Do not share or inherit a parent's
  writer credential; alternatively make the parent the sole ArkeBraid writer.
  Workers without write access return findings to the parent through their
  harness and do not claim, report progress or complete on the parent's behalf.
- Prompts and MCP profile visibility do not enforce server authorization; the
  API enforces permissions for the authenticated principal.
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
administration, and audit deletion remains closed. Two operating patterns are
permitted: a parent that is the sole ArkeBraid writer, whose workers have no
writer access and return findings through their harness; or independently
accountable named agents, each with a distinct, correctly scoped credential.
Do not share or inherit a parent's writer credential; sessions that use the
same credential are the same principal.

1. Bootstrap the workspace and owner metadata once:

   ```bash
   DATABASE_URL=... BOOTSTRAP_WORKSPACE_NAME="..." BOOTSTRAP_OWNER_NAME="..." \
     pnpm db:seed
   ```

2. Create the owner login. The password is read from protected standard input,
   never from the command line:

   ```bash
   DATABASE_URL=... OWNER_LOGIN="your-login" pnpm auth:admin provision-owner
   ```

3. Create a named agent credential. The raw `ab_…` token is returned **once**:

   ```bash
   DATABASE_URL=... AGENT_NAME="recovery-agent" TOKEN_LABEL="walkthrough" \
     TOKEN_EXPIRES_AT="<future UTC timestamp>" pnpm auth:admin create-agent
   ```

   The command prints `principalId`, `tokenId`, `expiresAt` and the raw token.
   `pnpm auth:admin issue-token` adds a token to an existing agent;
   `pnpm auth:admin revoke-token` revokes by `TOKEN_ID`. There is no
   token-retrieval endpoint; only a SHA-256 hash is stored.

4. Grant the agent explicit project access:

   ```bash
   DATABASE_URL=... PROJECT_ID=... AGENT_ID="agent-principal-id" \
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
   ARKEBRAID_MCP_PROFILE=core
   EOF
   chmod 600 ~/.config/arkebraid/agent.env
   ```

   The repository `.gitignore` already ignores `.env*`.
   `ARKEBRAID_MCP_PROFILE=core` loads the 32-tool worker profile; `planning` and
   `full` are optional for triage and project administration.

## 3. Register the adapter with Pi

From the directory that holds the Pi project (a fresh checkout or a working
directory):

```bash
pi mcp add -l arkebraid \
  --env ARKEBRAID_API_URL='${ARKEBRAID_API_URL}' \
  --env ARKEBRAID_API_TOKEN='${ARKEBRAID_API_TOKEN}' \
  --env ARKEBRAID_MCP_PROFILE='core' \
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
See the [MCP adapter guide](MCP_ADAPTER.md). For a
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
  `ready_work.status` is `available` or `forbidden`, and `ready_work` uses the
  same eligibility as the MCP `ready_tasks` projection (`list_ready_tasks`),
  including the strict project description and acceptance criteria rule;
  `addressed_questions` are questions addressed to this agent;
  `requested_questions` are questions this agent asked; `recent_handoffs` are
  recent progress/handoffs;
  `prerequisites_blockers` covers open questions, unsatisfied prerequisites and
  active manual blockers.
- `decisions` is **opt-in**. Pass `decisions: true` (and optionally
  `decisions_cursor`) to receive `status`, `scope:
'current_accepted_decisions'`, `limit`, `returned`, `total`, `truncated`,
  `next_cursor` and a `continuation` pointing at
  `GET /api/v1/projects/{project_id}/decisions?state=accepted&limit=…`. The
  section lists accepted decisions only, with their current revision, a bounded
  body preview and a bounded list of linked task references; the full record is
  at `detail`. Without `decisions: true` the response has exactly the same six
  sections as before. Decisions never imply a claim, a completion or a write.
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
- Retry-sensitive commands require the current task version (`If-Match`) and an
  idempotency key. Claim-scoped commands — `save_result`, `handoff`,
  `release_task` and claimed `complete_task` — additionally require the current
  generation.
- **Review mode** — when the project's [review policy](REVIEW_API.md) is
  `review`, finishing work means `submit_task_review` (claimed, quick or
  grouping), not `complete_task`. The task stays `in_progress` with no active
  claim while a human owner or maintainer decides. Until then the task is
  excluded from Ready and refuses PATCH, cancel/reopen, trash/restore, move,
  dependency/blocker writes and child changes with `review_required`. It still
  appears in `assigned_work`, so do not treat it as abandoned. Agents can submit
  through `submit_task_review` but cannot perform either binding action. Only the
  active human workspace owner enables the review policy, and only a different
  active human workspace owner or the affected project's current active human
  maintainer accepts or requests changes on another principal's submission.

## 6. Recovery after losing a process or claim

An agent crash leaves its claim and assignment in place. Claims have no
automatic expiry. A crash before a handoff leaves only the progress and results
already saved to ArkeBraid. Restart the agent manually or have the owner recover
the task.

**Continue with the same agent.** Start a new Pi process and repeat §4. Use
`get_task {task_id}` to read the current version, claim and blockers. If the
claim still belongs to this agent (the same authenticated principal), confirm
the previous writer has stopped before resuming with that generation. If the
claim was released and the task is still assigned to this agent, use
`start_task` when eligible to get a new generation. Review `recent_handoffs`
and `requested_questions` in the project context. Use `get_question` for the
latest durable answer or
`list_question_answers` for its revisions, then reread the task version before
writing.

**Hand the task to another agent.**

1. In the task details, use **Owner recovery → Release the claim** and enter a
   reason. This invalidates the old generation. The task stays `in_progress`
   with its existing assignee.
2. Edit the assignee and select the new agent. Confirm that agent has write
   access to the project. Assignment itself creates no claim.
3. The new agent reads the saved progress and checks for blockers. When the
   task is eligible, it starts work with a new claim and generation. Progress,
   handoff and completion writes using the old generation are rejected.

The owner can also take over the task directly. See the [execution
commands](EXECUTION_API.md) for the corresponding API operations and version
checks.

If a review request is pending, the task is deliberately `in_progress` with no
claim and must not be re-claimed or force-completed: `claim_task`, quick
completion, owner recovery and every sibling transition return
`review_required`. Read the request with `get_task_review` or
`list_task_review_history`; a human owner or maintainer decides it, and the task
returns to `open` on a change request. Pause and resume remain usable and only
bump the task ETag, so a decision made after them uses the fresh version.

### Cooperative outcome note (WP09B)

A child or external run can leave an observation without a new event type. If
you have existing scoped collaboration write authority, record one short,
attributed ordinary comment on the actual task. Project write alone can be
narrowed by capability, so authority over the task does not by itself guarantee
authority to comment. This is cooperation, not verification and not a structured
harness event.

1. Re-read `get_task {task_id}` and compare the project scope and current
   `active_claim.generation` with what you observed. If the generation changed, a
   permitted historical note may identify the earlier observation on its
   original task, clearly labeled as historical; it must not imply it describes
   the new claim. Do not post after losing task scope, and do not act on a stale
   generation.
2. Post the note with `add_comment` or the owner UI. The MCP tool is available
   in the `planning` and `full` profiles only. A worker without that authority
   asks the owner to post it; do not broaden grants or profiles to make the note
   possible.
3. Retry the same intent and key within the existing 24-hour idempotency
   window. Keep the note short and free of raw output, tokens, transcripts,
   stack traces or unrelated identifiers.

Keep three things separate in the note: the child or run outcome you observed,
the parent's current claim status, and any human approval or decision. A missing
report, an unreachable host or an uncertain outcome is not proof that a process
died. A comment is not a structured event and has no generation precondition: it
leaves the task version, claim, lifecycle and `last_progress_at` unchanged. It
never releases a claim or completes a task, and this path adds no heartbeat,
automatic release or callback.

Real saved progress (`save_result`) and an explicit `handoff` keep their existing
meanings. For a stuck claim, use the [manual owner recovery](EXECUTION_API.md)
above; the owner releases and reassigns, or takes over. If a review request is
pending, the task is deliberately `in_progress` with no claim and must not be
treated as abandoned or re-claimed (see
[review mode](#5-claim-execute-hand-off)). This note does not replace ordinary
direct completion or `submit_task_review`.

Worked example (placeholders only; no raw output):

> Task `<task-id>`, claim generation `<generation>`: child session ended with a
> reported failure at `<observed-at>`. Parent claim is still active; no human
> decision recorded. Source: parent observation, not a verified harness callback.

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

## 9. Recovery checkpoints

Use a disposable project and short-lived agent credential to rehearse recovery.

1. In a Pi session, open a blocking question, save the handoff and release the
   claim. Confirm there is no active claim and the task is still assigned to the
   agent.
2. End Pi. As the owner, answer the question in ArkeBraid. Confirm the answer
   has the expected revision and the question blocker is cleared.
3. Start a fresh Pi session as the same agent. Load the project context and the
   full current answer. Claim the task and confirm a new generation. Save the
   result, complete the task and verify the outcome in the browser.

The [MCP verification guide](MCP_ADAPTER.md#verification) also provides an
interactive fixture for this sequence. The adapter exposes the caller in the
compact MCP context. The full HTTP context also provides `access.level` and
`pull_enabled`.

## Opt-in evidence context

The bounded project context keeps its released default response. Adding
`evidence=true` to the context query adds one `evidence` section with at most ten
items, its `returned` count, a `truncated` flag and a `next_cursor` that continues
from the same context endpoint. Each item carries its provenance class, verdict,
optional artifact snapshot, historical criterion and `restored` flag. The default
response and its cursor are byte-identical to the released shape. See
[Evidence API](EVIDENCE_API.md).

## Opt-in review context

Adding `review=true` to the context query adds one `review` section for a caller
who is the workspace owner or a project maintainer. It lists at most `limit`
pending requests (default 5) with their task number, title, mode, criterion
digest, generation and request time, plus a `next_cursor` that continues from the
same endpoint. A caller without that authority receives
`{status: "forbidden", items: []}` and the section is still listed in
`truncation.sections`. Without the flag the response is byte-identical to the
released shape. See [Review API](REVIEW_API.md).
