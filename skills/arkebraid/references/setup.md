# External setup

The skill package contains instructions and references only. The operator
performs two external steps: enable the skill in the agent runtime, and
register the existing ArkeBraid stdio MCP adapter. There is no installer,
hook, scheduler or credential store in the package.

## Deployment and prerequisites

The operator hosts ArkeBraid and its database independently of all agent
runtimes. Each agent runs its own stdio MCP adapter and connects from its
own machine to the ArkeBraid HTTPS origin. It needs network access to that
origin and a scoped token. The app keeps tasks, answers and handoffs available
between runs. The connection is initiated by the adapter, so the agent host
can stay behind a firewall.

- An ArkeBraid API URL and an agent token issued by the project owner. The
  adapter expects `ARKEBRAID_API_URL` and `ARKEBRAID_API_TOKEN`; the token is a
  high-entropy `ab_...` value. Keep it in a protected environment file and
  never in the repository, a command line or a committed configuration.
- The repository's MCP adapter built at `adapters/mcp/dist/index.js`. From a
  clean checkout, run `pnpm install --frozen-lockfile` and then
  `pnpm --filter @arkebraid/mcp... build` once; this builds only the adapter and
  its contracts dependency, not the web app or server, and needs no Docker. The
  adapter is a thin client; it holds no business rules of its own.
- A runtime that supports Agent Skills and MCP. Pi and Codex are the verified
  runtimes for skill loading and scoped reads. Write tools follow the
  runtime's approval policy.

## Enable the skill

Copy or link this directory to the runtime's skill location. The directory
name must match the frontmatter `name: arkebraid`.

| Runtime | Skill location                                                       | Notes                                                                                                               |
| ------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Pi      | `~/.agents/skills/arkebraid` or `<project>/.agents/skills/arkebraid` | Project locations are discovered from the working directory through its ancestors, stopping at the repository root. |
| Codex   | `$CODEX_HOME/skills/arkebraid` (default `~/.codex/skills/arkebraid`) | Set `CODEX_HOME` when running an isolated verification home.                                                        |

For a one-off Pi run without installing the skill, pass the directory
explicitly:

```bash
pi --skill /path/to/skills/arkebraid --no-session "check the ArkeBraid connection"
```

## Register the MCP adapter

The adapter process is the same for every runtime; only the registration
syntax differs.

Pi, global or project configuration:

```bash
pi mcp add -l arkebraid \
  --env ARKEBRAID_API_URL='${ARKEBRAID_API_URL}' \
  --env ARKEBRAID_API_TOKEN='${ARKEBRAID_API_TOKEN}' \
  --env ARKEBRAID_MCP_PROFILE='core' \
  --exposure deferred \
  --description 'ArkeBraid project tasks' \
  -- node /absolute/path/to/adapters/mcp/dist/index.js
```

For Codex, configure the stdio server in its `config.toml` using environment
variable names. Start Codex from a protected environment that contains those
variables.

```toml
[mcp_servers.arkebraid]
command = "node"
args = ["/absolute/path/to/adapters/mcp/dist/index.js"]
env_vars = ["ARKEBRAID_API_URL", "ARKEBRAID_API_TOKEN", "ARKEBRAID_MCP_PROFILE"]
```

`ARKEBRAID_MCP_PROFILE` selects the registered tool surface. Use `core` for
worker setups: 32 execution, clarification and PR-link tools, the recommended
default in client setups. `planning` (77 tools) adds workspace and project
discovery, whole-project task listing, planning, triage, comments, ideas and
labels. `full` (all 83 tools) adds project settings, lifecycle and preferences
and is the fallback default in `0.x` when the variable is unset. Select
`planning` when the workflow lists the whole project, because
`list_project_tasks` is registered only with `planning` or `full`.

Check the environment and tool discovery with the read-only connection check in
`SKILL.md`. A runtime can allow reads while requiring approval for writes.
Follow the operator's policy when a write requires approval.

## What remains external

- Issuing and rotating the agent token, and granting the agent access to the
  project with the intended read or write level. Two operating patterns are
  permitted: a parent that is the sole ArkeBraid writer, whose workers have no
  writer access and return findings through their harness; or independently
  accountable named agents, each with a distinct, correctly scoped credential.
  Do not share or inherit a parent's writer credential; sessions that use the
  same credential are the same principal.
- Building and registering the adapter.
- Deciding which project and which tasks are in scope for the owner's
  objective.

The skill never asks for a token, starts a background agent, or writes to the
application on its own.
