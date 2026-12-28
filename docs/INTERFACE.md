# Browser interface and localisation

The responsive browser interface provides project navigation, task lists and
Kanban, task and question details, workspace search, and the owner’s inbox.
Settings controls language, theme, time zone and [notification
preferences](NOTIFICATIONS_API.md). The login screen and task forms provide
labelled fields and keyboard navigation. New workspaces start empty.

Home displays the three **Up next** groups side by side where the content
width allows. Narrow layouts keep the same reading order in a single column.
Project navigation and task controls come before the board and list. The
**Project context** disclosure opens the description, objective and working
rules without leaving the task view. Kanban lane counts reflect the cards
currently loaded in that lane.

## Running the interface

`pnpm build` builds workspace dependencies in order, compiles the React/Vite/
Tailwind application and copies its fresh output to `apps/server/public`.
The normal server and production Docker image serve that bundle at `/` from the
same origin as `/api/v1`. The production process needs no Vite server. The
generated public directory is ignored by Git and excluded from the Docker build
context; Docker generates its own fresh copy. Missing or unexpected build files
fail startup.

Follow the [authentication guide](AUTHENTICATION.md) to seed owner metadata and
provision a private login. Open the configured `APP_ORIGIN` after starting the
application. No default password or public registration exists.

For development only, `pnpm --filter @arkebraid/web dev` serves the interface at
`http://127.0.0.1:5173` and proxies `/api` to the server on port 3000. Configure the
server's `APP_ORIGIN` to that browser origin and explicitly enable local HTTP
cookies as described in `.env.example`. Origin checks remain enforced. The
production build always uses same-origin requests.

## Language, appearance and time

- English is the default and fallback, independent of browser language. Complete
  German, Spanish and French catalogues cover the currently released interface,
  error messages and accessible labels. Language choices use their autonyms.
- Each consumer creates its own i18next instance. Bundled namespaces are
  `common`, `auth`, `projects`, `tasks`, `questions`, `settings`, `agents`,
  `errors`, `projectSettings`, `taskPlanning`, `workspace`, `collaboration`,
  `kanban`, `taskMovement`, `viewPreferences` and `notifications`.
  Each job gets its own locale state.
- Light, Dark and System use shared semantic CSS tokens. System follows the
  operating-system preference and responds to changes while the page is open.
- Before login, browser storage may contain only the explicitly selected
  language and theme. Storage failure or invalid values fall back to English
  and System. Credentials, session material and project content are never stored
  there. Authenticated preferences are authoritative before protected content
  first appears; a neutral loading gate prevents an incorrect theme flash.
- Appearance changes preview immediately. Saving Settings persists the draft
  to the authenticated profile. Language/theme changes preserve form drafts,
  current navigation and project selection. A concurrent profile change keeps
  the draft and offers explicit retry or adoption of the saved values.
- Language and time zone are independent. Instants use the chosen locale and
  explicit IANA time zone. Date-only values preserve their calendar day without
  conversion through the viewer's local zone. Unknown legacy time zones display
  using UTC with a translated notice, without rewriting the stored value on a
  read or on a language/theme-only update.
- Names, descriptions, objectives and working rules are user-authored text and
  remain unchanged when the interface language changes. The detail screen
  renders them as text, including characters that resemble HTML.

## Home, search and projects

**Home** shows accessible projects with previews of the viewer's unfinished
assigned tasks and open project questions. It loads up to six projects at a
time, with up to five tasks and five questions per project. The preview links
open the main project collections for more detail. **Projects** remains the
landing view after sign-in.

Home also opens with a single **Up next** section that groups the viewer's
actionable work across those projects: **Answer** lists open questions
addressed to the viewer, **Resume** lists eligible tasks already assigned to
the viewer and in progress, and **Ready to start** lists the remaining eligible
tasks (assigned or unassigned). Each group shows up to five items per project
and names the project for every item. Answer links open the question detail;
Resume and Ready to start open the task detail. Eligibility follows the
canonical ready selector, so blocked, foreign, claimed and non-active work is
not offered. Archived projects are not checked for answers because they
reject writes. If a project cannot be checked for ready work or answers, the
section reports that project instead of dropping it.

