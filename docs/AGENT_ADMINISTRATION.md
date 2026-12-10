# Browser agent administration

## Goal and scope

Give the workspace owner a way to connect a named agent without running
credential or access administration commands on the application host. Provide
an Agents section in Settings using the existing application layout. Keep
the trusted local commands available for setup and recovery.

The first delivery covers named agent creation and listing, token metadata,
token issuance and revocation, and explicit project access with the existing
read, write and pull rules. Show the canonical API origin and concise
instructions for connecting an external agent. Pi configuration belongs in
the external agent's environment.

## Authority and secrets

Introduce an explicitly documented owner-browser administration boundary.
Require an active human workspace-owner cookie session, existing same-origin
and CSRF protections for writes, and scoped actor checks in the transaction.
Keep these operations out of the MCP tools. A project grant or agent token
conveys no credential or access administration authority.

Reuse the local CLI's domain and persistence behavior where possible. Keep
credential expiry and immediate revocation, actor-attributed transactional
audit, version checks, and existing project access and claim semantics.
An owner can change a grant without silently taking over an execution claim.

Display a newly issued token once. Keep the token transient in the browser,
use no-store responses, and persist hashes and administrative metadata only.
Keep raw credentials out of logs, audit events, workspace data, query strings,
browser storage and replay records. A failed or ambiguous issuance response
should lead the owner to refresh metadata and revoke any unwanted token.
Listing and revocation use identifiers and metadata. Start new agents with
explicitly chosen access.

## Implementation and evidence

1. Inspect the existing authentication, project access and CLI functions.
   Specify typed administrative contracts, strict scope, safe projections,
   conflict handling and the token disclosure flow. Implement server and
   domain support with the application's standard policy registry.
2. Add the Settings flow and complete en/de/es/fr labels, validation,
   confirmations, keyboard access and state transitions. Keep the secret
   out of persistent UI state and clear its transient display when dismissed.
3. Exercise the normal owner flow and denial of anonymous or agent callers,
   workspace scoping, CSRF, once-only token disclosure and immediate revocation
   or access enforcement through the regular API. Prefer existing disposable
   PostgreSQL and browser fixtures. Record actual verification and gaps.
4. Align authentication, access and external-agent instructions, the API
   inventory, access tests and MCP exclusions. Refresh the relevant OpenWiki
   sections through the native procedure after the milestone merges.

Implementation and review occur on a dedicated VPS worktree. This plan covers
repository changes and disposable development verification.

## Delivery status (3 December 2026)

Implemented on branch `codex/agent-administration` in
`worktrees/agent-administration`. The owner-session Agents flow, owner-scoped
transactional admin functions, once-only token disclosure and explicit
grant/revoke are present with en/de/es/fr labels. Local checks passed:
`pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`,
`pnpm check:notices` and `vitest run` (48 files, 1039 tests), including new
domain authorization and HTTP boundary tests. Real PostgreSQL integration and
browser end-to-end verification remain for CI and the merged environment. The
native OpenWiki refresh is recorded as pending the merge commit in
HANDOFF.md.
