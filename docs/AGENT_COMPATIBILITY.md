# ArkeBraid MCP and Agent Skills compatibility

For project-connected workflows, use the same ArkeBraid stdio MCP adapter.
Choose a package from the [Agent Skills guide](AGENT_SKILL.md) and copy its
complete directory onto the host that runs the client.
The adapter starts locally to that client and connects to the configured
ArkeBraid HTTPS origin. It uses a project-scoped token. Keep the token in the
operator's protected environment or secret store. The client configuration can
reference the variable or a host-local launcher that obtains it from that
store. Keep launcher and secret-store permissions independent of project
instructions.

The existing [setup guide](../skills/arkebraid/references/setup.md) describes the
build, token inputs and Pi and Codex setup. These projects support installing the
skill directory without changing its instruction files.

## Compatibility and deprecation policy

The public surface is the documented HTTP API, the MCP tool profiles and the
portable export formats. This policy records the compatibility that is actually
implemented today; it does not promise a future rule, a sunset date or an
immutable authorization boundary. A material compatibility change — removing a
documented field, enum value, error code or target authorization check — is a
separate decision requiring its own proposal and owner approval.

- **Stable defaults.** `GET …/export` with no `format` is the frozen V1 shape,
  and the default request/response envelope, the legacy `external_links`
  collection, legacy claim behavior and server-side defaults are unchanged. V1
  is never re-versioned to carry a newer collection.
- **Explicit versioned opt-ins.** Newer collections are reachable only through
  an explicit `format` selector (`v2`–`v8`) or a documented response opt-in, so
  a strict reader that does not ask for them is unaffected. An optional field a
  consumer ignores does not by itself make a newer shape compatible with an
  older strict reader; V8 task estimates are a separate nullable planning
  projection and never enter an old core task payload, and context-snapshot text
  is out of interchange and never enters a project export.
- **Project import, not operational restore.** Every project import requires a
  current human workspace-owner session and the version-specific consent flags
  (`restore_decisions` for V2–V4, plus `restore_reviews`, `restore_recurrence`,
  `restore_milestones` and `restore_estimates` for V8). This is the portability
  project-bundle restore; the operational database restore is separate and is
  described in [DATABASE.md](DATABASE.md). No selector or token can restore
  authority.
- **Confirmed additivity.** The published v0.3.0 tool names remain in each
  profile and the default profile behavior is unchanged; additions are additive
  within the current line. This records what is observed, not a rule about
  future versions.

The published v0.3.0 default V1 export shape is frozen as a fixture and
re-parsed by the current contract schemas in
`packages/contracts/src/portability.compat.test.ts`, so the old request and
response shape is checked against the published baseline rather than against the
current schema. The adapter tool counts in this document are measured inventories
for this repository, not a claim that any third-party client natively supports
them.

## Credentials, principals and authorization

A claim generation is a holder-bound fence over claim-scoped writes to a task,
not a process identity, not proof of process liveness and not a separate
credential. Sessions that use the same credential are the same principal and can
act on its current generation with that principal's applicable rights. Prompts
and MCP profile visibility do not enforce server authorization; the API enforces
permissions for the authenticated principal.

Two operating patterns are permitted: a parent that is the sole ArkeBraid
writer, whose workers have no writer access and return findings through their
harness; or independently accountable named agents, each with a distinct,
correctly scoped credential. Do not share or inherit a parent's writer
credential. Workers without write access do not claim, report progress or
complete on the parent's behalf.

## Capability presets

An agent project grant may carry an optional capability preset beside its
read/write level and pull flag. **Legacy agent** (`NULL`) keeps the current agent
reach. **Planner**, **Worker** and **Reviewer** narrow it: a preset can never
widen the legacy reach, and none of them grants review decisions, owner recovery,
quick completion, project settings, labels, member administration or lifecycle
state. `reviewer` is deliberately nonbinding: it only reaches read and
collaboration, so a Reviewer can read, comment and answer permitted questions but
never binds or recovers work. Human-only and owner-only actions are re-checked
inside the locked transaction, so a preset cannot turn a coarse write grant into
one of them.

The preset is enforced by the locked domain grant, not by the coarse route
precheck. A route policy such as `project:write` only decides whether a caller
reaches the handler; the domain action gate then decides whether the agent's
preset permits that specific action. That is also why an owner-only route such as
project import stays closed to an agent even though its coarse precheck is a
project-level policy: the import command re-checks owner authority and a session
proof inside its transaction.

A read-level grant keeps a stored preset dormant. The grant read reports the
stored preset but only the `read` capability, and no shared write is possible
until the level is raised again.

## Reusable template reads

The `planning` and `full` MCP profiles expose two bounded read-only template
tools: `list_project_templates` (project-scoped summaries with cursor and
explicit archived opt-in) and `get_project_template` (detail with the immutable
portable payload and strong version). `core` is unchanged. Standalone export and
every template write remain HTTP-only: capture, import, metadata edits,
archive/restore and apply are human-session project writes, and applying a
project template additionally requires the workspace owner. An agent token can
therefore read a template but can never create or apply one. The MCP route
matrix in [MCP_ADAPTER.md](MCP_ADAPTER.md) records each exclusion.

