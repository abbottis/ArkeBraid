# T3 Code recipe

Connect ArkeBraid's local stdio MCP adapter and the nine canonical Agent Skills to
a T3 Code environment whose sessions run through a Codex provider, while keeping
the runtime's normal on-request approvals. The recipe is written against one
pinned ArkeBraid revision, one pinned upstream guide and one pinned npm release,
and it keeps documented behaviour separate from what was actually observed.

> **Native absence is not a pass.** No `t3` executable, T3 Code runtime or native
> session existed on the machine that produced this recipe, so every T3 Code
> behaviour below is documented upstream behaviour, not an observed run. See
> [Verification and limitations](#verification-and-limitations).

## Authority and versions

| Item            | Value                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ArkeBraid       | `2ea09a31613d9874075dd84009cd3af2c463a304`, branch `docs/t3-code-recipe`                                                                                                                                |
| Guide           | `docs/user/tools.md` at commit `9793a2a213709b1d39588d3e51cd5688cccf88b9`, byte-identical to tag `v0.1.18`; both `sha256 ecb650bafe025ae3dd5506dc21ea11204b419a1180b76a3745fbc71a297d552b` (7701 bytes) |
| npm release     | `t3@0.1.18`, tag `54edf6af83e72fefa86c2977afdd762b9075101c`, engines `node >=20.11`                                                                                                                     |
| Repository Node | `26.13.1` (`.nvmrc`, root `package.json`); the writing host reported `v26.15.0`                                                                                                                         |
| Provider seen   | `codex-cli 0.178.0` on the host; not activated as a T3 provider here                                                                                                                                    |

The guide was read from
`https://github.com/pingdotgg/t3code/blob/9793a2a213709b1d39588d3e51cd5688cccf88b9/docs/user/tools.md`.
The npm package is a launcher, not the gateway. `t3@0.1.18` ships only
`bin/t3.mjs`, `dist/bin.mjs`, `package.json` and `README.md`; it downloads
`t3-0.1.18-<platform>.tar.gz` (or `.zip`) from
`https://github.com/pingdotgg/t3code/releases/download`, verifies it against the
release `SHA256SUMS`, and spawns the self-contained executable from
`${T3CODE_HOME:-~/.t3}/runtime/versions/0.1.18`. The gateway behaviour described
below therefore lives in a binary that was not installed or executed here.
Check the installed release separately from upstream `main`: the pinned tag does
not document `main`'s newer `--local` option.

## Prerequisites

- The pinned ArkeBraid revision above, its pinned Node (`26.13.1`) and pnpm
  (`10.34.9`), and the nine canonical skill directories from that revision.
- An ArkeBraid HTTPS origin reachable from the T3 host.
- A named agent created in **Settings → Agents** with a project grant at
  **Write**, and **Pull** enabled separately on that grant. See
  [Connect a named agent](AGENT_ADMINISTRATION.md#reading-the-stored-grant) and
  [Claim holder, credentials and authorization](AGENT_SKILL.md#claim-holder-credentials-and-authorization).
- The agent token held in the T3 process environment or another protected store,
  never in `settings.json`.
- T3 Code itself, and a provider profile that is already approved for this
  environment. Nothing here installs T3 Code, changes a provider profile, or
  grants an external credential.

## Build the adapter once

Build only the MCP adapter and its workspace dependencies, with the pinned
toolchain:

```sh
pnpm install --frozen-lockfile
pnpm --filter @arkebraid/mcp... build
```

The stdio entry point is `adapters/mcp/dist/index.js` in the checkout root. It
reads `ARKEBRAID_API_URL`, `ARKEBRAID_API_TOKEN` and `ARKEBRAID_MCP_PROFILE`;
use the same origin as the browser when the client runs on the same host. See
[MCP adapter](MCP_ADAPTER.md#run-from-pi) and the
[skill setup reference](../skills/arkebraid/references/setup.md).

## Register the stdio server for one project

T3 Code reads `<t3-home>/userdata/settings.json` (default
`~/.t3/userdata/settings.json`), applies a change to the next session start, and
exposes the same settings in **Settings → Tools**. Select the project first so
the entry is scoped to that project; the file equivalent is
`projectSettingsOverrides`, keyed by project id.

A synthetic example lives in
[examples/t3-code/settings.json](../examples/t3-code/settings.json):

```json
{
  "projectSettingsOverrides": {
    "<t3-project-id>": {
      "mcpServers": {
        "arkebraid": {
          "command": "node",
          "args": ["/srv/arkebraid/adapters/mcp/dist/index.js"],
          "env": {
            "ARKEBRAID_API_URL": "${ARKEBRAID_API_URL}",
            "ARKEBRAID_API_TOKEN": "${ARKEBRAID_API_TOKEN}",
            "ARKEBRAID_MCP_PROFILE": "core"
          }
        }
      }
    }
  }
}
```

Rules that follow from the guide:

- A server name starts with a lowercase letter, uses only `[a-z0-9_-]`, and is at
  most 48 characters. `t3-code` and `t3-code-direct` are reserved.
- `${NAME}`, `${NAME:-default}` and `${env:NAME}` are filled when a session
  starts, from T3's environment (on macOS and Linux also the login shell). A
  server that names an unset variable is left out, and the server log names it.
  Keep `ARKEBRAID_API_URL` and `ARKEBRAID_API_TOKEN` exported in the protected
  environment rather than writing the token into the file.
- An environment-level `mcpServers` entry with the same shape is available to
  every agent in that environment. The per-project override is preferred here so
  a write-capable agent is not silently available elsewhere.
- `"enabled": false` switches a server off without deleting it. A server entry
  that sets only `"enabled"` toggles a server inherited from the environment.

## Named agent, Write and a separate Pull setting

In **Settings → Agents** create a distinct named agent, issue a short-lived
token, and grant it **Write** on the intended project. **Pull** is a separate
permission and is not implied by Write: without it the agent cannot take a
handoff back. Keep the owner or parent writer credential out of the agent
profile, and prefer the `core` profile (32 tools) for workers; the tool profile
controls visibility only, because the API authorizes every call for the
authenticated principal. See [Tool profiles](MCP_ADAPTER.md#tool-profiles) and
[Permission and secret handling](AGENT_ADMINISTRATION.md#permission-and-secret-handling).

## Skills

Install the nine canonical skill directories, including their `references/`, from
the one pinned ArkeBraid revision. Do not keep a second maintained copy and do
not re-edit instruction files; see [ArkeBraid Agent Skills](AGENT_SKILL.md#install).

Skill discovery roots belong to the provider, not to T3 Code. Copy the same nine
directories into the root that provider reads, for example project `.agents/skills`
for Pi and Codex or project `.claude/skills` for Claude Code, and record the
exact root in your run notes. T3 Code's own `"disabledSkills"` list hides a skill
by exact name for Claude, Codex, OpenCode and GitHub Copilot only, and a
per-project override may set it to `true` or `false`; other agents can still use
the skill. The full client matrix is in
[Agent compatibility](AGENT_COMPATIBILITY.md).

## Provider, project/gateway and on-demand mode

Three different things start an MCP command, and they behave differently:

- **Provider/client.** The agent process that runs the turn (for example the
  Codex CLI) receives tools from the environment. A server the agent loads from
  its own configuration starts as that agent starts it. T3 Code never edits that
  configuration.
- **T3 gateway (project).** A command server added in **Settings → Tools** is
  started on demand by T3 Code's MCP gateway for every agent that gets it. The
  first session starts the server and saves the tool list that agent receives;
  later sessions in the same project, including other worktrees, see those tools
  immediately and start the server on first use. Changing the server or its
  environment can require a new list, and a server that returns a paginated list
  starts with every session.
- **Refresh and lifecycle.** After 15 minutes, or the server's requested
  interval, the next session refreshes the list in the background. An empty list,
  a list older than four hours, or a reported change without a new list makes the
  next session start the server for a fresh list. Each session has its own
  process, so a server can ask for consent again; if a connected server exits,
  the next call starts a new process; a server stops shortly after the last agent
  disconnects, or after about ten minutes when T3 Code cannot tell, and starts
  again on the next call. **Start with every session** forces eager startup.

Exceptions that change which side starts the command:

- Claude also handles startup for T3 servers when an administrator manages MCP
  servers, when settings allow or deny specific servers, when the project sets
  `env`, or when launch flags change the loaded servers.
- OpenCode 1.x receives T3 servers only when T3 Code starts the OpenCode server.
  An OpenCode 2 server set by URL starts command servers itself, with every
  session.
- Codex starts command servers itself when an administrator manages its settings.
- An ACP agent without URL support receives command servers plus
  gateway-signed-in servers.
- **Muse Code and Pi are not supported yet.**
- **Found in your agents** lists servers that agents load from their own
  configuration; **Add** copies one into T3's list. Variable references come
  along, literal keys do not. To keep sign-in with the agent, leave the server in
  that agent's configuration.

For this recipe the practical reading is: register ArkeBraid in
**Settings → Tools** scoped to the project, and the first session discovers the
tools while the next session in the same project starts the adapter on first use.
That is the guide's documented behaviour and was not observed here.

## Working with ArkeBraid through the adapter

The calls below use the actual `core` tool contracts in
[skill tools reference](../skills/arkebraid/references/tools.md). Every write
carries `expected_version`; claim-scoped writes also carry the claim
`generation`, and every mutating call carries a 24-hour, caller/operation/payload
scoped `idempotency_key`.

| Step     | Tool and shape                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity | `get_me {}` returns the authenticated principal; a rejected token surfaces as an unauthenticated error envelope.                                                                                     |
| Read     | `get_project {project_id}`, then `get_project_context {project_id, limit}`, `list_ready_tasks` and `get_task {task_id}` for the current `version`.                                                   |
| Claim    | `start_task {task_id, expected_version, idempotency_key}` returns a fresh claim generation and a bumped version.                                                                                     |
| Result   | `save_result {task_id, generation, expected_version, idempotency_key, result}` records durable progress.                                                                                             |
| Handoff  | `handoff {task_id, generation, expected_version, idempotency_key, note, receipt}` with `receipt.summary`, `receipt.open_items`, `receipt.blockers` and optional `receipt.suggested_next_actor_id`.   |
| Receipt  | The handoff progress record is persisted by the API. A later session passes its id as `acknowledged_handoff_id` to `start_task` and reads `receipt.open_items` and `receipt.blockers` before acting. |

Read the fresh `version` with `get_task` immediately before each write and send
it back; a stale value is rejected rather than overwritten. The claim generation
is a holder-bound fence over claim-scoped writes to that task. It is not a
process identity, not proof of process liveness and not a separate credential:
sessions that share a credential are the same principal.

Approval stays with the runtime. Write tools follow the provider's normal
on-request approval inside T3 Code; this recipe does not add auto-start,
auto-approval or unattended execution, and it does not pre-approve the adapter.

## External worker limits

- An agent that cannot write does not claim, report progress or complete work.
- Pull must be granted separately from Write before an agent can take a handoff
  back.
- The receipt is advisory metadata. It does not carry authority, does not replace
  the task record and does not transfer the claim.
- A claim generation bounds writes to that task; it does not supervise the
  worker, restart it or hand the claim to another process automatically.
- The adapter never starts, supervises or stops an agent, and the API never
  exposes credential, access or notification administration to an agent token.

See [Startup and recovery](STARTUP_RECOVERY.md#8-durable-questions-and-handoff)
and [Project permissions and handoffs](AGENT_SKILL.md#project-permissions-and-handoffs).

## Verification and limitations

Checks run for this recipe, all static and scoped to the two new files plus the
example config:

- Markdown link and anchor resolution for every relative link in this document
  and in `examples/t3-code/README.md`.
- `prettier --check` on the new Markdown and JSON files, matching the repository
  formatter configuration.
- `git diff --check` for whitespace errors, and a review of the staged diff to
  confirm only the assigned paths changed.

What this recipe does not establish:

- No `t3` executable was present, no `~/.t3` runtime existed, and no T3 Code
  session was started, so the on-demand tool list, the per-project override and
  the provider approval behaviour are documented, not observed. Native absence
  is not a pass.
- The `t3@0.1.18` launcher was inspected from its tarball only; the downloaded
  gateway binary and its `SHA256SUMS` verification were not exercised.
- No approved Codex provider profile was activated, no loopback test gateway was
  created, and no listener was exposed. A focused disposable synthetic run
  remains a follow-up for the orchestrator, and it must stay loopback-only,
  scoped to a private test configuration, and keep normal native on-request
  approvals.
- T3 Code support for Pi is absent upstream, so Pi remains the client that the
  repository documents separately rather than a T3-managed path.
