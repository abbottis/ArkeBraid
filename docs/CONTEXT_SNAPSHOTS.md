# Context snapshots

A context snapshot is a bounded, server-authored observation of a task claim.
Metadata is captured automatically on every genuine fresh normal claim. The
optional authored-text copy is captured only while the project's context policy
is enabled, and that copy alone starts and stops with the policy.

Snapshots are not a live view. They never grant authority, reopen a task,
complete work, replace a current read or change a claim. A snapshot is a
historical observation, and the current task, project and claim remain the
authoritative source for any new action.

## Policy

Context history is off by default, including for existing and imported
projects. Only a current active human workspace-owner session can change the
policy, and only through the versioned project route:

- `GET /api/v1/projects/:project_id/context-policy` (`project:read`)
- `PUT /api/v1/projects/:project_id/context-policy` (`owner`, `If-Match`,
  `Idempotency-Key`, CSRF and exact Origin)

The first write expects absence (`revision_version` null); later writes match
the stored revision and a stale write returns `409 conflict_stale_version`. The
policy change writes one minimal audit event holding only the project, the mode
and the revision; it never carries authored text. The policy is excluded from
the MCP tool surface and from project export/import.

Disabling stops new copies of the authored text. Metadata capture is
unaffected, and existing snapshots are neither edited nor deleted, so existing
local copies and backups can persist.

## Capture

Capture runs inside the existing claim transaction, immediately after the claim
is acquired, under the project lock. It never runs on a replay, a quick
completion, a recovery or a quick review submission. The record is linked to the
exact claim generation, task and project through a composite invariant, and its
author and capture time come from the claim itself.

Metadata is always captured and is independent of the policy. It contains:

- accepted decisions by decision id and revision;
- local dependency edges with their observed satisfied state;
- the acknowledged handoff progress id, when present;
- same-task artifact and evidence references by id;
- a boolean marker when a redacted cross-project edge exists;
- explicit truncated and missing section lists.

Each list is bounded to 25 entries. Omitted entries are never continued from a
live query; the snapshot is fixed at capture time.

Under an enabled policy the capture also stores the exact working rules and
acceptance criteria for that task. Beyond those two fields it stores no other
authored text, no URLs, no raw prompts or conversations, no external or private
content, no credentials and no audit, outbox or webhook content. The two texts
are preserved verbatim: capture does not fetch external contents or read
credential storage, so it cannot remove a secret or URL that an author pasted
into them. Operators should keep sensitive material out of these two authored
fields. Limits are 256 captured claims and 8 MiB of retained text per project,
and 160,000 bytes per claim pair. There is no pruning: when a limit is reached
the claim still succeeds and the snapshot records an explicit capacity state
instead of partial text.

## Read

`GET /api/v1/tasks/:task_id/claim-context/:generation` (`task:read`) reads one
exact claim. The task and claim scope are established before any snapshot is
consulted, so a nonexistent generation or one belonging to another task returns
`404 not_found`. Every real scoped claim without a snapshot, including
quick-completion and recovery generations, returns `state: "legacy"`; the
response never substitutes current text for a historical value. A captured
claim returns its `schema_version`, `captured_at`, `author_id`,
`project_version`, `task_version` and `metadata`.

Retained text is returned only to the original claimant with current task
access, or to a current active human workspace owner or a current human
maintainer of that exact project; the owner and maintainer shortcuts require a
live human session. Every other reader receives `text: {state: "restricted"}`
with no content and no sizes. `text.state` is one of `captured`, `disabled`,
`capacity` or `restricted`, so the response never implies content that does not
exist. Cross-project data stays a boolean redaction marker.

The read is `Cache-Control: no-store` and has no side effects.

## MCP

The existing `get_task` tool accepts an optional `claim_generation`. Without it
the tool keeps its current input, output shape and current-state semantics.
With it the tool calls the scoped historical route above and returns the same
bounded record. There is no policy mutation tool and no new resource template.

Locate a generation from `active_claim.generation`, from a generation you saved
earlier, or from the known generation on task progress or completion. The
current project version comes from `get_project` and the current task version
from a plain `get_task`; the historical versions are only ever the capture-time
values.

## Interchange

Context snapshots and the context policy are deliberately excluded from the
V1–V8 project transfer files, the read-only startup context, MCP resources and
project clone/template flows. Importing or exporting a project does not carry
snapshots, and the policy does not travel with an import.
