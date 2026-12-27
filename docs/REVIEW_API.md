# Review policy and human task review

A project's review policy decides whether finishing work needs a distinct human
review. The policy defaults to `direct`, so existing projects keep their current
completion path. In `review` mode a submission is frozen as an immutable request
and only a human owner or maintainer of that project may accept it or request
changes. There is no agent review grant, no override and no backfill: the
transport cannot hand an agent the authority to decide or activate.

Review is layered on the ordinary execution and evidence model. It never changes
`task.completed` / `task.ready` semantics, never creates a new lifecycle value
and never repurposes an open lifecycle state. A request is provenance; the task
stays `in_progress` with no active claim while the request is pending.

## Policy

```
GET /api/v1/projects/{project_id}/review-policy
PUT /api/v1/projects/{project_id}/review-policy
```

`GET` is `project:read` and returns `{project_id, mode, revision_id,
revision_version, actor_id, changed_at}`. A project that never set a policy
reports `mode: "direct"` with a null revision.

`PUT` is workspace-owner only, requires an owner session, a current `If-Match`
revision (`"<revision_version>"`, omitted only for the absent/direct state) and
an `Idempotency-Key`. The body is `{mode: "direct" | "review"}`. Each accepted
change appends a new revision instead of mutating history; replaying the same
key returns the committed outcome. Disabling review does not unpin claims or
requests that are already bound.

## Submitting work

```
POST /api/v1/tasks/{task_id}/review/submit
```

`task:write`. The body is one of:

- `{mode: "claimed", generation, result}` — the caller's live claim; closes the
  claim and pins the request to that generation.
- `{mode: "quick", result}` — no live claim; acquires a fresh review-bound
  generation on the caller's behalf.
- `{mode: "grouping", result}` — a leaf-group completion; the request has a null
  generation.

Every mode requires a current `If-Match` task version, an `Idempotency-Key`, an
active project, and no current structured blocker. The command snapshots the
task's acceptance criterion (reference, version and SHA-256 digest) and its
`task_version` into the request, records the expected post-submit version and
inserts the single pending pointer for the task. It returns
`{request, decision: null, status: "pending"}` with the request's expected
`ETag`. Submission does not complete the task.

## Reading review state

```
GET  /api/v1/tasks/{task_id}/review
GET  /api/v1/tasks/{task_id}/review/status
GET  /api/v1/tasks/{task_id}/review/history
GET  /api/v1/review-queue
```

- `/review` is `task:read` and returns the latest request with its decision
  (`status: pending | accepted | changes_requested`), or `404 not_found` when
  the task has never been submitted.
- `/review/status` is `task:read` and returns the additive task-scoped
  projection the human UI needs:
  `{task_id, task_version, request, decision, status, eligibility}`. `binding`
  is the server's own answer for this task and never an inference from the
  project policy or from an unrelated submission list: a pending request binds
  first, then a live claim's stored pin decides (a claim pinned `direct` stays
  `direct` even after activation), and only a claim-free task consults the
  current policy and any retained rework obligation. `pinned` reports the
  stored claim pin and `review_policy_revision_id` the revision that produced
  it (nullable for a grouping claim or a pre-existing direct claim). `request`
  carries the immutable submitted `result` and `criterion_text` a reviewer must
  decide on. `eligibility` reports `can_submit` (current project write access
  plus the quick, claimed or grouping form the caller actually holds — never a
  viewer or a foreign assignment), `can_decide`, the caller's `project_role`
  (`owner | maintainer | null`) and a `decision_blocked_reason`
  (`submitter | not_human | not_pending | not_reviewer | unavailable`), where
  `unavailable` covers a paused project, a trashed task or an unresolved
  blocker while the recorded history stays readable. `can_decide` is only the
  authority half: the decision kernel re-checks every mutable precondition
  under the project lock. A restored request is never decidable, so a restored
  record never grants review or rework authority.
- `/review/history` is `task:read` and returns
  `{items, next_cursor, has_more}` newest-first by default. `limit` is 1–50
  (default 20); `order=oldest` pages forward; `cursor` is an opaque
  continuation that is bound to the caller, project, task and order. History
  includes requests restored by a portability import and keeps their
  `restored: true` flag; an unresolved restored request reports `status: null`
  rather than `pending`, because history is not pending authority.
- `/review-queue` is workspace-scoped and principal-scoped. It lists pending
  requests for active projects where the caller is the workspace owner or a
  project maintainer, excluding requests the caller submitted themselves. Items
  carry `project_role: owner | maintainer` and the request fields needed to
  decide. It uses the same `limit`, `cursor` and `order` parameters. It stays
  outside the agent tool surface: agent identities can never receive a queue
  entry, and the human decision routes are excluded from MCP as well.

