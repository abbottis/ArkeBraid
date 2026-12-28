# Quickstart

Use a local ArkeBraid workspace to watch an agent read tasks and propose a work
order. You need Docker with Compose, an Agent Skills client with stdio MCP support
such as Pi or Codex, and the repository's pinned Node and pnpm versions to build
the local adapter. The example uses a separate test project and a read grant.

## Start a workspace and add sample tasks

1. Follow [Run locally](../README.md#run-locally) to build the app, seed the
   workspace and create an owner login. Sign in at `http://127.0.0.1:3000`.
   If you already have a workspace, use a test project there and skip setup.
2. Create a project called **Checkout demo** and add three tasks at normal
   priority. Add them in this order to make the planning example visible.

   | Task                               | Context                                     |
   | ---------------------------------- | ------------------------------------------- |
   | Implement the endpoint             | Uses the API contract.                      |
   | Check existing documentation links | Independent of the new endpoint.            |
   | Define the API contract            | Establishes the request and response shape. |

3. Open **Implement the endpoint** and add **Define the API contract** under
   **Prerequisites**. The app now records the dependency.

## Connect a read-only agent

1. In **Settings → Agents**, create an agent called **Quickstart reader**,
   issue a short-lived token and give the agent **Read** access to **Checkout demo**.
   Store the token in the agent runtime's secret configuration. See
   [Connect a named agent](AGENT_ADMINISTRATION.md) for the controls.
2. Build the adapter and register it in your client with the profile override
   `--env ARKEBRAID_MCP_PROFILE='planning'`. This walkthrough reads the whole
   project, and `list_project_tasks` is registered only with `planning` or
   `full`; the smaller `core` profile used for workers does not include it. Use
   the same API origin as the browser for a client running on the same host.
   Follow the [Pi example](MCP_ADAPTER.md#run-from-pi), replacing its `core`
   literal with `planning`, or the
   [client compatibility matrix](AGENT_COMPATIBILITY.md) for another client.
3. [Install the `arkebraid-task-order` skill](AGENT_SKILL.md#install). Restart
   or reload the client, then call `get_me` to confirm the agent identity and
   `list_project_tasks` for **Checkout demo** to confirm the read grant. A Read
   grant returns the project and its context; `ready_tasks.status: "forbidden"`
   there means the executable queue needs Write, not that the project is denied.
   A missing tool is a profile or registration gap, not an access result.

## Ask for a plan

> Use `arkebraid-task-order` in Checkout demo. Propose an implementation
> order for the normal-priority tasks. Explain the recorded prerequisite and
> which work can run in parallel. Keep all task records unchanged.

The contract should come before the endpoint. The documentation link check can
run independently. The proposed sequence appears in the agent's response. The
read grant allows the agent to inspect the project while preventing task edits.

You can revoke the demo token under **Settings → Agents** when you're done.
For a shared instance, use the [operations runbook](operations-runbook.md)
for HTTPS, protected credentials and backups.
