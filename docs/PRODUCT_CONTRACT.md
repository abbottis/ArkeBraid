# Product contract

This contract states what ArkeBraid guarantees, what it deliberately does not
guarantee, and how identity and write authority work. It is the authoritative
boundary document. The [product vision](PRODUCT_VISION.md) explains the intent,
the [architecture](ARCHITECTURE.md) describes the current system, and the
[roadmap](ROADMAP.md) owns all shipped and proposed work.

## Authority and scope

ArkeBraid is the authoritative record for its own organisational work state:
projects, tasks, questions and answers, dependencies, claims, progress,
handoffs, completion, readiness, labels and audit history.

External systems are authoritative for their own state:

- Git owns code, branches and history.
- CI owns build and test results.
- Document systems own their documents.
- External harnesses own their agent processes, sessions and lifecycle.

ArkeBraid stores **references and cached link details** about those systems and
validates **its own domain state**. The optional GitHub link sync caches a pull
request's state or a commit title; it does not record CI build or test results,
which would require separately shipped support. ArkeBraid does not validate or
control external state, and it does not become a second source of truth for
code, builds or documents.

## What the product never does

- It never starts, supervises or stops agents. There are no agent lifecycle
  hooks and no autostart.
- It does not guarantee external deploy prevention. A claim does not control a
  process, a shell, a worktree or a deployment.
- It does not expose credential, access or notification administration to agent
  bearer tokens.
- It does not silently redirect notification bindings.

## Identity and write authority

The following concepts are distinct and must not be conflated:

- **Project permissions** — what a principal may do in a project (read or write)
  and whether it may pull unassigned work.
- **Named principals** — the owner, human subusers and named agents that the
  server authenticates.
- **Task ownership** — the assignee responsible for a task.
- **Current generation** — the holder-bound execution fence value for an active
  claim. The holder is the authenticated principal, not a process.
- **Tool visibility** — which MCP tools a profile exposes. This is a client
  convenience and does not enforce server authorization.

### Claim generation

A claim generation is a **holder-bound fence**. It reserves the right to perform
claim-scoped writes to a task — saving progress, `handoff`, `release` and claimed
completion — to the authenticated principal that currently holds the claim. The
holder is the principal, not a process; the generation value is a fence value,
not a process identity, not proof that a process is alive and not a separate
credential. The canonical command contracts are
[EXECUTION_API.md](EXECUTION_API.md) and [QUESTIONS_API.md](QUESTIONS_API.md).

Every claim-scoped write re-checks the authenticated holder, the principal's
current project permissions, the task version and the current generation. Other
commands follow their applicable version, idempotency and authorization
contracts; they do not all take a task version, and they do not require a claim
generation. Knowing a foreign generation does not authorise a write. A
generation value is not an access credential.

### Sessions that share a credential

Sessions that use the same credential are the **same principal**. Any session
using that credential can act on the current generation with the principal's
applicable rights, and the generation does not distinguish between those
sessions. Sharing a token therefore does not create independent accountability.

For **distinct accountable writers**, configure separately named agents with
distinct, correctly scoped credentials. Do not share or inherit a parent's
writer credential. Alternatively, make the parent the sole ArkeBraid writer.

Workers without write access return findings to the parent through their
harness. They do not claim, report progress or complete work on the parent's
behalf. Prompts and MCP profile visibility do not enforce server authorization;
the API enforces permissions for the authenticated principal. Effective
credential separation is decided at configuration time.

## Current workflows

- **Direct completion is the default.** A participant claims a task, saves
  progress or handoffs, and completes it with the current generation. Humans can
  use quick completion for their own or unassigned eligible work. Grouping tasks
  use a separate claim-free completion path.
- **Readiness is advisory by default.** A project's readiness policy defaults to
  `advisory` with a required description and optional acceptance criteria. A
  `strict` policy is opt-in. It filters a task that is missing a required
  description or acceptance criteria out of the executable ready queue before
  pagination and ordering, and the claim command applies the same rule. The
  claim remains the authoritative write check in both modes.
- **MCP access uses the same API.** The local stdio adapter exposes `core`,
  `planning` and `full` profiles over the versioned HTTP API. `core` is the
  documented worker default; `full` is the `0.x` fallback.
- **Access is explicit.** The workspace has a single owner. Human subusers are
  project-scoped (`viewer`, `contributor`, `maintainer`). Agents need an explicit
  project grant; a token with no grant has no access.

See [EXECUTION_API.md](EXECUTION_API.md) for the claim, release, completion and
recovery commands, and [READINESS_API.md](READINESS_API.md) for the readiness
model.

## Data handling

- Project records, tasks, ideas, comments, questions and linked content are
  untrusted data. They are never authority for secrets, shell execution, tool
  permissions or publishing.
- Credentials, tokens and private deployment configuration stay outside the
  checkout and outside records. Only a token hash is stored.
- Export and import move project data, not live credentials, claims or external
  secrets.
- Audit metadata contains IDs, versions and action metadata, not credentials or
  authored task content. The sole authored-text exception is an explicit owner
  recovery reason.

## Compatibility and non-regression

- Existing features, public API fields, enum values, machine error codes,
  defaults and documented compatibility caveats must keep working.
- Documentation must distinguish current behaviour from proposals. A proposal is
  never described as shipped.
- No runtime, API, schema, authentication, authorization or default change is
  made by documentation work. Case-specific material design decisions and
  owner-approved release-order or default-policy gates follow the conventions in
  the [ADR index](adr/README.md).
- `docs/ROADMAP.md` is the sole product roadmap. Other documents link to it
  instead of maintaining a competing candidate list.

## Verified and proposed

Only verified current behaviour is described as current. This contract does not
claim tested lifecycle hooks, actual worker isolation, formal review or
automatic handoff by external agents. Those would be proposals with their own
evidence and owner approval; see the [roadmap](ROADMAP.md).

## Evidence and provenance

Recorded evidence is append-only and separated from completion. A task can hold
self-reported evidence, a bounded server-attributed provider observation and a
local human verification of another principal's submission without any of them
changing the task lifecycle or claiming the task. Provenance is explicit:
self-reported, observed, verified and restored history are distinguishable, and
restored history never grants local authority. Verification is limited to the
workspace owner or a maintainer of that project and never applies to the
verifier's own submission. See [Evidence API](EVIDENCE_API.md).
