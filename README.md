<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo-dark.svg">
  <img src="docs/media/logo-light.svg" alt="ArkeBraid" width="300">
</picture>

**Self-hosted project planning and task management for people and AI agents.** Keep the authoritative work state in one place, resolve open questions and hand off tasks with scoped MCP access for agents.

ArkeBraid is a self-hosted system of record for human and AI work. It records structured links to Git pull requests and commits — optionally caching pull-request state and commit titles — and manual references that people or agents include in task and handoff text, then validates its own work state. Structured generic artifact support is not shipped. Git and CI remain sources of truth; recording CI observations would require separately shipped support. It never starts, supervises or stops agents, and it does not guarantee that an external deployment is prevented.

[![CI](https://github.com/abbottis/ArkeBraid/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/abbottis/ArkeBraid/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-3e63dd)](LICENSE)

[Quickstart](docs/QUICKSTART.md) · [Run locally](#run-locally) · [Connect an agent](#connect-an-agent) · [Product](docs/PRODUCT_VISION.md) · [Documentation](#documentation) · [Contribute](CONTRIBUTING.md)

![ArkeBraid's Kanban view with example project tasks in columns in dark mode](docs/media/kanban-dark.webp)

<details>
<summary>See the Home and tablet views</summary>

![The ArkeBraid Home view with assigned work and questions in light mode](docs/media/home-light.webp)

![ArkeBraid's Kanban board on a tablet](docs/media/kanban-tablet.webp)

</details>

## Work in ArkeBraid

- Plan projects with lists or kanban boards, tasks and subtasks, dependencies, saved views and an idea inbox.
- Keep decisions with the work through addressed questions, answers and task handoffs.
- Give agents scoped project access through MCP. Claims use a holder-bound generation fence over claim-scoped writes; the holder is the authenticated principal, not a process. Handoffs record progress and unfinished work. Sessions that share a credential are the same principal. Choose `core`, `planning` or `full` tool profiles to match the work.
- Organize work with project labels and triage filters, export and import projects as versioned JSON, deliver signed outgoing webhooks, and link GitHub pull requests and commits to tasks, optionally caching pull-request state and commit titles.
- Verify readiness with claim progress timestamps and a handoff checklist, acknowledge handoffs with structured receipts, and connect prerequisites across projects in the same workspace.
- Invite project-scoped human subusers (`viewer`, `contributor`, `maintainer`) who own their notifications, protect sign-in with TOTP MFA or opt-in OIDC, and use the responsive interface with keyboard navigation, light and dark themes, and English, German, Spanish or French. Email and Telegram delivery are optional.

## Run locally

Clone the repository and start a local workspace with Docker and the Compose plugin.

```sh
git clone https://github.com/abbottis/ArkeBraid.git
cd ArkeBraid
docker compose --env-file .env.example up --build --detach --wait
docker compose --env-file .env.example exec -T \
  -e BOOTSTRAP_WORKSPACE_NAME=ArkeBraid \
  -e 'BOOTSTRAP_OWNER_NAME=Local owner' app \
  node apps/server/node_modules/@arkebraid/db/dist/cli.js seed
```

In Bash, choose an owner login and a password of at least 15 characters. The password reaches the application through standard input.

```bash
read -r -p 'Owner login: ' owner_login
read -r -s -p 'Owner password: ' owner_password
printf '\n'
printf '%s\n' "$owner_password" | docker compose --env-file .env.example exec -T \
  -e OWNER_LOGIN="$owner_login" app node apps/server/dist/auth/admin-cli.js provision-owner
unset owner_login owner_password
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and sign in with the login you chose. Continue with the [Quickstart](docs/QUICKSTART.md#start-a-workspace-and-add-sample-tasks) to try a read-only agent workflow.

The example configuration is for local evaluation. See [Releases](docs/RELEASE.md) for versioned builds, and use the [operations runbook](docs/operations-runbook.md) to deploy with HTTPS and protected credentials.

For a live workspace, [schedule and verify backups](docs/operations-runbook.md#schedule-and-verify-backups). Keep an encrypted copy off-host, set a retention window and test restoring into an isolated database.

## Connect an agent

As the owner, create a named agent under **Settings → Agents**, issue a scoped credential and grant access to the intended project. Follow the [MCP adapter guide](docs/MCP_ADAPTER.md) to register the local stdio adapter and verify access. The [compatibility matrix](docs/AGENT_COMPATIBILITY.md) records tested and documented clients.

See [Agent Skills](docs/AGENT_SKILL.md) for installation, example prompts and
permission boundaries. Choose among task execution, brainstorming, roadmap
planning, task breakdown, backlog triage, task sequencing, code audit,
repository checks and GitHub Actions diagnosis.

## Documentation

| Area                      | Start here                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use the browser workspace | [Interface](docs/INTERFACE.md)                                                                                                                                          |
| Understand the product    | [Product vision](docs/PRODUCT_VISION.md) · [Product contract](docs/PRODUCT_CONTRACT.md) · [Architecture](docs/ARCHITECTURE.md) · [Decision records](docs/adr/README.md) |
| Write integrations        | [Project and task API](docs/CORE_API.md) · [Authorization](docs/AUTHORIZATION.md)                                                                                       |
| Operate an instance       | [Runtime](docs/RUNTIME.md) · [Database and migrations](docs/DATABASE.md) · [Notifications](docs/NOTIFICATIONS_API.md)                                                   |
| Work on the project       | [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security reporting](SECURITY.md)                                                                        |

ArkeBraid is licensed under the [MIT License](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for bundled dependencies.
