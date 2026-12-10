# Connect a named agent

Use **Settings → Agents** as the workspace owner. The page shows the API origin
and lists agents, token metadata and project grants.

1. Create a named agent. It starts without credentials or project access.
2. Issue a token with a label and expiration, then copy the raw value into the
   agent environment's secret store. The browser shows it once.
3. Grant access to each intended project. Choose **Read** for inspection or
   **Write** for domain changes. Enable pull separately on a write grant to let
   the agent claim eligible unassigned tasks.
4. Configure the external client with the API origin and the token. See the
   [agent compatibility matrix](AGENT_COMPATIBILITY.md) and [MCP adapter
   guide](MCP_ADAPTER.md) for client setup.

To rotate a token, issue a replacement, update the agent configuration and
revoke the old token. If issuance fails after submitting, refresh the agent's
token list before retrying and revoke any unwanted token. Revocation applies
on the next API request. Changing a project grant does not take over a claim
held by the agent. Use the separate [owner recovery action](EXECUTION_API.md)
if a claim needs intervention.

## Permission and secret handling

Browser administration requires a live human owner session. Writes require
the expected origin and CSRF token, and the server records the actor with each
administrative change. Named agents receive project-scoped permissions. A project
grant does not confer credential or access administration.

The browser keeps a new token only in memory until its disclosure dialog
closes. The server stores its hash and administrative metadata, and the API
does not return the raw token again. Keep tokens out of workspace rules,
repository files, command arguments and logs.

The trusted local [credential commands](AUTHENTICATION.md) and [project access
commands](AUTHORIZATION.md#trusted-local-project-access-commands) are also
available for setup and recovery.
