import {
  exportDecisionEventSchema,
  exportDecisionLinkSchema,
  exportDecisionRevisionSchema,
  exportDecisionSchema,
  type ExportDecision,
  type ExportDecisionEvent,
  type ExportDecisionLink,
  type ExportDecisionRevision,
  type ProjectExportBundle,
} from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import { DomainError, type Actor } from './context.js';

const instant = (value: Date | string): string =>
  typeof value === 'string' ? value : new Date(value).toISOString();

const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

/**
 * Canonical microsecond form. A shorter fractional part represents the same
 * instant and is zero-padded; more than six digits is unsupported precision and
 * is rejected rather than truncated.
 */
export function canonicalInstant(value: string): string {
  const match = ISO_INSTANT.exec(value);
  if (match === null) throw new DomainError('validation_failed');
  const fraction = match[2];
  if (fraction !== undefined && fraction.length > 6) {
    throw new DomainError('validation_failed');
  }
  return `${match[1]}.${(fraction ?? '').padEnd(6, '0')}Z`;
}

const sameInstant = (left: string, right: string): boolean =>
  canonicalInstant(left) === canonicalInstant(right);

/** Raw `decisions` row. `decisions` is the mutable current projection. */
export interface ExportDecisionRow {
  id: string;
  revision: number;
  state: string;
  title: string;
  body: string;
  origin_kind: string;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
  predecessor_id: string | null;
  successor_id: string | null;
  version: number;
  created_by_id: string;
  created_at: Date | string;
  updated_at: Date | string;
}

/** Append-only `decision_revisions` row. */
export interface ExportDecisionRevisionRow {
  id: string;
  decision_id: string;
  revision: number;
  title: string;
  body: string;
  origin_kind: string;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
  author_id: string;
  created_at: Date | string;
}

/** Append-only `decision_revision_links` row. */
export interface ExportDecisionLinkRow {
  decision_id: string;
  revision: number;
  task_id: string;
}

/** Append-only `decision_events` row. */
export interface ExportDecisionEventRow {
  id: string;
  decision_id: string;
  event: string;
  revision: number;
  state: string;
  actor_id: string;
  reason: string;
  metadata: Record<string, unknown>;
  created_at: Date | string;
}

interface OriginRow {
  origin_kind: string;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
}

const origin = (row: OriginRow) => ({
  origin_kind: row.origin_kind,
  origin_question_id: row.origin_question_id,
  origin_answer_revision: row.origin_answer_revision,
});

export function exportDecision(row: ExportDecisionRow): ExportDecision {
  return exportDecisionSchema.parse({
    id: row.id,
    revision: row.revision,
    state: row.state,
    title: row.title,
    body: row.body,
    origin: origin(row),
    predecessor_id: row.predecessor_id,
    successor_id: row.successor_id,
    created_by_id: row.created_by_id,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
  });
}

export function exportDecisionRevision(
  row: ExportDecisionRevisionRow,
): ExportDecisionRevision {
  return exportDecisionRevisionSchema.parse({
    id: row.id,
    decision_id: row.decision_id,
    revision: row.revision,
    title: row.title,
    body: row.body,
    origin: origin(row),
    author_id: row.author_id,
    created_at: instant(row.created_at),
  });
}

export function exportDecisionLink(
  row: ExportDecisionLinkRow,
): ExportDecisionLink {
  return exportDecisionLinkSchema.parse({
    decision_id: row.decision_id,
    revision: row.revision,
    task_id: row.task_id,
  });
}

export function exportDecisionEvent(
  row: ExportDecisionEventRow,
): ExportDecisionEvent {
  return exportDecisionEventSchema.parse({
    id: row.id,
    decision_id: row.decision_id,
    event: row.event,
    revision: row.revision,
    state: row.state,
    actor_id: row.actor_id,
    reason: row.reason,
    metadata: row.metadata,
    created_at: instant(row.created_at),
  });
}

export interface ProjectDecisionBundle {
  decisions: ExportDecision[];
  decision_revisions: ExportDecisionRevision[];
  decision_revision_links: ExportDecisionLink[];
  decision_events: ExportDecisionEvent[];
}

/**
 * Collect the full decision history for one project. Runs in the caller's
 * transaction; the caller owns the project read check.
 */