**Search** returns projects, tasks, ideas and questions from currently readable
projects. It matches project name, description and objective, task or idea title
and description, and question text. Matches are case-insensitive literal
substrings. Trashed tasks, trashed ideas and questions on trashed tasks are
excluded. Results link to canonical records.

`GET /api/v1/search?q=cedar&limit=25` returns `items`, `returned`, and
`next_cursor`. An item contains `kind`, `id`, `project_id`, `project_title`
and `title`. The query is required and allows up to 128 Unicode code points.
Page size defaults to 25 and allows 1–100. Continue with the same query and the
returned `cursor`. Each page rechecks current authority and applies project
read scope before matching and pagination. Responses use `Cache-Control: no-store`.

**Manage** edits project metadata and optional repository references. It also
sets the **Handoff readiness policy**: `advisory` (the default) warns only, while
`strict` requires a description and, optionally, acceptance criteria before a
claim can be acquired. The policy records whether a description and acceptance
criteria are required, independently of the enforcement mode. Lifecycle
controls pause, resume, archive or restore a project using its displayed version.
Archiving requires explicit confirmation. The API retains authority over active
claims and the permitted lifecycle actions. See the [core API](CORE_API.md) and
[readiness policy](READINESS_API.md#derived-readiness).

When the viewer is the workspace owner, Manage also shows the **Review policy**
card: `direct` (the default, ordinary completion) or `review` (completion must
be decided by another human). Saving reuses the displayed revision and the
ordinary version/CSRF/idempotency contract and reports a conflict when the
policy changed elsewhere. The control is disabled with an explicit owner-only
explanation for everyone else, and the server accepts the write from the
workspace owner alone. See the [review API](REVIEW_API.md).

Directly below it, the same owner-only card shows **Context history**, off by
default. Enabling it asks the server to retain the exact working rules and
acceptance criteria for each new claim, so a later historical read can show
what was in force for that claim. The control loads the stored policy and never
saves on load or on toggle: a separate save action issues the versioned write
with CSRF and an idempotency key, and a conflict reloads the current value. The
card states the per-project bounds (256 captured claims, 8 MiB of retained
text, 160,000 bytes per claim) and that disabling stops new copies while
existing local copies and backups can persist. It also states that the two
fields are stored exactly as written and are not cleaned of pasted secrets or
URLs, so sensitive material should stay out of them. See
[context snapshots](CONTEXT_SNAPSHOTS.md).

Project settings also export the project as a JSON bundle and import a bundle
into a new project or an existing one; the browser limits import to workspace
owners. **Project members** lists the humans with access to the project and
their `viewer`, `contributor` or `maintainer` roles, and lets an authorized
owner or maintainer grant or revoke access for available workspace humans.

**Ideas** supports quick creation, editing, explicit conversion, recoverable
trash and restoration. A converted idea links to the task created by the
[conversion command](IDEAS_API.md). **Activity** pages through scoped project
history. Task and question details show ordinary [comments](COLLABORATION_API.md)
without acquiring an execution claim.

## Task structure and planning

The task list starts in hierarchy mode. Expand a group to load its direct
children, or select a flat list. Active filters can find matching subtasks at
any level. The list mode and expanded groups are saved for the active project.
List filters remain in browser session memory.

Project labels are managed in project settings. Label chips appear on task
list rows and Kanban cards, and both the list and the board provide label and
triage (`ready_for_handoff`, `waiting_clarification`, `blocked`) filters.
Personal Saved Views store `label_ids` and `triage_bucket` as pure filter
selections.

Task detail provides title-first subtask entry, links to parent and child tasks,
prerequisites and dependents, manual block controls, and saved results and
handoffs. Eligible project participants appear by name in the assignment field.
Existing task version and execution protections apply to each edit. A compact
**Estimate** disclosure inside **Dependencies and blockers** records authored
planned effort in whole minutes through the separate [planning
projection](TASK_PLANNING_API.md): it reads only while open, shows unknown apart
from a known zero, saves and clears with the current task version, CSRF header
and its own idempotency key, and offers one explicit retry when a write's
outcome is uncertain. It infers nothing about actual effort, scheduling or
readiness, and viewers get the value read-only. A compact
**Artifact references** panel records typed external pointers (GitHub pull request,
commit or CI run; document/report HTTPS link; generic reference) with their own
add/remove, version and replay semantics; URLs open only when activated, with
`target="_blank"` and `rel="noopener noreferrer"`. The legacy GitHub links panel
is unchanged.

Saved handoffs render a structured receipt with a summary, open items and
blockers. Prerequisites and dependents label cross-project edges; a related
task outside the viewer's readable projects is shown redacted instead of
exposing its title or number. The detail also expands a scoped task activity
audit trail.

Task detail also shows a **Handoff readiness** checklist derived from the task
and the project policy. It reports `ready_for_handoff`, the policy mode and every
missing requirement: description, acceptance criteria, open blocking questions,
blocking prerequisites, a manual blocker, unfinished subtasks or an inactive
project. The checklist is advisory unless the project opts into strict mode.

Task detail also lists lightweight GitHub pull request and commit links. Write
participants can add a link from a pull request URL, `owner/repo#number`, bare
`#number` or commit SHA, remove a link, and refresh cached pull request state.
Links are informational metadata and do not affect task execution or readiness.

## Kanban and task movement

In a project, choose **Kanban** in the task view selector. The board groups
live tasks by Open, In progress, Done and Cancelled. Open any card for the
same task detail used by the list. Quick entry remains available. The view
and board sort are saved for the active project. List filters apply to the list
and are restored when returning to it.

- **Mouse and touch:** use the dedicated grip to drag a card. On touch, hold
  the grip for 250 ms before moving. Scroll the board outside the grip.
- **Keyboard:** focus the grip and press Space or Enter. Use Left/Right to
  choose an available column, Up/Down to choose an insertion point, and
  Space or Enter to drop. Escape cancels the drag.
- **Explicit moves:** open the card's **Move** controls to choose an available
  status, move above/below a sibling, indent under the preceding sibling or
  outdent to its parent's level. Hierarchy actions use the visible parent and
  sibling records. Load more tasks for additional cards and move targets.

With **Manual position**, relative order is against live siblings in the same
column. **Priority** keeps priority ordering and disables manual reordering.
A drop into another column changes lifecycle and retains the stored position.
The status choices submit the existing Start, Done, Cancel or Reopen
commands. Start acquires a claim when eligible. Done uses the viewer's
current generation or the normal quick/group completion rules. Task detail
remains the place to add a result or perform explicit owner recovery.

The board previews a move while the command is pending. A failed move restores
the prior display and explains the rollback. A stale move reloads the
canonical page. An uncertain response keeps the original key, version and
payload for a retry against the same task. Relative placements and hierarchy changes use the
[versioned move command](CORE_API.md#hierarchy-commands). The board uses the
pinned `@dnd-kit/core` mouse and touch sensors and a keyboard flow over the
same destination policy.

## Responsive layout and focus

Wide windows keep navigation and task detail inline. At 1,199 CSS pixels
or less, navigation opens in a drawer and task details open in a modal sheet.
At 680 CSS pixels or less, task detail uses the whole window. Resizing an
open task preserves its draft. Back and Escape close compact detail and
return focus to the card or row that opened it. The board stays mounted
behind the sheet so its scroll position is retained.

The board uses its own available width to show one, two or four columns.
At compact widths, use the labelled jump controls or swipe outside the drag
handle. A keyboard drag reveals the chosen target and keeps focus on the
handle. Escape reveals the source again. The drawer, column jumps, card
actions and detail Back control have at least 44 CSS-pixel hit areas.

Verify iPad Safari at full portrait and landscape widths, then open a second
app alongside Safari and repeat with a narrow Safari window. Check touch
scrolling away from a handle, a deliberate touch drag, keyboard drag and
Escape, and a detail sheet with the onscreen keyboard.

## Task execution

Task details offer Start, Release and Done. Done can complete an open
own/unassigned task directly or complete the owner's active execution; results
are optional and rendered literally. Foreign assignment/claimed work uses a
separate owner action with a required reason. The submitted expected execution
is derived from the displayed task; technical generation IDs are not user controls.
Paused projects offer release while preventing Start/Done; archived projects are
read-only. Assignment/pull controls reflect current protected/terminal fields.
Active claims on board cards and the task detail show the age of the claim and
the age of the last recorded progress (`acquired_at` and `last_progress_at`, or
"No saved progress yet" when no progress has been saved). Both ages are relative
to this device's clock, refresh about once a minute while the view is visible,
and are labelled approximate; the exact local instants and the effective time
zone stay available in a keyboard- and touch-operable disclosure. They are
observations about recorded timestamps only and never imply that a process is
alive, crashed, expiring or needs intervention, and they add no request.

For a crashed agent or a change of assignee, follow the
[claim recovery and transfer steps](STARTUP_RECOVERY.md#6-recovery-after-losing-a-process-or-claim).

Result, recovery reason and action choice live in the session DraftStore across
locale/Settings navigation. A pending uncertain operation exposes the same Retry
after remount and keeps its original key/version/generation/body. New execution
actions wait until that pending intent is resolved. Definitive 4xx responses retire
it and reload current state for the next explicit action. Successful responses
also resynchronise detail, so an older recorded outcome cannot revive a newer run.
Text and choices changed during a request survive matching-snapshot confirmation.
When completion or takeover closes the original form, newer result/recovery notes
remain visible as session-only drafts with explicit copy/discard access.
Session boundaries abort old work and clear private stores.

## Task review

A project whose policy is `review` replaces ordinary completion for its tasks.
The task detail shows a **Review** card that reads the server's task-scoped
binding and never infers one from the project policy or from an unrelated
recent list: an ordinary task renders no review surface at all, so direct
completion keeps its existing Result and Done controls.

While a task is bound to a review, the Done controls are not offered. The
current claimant submits a result through the card, which reuses the kernel's
completion mode: the actor's own active claim, the grouping path for a parent
whose children are finished, or the claim-free human path. A submitted request
shows the exact acceptance criterion and the submitted result, the waiting
state, and the current role and task version. The submitter and any other
unrelated viewer see no decision control; a signed-in human owner or maintainer
who is not the submitter sees **Accept** and **Request changes**. A change
request requires a nonblank reason, and the card names the concrete reason a
caller cannot decide (own submission, no pending request, not a reviewer, or a
paused, archived, trashed or blocked task) instead of hiding the information.
The task stays out of actionable ready/resume/claim selection while a request is
waiting, so it is not offered as ordinary work.

**Review history** pages the immutable requests and decisions of the task and
renders them read-only. A finished, archived or reopened task keeps that
history visible even when the current binding is direct again, and no mutation
control appears for it. Decisions, rework and the resulting completion are
recorded server-side; the browser only displays them.

**Home** shows a **Review** section for the current human reviewer listing
pending requests in their projects, newest first, with the project name and the
submission mode. Each entry opens the exact task route, so the decision is made
from the task detail. The section disappears when nothing is pending for the
viewer. It is a bounded project-scoped projection of the same queue the review
API exposes, not a partial workspace-wide list, so it never implies a count or
a scope it does not have.

## Questions and inbox preview

Open **Questions** in a project, or use the question section in a task. Select
an eligible recipient by name and enter the question and any answer choices.
An unfinished task can be blocked until its question receives an answer. The
task list and detail show open blockers. A blocked task can still release its
current claim.

The protected question detail shows the asker, recipient, state, options and
current answer. It supports explicit answers and new revisions with text, a
choice or both. Expand **Question history** to page through answer revisions and
state changes. Task-linked questions link back to their task. A link nested
under the wrong project displays an access error. Authored content remains
literal across languages.

**Assigned to me** lists live assigned tasks and addressed questions in the
selected project, with separate pagination for each list. The human owner's
**Inbox preview** lists their persisted question events in that project and
links to current question detail. It loads on entry, refreshes when the tab
regains focus and refreshes every minute while visible. Review does not change
notification read or delivery state.

Question and answer forms store drafts in the browser session memory. An
uncertain submission retains its original payload, version and idempotency key.
Retry uses those exact values. A definitive conflict reloads the current record
and keeps the draft for an explicit resubmission. Confirmation reads current
state, including after a historical replay. Session changes clear private drafts.

## Decisions

Open **Decisions** in a project. The list shows each decision's state, current
revision, origin and the local creation time, newest first, with a state filter
and bounded pagination. The create and edit forms store their draft in browser
session memory with the same late/stale-response, retry/ETag and conflict rules
as the other forms; a saved decision never appears optimistically.

Propose a decision from prose, from a question, or from a specific answer
revision. In a question's detail, **Promote answer** pre-fills a proposed
decision linked to that answer revision. Task links are part of the current
revision and are offered from the project's own tasks. A task's detail shows its
linked decisions and links back to the existing task detail hash.

Only a human workspace owner or project maintainer can **Accept**, **Reject**
or **Supersede**. The browser hides those controls for everyone else, but the
server re-checks the human session and current maintainer authority inside the
project-locked transaction and again before an idempotent replay. A named agent
with a write grant can propose, but never bind. Accept, reject and supersede ask
for a reason where the contract requires one.

**History** pages through the append-only events and **Activity** through the
decision's audit slice. Rejected and superseded decisions stay visible and are
never deleted. In a project with more decisions than one page, a decision linked
to a task is still returned by the task-filtered view even when it sits beyond
the first unfiltered page.

## Recurring work

Open **Recurring work** in a project. It lists the project's recurring series,
newest first, each with the authored title of its current revision, its state and
its next local date, with bounded pagination that keeps the exact continuation
returned by the server. Selecting a series shows its captured schedule — cadence,
interval, weekday or month day, start and end local dates, time zone, due-date
offset — together with its version and the upcoming local dates from the preview
endpoint, which reads the calendar without materialising tasks.

Only a human with current write access to a project that is not archived is
offered **New series**, **Edit**, **Pause**, **Resume**, **End** and
**Reauthorize**. Everyone else, including viewers and named agents, sees the list
and the captured schedule without mutation controls; the server still re-checks
the project write action and the authoriser's authority inside the
transaction. A series is edited only by its current authoriser, so another
permitted human reauthorises first.

Calendar fields are date-only: a start or end local date is a calendar date in
the series' own zone and is never shifted by the browser's zone or by local
midnight. A new series proposes today in the supported IANA time zone selected in
the current preferences and keeps that zone as its captured revision zone; an
edit keeps the zone the revision already captured. Planned titles, descriptions,
acceptance criteria and priority are editable; the planned assignee and pull
preference are not shown and are carried through unchanged. A schedule write
carries the strong `If-Match` version and an idempotency key that is reused for
the same intent and rotated only for a genuinely new one, and a stale version
reloads the series instead of overwriting it. Forms keep their draft in browser
session memory and keep it intact when a reload or a failed write is recoverable.

The view never claims that anything is running. Planned tasks are created
prospectively by the existing recurrence pass; this screen only shows the
captured schedule, the stored state and the next computed local date.

## Project timeline

Open **Timeline** in a project to see the same authored days the calendar reads
on one ascending axis: a non-trashed task's due date and an active milestone's
target date inside the current month, ordered by day and then milestone before
task and id. The list is grouped by authored day with a date-only label, every
entry links to the existing task or milestone destination, and a task on the
page may show its same-project prerequisites that are also on the page. The
projection is read only: it invents no span, duration, estimate, priority,
critical path or readiness rule, writes nothing, and changes no task state.

The optional lifecycle filter reuses the existing lifecycle vocabulary. A saved
view may pre-fill it only when the view stores nothing the timeline cannot
express; a view with any other active filter is reported explicitly and applied
not at all, and the timeline never writes a view preference. Tasks with no due
date are absent from the list and reported by an explicit hint rather than
silently dropped, and an incomplete same-project dependency hint is reported
rather than left ambiguous. Nothing from another project is ever shown.

## Own-profile API

This bounded metadata surface makes persisted language/theme choices usable in
the shell. Broader profile and notification settings remain in their planned
packages.

`GET /api/v1/preferences` returns the authenticated principal's row:

```json
{
  "preferences": {
    "locale": "en",
    "theme": "system",
    "timezone": "UTC",
    "version": 1,
    "timezone_fallback": false
  }
}
```

`PATCH /api/v1/preferences` accepts a nonempty strict subset of `locale`,
`theme` and `timezone`, with `If-Match: "1"` using the current version. Both
responses carry a matching strong ETag. Time zones are supported IANA names or
aliases normalised through the pinned runtime's Intl implementation, or UTC;
arbitrary numeric offsets are rejected. Unknown fields and query selectors are
rejected. The principal and workspace come only from current authentication.

Owner sessions and agent bearer credentials can read/edit only their own
profile; personal preferences do not confer project access. Cookie mutations
require CSRF protection. Each accepted write increments the version and appends
`preferences_updated` in the same transaction. Audit metadata contains changed
field names and previous/new versions, without preference values or request
bodies. Stale versions return `conflict_stale_version`; an audit failure rolls
back the write. Existing credential/session/membership fences apply.

Migration `0003_preference_versions.sql` adds a positive version with default 1.
Earlier migrations and previously stored choices remain unchanged.

## Human inbox and notification settings

Open **Inbox** from the workspace navigation. The list contains addressed
question events and direct task assignments and shows their project, time and
read state. It refreshes while visible and when the tab regains focus. The
**Unread** filter and **Load more** use the server's bounded list. Links to
tasks and questions require the usual signed-in project access. Opening a link
leaves the item unread. **Mark as read** explicitly updates the inbox record.
Review events are an explicit opt-in projection: the inbox asks for them with
the `review=true` selector, and a review notification links to the task route.
They are absent from the default projection and from the default read marker, so
the legacy inbox response and count keep their previous shape and meaning.

Under **Settings**, the human owner can allow each channel independently.
Each channel displays whether a destination has been verified. A concurrent
edit reloads the channel settings and gives feedback. The browser uses the
profile's current language and timezone for the inbox. See the
[API and trusted binding setup](NOTIFICATIONS_API.md).

## Agent administration settings

Under **Settings → Agents**, a live human owner can administer named agents.
The section lists agents with their status, token metadata and project grants,
and shows the canonical `APP_ORIGIN` with connection instructions. Creating an
agent does not issue a token. Issuing a token opens a transient disclosure
dialog that shows the raw value once; the browser keeps it only in memory,
never retries the issuance mutation, and the operator records it in the intended
secret store. Revoking a token and granting/revoking a project are explicit,
confirmed actions. New agents start with no project access; pull requires a
write grant. All four languages, keyboard focus and screen-reader status text
follow the existing Settings patterns.

## Account security, workspace users and outgoing webhooks

Under **Settings → Account security**, every human can enrol TOTP MFA using a
manual setup key or `otpauth://` URI, confirm it with the first code, and store
the eight single-use recovery codes that are disclosed exactly once. MFA can be
disabled again with a current code, and an explicitly linked OIDC identity can be
unlinked. Secrets and recovery codes stay in component memory only and are never
written to browser storage.

Under **Settings → Workspace users**, the owner-only panel lists human members
and pending invitations and creates invitations with an optional initial project
and role. Issuing an invitation reveals a one-time `#accept-invite/<token>` link
that the browser keeps only in memory, and disabling a member is an explicit,
confirmed action that atomically revokes the principal's credentials and
sessions. Named agents and human `member` sessions receive `403`.

Under **Settings → Outgoing webhooks**, the owner-only panel creates and
administers workspace- or project-scoped HTTPS endpoints with selected event
types. Each endpoint's signing secret is disclosed exactly once at creation or
rotation, and the delivery ledger lists state, attempts, HTTP status, last error
and retry for failed or dead-lettered deliveries. Without `WEBHOOK_SECRET_KEY`
the section reports that signing is unconfigured and mutations fail closed. See
[WEBHOOKS_API.md](WEBHOOKS_API.md) and
[RUNTIME.md](RUNTIME.md#optional-runtime-variables).

## Project view preferences

ArkeBraid saves the task surface, list mode, board sort and expanded task groups
automatically for each person and project. The browser restores those settings
before rendering the list or board. Filters, authored drafts and selected
records remain in session memory. Changing language or theme preserves those
drafts, the current navigation and the selected record.

If another session saves first, the browser keeps the local edits visible.
**Apply my changes** applies only the edited fields and group toggles to the
latest saved settings. **Use saved view** adopts the saved settings and clears
the local edits. Changes in unrelated fields and groups survive a retry.

`GET /api/v1/projects/:project_id/view-preferences` returns a private
`{ "preferences": { ... } }` envelope and a strong ETag. Before the first
write, the defaults are `list`, `tree`, `manual` and an empty expansion list
with version 0. `PATCH` accepts a nonempty subset of `surface`, `list_mode`,
`board_order` and `expanded_task_ids`. For example, a first write can send
`{ "surface": "board" }` with `If-Match: "0"`. A successful write increments
the version and returns the complete saved view. A stale write returns
`conflict_stale_version`. Both routes send `Cache-Control: no-store`.

Project read access permits changes to the caller's own view, including for
archived projects. Cookie writes require CSRF protection. Expanded IDs must
belong to the same project. The limit is 500 unique IDs, and an expansion can
be retained while its task is in recoverable trash. The private audit records
changed field names and versions. Task and project versions do not change.

## Delivery and accessibility

Only `/`, `/bootstrap.js`, `/favicon.svg` and explicitly enumerated hashed build
assets receive static GET/HEAD routes. Unknown API, health, source, map and
private paths remain JSON 404 responses. HTML/bootstrap are not cached; hashed
assets have immutable caching. Helmet applies to static responses as well as
API routes. The content security policy allows self-hosted scripts/styles and
prohibits inline execution, embedded objects and framing.
The `same-origin` referrer policy preserves WebKit's origin header on
same-origin writes and suppresses cross-origin referrers. Session writes retain
their exact-origin and CSRF checks.

The shell provides semantic navigation, a skip link, visible focus, labelled
forms and a mobile dialog with keyboard focus containment, Escape dismissal and
focus return. Touch targets and layouts accommodate narrow and expanded text.
Automated browser checks supplement manual screenshot inspection; emulated
viewport checks complement acceptance on physical iPads and phones.

## Verification

`pnpm check` includes catalogue key, interpolation and CLDR plural checks on the
pinned Node runtime, four-language rendering/format tests, strict preference
contracts and static-route security tests. `pnpm test:preferences` exercises real
PostgreSQL/HTTP transactions and auth fences. After installing the pinned browser
with `pnpm exec playwright install chromium`, `pnpm test:interface` builds the
production image and checks the actual same-origin browser application, including
accessibility scans. CI installs the OS dependencies for Chromium and WebKit.

Both integration drivers isolate their fixtures and clean up their own resources.
Browser fixture credentials pass through private input and a temporary 0600 file,
then are removed. Install Chromium and WebKit, then run
`pnpm test:interface --chromium` and `pnpm test:interface --webkit` for the
focused responsive and accessibility checks. Playwright’s patched WebKit
complements manual Apple Safari checks. On a Mac, run
`pnpm test:interface --manual-browser` to start a disposable loopback fixture for
Safari or Simulator. Keep its temporary fixture file private and press Enter
when finished.
