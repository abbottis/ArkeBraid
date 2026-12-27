# Reusable templates

A reusable template is an inert, portable plan. It is deliberately separate from
the versioned [project export](PROJECT_PORTABILITY.md) bundle and from a full
database backup. A project export carries that project's versioned projections
and intentionally omits active runtime state; a full database backup is a
different operational artefact. A template carries only planned content and is
applied later: a task template into its owning project, or a project template as a
new project.

## Portable document (`arkebraid.template`, schema version 1)

The document is strict JSON with `format: "arkebraid.template"` and
`schema_version: 1`, plus:

- `kind`: `task` or `project`.
- `name`, `description`, optional `labels`, `dependencies` and `external_edges`.
- `nodes`: planned tasks with `key`, `title`, `description`,
  `acceptance_criteria`, `priority`, `pull_enabled`, date-only `due_date`,
  `position`, `parent`, and label keys.
- For `kind: "project"`, `project` with planned `name`, `description`,
  `objective` and `working_rules`.

Only source-relative keys are allowed. Keys are 1–64 lowercase letters, digits,
`.`, `_` or `-`, and are never UUID-shaped. Structured fields carry no task,
project, workspace or principal UUIDs, no timestamps, no history, no actual
ownership and no authority. Free-text fields are authored content and may
contain arbitrary text, so review it before sharing the document. Capture emits
at most one external marker per planned node and direction; the outside identity
and any raw edge count stay outside the document.

Limits: 50 nodes, depth 8, 200 dependency edges, 20 labels, 20 labels per node,
200 external-edge markers, and a total compact UTF-8 document of 1 MiB. A task
template is one non-empty rooted subtree. A project template is a forest and may
be empty. Parent and dependency edges are combined into one wait graph, so a
cycle that each graph would not show alone is rejected.

## HTTP surface

All paths are below `/api/v1/projects/{project_id}/templates`.

| Method  | Path                     | Behaviour                                                                   |
| ------- | ------------------------ | --------------------------------------------------------------------------- |
| `GET`   | `/`                      | Bounded summaries; cursor bound to project, principal and archived selector |
| `GET`   | `/{template_id}`         | Detail with immutable payload and strong `ETag`                             |
| `GET`   | `/{template_id}/export`  | Standalone portable document                                                |
| `POST`  | `/capture-task`          | Human-session capture of one task subtree                                   |
| `POST`  | `/capture-project`       | Human-session capture of a project plan                                     |
| `POST`  | `/import`                | Human-session inert import of a standalone document                         |
| `PATCH` | `/{template_id}`         | Human-session metadata-only edit using `If-Match`                           |
| `POST`  | `/{template_id}/archive` | Human-session archive or restore using `If-Match`                           |
| `POST`  | `/{template_id}/apply`   | Human-session apply or clone using `If-Match`                               |

Reads are the ordinary project read surface, including a named agent read
credential. Writes are the ordinary project write surface, and the domain kernel
additionally requires a live human session. Applying a project template also
requires the workspace owner. Capture, import and apply use `Idempotency-Key`
and return `Idempotency-Replayed`; capture/import return `201` with `Location`.
Import accepts a small wrapper around the compact document; the route limit is
1,179,648 bytes, while the document itself is still capped at 1 MiB.

## Applying a template

Task application maps only unambiguous same-project labels, preserves their
definitions and reports unmapped labels. It creates ordinary open, unassigned
tasks with copied authored pull intent, date-only due dates, sibling order and
remapped internal dependency references. External edges become reviewable
warnings only: no links, blockers or outside identities are created. Readiness
delivery is deferred until the whole graph exists, so a parent or blocked
dependent is never advertised early.

Project application creates one wholly new project through the existing
workspace-owner session fence with ordinary defaults. It recreates only bounded
project-local labels and never copies grants, readiness/review/reminder settings,
repository bindings or workspace actors.

Every application checks scope, write authority, current proof and the exact
immutable template version under the canonical project lock. A stale version,
archived template, foreign scope or lost authority is refused before any effect,
and replay rechecks current access.

## MCP

`planning` and `full` expose `list_project_templates` and `get_project_template`.
`core` is unchanged. Standalone export and all writes remain HTTP-only; the
exclusions are listed in the [MCP route matrix](MCP_ADAPTER.md).