export async function collectProjectDecisions(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<ProjectDecisionBundle> {
  const decisions = await client.query<ExportDecisionRow>(
    `SELECT id, revision, state, title, body, origin_kind, origin_question_id,
       origin_answer_revision, predecessor_id, successor_id, version,
       created_by_id,
       to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
       to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM public.decisions
     WHERE workspace_id=$1 AND project_id=$2
     ORDER BY created_at ASC, id ASC`,
    [workspaceId, projectId],
  );
  const decisionIds = decisions.rows.map((row) => row.id);
  const revisions =
    decisionIds.length === 0
      ? { rows: [] as ExportDecisionRevisionRow[] }
      : await client.query<ExportDecisionRevisionRow>(
          `SELECT id, decision_id, revision, title, body, origin_kind,
             origin_question_id, origin_answer_revision, author_id,
             to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM public.decision_revisions
           WHERE workspace_id=$1 AND project_id=$2
           ORDER BY decision_id ASC, revision ASC`,
          [workspaceId, projectId],
        );
  const links =
    decisionIds.length === 0
      ? { rows: [] as ExportDecisionLinkRow[] }
      : await client.query<ExportDecisionLinkRow>(
          `SELECT decision_id, revision, task_id
           FROM public.decision_revision_links
           WHERE workspace_id=$1 AND project_id=$2
           ORDER BY decision_id ASC, revision ASC, task_id ASC`,
          [workspaceId, projectId],
        );
  const events =
    decisionIds.length === 0
      ? { rows: [] as ExportDecisionEventRow[] }
      : await client.query<ExportDecisionEventRow>(
          `SELECT id, decision_id, event, revision, state, actor_id, reason,
             metadata,
             to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM public.decision_events
           WHERE workspace_id=$1 AND project_id=$2
           ORDER BY decision_id ASC, created_at ASC, id ASC`,
          [workspaceId, projectId],
        );
  return {
    decisions: decisions.rows.map(exportDecision),
    decision_revisions: revisions.rows.map(exportDecisionRevision),
    decision_revision_links: links.rows.map(exportDecisionLink),
    decision_events: events.rows.map(exportDecisionEvent),
  };
}

/** Local id mapping shared with the other import collections. */
export interface DecisionImportIds {
  /** Deterministic local id for a source entity (`kind` mirrors the other collections). */
  idOf: (kind: string, oldId: string) => string;
  taskIdOf: (oldId: string) => string;
  questionIdOf: (oldId: string) => string;
  /** Resolve a source actor to a local principal, warning when unmapped. */
  actorOf: (id: string) => string;
}

/**
 * Exact target rows established by the surrounding import plan. A preview has
 * no physical rows yet, so planned ids and pairs stand in for them; only
 * references the plan does not establish are resolved against live project
 * rows. The legacy task-number fallback is tracked separately so Decision
 * edges can reject it while every other V1 collection keeps its mapping.
 */
export interface DecisionImportTargets {
  /** Target task ids the plan creates. */
  plannedTaskIds: Set<string>;
  /** Source task ids resolved only through the legacy task-number fallback. */
  numberMappedTaskIds: Set<string>;
  /** Target task ids already present in the target project. */
  existingTaskIds: Set<string>;
  /** Exact existing `${questionId}:${revision}` -> answer revision row id. */
  existingAnswerRowIds: Map<string, string>;
  /** Exact `${questionId}:${revision}` answer pairs the plan creates. */
  plannedAnswerPairs: Set<string>;
}

export interface DecisionImportResult {
  created: number;
  skipped: number;
  appendedRevisions: number;
  appendedEvents: number;
  appendedLinks: number;
}

/** Append-only revision content, used to reject a conflicting re-import. */
export interface ExistingDecisionRevision {
  title: string;
  body: string;
  origin_kind: string;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
  author_id: string;
  created_at: string;
}

/** Append-only event content, used to reject a conflicting re-import. */
export interface ExistingDecisionEvent {
  state: string;
  actor_id: string;
  reason: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

/**
 * Order-independent JSON encoding. Nested objects are canonicalised too, so
 * a metadata document that only differs by key order or by nested key order
 * is recognised as the same immutable record.
 */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/** Decisions already present in the target project, keyed by local id. */
export interface ExistingDecisionState {
  byId: Map<
    string,
    {
      revision: number;
      state: string;
      title: string;
      body: string;
      origin_kind: string;
      origin_question_id: string | null;
      origin_answer_revision: number | null;
      predecessor_id: string | null;
      successor_id: string | null;
      created_by_id: string;
      created_at: string;
      updated_at: string;
    }
  >;
  /** Key: `${decisionId}:${revision}`. */
  revisions: Map<string, ExistingDecisionRevision>;
  /** Key: `${decisionId}:${revision}:${event}` for non-restoration events. */
  events: Map<string, ExistingDecisionEvent>;
  /** Key: `${decisionId}:${revision}:${taskId}` — the full link content. */
  links: Set<string>;
  /** Task ids grouped by `${decisionId}:${revision}`. */
  linksByRevision: Map<string, Set<string>>;
  /** Key: `${decisionId}:${revision}` for this target's own restorations. */
  localAttestations: Set<string>;
}

export async function loadExistingDecisions(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
): Promise<ExistingDecisionState> {
  const decisions = await client.query<{
    id: string;
    revision: number;
    state: string;
    title: string;
    body: string;
    origin_kind: string;
    origin_question_id: string | null;
    origin_answer_revision: number | null;
    predecessor_id: string | null;
    successor_id: string | null;
    created_by_id: string;
    created_at: Date | string;
    updated_at: Date | string;
  }>(
    `SELECT id, revision, state, title, body, origin_kind, origin_question_id,
       origin_answer_revision, predecessor_id, successor_id, created_by_id,
       to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
       to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
     FROM public.decisions WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const revisions = await client.query<{
    decision_id: string;
    revision: number;
    title: string;
    body: string;
    origin_kind: string;
    origin_question_id: string | null;
    origin_answer_revision: number | null;
    author_id: string;
    created_at: Date | string;
  }>(
    `SELECT decision_id, revision, title, body, origin_kind, origin_question_id,
       origin_answer_revision, author_id,
       to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM public.decision_revisions WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const events = await client.query<{
    id: string;
    decision_id: string;
    revision: number;
    event: string;
    state: string;
    actor_id: string;
    reason: string;
    metadata: Record<string, unknown>;
    created_at: Date | string;
  }>(
    `SELECT id, decision_id, revision, event, state, actor_id, reason, metadata,
       to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM public.decision_events WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const links = await client
    .query<{ decision_id: string; revision: number; task_id: string }>(
      `SELECT decision_id, revision, task_id
       FROM public.decision_revision_links
       WHERE workspace_id=$1 AND project_id=$2`,
      [workspaceId, projectId],
    )
    .then((rows) => {
      const keys = new Set<string>();
      const byRevision = new Map<string, Set<string>>();
      for (const row of rows.rows) {
        keys.add(`${row.decision_id}:${row.revision}:${row.task_id}`);
        const group = `${row.decision_id}:${row.revision}`;
        const tasks = byRevision.get(group) ?? new Set<string>();
        tasks.add(row.task_id);
        byRevision.set(group, tasks);
      }
      return { keys, byRevision };
    });
  return {
    byId: new Map(
      decisions.rows.map((row) => [
        row.id,
        {
          revision: row.revision,
          state: row.state,
          title: row.title,
          body: row.body,
          origin_kind: row.origin_kind,
          origin_question_id: row.origin_question_id,
          origin_answer_revision: row.origin_answer_revision,
          predecessor_id: row.predecessor_id,
          successor_id: row.successor_id,
          created_by_id: row.created_by_id,
          created_at: instant(row.created_at),
          updated_at: instant(row.updated_at),
        },
      ]),
    ),
    revisions: new Map(
      revisions.rows.map((row) => [
        `${row.decision_id}:${row.revision}`,
        {
          title: row.title,
          body: row.body,
          origin_kind: row.origin_kind,
          origin_question_id: row.origin_question_id,
          origin_answer_revision: row.origin_answer_revision,
          author_id: row.author_id,
          created_at: instant(row.created_at),
        },
      ]),
    ),
    events: new Map(
      events.rows
        .filter((row) => row.event !== 'restored')
        .map((row) => [
          `${row.decision_id}:${row.revision}:${row.event}`,
          {
            state: row.state,
            actor_id: row.actor_id,
            reason: row.reason,
            metadata: row.metadata,
            created_at: instant(row.created_at),
          },
        ]),
    ),
    localAttestations: new Set(
      events.rows
        .filter(
          (row) =>
            row.event === 'restored' &&
            (row.metadata as Record<string, unknown> | null)
              ?.local_attestation === true,
        )
        .map((row) => `${row.decision_id}:${row.revision}`),
    ),
    links: links.keys,
    linksByRevision: links.byRevision,
  };
}

/**
 * Order decisions so a predecessor is written before its successor; the
 * supersession foreign keys are not deferrable.
 */
export function orderDecisionsForImport(
  decisions: ExportDecision[],
): ExportDecision[] {
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const ordered: ExportDecision[] = [];
  const visiting = new Set<string>();
  const visit = (decision: ExportDecision): void => {
    if (visiting.has(decision.id)) {
      throw new DomainError('validation_failed');
    }
    if (ordered.includes(decision)) return;
    visiting.add(decision.id);
    if (decision.predecessor_id !== null) {
      const predecessor = byId.get(decision.predecessor_id);
      if (predecessor !== undefined) visit(predecessor);
    }
    visiting.delete(decision.id);
    ordered.push(decision);
  };
  for (const decision of decisions) visit(decision);
  return ordered;
}

/**
 * Write the imported decision history. `existing` is empty for a create-new
 * import; a merge passes the target project's current decision index so an
 * identical deterministic re-import is skipped and a conflicting one aborts.
 */
export async function writeImportedDecisions(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  bundle: ProjectExportBundle,
  ids: DecisionImportIds,
  write: boolean,
  existing?: ExistingDecisionState,
  targets?: DecisionImportTargets,
): Promise<DecisionImportResult> {
  const empty: DecisionImportResult = {
    created: 0,
    skipped: 0,
    appendedRevisions: 0,
    appendedEvents: 0,
    appendedLinks: 0,
  };
  if (bundle.schema_version === 1) return empty;

  const seenSourceIds = new Set<string>();
  for (const decision of bundle.decisions) {
    if (seenSourceIds.has(decision.id))
      throw new DomainError('validation_failed');
    seenSourceIds.add(decision.id);
  }

  /**
   * A self-export keeps the target's exact decision id; anything else is
   * remapped deterministically. Without this, merging a project's own export
   * would clone every decision under a hashed id.
   */
  const decisionIdOf = (oldId: string): string =>
    existing?.byId.has(oldId) === true ? oldId : ids.idOf('decision', oldId);

  const ordered = orderDecisionsForImport(bundle.decisions);

  /**
   * Decision edges must identify their target exactly. A task link resolves
   * only to a task this import created or that already exists under the same
   * id; an answer origin must match an exact (question, revision) pair. Task
   * numbers and bare revision numbers are never used as inference. In a
   * preview the plan's exact rows stand in for physical rows that do not
   * exist yet; a real apply keeps the live database checks below.
   */
  const linkTasks = new Set<string>();
  for (const link of bundle.decision_revision_links) {
    if (
      targets !== undefined &&
      targets.numberMappedTaskIds.has(link.task_id)
    ) {
      throw new DomainError('validation_failed');
    }
    const taskId = ids.taskIdOf(link.task_id);
    if (
      targets !== undefined &&
      !targets.plannedTaskIds.has(taskId) &&
      !targets.existingTaskIds.has(taskId)
    ) {
      throw new DomainError('validation_failed');
    }
    linkTasks.add(taskId);
  }
  if (linkTasks.size > 0 && (targets === undefined || write)) {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM public.tasks
       WHERE workspace_id=$1 AND project_id=$2 AND id = ANY($3::uuid[])`,
      [actor.workspaceId, projectId, [...linkTasks]],
    );
    if (found.rows.length !== linkTasks.size)
      throw new DomainError('validation_failed');
  }
  const answerPairs = new Map<string, { question: string; revision: number }>();
  const collectAnswer = (question: string | null, revision: number | null) => {
    if (question === null || revision === null) return;
    answerPairs.set(`${ids.questionIdOf(question)}:${revision}`, {
      question: ids.questionIdOf(question),
      revision,
    });
  };
  for (const decision of bundle.decisions) {
    collectAnswer(
      decision.origin.origin_question_id,
      decision.origin.origin_answer_revision,
    );
  }
  for (const revision of bundle.decision_revisions) {
    collectAnswer(
      revision.origin.origin_question_id,
      revision.origin.origin_answer_revision,
    );
  }
  if (targets !== undefined) {
    /**
     * Every bundle revision maps to one exact target row for its own
     * (question, revision) pair: the preserved source id or the
     * deterministic local id. Several bundle revisions sharing one pair make
     * the reference ambiguous, and an existing row with the same pair but a
     * different id is a revision-number collision and is rejected rather
     * than silently used. A referenced answer this import does not plan is
     * invalid: a validated bundle always carries the source answer revision.
     */
    const plannedAnswers = new Map<string, string[]>();
    for (const revision of bundle.answer_revisions) {
      const key = `${ids.questionIdOf(revision.question_id)}:${revision.revision}`;
      const candidate = ids.idOf('answerRevision', revision.id);
      const existingId = targets.existingAnswerRowIds.get(key);
      const targetId =
        existingId === revision.id || existingId === candidate
          ? existingId
          : candidate;
      const group = plannedAnswers.get(key) ?? [];
      group.push(targetId);
      plannedAnswers.set(key, group);
    }
    for (const pair of answerPairs.values()) {
      const key = `${pair.question}:${pair.revision}`;
      const planned = plannedAnswers.get(key);
      if (planned === undefined) throw new DomainError('validation_failed');
      if (planned.length !== 1) throw new DomainError('validation_failed');
      const plannedId = planned[0]!;
      const existingId = targets.existingAnswerRowIds.get(key);
      if (existingId !== undefined) {
        if (existingId !== plannedId)
          throw new DomainError('validation_failed');
      } else if (!targets.plannedAnswerPairs.has(key)) {
        throw new DomainError('validation_failed');
      }
    }
  }
  if (answerPairs.size > 0 && (targets === undefined || write)) {
    const pairs = [...answerPairs.values()];
    const found = await client.query<{ question_id: string; revision: number }>(
      `SELECT question_id, revision FROM public.answer_revisions
       WHERE (question_id, revision) IN (
         SELECT * FROM unnest($1::uuid[], $2::int[])
       )`,
      [pairs.map((pair) => pair.question), pairs.map((pair) => pair.revision)],
    );
    if (found.rows.length !== pairs.length)
      throw new DomainError('validation_failed');
  }

  let created = 0;
  let skipped = 0;
  const fresh: ExportDecision[] = [];
  const bundleDecisionIds = new Set<string>();
  for (const decision of ordered) {
    const id = decisionIdOf(decision.id);
    bundleDecisionIds.add(id);
    canonicalInstant(decision.created_at);
    canonicalInstant(decision.updated_at);
    const predecessor =
      decision.predecessor_id === null
        ? null
        : decisionIdOf(decision.predecessor_id);
    const successor =
      decision.successor_id === null
        ? null
        : decisionIdOf(decision.successor_id);
    const stored = existing?.byId.get(id);
    if (stored !== undefined) {
      const same =
        stored.revision === decision.revision &&
        stored.state === decision.state &&
        stored.title === decision.title &&
        stored.body === decision.body &&
        stored.origin_kind === decision.origin.origin_kind &&
        stored.origin_question_id ===
          (decision.origin.origin_question_id === null
            ? null
            : ids.questionIdOf(decision.origin.origin_question_id)) &&
        stored.origin_answer_revision ===
          decision.origin.origin_answer_revision &&
        stored.predecessor_id === predecessor &&
        stored.successor_id === successor &&
        stored.created_by_id === ids.actorOf(decision.created_by_id) &&
        sameInstant(stored.created_at, decision.created_at) &&
        sameInstant(stored.updated_at, decision.updated_at);
      if (!same) throw new DomainError('validation_failed');
      // Reciprocal supersession pointers must agree on both sides.
      if (successor !== null) {
        const successorRow = existing?.byId.get(successor);
        if (successorRow !== undefined && successorRow.predecessor_id !== id) {
          throw new DomainError('validation_failed');
        }
      }
      if (predecessor !== null) {
        const predecessorRow = existing?.byId.get(predecessor);
        if (
          predecessorRow !== undefined &&
          predecessorRow.successor_id !== id
        ) {
          throw new DomainError('validation_failed');
        }
      }
      skipped += 1;
      continue;
    }
    created += 1;
    fresh.push(decision);
  }

  // One set-based INSERT satisfies the immediate same-project predecessor and
  // successor foreign keys together: PostgreSQL fires the referential
  // triggers after every row of the statement has been inserted. Inserting the
  // chain row by row in predecessor-first order cannot do that.
  if (write && fresh.length > 0) {
    await client.query(
      `INSERT INTO public.decisions
        (id, workspace_id, project_id, revision, state, title, body, origin_kind,
         origin_question_id, origin_answer_revision, predecessor_id, successor_id,
         version, created_by_id, created_at, updated_at)
       SELECT d.id, $1, $2, d.revision, d.state, d.title, d.body, d.origin_kind,
         d.origin_question_id, d.origin_answer_revision, d.predecessor_id,
         d.successor_id, 1, d.created_by_id, d.created_at, d.updated_at
       FROM unnest(
         $3::uuid[], $4::int[], $5::text[], $6::text[], $7::text[], $8::text[],
         $9::uuid[], $10::int[], $11::uuid[], $12::uuid[], $13::uuid[],
         $14::timestamptz[], $15::timestamptz[]
       ) AS d(
         id, revision, state, title, body, origin_kind, origin_question_id,
         origin_answer_revision, predecessor_id, successor_id, created_by_id,
         created_at, updated_at
       )`,
      [
        actor.workspaceId,
        projectId,
        fresh.map((d) => decisionIdOf(d.id)),
        fresh.map((d) => d.revision),
        fresh.map((d) => d.state),
        fresh.map((d) => d.title),
        fresh.map((d) => d.body),
        fresh.map((d) => d.origin.origin_kind),
        fresh.map((d) =>
          d.origin.origin_question_id === null
            ? null
            : ids.questionIdOf(d.origin.origin_question_id),
        ),
        fresh.map((d) => d.origin.origin_answer_revision),
        fresh.map((d) =>
          d.predecessor_id === null ? null : decisionIdOf(d.predecessor_id),
        ),
        fresh.map((d) =>
          d.successor_id === null ? null : decisionIdOf(d.successor_id),
        ),
        fresh.map((d) => ids.actorOf(d.created_by_id)),
        fresh.map((d) => d.created_at),
        fresh.map((d) => d.updated_at),
      ],
    );
  }

  let appendedRevisions = 0;
  const bundleRevisionKeys = new Map<string, Set<string>>();
  for (const revision of bundle.decision_revisions) {
    const decisionId = decisionIdOf(revision.decision_id);
    const key = `${decisionId}:${revision.revision}`;
    canonicalInstant(revision.created_at);
    const group = bundleRevisionKeys.get(decisionId) ?? new Set<string>();
    group.add(key);
    bundleRevisionKeys.set(decisionId, group);
    const mapped = {
      title: revision.title,
      body: revision.body,
      origin_kind: revision.origin.origin_kind,
      origin_question_id:
        revision.origin.origin_question_id === null
          ? null
          : ids.questionIdOf(revision.origin.origin_question_id),
      origin_answer_revision: revision.origin.origin_answer_revision,
      author_id: ids.actorOf(revision.author_id),
      created_at: revision.created_at,
    };
    const stored = existing?.revisions.get(key);
    if (stored !== undefined) {
      const same =
        stored.title === mapped.title &&
        stored.body === mapped.body &&
        stored.origin_kind === mapped.origin_kind &&
        stored.origin_question_id === mapped.origin_question_id &&
        stored.origin_answer_revision === mapped.origin_answer_revision &&
        stored.author_id === mapped.author_id &&
        sameInstant(stored.created_at, mapped.created_at);
      if (!same) throw new DomainError('validation_failed');
      continue;
    }
    appendedRevisions += 1;
    if (!write) continue;
    await client.query(
      `INSERT INTO public.decision_revisions
      (id, workspace_id, project_id, decision_id, revision, title, body,
       origin_kind, origin_question_id, origin_answer_revision, author_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        ids.idOf('decisionRevision', revision.id),
        actor.workspaceId,
        projectId,
        decisionId,
        revision.revision,
        mapped.title,
        mapped.body,
        mapped.origin_kind,
        mapped.origin_question_id,
        mapped.origin_answer_revision,
        mapped.author_id,
        mapped.created_at,
      ],
    );
  }

  // A matched decision keeps exactly the revisions the bundle carries.
  for (const [decisionId, keys] of bundleRevisionKeys) {
    if (existing?.byId.has(decisionId) !== true) continue;
    const storedKeys = new Set<string>();
    for (const key of existing.revisions.keys()) {
      if (key.slice(0, 36) === decisionId) storedKeys.add(key);
    }
    if (
      storedKeys.size !== keys.size ||
      [...keys].some((key) => !storedKeys.has(key))
    ) {
      throw new DomainError('validation_failed');
    }
  }

  let appendedLinks = 0;
  const bundleLinks = new Map<string, Set<string>>();
  for (const link of bundle.decision_revision_links) {
    const decisionId = decisionIdOf(link.decision_id);
    const taskId = ids.taskIdOf(link.task_id);
    const groupKey = `${decisionId}:${link.revision}`;
    const tasks = bundleLinks.get(groupKey) ?? new Set<string>();
    tasks.add(taskId);
    bundleLinks.set(groupKey, tasks);
    const stored = existing?.links.has(`${groupKey}:${taskId}`);
    if (stored === true) continue;
    appendedLinks += 1;
    if (!write) continue;
    await client.query(
      `INSERT INTO public.decision_revision_links
      (workspace_id, project_id, decision_id, revision, task_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [actor.workspaceId, projectId, decisionId, link.revision, taskId],
    );
  }

  // Exact link sets: an existing immutable link set may neither gain nor lose
  // a task, and an ambiguous association is rejected rather than silently
  // merged.
  for (const [groupKey, tasks] of bundleLinks) {
    if (existing?.byId.has(groupKey.slice(0, 36)) !== true) continue;
    const stored = existing.linksByRevision.get(groupKey);
    if (
      stored === undefined ||
      stored.size !== tasks.size ||
      [...tasks].some((task) => !stored.has(task))
    ) {
      throw new DomainError('validation_failed');
    }
  }
  const existingByld = existing?.byId;
  for (const [groupKey, stored] of existing?.linksByRevision ?? []) {
    if (existingByld?.has(groupKey.slice(0, 36)) !== true) continue;
    if (bundleLinks.has(groupKey)) continue;
    if (stored.size > 0) throw new DomainError('validation_failed');
  }

  let appendedEvents = 0;
  /**
   * A source `restored` row is provenance, never a local history row: it is
   * never copied (its workspace-wide id would collide with the source project
   * and it would reappear as a duplicate at the next export). Its actor and
   * instant, plus every preceding restoration attestation, are carried into
   * this target's own single local attestation, so a two-hop roundtrip keeps
   * both the original binding transition and the earlier restorations as
   * distinguishable source provenance.
   */
  type SourceProvenance = {
    sourceActor: string;
    sourceInstant: string;
    sourceRestorations: Array<{ actor_id: string; created_at: string }>;
  };
  const sourceProvenance = new Map<string, SourceProvenance>();
  const readSourceRestorations = (
    metadata: Record<string, unknown>,
  ): Array<{ actor_id: string; created_at: string }> => {
    const value = metadata.source_restorations;
    if (!Array.isArray(value)) return [];
    const read: Array<{ actor_id: string; created_at: string }> = [];
    for (const entry of value) {
      if (entry === null || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      if (
        typeof record.actor_id === 'string' &&
        typeof record.created_at === 'string'
      ) {
        read.push({
          actor_id: record.actor_id,
          created_at: record.created_at,
        });
      }
    }
    return read;
  };
  for (const event of bundle.decision_events) {
    const decisionId = decisionIdOf(event.decision_id);
    const revisionKey = `${decisionId}:${event.revision}`;
    canonicalInstant(event.created_at);
    if (event.event === 'restored') {
      const metadata = event.metadata as Record<string, unknown>;
      const provenance: SourceProvenance = sourceProvenance.get(
        revisionKey,
      ) ?? {
        sourceActor: '',
        sourceInstant: '',
        sourceRestorations: [],
      };
      provenance.sourceRestorations.push({
        actor_id: event.actor_id,
        created_at: event.created_at,
      });
      provenance.sourceRestorations.push(...readSourceRestorations(metadata));
      if (provenance.sourceActor === '') {
        provenance.sourceActor =
          typeof metadata.source_actor_id === 'string'
            ? metadata.source_actor_id
            : event.actor_id;
        provenance.sourceInstant =
          typeof metadata.source_created_at === 'string'
            ? metadata.source_created_at
            : event.created_at;
      }
      sourceProvenance.set(revisionKey, provenance);
      continue;
    }
    const key = `${decisionId}:${event.revision}:${event.event}`;
    const mapped = {
      state: event.state,
      actor_id: ids.actorOf(event.actor_id),
      reason: event.reason,
      metadata: canonicalJson(event.metadata),
      created_at: event.created_at,
    };
    const stored = existing?.events.get(key);
    if (stored !== undefined) {
      const same =
        stored.state === mapped.state &&
        stored.actor_id === mapped.actor_id &&
        stored.reason === mapped.reason &&
        canonicalJson(stored.metadata) === mapped.metadata &&
        sameInstant(stored.created_at, mapped.created_at);
      if (!same) throw new DomainError('validation_failed');
      continue;
    }
    appendedEvents += 1;
    if (!write) continue;
    await client.query(
      `INSERT INTO public.decision_events
      (id, workspace_id, project_id, decision_id, event, revision, state,
       actor_id, reason, metadata, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
      [
        ids.idOf('decisionEvent', event.id),
        actor.workspaceId,
        projectId,
        decisionId,
        event.event,
        event.revision,
        mapped.state,
        mapped.actor_id,
        mapped.reason,
        JSON.stringify(event.metadata),
        mapped.created_at,
      ],
    );
  }

  /**
   * Authoritative restoration is attested locally, once per decision revision.
   * The importing owner is the actor of the attestation; the original binding
   * transition stays explicit source provenance in the metadata. A source
   * attestation never confers local authority, and a repeat restore into the
   * same target adds nothing.
   */
  const attestations: Array<{
    id: string;
    revision: number;
    state: string;
    sourceActor: string;
    sourceInstant: string;
    sourceRestorations: Array<{ actor_id: string; created_at: string }>;
  }> = [];
  /**
   * Only a decision this import actually restored is actionable. A decision
   * that already exists in the target — a native record or one restored by an
   * earlier import — is matched and left untouched, so an unchanged self-merge
   * writes no synthetic restore and reports zero appended history.
   */
  const restoredIds = new Set(
    fresh.map((decision) => decisionIdOf(decision.id)),
  );
  for (const decision of ordered) {
    if (decision.state === 'proposed') continue;
    const id = decisionIdOf(decision.id);
    if (restoredIds.has(id) !== true) continue;
    const key = `${id}:${decision.revision}`;
    if (existing?.localAttestations.has(key) === true) continue;
    const provenance = sourceProvenance.get(key);
    const transition = bundle.decision_events.find(
      (event) =>
        event.decision_id === decision.id &&
        event.revision === decision.revision &&
        event.event === decision.state,
    );
    attestations.push({
      id,
      revision: decision.revision,
      state: decision.state,
      sourceActor:
        provenance?.sourceActor ||
        transition?.actor_id ||
        decision.created_by_id,
      sourceInstant:
        provenance?.sourceInstant ||
        transition?.created_at ||
        decision.created_at,
      sourceRestorations: provenance?.sourceRestorations ?? [],
    });
  }
  appendedEvents += attestations.length;
  if (write && attestations.length > 0) {
    const now = new Date().toISOString();
    for (const attestation of attestations) {
      await client.query(
        `INSERT INTO public.decision_events
        (workspace_id, project_id, decision_id, event, revision, state, actor_id,
         reason, metadata, created_at)
         VALUES ($1,$2,$3,'restored',$4,$5,$6,'',$7::jsonb,$8)`,
        [
          actor.workspaceId,
          projectId,
          attestation.id,
          attestation.revision,
          attestation.state,
          actor.principalId,
          JSON.stringify({
            source_actor_id: attestation.sourceActor,
            source_created_at: attestation.sourceInstant,
            source_restorations: attestation.sourceRestorations,
            local_attestation: true,
          }),
          now,
        ],
      );
    }
  }

  return {
    created,
    skipped,
    appendedRevisions,
    appendedEvents,
    appendedLinks,
  };
}
