# Connect a named agent

Use **Settings → Agents** as the workspace owner. The page shows the API origin
and lists agents, token metadata and project grants.

1. Create a named agent. It starts without credentials or project access.
2. Issue a token with a label and expiration, then copy the raw value into the
   agent environment's secret store. The browser shows it once.
3. Grant access to each intended project. Choose **Read** for inspection or
   **Write** for domain changes. Enable pull separately on a write grant to let
   the agent claim eligible unassigned tasks.
4. Optionally choose a **Capability preset**. **Legacy agent** keeps the current
   agent reach. **Planner**, **Worker** and **Reviewer** narrow it; no preset can
   widen it, and recovery, human decisions and owner administration stay out of
   every preset. A read grant keeps any stored preset dormant: only **read** is
   available until the level is raised again.
5. Configure the external client with the API origin and the token. See the
   [agent compatibility matrix](AGENT_COMPATIBILITY.md) and [MCP adapter
   guide](MCP_ADAPTER.md) for client setup.

To rotate a token, issue a replacement, update the agent configuration and
revoke the old token. If issuance fails after submitting, refresh the agent's
token list before retrying and revoke any unwanted token. Revocation applies
on the next API request. Changing a project grant does not take over a claim
held by the agent. Use the separate [owner recovery action](EXECUTION_API.md)
if a claim needs intervention.

## Reading the stored grant

The browser reads the selected agent's grant through a distinct owner-session
endpoint, `GET /api/v1/projects/:project_id/grants/:agent_id`, which returns the
stored level, pull flag, capability preset and the capabilities that are
available right now. A project with no grant returns `404 not_found`; the page
never shows a guessed grant, and saving stays disabled until the stored state has
loaded. The read fails closed: an aborted or failed load leaves the preset
selector disabled rather than guessing.

Saving sends a preset only when the owner actually changes it. Leaving the
preset untouched preserves whatever the server already stored, including a
preset an older owner client did not know about; choosing **Legacy agent** sends
an explicit `null` and clears it. An omitted preset on a brand-new grant defaults
to the legacy reach.

## Permission and secret handling

Browser administration requires a live human owner session. Writes require
the expected origin and CSRF token, and the server records the actor with each
administrative change. Named agents receive project-scoped permissions. A project
grant does not confer credential or access administration, and the grant
administration routes are closed to agent tokens. The grant read is an owner-only
exclusion in the MCP route matrix, so no adapter profile can reach it.

The browser keeps a new token only in memory until its disclosure dialog
closes. The server stores its hash and administrative metadata, and the API
does not return the raw token again. Keep tokens out of workspace rules,
repository files, command arguments and logs.

The trusted local [credential commands](AUTHENTICATION.md) and [project access
commands](AUTHORIZATION.md#trusted-local-project-access-commands) are also
available for setup and recovery.