## Milestone reads

The `planning` and `full` MCP profiles expose four bounded read-only milestone
tools: `list_project_milestones` (project-scoped summaries with cursor and
explicit archived opt-in), `get_project_milestone` (detail with derived
progress and strong version), `get_task_milestone` (the optional membership
envelope, `milestone_id` null when unassigned) and `list_milestone_tasks`
(non-trashed tasks for one required milestone selector, including done and
cancelled planning members). `core` is unchanged. Every milestone write
remains HTTP-only and human-session: create, metadata edits, archive/restore
and membership assignment are ordinary project/task writes, and an agent token
can therefore read a milestone but never create, edit or assign one. The MCP
route matrix in [MCP_ADAPTER.md](MCP_ADAPTER.md) records each exclusion.

## Cooperative outcome notes (WP09B)

A cooperative outcome can be recorded today only as an ordinary attributed task
comment by an actor with existing scoped collaboration write authority. Project
write alone can be narrowed by capability. The MCP `add_comment` tool is exposed
in the `planning` and `full` profiles only, not `core`; do not broaden a profile
or grant to make a note possible, and let the owner post it through ordinary
manual collaboration instead.

The comment surface has no generation precondition, so a note is not
verification and not a structured event; it does not change the claim, task
version, lifecycle or progress timing and never releases a claim. Pi 1.10.0
documents `agent_end`, `agent_settled` and `session_shutdown`, but these are
documented events, not a verified callback and not confirmed process death; no
harness hook was installed or tested. See the
[operational sequence](STARTUP_RECOVERY.md#cooperative-outcome-note-wp09b),
[ADR 0003](adr/0003-harness-outcome-trust.md) and
[roadmap](ROADMAP.md#interoperability).

## Client setup and evidence

The six most recent native records are documented in the
[native client trials](NATIVE_CLIENT_TRIALS.md), which separates skill
discovery, reading, native invocation, approvals, operator interventions and
measured gaps for each client. The table below keeps every earlier record.

| Client                 | Skill discovery root                                                      | Local MCP registration                                                                                                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pi                     | `~/.agents/skills` or project `.agents/skills`                            | `pi mcp add` with a stdio command                                                                                                                                   | Pi 1.10.0, as a distinct named principal under ordinary on-request controls: scoped reads, claim, saved progress and released handoff verified; in that same isolated run a distinct Codex writer resumed the released handoff.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Codex                  | `~/.agents/skills` or project `.agents/skills`                            | `mcp_servers.arkebraid` in TOML with `command`, `args` and `env_vars`                                                                                               | Codex CLI 0.178.0, as a distinct named writer with its own credential, reconstructed from persisted context and completed the resumed handoff with a new generation, an exact acknowledgement and result record in one isolated controlled run under ordinary on-request and read-only controls. Codex 0.175.0 previously discovered the skill and parsed the MCP registration in an isolated profile, but its write approval stopped the earlier claim test. One observed run, not universal client support. [Skills](https://learn.chatgpt.com/docs/build-skills) · [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) ·                                                                                                                           |
| T3 Code                | Provider-owned; the observed run used project `.agents/skills`            | Process-scoped provider launch override; **Settings → Tools** is documented only                                                                                    | T3 Code `0.1.18` with the host's pinned Codex CLI `0.178.0`: one isolated native same-thread trial on a disposable loopback venue in the approved `approval-required` mode (read-only, network-restricted) — `get_me` identity, one claim, one saved result and one structured releasing handoff, every write call resolved by a single ordinary native approval prompt, plus a separate fixture-side permit guard, and all nine canonical directories from the project root. The measured adapter was process-scoped, so other providers and hosted scope stay unproven. [T3 Code recipe](T3_CODE_RECIPE.md)                                                                                                                                                  |
| Muse Code              | Project `.agents/skills`                                                  | Not reported                                                                                                                                                        | Muse Code 1.5.5 build 1.5.5-R11585.1 on one disposable chain: the native project skill listing found the nine skills, scoped read, claim, the email edit, saved progress and a structured releasing receipt were observed, and the following Claude run verified the receipt, test and exact commit. The shell test and commit were operator-assisted. 0 interactive prompts. [Trials](NATIVE_CLIENT_TRIALS.md#muse-code)                                                                                                                                                                                                                                                                                                                                      |
| Claude Code            | Project `.claude/skills`                                                  | `mcpServers.arkebraid` in `.mcp.json` with `type: "stdio"`, a command, arguments and environment variable references                                                | Claude Code 2.1.358, as a distinct named writer under scoped native permission rules: all nine skills listed, `Skill(arkebraid)` invoked, scoped reads, the Muse receipt, test and exact commit validated, web edit and `test_web` green, progress saved and a structured handoff released, with 0 interactive prompts and 2 denied tool attempts. 2.1.337 earlier connected over stdio without skill invocation. [Trials](NATIVE_CLIENT_TRIALS.md#claude-code) · [Skills](https://code.claude.com/docs/en/skills) · [MCP](https://code.claude.com/docs/en/mcp).                                                                                                                                                                                               |
| Mistral Vibe           | Not reported                                                              | Not reported                                                                                                                                                        | Mistral Vibe 3.2.10 on one disposable chain: scoped read, exact acknowledgement of the Claude receipt, mobile edit, passing `test_mobile`, commit, saved progress and a structured release were observed. Two initialization attempts failed at authentication before the operator renewed the login, and the CLI returned `turn_limit` after handoff, with 0 interactive prompts and 2 headless Bash denials. [Trials](NATIVE_CLIENT_TRIALS.md#mistral-vibe)                                                                                                                                                                                                                                                                                                  |
| Grok Build             | Project `.grok/skills` or `.agents/skills`                                | `mcp_servers.arkebraid` in TOML with command and arguments                                                                                                          | Grok Build 2.0.31 unified (public 1.0.122): isolated native inspect listed the nine project skills and the stdio catalogue connected after the synthetic directory was trusted. The final headless run acknowledged the Vibe receipt, fixed export, passed `test_export`, committed, saved progress and released a structured receipt under precise native allow rules with 0 interactive approvals. Three earlier headless attempts were blocked by permission. [Trials](NATIVE_CLIENT_TRIALS.md#grok-build) · [Skills](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/08-skills.md) · [MCP](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/07-mcp-servers.md). |
| OpenCode               | Project `.opencode/skills` or `.agents/skills`                            | In OpenCode V2, `mcp.servers.arkebraid` with `type: "local"`, a command array and `{env:NAME}` references                                                           | OpenCode 2.7.0 on one disposable chain: a cold `mcp list --standalone` reproduced the empty-registry result, and the warmed same-service same-directory service connected and ran the native skill through `test_catalog`, commit and saved result, with a second turn releasing the handoff after the first hit its time limit. 2.4.6 earlier loaded the configuration source only. See the [cold-location diagnostic](NATIVE_CLIENT_TRIALS.md#opencode-270-cold-location-diagnostic). [Skills](https://opencode.ai/docs/skills/) · [MCP](https://opencode.ai/docs/mcp-servers/).                                                                                                                                                                             |
| Google Antigravity CLI | Project `.agents/skills`                                                  | Not reported                                                                                                                                                        | Google Antigravity CLI 1.6.6 on one disposable chain: the nine release skills were installed, the native run read the `arkebraid` skill and discovered the stdio tools, then verified and acknowledged the OpenCode receipt, fixed search, passed `test_search`, committed, saved progress and released a structured receipt with 0 interactive prompts. The print turn timed out after those effects and independent readback confirmed the release. [Trials](NATIVE_CLIENT_TRIALS.md#google-antigravity-cli)                                                                                                                                                                                                                                                 |
| Hermes Agent           | Profile `skills/` or trusted project `.hermes/skills` or `.agents/skills` | `mcp_servers.arkebraid` in YAML with command and arguments. Use a protected launcher or explicit environment forwarding because Hermes filters inherited variables. | Documented transport and skill format. Runtime check pending. [Skills](https://hermesagent.com/docs/user-guide/features/skills) · [MCP](https://hermesagent.com/docs/user-guide/features/mcp).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| OpenClaw               | Agent workspace `skills/` or user `~/.openclaw/skills`                    | `mcp.servers.arkebraid` on the Gateway using stdio. The Gateway host needs the adapter and the protected token setup.                                               | Documented transport and skill format. Gateway and agent policy checks pending. [Skills](https://docs.openclaw.ai/tools/skills) · [MCP](https://docs.openclaw.ai/tools/mcp).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

An early generic MCP SDK check negotiated stdio with the built adapter,
discovered the registered surface for the selected profile and called `get_me`
against a loopback fixture; that historical record is protocol-level only and
does not verify any native client's skill invocation, approval behavior or
scoped read. A later isolated verification used a real pinned child stdio SDK
process against an isolated service fixture: it observed 32, 77 and 83
registered tools for `core`, `planning` and `full` and the full surface when the
profile was omitted, then used one actual named authenticated Read grant to read
its own project and project context with `ready_tasks.status: "forbidden"`,
receive `404 not_found` for a foreign project and its context, reconnect after a
normal process exit, and fail invalid configuration without printing a
credential. The client-specific checks above exercise separate discovery,
configuration and approval behavior.

## Verify another client

1. Install the same skill directory in the runtime and confirm it is discoverable
   under the name `arkebraid`. Resolve its referenced files from the installed
   directory.
2. Connect the local stdio process, wait for tool discovery and run the skill's
   read-only connection check with a scoped fixture token. Resolve tool names
   from the client catalog, which can add a namespace.
3. Check identity, project context and any permitted ready-list read. Record the
   client version, ArkeBraid commit and the outcomes for an empty queue, denied
   access and failed adapter startup.
4. In a disposable project and under the runtime's normal write approval
   settings, read a task fresh, claim it and record a handoff that releases the
   claim. Confirm the result through a fresh context read. Keep these steps
   separate from read-only compatibility.
