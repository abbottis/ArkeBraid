# T3 Code recipe

Connect ArkeBraid's local stdio MCP adapter and the nine canonical Agent Skills to
a T3 Code environment whose sessions run through a Codex provider, while keeping
the runtime's normal on-request approvals. The recipe is written against one
pinned ArkeBraid revision, one pinned upstream guide and one pinned npm release,
and it keeps documented behaviour separate from what was actually observed.

> **Native absence is not a pass.** The pinned `t3` v0.1.18 Linux x64 release
> binary was digest-verified and executed in isolation — version, CLI surface and
> a loopback-only gateway — but no provider session, tool list or model trial was
> started. The approval default and the project override were read from the tagged
> source instead. Everything about tool discovery, per-project overrides and
> provider approval below therefore remains documented behaviour, not an observed
> run. See [Observed native scope](#observed-native-scope) and
> [Verification and limitations](#verification-and-limitations).

## Authority and versions

| Item            | Value                                                                                                                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ArkeBraid       | `2ea09a31613d9874075dd84009cd3af2c463a304`, branch `docs/t3-code-recipe`                                                                                                                                                                                                                               |
| Guide           | `docs/user/tools.md` at commit `9793a2a213709b1d39588d3e51cd5688cccf88b9`, byte-identical to tag `v0.1.18`; both `sha256 ecb650bafe025ae3dd5506dc21ea11204b419a1180b76a3745fbc71a297d552b` (7701 bytes)                                                                                                |
| npm release     | `t3@0.1.18`, tag `54edf6af83e72fefa86c2977afdd762b9075101c`, engines `node >=20.11`                                                                                                                                                                                                                    |
| Repository Node | `26.13.1` (`.nvmrc`, root `package.json`); the writing host reported `v26.15.0`                                                                                                                                                                                                                        |
| Provider seen   | `codex-cli 0.178.0` on the host; not activated as a T3 provider here                                                                                                                                                                                                                                   |
| Release binary  | `t3-0.1.18-linux-x64.tar.gz` `sha256 f0e117ca1fd9319a6161db432f99db7f51ef26d59e1efdb5dd3001eab97f75b2`, equal to the release asset digest and the `SHA256SUMS` line; member `t3-linux-x64/t3` `sha256 50835c62e81c30aa7b340d45792f1a5c91dfb29b188db2f5bb3f67505f884193`; `t3 --version` → `t3 v0.1.18` |

The guide was read from
`https://github.com/pingdotgg/t3code/blob/9793a2a213709b1d39588d3e51cd5688cccf88b9/docs/user/tools.md`.
The npm package is a launcher, not the gateway. `t3@0.1.18` ships only
`bin/t3.mjs`, `dist/bin.mjs`, `package.json` and `README.md`; it downloads
`t3-0.1.18-<platform>.tar.gz` (or `.zip`) from
`https://github.com/pingdotgg/t3code/releases/download`, verifies it against the
release `SHA256SUMS`, and spawns the self-contained executable from
`${T3CODE_HOME:-~/.t3}/runtime/versions/0.1.18`. That launcher path was not
exercised: the release asset was fetched directly, its digest was checked against
both the release asset metadata and `SHA256SUMS`, and the extracted executable was
run from a private directory. Check the installed release separately from upstream
`main`: the pinned tag does not document `main`'s newer `--local` option, and the
CLI surface observed on the binary is the `v0.1.18` one.

Behaviour the guide does not state — the mode default, the project override and
the policy ceiling — was read from the same tag `v0.1.18`:
`packages/contracts/src/providerPolicy.ts`, `packages/contracts/src/settings.ts`,
`packages/contracts/src/managedPolicy.ts`,
`packages/contracts/src/orchestratorMcp.ts`, `apps/server/src/cli/thread.ts`,
`apps/server/src/orchestration-v2/ThreadLaunchService.ts` and
`apps/server/src/mcp/toolkits/thread/handlers.ts`. Line numbers in this document
refer to that tag.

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
      "defaultRuntimeMode": "approval-required",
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

The project override also carries `defaultRuntimeMode`, so the mode travels with
the same project entry as the server and is not left to the server default; see
[Approval guard](#approval-guard).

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
exact root in your run notes. On the pinned binary the Codex provider probe listed
the nine skill directories it found under `~/.agents/skills` and `~/.codex/skills`,
which is why the root belongs to the provider and not to the T3 settings file. T3 Code's own `"disabledSkills"` list hides a skill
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
That is the guide's documented behaviour. The gateway's on-demand startup was not
observed here, because no session was started.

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
The concrete switch is the `defaultRuntimeMode` setting described in
[Approval guard](#approval-guard).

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

## Approval guard

The runtime decides whether a write tool runs; ArkeBraid cannot grant or
withhold that, and neither the T3 Code defaults nor a model instruction can be
relied on. At tag `v0.1.18` the mode is resolved outside this recipe's control,
in four places read from the tagged source:

- `packages/contracts/src/providerPolicy.ts:32` defines
  `DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access"`; the accepted values
  `approval-required`, `auto-accept-edits`, `auto` and `full-access` are listed
  at lines 22-27. The default is the most permissive value, and
  `RUNTIME_MODE_RANK` orders it above the other three.
- `packages/contracts/src/settings.ts:1361` exposes `defaultRuntimeMode` as a
  per-project override (`ProjectSettingsOverrides`, listed as a project-scoped
  key at line 1321), while line 1626 defaults the server setting to that same
  `full-access` value.
- `apps/server/src/cli/thread.ts:1194` calls `t3_thread_launch` with no mode, so
  `t3 thread start` cannot choose the mode and inherits the project override or
  the server default. `apps/server/src/orchestration-v2/ThreadLaunchService.ts:132`
  shows the launch input itself does carry a required `runtimeMode`.
- `packages/contracts/src/managedPolicy.ts:75` lets an administrator cap the
  ceiling with `limits.maxRuntimeMode`, which `ThreadLaunchService.ts:400` reads
  once for the server's life.

Set the mode explicitly for the project, next to the server entry, and never
depend on the default:

```json
{
  "projectSettingsOverrides": {
    "<t3-project-id>": {
      "defaultRuntimeMode": "approval-required",
      "codexMcpToolApprovals": []
    }
  }
}
```

Then verify the mode that actually applies, not the file. Before any thread, the
server log must contain no `failed to parse settings.json` warning. Before any
named Write-agent turn, start the thread with a read-only probe message and read
the mode back: `t3 thread show <thread> --json` returns `.thread.runtimeMode`
(`packages/contracts/src/orchestratorMcp.ts:590`; the list form exposes the same
field per thread at line 493), and the gateway's `t3_thread_configure` reports
it too (`apps/server/src/mcp/toolkits/thread/handlers.ts:311`). Assert
`approval-required` there; any other value stops the run before the Write turn
is sent.

Two failure modes matter. The first was reproduced on the pinned binary; the
second follows from the session rules in the shipped bundle:

- A settings file that fails to parse is replaced by defaults, and the default
  runtime mode is `full-access`. The server log then reports
  `WARN failed to parse settings.json, using defaults` together with
  `SchemaError: Expected "approval-required" | "auto-accept-edits" | "auto" | "full-access"`.
  Assert that this warning is absent before any thread is started.
- In the shipped bundle a session whose mode is not `full-access` builds
  `shell → ask`, `edit → ask` unless the mode is `auto-accept-edits`, and asks
  for MCP tools; a `full-access` session allows `*`. The approval prompt is
  therefore the only thing between the adapter and a repository write.

The stronger, administrator-owned form is a managed policy file. On Linux it is
read from `/etc/t3code/policy.json` (macOS:
`~/Library/Application Support/T3Code/policy.json`), it validates with
`t3 policy check` and it is reported by `t3 policy show`. A policy can lock
`defaultRuntimeMode`, `mcpServers` and `codexMcpToolApprovals`, for example:

```json
{
  "schemaVersion": 1,
  "organization": "arkebraid",
  "limits": { "maxRuntimeMode": "approval-required" },
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": true }
  }
}
```

`t3 policy check` accepted exactly that document — settings and limits together —
and printed `Managed by arkebraid (<path>, fingerprint 3cea8a02e716)` with the
locked setting and the ceiling, exit `0`. A ceiling value outside the four
accepted modes fails closed instead: the same command exits `77` with
`ManagedPolicyFileError: T3 Code cannot use the managed policy at <path>: …
Expected "approval-required" | "auto-accept-edits" | "auto" | "full-access" at
["limits"]["maxRuntimeMode"]` and the note that the server will not start until
an administrator fixes it. That is the opposite of the `settings.json` behaviour
above, which falls back to `full-access`. `interactionMode` is not a manageable
setting in this release. The ceiling is the stronger half, because it holds even
when a project override or a future default is broader; the policy summary
renders it as `<organization> limits threads to <label>`
(`managedPolicy.ts:214-216`). Installing a policy is a system change and is
outside this recipe.

Identity stays out of the file. The adapter token lives in the environment T3
starts sessions from, and `get_me` confirms the principal. A token never goes
into `settings.json`, a prompt or a log, and the pairing token the gateway prints
belongs to the T3 client, not to ArkeBraid, so it is never written to evidence.

## Observed native scope

The pinned release binary was digest-verified and executed in isolation; no
provider session was started.

| Item              | Observed value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release tarball   | `t3-0.1.18-linux-x64.tar.gz`, `sha256 f0e117ca1fd9319a6161db432f99db7f51ef26d59e1efdb5dd3001eab97f75b2`, equal to the release asset digest and to the `SHA256SUMS` line for that asset                                                                                                                                                                                                                                                                                                                                                 |
| Executable member | `t3-linux-x64/t3`, `sha256 50835c62e81c30aa7b340d45792f1a5c91dfb29b188db2f5bb3f67505f884193`, byte-identical (`cmp`) to the copy that was executed                                                                                                                                                                                                                                                                                                                                                                                     |
| Version run       | `t3 --version` → `t3 v0.1.18` from a private home; no global state created                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| CLI surface       | `t3 --help` lists `serve`, `app`, `pair`, `auth`, `environment`, `mcp`, `browser`, `project`, `thread`, `usage`, `workflow`, `up`, `status`, `service`, `policy`, `doctor`, `install` and others; `t3 thread start --help` has no runtime-mode flag                                                                                                                                                                                                                                                                                    |
| Gateway           | `t3 serve --host 127.0.0.1 --port 59463 --base-dir <private home> --no-browser` → `Listening on http://127.0.0.1:59463`; `GET /` → `200`                                                                                                                                                                                                                                                                                                                                                                                               |
| Bound sockets     | `127.0.0.1:59463` only; `t3 status --json` reported `service.installed false`, `connect.enabled false`, `lan.enabled false`                                                                                                                                                                                                                                                                                                                                                                                                            |
| Runtime record    | `userdata/server-runtime.json` → `host 127.0.0.1`, `port 59463`, `serverVersion 0.1.18`, `managedPolicy null`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Settings parse    | A clean file parsed silently; a file with `defaultRuntimeMode: "bogus-mode"` produced the `WARN failed to parse settings.json, using defaults` warning above                                                                                                                                                                                                                                                                                                                                                                           |
| Policy validation | `t3 policy check` accepted `defaultRuntimeMode`, `mcpServers` and `codexMcpToolApprovals` directives with `{"value": …, "locked": true}`, and accepted a `limits.maxRuntimeMode: "approval-required"` ceiling together with a locked setting (exit `0`, `Managed by arkebraid (…, fingerprint 3cea8a02e716)`). An out-of-range ceiling exited `77` with `ManagedPolicyFileError … Expected "approval-required" \| "auto-accept-edits" \| "auto" \| "full-access" at ["limits"]["maxRuntimeMode"]`, so an invalid policy is fail-closed |
| Provider sessions | None: `userdata/provider-processes/` stayed empty and no session was created. The provider probe only read the installed providers and cached the nine ArkeBraid skills it found under `~/.agents/skills` and `~/.codex/skills`                                                                                                                                                                                                                                                                                                        |
| Global state      | Before and after: no `~/.t3`, no `/etc/t3code`, `~/.codex/config.toml` unchanged at `sha256 832b0dd4e7153f6f94866153f89907204b7eb5cce30c48ecf1f2299781184a60`                                                                                                                                                                                                                                                                                                                                                                          |

Not observed: the on-demand tool list, a per-project `projectSettingsOverrides`
effect, an MCP server omitted for an unset variable, and any provider turn. Those
remain the guide's documented behaviour.

## Prepared isolated run

The commands below are prepared but were not run, because a thread needs an
approved provider profile, fixture grants and an owner-approved test token, and
because a fixture must not run concurrently with the venue that is in use. Run
them against a disposable project and a disposable ArkeBraid database:

```sh
T3=/opt/t3/0.1.18/t3                 # the digest-verified binary above
export T3CODE_HOME=/srv/t3-private-home

"$T3" serve --host 127.0.0.1 --port 47831 --base-dir "$T3CODE_HOME" --no-browser
"$T3" project add /srv/arkebraid-fixture --title "T3 recipe fixture"

# 1. Read-only probe turn: no Write tool is named in this message.
"$T3" thread start /srv/arkebraid-fixture \
  --provider codex --model <approved-model> --wait --json \
  - < /srv/t3-fixture/probe.md

# 2. Assert the mode that actually applies, before any Write turn.
"$T3" thread show "$THREAD" --json | jq -r '.thread.runtimeMode'   # approval-required

# 3. Only then send the Write-agent turn.
"$T3" thread send "$THREAD" --wait --json - < /srv/t3-fixture/write-turn.md
```

Check all of the following before the thread, and treat any failure as a stop:

1. The server log contains no `failed to parse settings.json` warning.
2. `t3 status --json` still reports the service as not installed, Connect
   disabled and LAN disabled.
3. `ss -ltn` shows the port bound to `127.0.0.1` only, and no other listener was
   added.
4. `t3 policy show` names the managed policy and says the running server loaded
   it, when an administrator has installed one.
5. The thread record reports `approval-required` after the probe turn, as shown
   above. A different value is a failed setup, not a result, and the Write turn
   is not sent.

Keep the exact identity (`get_me`) and the thread id in the evidence, and no
token.

## Verification and limitations

Checks run for this recipe:

- Markdown link and anchor resolution for every relative link in this document
  and in `examples/t3-code/README.md`.
- `prettier --check` on the new Markdown and JSON files, matching the repository
  formatter configuration.
- `git diff --check` for whitespace errors, and a review of the staged diff to
  confirm only the assigned paths changed.
- Release integrity: the downloaded `t3-0.1.18-linux-x64.tar.gz` matched both the
  GitHub release asset digest and the `SHA256SUMS` line, and the extracted
  `t3-linux-x64/t3` member was byte-identical to the executed copy.
- Isolated execution: `t3 --version` and `t3 --help` from a private home, with no
  global state created.
- Loopback gateway: one `t3 serve` run on `127.0.0.1`, verified with `ss` and a
  `GET /`, then stopped; no provider process was created.
- Settings strictness: a deliberately bad `defaultRuntimeMode` reproduced the
  fail-open default warning, and the clean file produced none.
- Policy validation: `t3 policy check` on the prepared approval-guard document,
  including the `limits.maxRuntimeMode` ceiling, and a negative run with an
  out-of-range ceiling that exited `77`.
- Tagged source reads: the mode default, the project override, the launch input
  and the policy ceiling were confirmed at `v0.1.18` in the files named in
  [Authority and versions](#authority-and-versions), so the approval guard rests
  on read source rather than on a guess about defaults.

What this recipe does not establish:

- No provider session, tool list, per-project override effect or model trial was
  observed, so those remain documented behaviour. Native absence is not a pass:
  the binary and a loopback gateway were observed, the session path was not.
- The `t3@0.1.18` npm launcher was not exercised; the release asset was fetched
  and digest-checked directly instead.
- The managed policy was validated but not installed, because
  `/etc/t3code/policy.json` is a system change. Without it the approval guard
  rests on the project override in the private `settings.json`, on the read-back
  of the thread's runtime mode, and on asserting that its parse warning is
  absent.
- A focused disposable synthetic run remains a follow-up for the orchestrator. It
  must stay loopback-only, scoped to a private test configuration, and keep normal
  native on-request approvals.
- T3 Code support for Pi is absent upstream, so Pi remains the client that the
  repository documents separately rather than a T3-managed path.