Review history is append-only at the storage layer; a request and its decision
are never mutated, only added to.

## Deciding

```
POST /api/v1/tasks/{task_id}/review/accept
POST /api/v1/tasks/{task_id}/review/changes
```

Both are `task:write` and require a human session (never an API token) with the
current owner or maintainer role in the submission's project. The caller must be
a different principal from the submitter. Bodies:

- accept: `{request_id, reason?}` — optional reason of at most 1,000 code points.
- changes: `{request_id, reason}` — a required nonblank reason of at most 1,000
  code points.

Both require `If-Match` and `Idempotency-Key`. The decision re-checks current
authorization and the immutable request identity before consulting the replay
cache, so a retry of a committed decision replays instead of failing on mutable
state. Only a new intent runs the mutable checks under the task lock:

- the task is still `in_progress` with no active claim;
- the project is active;
- the task has no current structured blocker;
- the strong `If-Match` equals the _current_ task version;
- the authoritative acceptance criterion is byte-for-byte the submitted one;
- for a grouping request, the task still has children and none are unfinished.

Acceptance records the decision, stores the normal completion for the pinned
generation (null for grouping), sets the task `done`, emits `task.completed` and
re-versions ready dependents once. A change request records the decision, clears
the pending pointer and returns the task to an eligible `open`/rework state with
its existing assignee. Neither decision mutates the request or the submission.

## Sibling transitions and readiness

A pending request blocks the transitions that would re-author what is being
decided. While a task has a pending request these commands refuse with
`409 review_required`:

- PATCH (`updateTask`), including assignment and pull changes;
- cancel and reopen;
- trash and restore;
- move and reparent;
- dependency add/remove and manual blocker set/clear;
- creating or attaching a child, and moving a child out of or into the task.

The same fence applies to a child whose parent has a pending grouping request,
because reopening, trashing, restoring or moving a child changes the topology
the decision re-checks. `GET /tasks/ready` and the Ready selector exclude tasks
with a pending request, so a pending task is never selected for a new claim.
Ordinary links, labels and comments remain usable.

Pause and resume remain allowed in review mode. They bump every task ETag, which
does not invalidate the frozen submission: the decision simply requires the
fresh `If-Match` after the transition. Archiving a project with a pending
request is refused with `409 review_required`.

## Errors

Review conflicts use HTTP 409 and the existing generic error envelope:

- `review_required` — a sibling transition, child change or archive was refused
  because a request is pending.
- `review_stale_criterion` — the acceptance criterion changed since submission.
- `review_not_pending` — the decision targets a request that is no longer
  pending.
- `review_not_required` — a decision was attempted on direct work.
- `project_paused`, `blocked_manual`, `blocked_prerequisite`, `blocked_question`,
  `conflict_open_children`, `invalid_transition`, `conflict_stale_version` —
  the ordinary mutable-state guards, applied to new intents only.

Agent credentials cannot accept or request changes (`403 forbidden`).

## Review notifications

A submission notifies the current human reviewers of the project inside the
same transaction, and a decision notifies the human submitter. Both reuse the
ordinary notification writer, outbox and worker with the same verified channel
bindings and the ordinary immutable payload snapshot; the criterion text, the
submitted result and any reason are never copied into a notification. The two
events are `task_review_requested` (audience: workspace owner and human
maintainers with write access, excluding the submitter) and
`task_review_decided` (audience: the submission's human submitter). They share
the physical inbox table but not the default projection: `GET /notifications`
and `PUT /notifications/{id}/read` only expose them with the explicit
`review=true` selector, and both re-check the live project ACL before any
projection, so a demoted maintainer or removed member loses a pending review
notification immediately. The outbox applies the same authority check before a
review request is handed to a provider. See
[NOTIFICATIONS_API.md](NOTIFICATIONS_API.md).

## Opt-in project context

`GET /api/v1/projects/{project_id}/context` accepts the opt-in flags
`review=true` (and `review_cursor`). Without the flag the response shape and
truncation keys are unchanged. With the flag, a caller who is the workspace
owner or a project maintainer receives a `review` section of pending requests
(narrowed to the same `limit`, default 5) with a `scope: "project_pending_reviews"`
marker and its own continuation. A caller without that authority receives
`{status: "forbidden", items: []}` rather than an error, and the section is
listed in `truncation.sections` when present. The default legacy projection is
preserved for every caller that does not opt in.
