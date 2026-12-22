# Questions, answers and handoff API

Questions also support [ordinary comments](COLLABORATION_API.md#ordinary-comments).
Commenting leaves answers, blocking and claim state intact.

The API provides durable questions, answer revisions, intermediate results and
atomic handoff. The [browser interface](INTERFACE.md#questions-and-inbox-preview)
uses bounded reads for the recipient picker and project inbox preview. The
[notification API](NOTIFICATIONS_API.md) covers the workspace inbox and
channel preferences.

Repository source and tests are authoritative. See [core API](CORE_API.md),
[execution API](EXECUTION_API.md), [authorisation](AUTHORIZATION.md) and the
authenticated OpenAPI document at `/api/v1/openapi.json`.

## Operations

All paths below are under `/api/v1`. Reads require current project read access;
writes require current project write access, with the additional participant rules
below. A missing or inaccessible parent/record returns `404`; an explicit
read-only grant cannot write. Related IDs never grant authority.

| Method/path                              | Input or purpose                                                  | Conditional header          |
| ---------------------------------------- | ----------------------------------------------------------------- | --------------------------- |
| `GET /projects/{id}/questions`           | Project and task questions, bounded and filtered                  | —                           |
| `GET /projects/{id}/question-recipients` | Current question targets, for project writers                     | —                           |
| `GET /projects/{id}/inbox-preview`       | Own persisted question events, for the human owner                | —                           |
| `POST /projects/{id}/questions`          | New project-level question without a task                         | —                           |
| `GET /tasks/{id}/questions`              | Questions originating from this task                              | —                           |
| `POST /tasks/{id}/questions`             | New task question, optionally blocking                            | `If-Match` task version     |
| `GET /questions/{id}`                    | Current question and complete latest answer                       | Returns question `ETag`     |
| `POST /questions/{id}/answers`           | Explicit answer or a new answer revision                          | `If-Match` question version |
| `POST /questions/{id}/withdraw`          | Withdraw an open question with a reason                           | `If-Match` question version |
| `POST /questions/{id}/reopen`            | Reopen an answered/withdrawn question with a reason               | `If-Match` question version |
| `POST /questions/{id}/reassign`          | Change addressed participant with a reason                        | `If-Match` question version |
| `GET /questions/{id}/answers`            | Append-only answer revision history                               | —                           |
| `GET /questions/{id}/history`            | Append-only question change history                               | —                           |
| `POST /tasks/{id}/results`               | Save intermediate execution progress                              | `If-Match` task version     |
| `POST /tasks/{id}/handoff`               | Save progress, optional question and requested release atomically | `If-Match` task version     |
| `GET /tasks/{id}/progress`               | Durable intermediate results and handoffs                         | —                           |

All POST operations require `Idempotency-Key`, including answer revisions and
question state changes. Existing strong quoted version syntax and the 24-hour
principal/operation/key ledger apply. New question creation returns `201`, a
question `Location` and question `ETag`; other writes return `200`. Question write
bodies are `{question, task}`, with `task: null` for project-level questions.
Result bodies are `{task, progress}`; handoff bodies add `question`, which may be
null. Question writes return the question ETag; result/handoff writes return the
task ETag. `Idempotency-Replayed` identifies a saved historical response.

## Questions and addressed answers

Question creation accepts `addressee_id`, nonblank `text`, optional `choices`
(default `[]`) and `blocking` (default `false`). Project-level creation rejects
`task_id` and `blocking: true`; a blocking question must name its originating
task through the task route. Requester, workspace, project, state, versions and
authors come from the server. Text, choices, blocking flag and origin are
immutable in this package. All input objects are strict.

The addressed participant must be an active authorised participant in the same
workspace: the human owner, or an agent member with explicit project write
access. Ineligible/foreign selectors return `not_found`. A question may be
addressed to its requester. Only the **currently addressed participant or the
human owner**, with current project write access, may answer or revise an answer.
Other project writers cannot answer on their behalf. Requester or human owner
may withdraw, reopen or reassign; reassignment requires a different eligible
participant. Current authority is checked before historical replay.

Answer input is `{answer?, choice?}`. `answer` defaults to the exact empty string;
`choice` defaults to null and otherwise is a zero-based index into the question's
choices. A nonblank answer or a valid choice is required. The stored revision
preserves authored answer text, selected index, selected label, actual author and
question version. Comments are not answers; no ordinary comment route is added
by this package.

`open → answered` appends an answer revision. Answering an already answered
question appends another revision; a withdrawn question must first be reopened.
`open → withdrawn` and `answered/withdrawn → open` require nonblank reasons.
Reassignment preserves state and answer history. `answer_revision` increases
monotonically and is never reset. Reopening retains the old `current_answer` for
reference while the explicit state becomes `open`; the old answer does not
silently resolve the reopened question.

Question detail includes identity, originating task (or null), attributed
requester/addressee projections, text/choices, blocking flag, state, version,
answer revision, full latest answer and timestamps. Older answers and change
reasons remain available through the bounded answers/history routes. No question,
answer, history or progress edit/delete route exists.

## Promoting an answer to a decision

A question and its answer revisions stay exactly as they are. A decision is a
separate, explicitly authorized record; it is never created implicitly by
answering. Promoting an answer is a deliberate action that creates a
`proposed` decision whose origin is `{origin_kind: 'answer',
origin_question_id, origin_answer_revision}`, where the revision is the
`answer_revision` of the answer being promoted. The decision's own title and
body are new authored content, so an existing answer is never rewritten or
re-attributed.

The origin is stored as typed source provenance and validated against the
question's real revisions. `prose` and `question` origins are also accepted for
decisions that do not come from an answer. See
[DECISIONS_API.md](DECISIONS_API.md).

## Blockers, versions and concurrent execution

An open blocking question contributes one effective question blocker. Answering
or withdrawing removes only that question's blocker; reopening restores it. Task
reads expose `blocking_question_count`. Older cached task responses without
this field default it to zero. Query current task details for the latest
blocker state.
Task question detail queries recover the actual question records.

The ready query excludes open question blockers before ordering and pagination.
Claim, claimed/quick completion and owner recovery start/complete independently
check the current blocker count inside the canonical project lock. The stable
error is `blocked_question`. Owner recovery does not bypass it. An existing claim
is retained when a new question blocks its task; current-generation progress,
handoff and release remain possible. Blocked state never replaces lifecycle.

Every task-linked question write increments the task version once, including
answer revisions and reassignment. Creation checks the supplied task version;
later question actions check the supplied question version and update the
current linked task under the shared lock. They do not require an additional
client-supplied task version. All task and question version overflow guards
remain enforced.

Blocking creation/reopening requires an unfinished, live task. If completion wins
the project lock first, later blocker creation/reopening rejects the terminal
state. If the blocker wins first, completion sees a changed version or the
current blocker. An old ready response cannot authorise a later mutation.
Nonblocking questions may originate from terminal live tasks. New task questions
and all task-linked reopen operations reject task trash. Answer/revision,
withdrawal and reassignment may preserve/update collaboration history for
terminal or trashed originating tasks. Task trash/restore never deletes answers.

Paused projects permit questions, answers, intermediate progress, handoff and
release. Archived projects permit reads and reject new writes. Same-intent
historical replay remains mutation-free after current authorisation, even if the
project, question or execution has since changed.

## Intermediate results and atomic handoff

`results` accepts `{generation, result}` with nonblank result text. It stores
intermediate progress without completing or releasing the task. `handoff`
accepts `{generation, note?, release?, question?}`. `note` defaults to `""` and
`release` to `true`; a nonblank note or a question is required. The optional
question uses the task question creation fields.

Both commands require the caller's current claim generation, current assignment,
in-progress lifecycle, live task and expected task version. A public generation
is not an access credential. Invalidated, released and foreign generations
cannot submit as the current execution even with a fresh task version. These
commands are permitted while question-blocked or paused; archived writes fail.

Handoff saves the progress record, optional question/blocker, human inbox and
channel obligations, requested release, audit and idempotent response in one
transaction. It increments the task version **once**, including a nested
question and release. Release preserves the assignee and `in_progress` state;
it creates no new claim. A later manual start must reload current answers and
eligibility and acquire a fresh generation. Saved progress retains its original
generation and author. This does not stop an external process or reserve a
worktree.

## Transactional human notification obligations

Question creation, reopening and reassignment target the current human addressee;
answers/revisions target a human requester. Self-notifications are suppressed.
Agents receive durable questions/answers through reads on their next manual
start, not human inbox/delivery rows. Eligible human recipients are currently
active workspace owners with current authority.

Each relevant change stores one deduplicated inbox record. Each current verified
and enabled channel gets a pending obligation in the same transaction. Recipient
locale, template version and binding identity are captured. Records reference
scoped source IDs and versions. Provider acceptance is a separate delivery state.
The project inbox preview reads the authenticated human owner's own question
notifications within the selected authorised project. It returns identifiers,
event and creation time for a link to the current protected question detail.
The preview remains a side-effect-free question-only read. The workspace Inbox
supports explicit read markers. See the [inbox API](NOTIFICATIONS_API.md).

## Fences, bounded reads and retention

All decisive writes use the existing canonical project lock, current actor,
membership/session and project access checks. Current answer/requester/owner
authority precedes the replay cache. A matching live key with a changed canonical
intent returns `idempotency_conflict`; the same intent returns its recorded
historical envelope without a new domain action or notification. Only an expired
key may execute anew. Final wall-clock credential proof runs after work and lock
waits, including historical replay. Failures roll back question, answer, history,
task version, progress, claim, audit, notification, deliveries and ledger together.

Lists accept `limit` 1–100 (default 25) and an opaque unsigned cursor. Project/task
question lists also accept `state`, `addressee_id` and `requester_id`; the latter
two accept a UUID or `me`. `GET /projects/{id}/questions?addressee_id=me` supplies
the addressed question portion of the project-scoped Assigned to me view.
Questions, progress and inbox events order by descending
creation time then ID, preserving PostgreSQL timestamp microseconds in cursors.
Answers/history order by increasing revision/question version. The recipient
picker orders by principal ID and checks eligibility against the current project
write grants and active membership. Question writes recheck the chosen recipient.
Cursors bind
caller/workspace/project/record/filter scope and never grant authority. Filters
and scope precede limits. Responses report `returned` and `next_cursor`; list
budgets never erase durable answer text.

Migration `0006_questions_handoffs` adds `questions`, `answer_revisions`,
`question_events`, `task_progress`, `notifications` and
`notification_deliveries`: 20 business tables and seven migrations. Scoped
foreign keys bind related records, principals and claim generations. Answer,
question-event and progress histories reject ordinary update/delete/truncate.
Authored text stays in dedicated records; activity audit stores bounded
attribution/action/version/ID metadata. The earlier explicit owner recovery
reason exception remains documented in the execution API. All six earlier
SQL/snapshots/journal entries and historical evidence remain unchanged.

Question/answer/result text is bounded to 20,000 Unicode code points, reasons to
1,000, and choices to 20 distinct nonblank strings of at most 200 code points.
Pinned Zod 4.6.7 and PostgreSQL character lengths agree on code points, not UTF-16
units or grapheme clusters. Supported authored text and whitespace remain exact;
NUL and unpaired surrogates are rejected.
