# T3 Code recipe

Connect ArkeBraid's local stdio MCP adapter and the nine canonical Agent Skills to
a T3 Code environment whose sessions run through a Codex provider, while keeping
the runtime's own per-call approval prompt. The recipe is written against one
pinned ArkeBraid revision, one pinned upstream guide and one pinned npm release,
and it keeps documented behaviour separate from what was actually observed.

> **One bounded native run, nothing more.** The pinned T3 Code `0.1.18` release
> binary and the host's pinned Codex CLI `0.178.0` were run once, locally and
> loopback-only, against a disposable synthetic ArkeBraid venue: the nine
> canonical skills discovered by the provider, `get_me`, one claim, one saved
> result and one structured releasing handoff, each write approved by an ordinary
> single-action native prompt. See [Observed native run](#observed-native-run).
> Everything outside that measured scope — other providers, the refresh and
> lifecycle timings, the managed-policy install path — remains documented
> behaviour or tagged-source reading, not an observed result. See
> [Verification and limitations](#verification-and-limitations).

## Authority and versions

| Item            | Value                                                                                                                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ArkeBraid       | `2ea09a31613d9874075dd84009cd3af2c463a304`, branch `docs/t3-code-recipe`; the observed run used base `04d734084bfa04fbf6900839dab499abdaac84a7`, branch `docs/t3-native-verification`                                                                                                                  |
| Guide           | `docs/user/tools.md` at commit `9793a2a213709b1d39588d3e51cd5688cccf88b9`, byte-identical to tag `v0.1.18`; both `sha256 ecb650bafe025ae3dd5506dc21ea11204b419a1180b76a3745fbc71a297d552b` (7701 bytes)                                                                                                |
| npm release     | `t3@0.1.18`, tag `54edf6af83e72fefa86c2977afdd762b9075101c`, engines `node >=20.11`                                                                                                                                                                                                                    |
| Repository Node | `26.13.1` (`.nvmrc`, root `package.json`); the writing host reported `v26.15.0`                                                                                                                                                                                                                        |
| Provider used   | Codex CLI `0.178.0`, the host's installed provider, activated as the T3 Code `codex` provider instance for the observed run                                                                                                                                                                            |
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

Skill discovery roots belong to the provider, not to T3 Code. In the observed run
the nine directories were installed once into the project's `.agents/skills`, and
the provider's own skill list named all nine from that project root alongside the
host's pre-existing roots — so a project copy is discoverable, and a root outside
the project is not evidence that the project's copy was found. Copy the same nine
directories into the root the provider reads, for example project
`.agents/skills` for Codex or project `.claude/skills` for Claude Code, and record
the exact root in your run notes. T3 Code's own `"disabledSkills"` list hides a
skill by exact name for Claude, Codex, OpenCode and GitHub Copilot only, and a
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

The registration route above — a server added in **Settings → Tools**, or the
equivalent `projectSettingsOverrides` entry — is the pinned upstream guide's
documented behaviour and the recommended one for a normal installation. The
measured run below did **not** exercise it. That run reached the fixture adapter
through a private, process-scoped provider MCP launch override instead: the
server was passed as an extra launch argument to the provider instance, with
every inherited server explicitly disabled and no configuration file changed.
So for this recipe the on-demand startup, the saved tool list, the refresh and
the lifecycle timings above remain documented behaviour rather than an observed
result, and the `projectSettingsOverrides` route was not independently shown to
register or refresh the adapter. The other providers were not exercised either.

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

Approval stays with the runtime, and the runtime's answer is narrower than
"on-request": at the pinned versions the `approval-required` mode resolves to the
Codex `untrusted` approval policy with a read-only, network-restricted sandbox, and
each write tool call raises its own native prompt. In the observed run every
prompt offered a single ordinary Approve action, and each was used exactly once.
This recipe adds no auto-start, auto-approval or unattended execution and does not
pre-approve the adapter. See [Approval guard](#approval-guard) for the exact
mapping and the settings that select it.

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

The runtime decides whether a write tool runs, and ArkeBraid cannot grant or
withhold that. Neither the T3 Code defaults nor a model instruction can be
relied on: at tag `v0.1.18` the mode is resolved outside this recipe.

- `packages/contracts/src/providerPolicy.ts:32` — `DEFAULT_RUNTIME_MODE:
RuntimeMode = "full-access"`, with the accepted values at lines 22-27 ranked so
  that `full-access` is the broadest.
- `packages/contracts/src/settings.ts:1361` — `defaultRuntimeMode` is a
  per-project override (`ProjectSettingsOverrides`, key list at line 1321);
  line 1626 defaults the server setting to the same `full-access` value.
- `apps/server/src/cli/thread.ts:1194` — `t3_thread_launch` is called without a
  mode, so `t3 thread start` cannot choose it and inherits the project override
  or the server default. `ThreadLaunchService.ts:132` shows the launch input
  itself does carry a required `runtimeMode`.
- `packages/contracts/src/managedPolicy.ts:75` — an administrator can cap the
  ceiling with `limits.maxRuntimeMode`, read once for the server's life
  (`ThreadLaunchService.ts:400`).

Set the mode explicitly, next to the server entry, and never depend on the
default:

```json
{
  "projectSettingsOverrides": {
    "<t3-project-id>": { "defaultRuntimeMode": "approval-required" }
  }
}
```

`codexMcpToolApprovals` is not a project setting and does not belong here. It is
an environment-level `ServerSettings` field (`settings.ts:1832`) whose entries
are `{projectId, instanceId, server, tool}` with `server` limited to `t3-code`
and `t3-code-direct` (`settings.ts:1531-1536`). It therefore says nothing about
the `arkebraid` server, and an empty list does not revoke remembered operator
grants.

What the mode resolves to was observed on the real thread rather than read from
source. `approval-required` reaches the provider as `approval_policy "untrusted"`
with `approvals_reviewer "user"` and a managed `permission_profile` of
`file_system: restricted` (read-only on the workspace root) and `network:
restricted`. No runtime mode at these versions pairs `on-request` with a read-only
sandbox: the modes that select `on-request` widen the sandbox to workspace write.
The provider-instance settings carry no approval field, so the project's mode is
the only lever it has.

The prompt is the provider's own MCP elicitation, one per write tool call, worded
as a question about allowing that server to run that tool, with a single Approve
action. It is a per-call answer, not a remembered grant: the observed run answered
three prompts, one for each write call, and the read calls raised none.

An operator may add a further guard outside the product — for example a separate
permit that a fixture server checks before it accepts a write. That is an extra
safety measure of one particular test setup, not a T3 Code or ArkeBraid
requirement, and this recipe does not depend on it.

Verify the mode that actually applies, not the file. Before any thread, the
server log must contain no `failed to parse settings.json` warning: a file that
fails to parse is replaced by defaults, and the default mode is `full-access`
(reproduced on the pinned binary — `WARN failed to parse settings.json, using
defaults` with `SchemaError: Expected "approval-required" | "auto-accept-edits"
| "auto" | "full-access"`). Before any named Write-agent turn, read the mode back
from the thread: `t3 thread show <thread> --json` returns `.thread.runtimeMode`
(`orchestratorMcp.ts:590`; the list form exposes it at line 493), and the
gateway's `t3_thread_configure` reports it too
(`mcp/toolkits/thread/handlers.ts:311`). Assert `approval-required`; any other
value stops the run before the Write turn.

The approval prompt is not the only control, and a `full-access` session does not
remove the others: every adapter call is still authorized by the scopes of the
credential it presents — Read, Write and Pull are separate grants — and by the
task's claim generation. What the prompt adds is that a model cannot write to the
repository without a human answer; what it cannot do is make a read-only
credential writable.

The stronger, administrator-owned form is a managed policy file, read on Linux
from `/etc/t3code/policy.json` (macOS
`~/Library/Application Support/T3Code/policy.json`), validated by
`t3 policy check` and reported by `t3 policy show`:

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

`t3 policy check` accepted that document (exit `0`, `Managed by arkebraid
(<path>, fingerprint 3cea8a02e716)`) and rejected a ceiling outside the four
modes with exit `77` and `ManagedPolicyFileError … Expected "approval-required" |
"auto-accept-edits" | "auto" | "full-access" at ["limits"]["maxRuntimeMode"]` —
fail-closed, unlike the `settings.json` fallback above. The ceiling is the
stronger half, because it holds even when a project override is broader; the
summary renders it as `<organization> limits threads to <label>`
(`managedPolicy.ts:214-216`). Installing a policy is a system change and is
outside this recipe.

Identity stays out of the file. The adapter token lives in the environment T3
starts sessions from, and `get_me` confirms the principal. A token never goes
into `settings.json`, a prompt or a log, and the pairing token the gateway prints
belongs to the T3 client, not to ArkeBraid.

## Observed native run

One bounded local run at the pinned versions, against a disposable synthetic
venue on loopback. It touched no production origin, no global configuration file
and no real credential.

| Item                 | Observed value                                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versions             | T3 Code `0.1.18` (the release binary above) and Codex CLI `0.178.0`, the host's installed provider                                                                                                                                                                                                                                                                      |
| Isolation            | One private disposable T3 home and project, one loopback-only gateway, one provider process; the host's global Codex configuration and sign-in were not modified. The fixture adapter reached the provider through a process-scoped launch override on that instance, with every inherited server explicitly disabled — not through a **Settings → Tools** registration |
| Skills               | The nine canonical skill directories installed once in the project's `.agents/skills`; the provider's own skill list named all nine from that root                                                                                                                                                                                                                      |
| Identity             | `get_me {}` returned the synthetic agent principal, kind `agent`, member role, matching the venue's fixture record                                                                                                                                                                                                                                                      |
| Read                 | `get_task {task_id}` returned the task at version 1 with no claim                                                                                                                                                                                                                                                                                                       |
| Claim                | `start_task {task_id, expected_version: 1, idempotency_key}` returned version 2 and a fresh claim generation                                                                                                                                                                                                                                                            |
| Result               | `save_result {task_id, generation, expected_version: 2, idempotency_key, result}` returned version 3                                                                                                                                                                                                                                                                    |
| Handoff              | `handoff {task_id, generation, expected_version: 3, idempotency_key, note, release: true, receipt{...}}` returned version 4 with the claim released                                                                                                                                                                                                                     |
| Approval             | Three native prompts, one per write call, each resolved by a single Approve action; the read calls raised none; the thread's runtime mode stayed `approval-required` for all four turns                                                                                                                                                                                 |
| Independent readback | The venue's own API and database readback agreed on versions 1 to 4, one generation for every claim-scoped write, the named actor, one `result` and one `handoff` progress record, `active_claim` null, and a replayed permit denied with `403`                                                                                                                         |

The run used a single thread and four turns. It is one synthetic exercise of the
happy path, not a coverage claim.

## Earlier binary and tagged-source observations

Before the run above, the pinned release binary was digest-verified and executed
in isolation.

| Item                | Observed value                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Release integrity   | `t3-0.1.18-linux-x64.tar.gz` `sha256 f0e117ca…f75b2`, equal to the release asset digest and to the `SHA256SUMS` line; member `t3-linux-x64/t3` `sha256 50835c62…84193`, `cmp`-identical to the executed copy                                                                                                                                                                                           |
| CLI and gateway     | `t3 --version` → `t3 v0.1.18`; `t3 thread start --help` has no runtime-mode flag; one `t3 serve --host 127.0.0.1 --port 59463 --base-dir <private home> --no-browser` run gave `GET /` → `200`, only that listener, `server-runtime.json` with `managedPolicy null`, and was stopped                                                                                                                   |
| Settings and policy | A clean `settings.json` parsed silently, while `defaultRuntimeMode: "bogus-mode"` produced the `WARN failed to parse settings.json, using defaults` warning above; `t3 policy check` accepted a `limits.maxRuntimeMode: "approval-required"` ceiling with a locked setting (exit `0`) and rejected an out-of-range ceiling with exit `77` (`ManagedPolicyFileError … at ["limits"]["maxRuntimeMode"]`) |
| No global change    | No system policy file was created and the host's global Codex configuration was not modified; the run used a private disposable home and project rather than `~/.t3`, and `~/.codex/config.toml` stayed at `sha256 832b0dd4…4a60`                                                                                                                                                                      |

Still not observed: the refresh and lifecycle timings, an MCP server omitted for
an unset variable, and every provider other than Codex. Those remain the guide's
documented behaviour.

## Reproducing the run

The commands below are the shape of the observed run, with placeholders for the
private home, the project and the approved model. The observed run passed the
fixture server to the provider as a process-scoped launch override rather than
through the **Settings → Tools** registration above, so the registration step is
the guide's recommendation and not part of what was measured. Run these against a
disposable project and a disposable ArkeBraid database, and never against a
production origin. The gateway runs in its own terminal and stays up; the
`thread` commands go in a separate shell that exports `T3CODE_HOME` and the
fixture variables:

```sh
T3=/opt/t3/0.1.18/t3                 # the digest-verified binary above
export T3CODE_HOME=/srv/t3-private-home

"$T3" serve --host 127.0.0.1 --port 47831 --base-dir "$T3CODE_HOME" --no-browser
"$T3" project add /srv/arkebraid-fixture --title "T3 recipe fixture"

# 1. Read-only turn first: the provider discovers the tools and reads identity.
"$T3" thread start /srv/arkebraid-fixture \
  --provider codex --model "$MODEL" --wait --json \
  - < /srv/t3-fixture/read-turn.md

# 2. Assert the mode that actually applies, before any Write turn.
"$T3" thread show "$THREAD" --json | jq -r '.thread.runtimeMode'   # approval-required

# 3. Only then send the write turn, one call per turn.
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

A read-only turn is not the same as a read-only credential: the credential, not
the prompt, decides what the adapter can do. Start with a token scoped read-only,
assert the mode, and only then grant Write for the write turn. Keep the exact
identity (`get_me`) and the thread id in the evidence, and no token.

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
  `GET /`; the observed run's gateway was loopback-only and was shut down together
  with its provider process.
- Settings strictness: a deliberately bad `defaultRuntimeMode` reproduced the
  fail-open default warning, and the clean file produced none.
- Policy validation: `t3 policy check` on the prepared approval-guard document,
  including the `limits.maxRuntimeMode` ceiling, and a negative run with an
  out-of-range ceiling that exited `77`.
- Tagged source reads: the mode default, the project override, the launch input
  and the policy ceiling were confirmed at `v0.1.18` in the files named in
  [Authority and versions](#authority-and-versions), so the approval guard rests
  on read source rather than on a guess about defaults.
- The observed native run above, with the venue's own API and database readback
  agreeing with the provider's tool results on identity, versions, generation and
  claim release.

What this recipe does not establish:

- The run covered one provider, one runtime mode and one happy path. Other
  providers, other runtime modes, the refresh and lifecycle timings, concurrent
  claims and failure handling were not exercised, so those remain documented
  behaviour.
- The `t3@0.1.18` npm launcher was not exercised; the release asset was fetched
  and digest-checked directly instead.
- The managed policy was validated but not installed, because
  `/etc/t3code/policy.json` is a system change. Without it the approval guard
  rests on the project override in the private `settings.json`, on the read-back
  of the thread's runtime mode, and on asserting that its parse warning is
  absent.
- The observed run is one synthetic exercise, not a coverage claim, and it does
  not replace the repository's own test suites.
- T3 Code support for Pi is absent upstream, so Pi remains the client that the
  repository documents separately rather than a T3-managed path.
