import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  decisionDetailSchema,
  decisionCreateSchema,
  decisionEditSchema,
  decisionReasonSchema,
  decisionSupersedeSchema,
  decisionListQuerySchema,
  decisionListResponseSchema,
  decisionHistoryItemSchema,
  decisionHistoryQuerySchema,
  decisionHistoryResponseSchema,
  decisionRevisionSchema,
  decisionRevisionListQuerySchema,
  decisionRevisionListResponseSchema,
  decisionWriteResponseSchema,
  decisionActivityQuerySchema,
  decisionActivityListResponseSchema,
  searchDecisionQuerySchema,
  searchDecisionResponseSchema,
  idempotencyKeySchema,
  type AgentAction,
  type Decision,
  type DecisionHistoryItem,
  type DecisionOrigin,
  type DecisionRevision,
} from '@arkebraid/contracts';
import {
  asActor,
  authorizedProject,
  DomainError,
  positiveVersion,
  record,
  uuid,
  type Actor,
  type Pool,
  type ProjectRow,
} from './context.js';
import { audit, idempotent, parsed, writable } from './core.js';
import {
  cursor as decodeCursor,
  encode,
  fingerprint,
  pageInput,
} from './pagination.js';

type DecisionState = 'proposed' | 'accepted' | 'rejected' | 'superseded';
type DecisionOriginKind = 'prose' | 'question' | 'answer';

type DecisionRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  revision: number;
  state: DecisionState;
  title: string;
  body: string;
  origin_kind: DecisionOriginKind;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
  predecessor_id: string | null;
  successor_id: string | null;
  version: number;
  created_by_id: string;
  created_at: Date;
  updated_at: Date;
  cursor_at: string;
  created_by_kind: string | null;
  created_by_display_name: string | null;
  links: { task_id: string }[];
};

type HistoryRow = {
  id: string;
  decision_id: string;
  event: string;
  revision: number;
  state: DecisionState;
  actor_id: string | null;
  actor_kind: string | null;
  actor_display_name: string | null;
  reason: string;
  metadata: Record<string, unknown>;
  created_at: string;
};

type RevisionRow = {
  id: string;
  decision_id: string;
  revision: number;
  title: string;
  body: string;
  origin_kind: DecisionOriginKind;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
  author_id: string;
  author_kind: string | null;
  author_display_name: string | null;
  created_at: string;
  links: { task_id: string }[];
};

type ActivityRow = {
  id: string;
  project_id: string;
  decision_id: string;
  event: string;
  revision: number;
  state: DecisionState;
  actor_id: string | null;
  actor_kind: string | null;
  actor_display_name: string | null;
  reason: string;
  metadata: Record<string, unknown>;
  created_at: string;
};

const DECISION_COLUMNS = `d.id,d.workspace_id,d.project_id,d.revision,d.state,d.title,d.body,
  d.origin_kind,d.origin_question_id,d.origin_answer_revision,d.predecessor_id,d.successor_id,
  d.version,d.created_by_id,d.created_at,d.updated_at,
  to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
  p.kind AS created_by_kind,p.display_name AS created_by_display_name,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('task_id',l.task_id) ORDER BY l.task_id)
     FILTER (WHERE l.task_id IS NOT NULL),'[]'::jsonb)
     FROM public.decision_revision_links AS l
    WHERE l.workspace_id=d.workspace_id AND l.project_id=d.project_id
      AND l.decision_id=d.id AND l.revision=d.revision) AS links`;

const DECISION_FROM = `public.decisions AS d
  LEFT JOIN public.principals AS p
    ON p.workspace_id=d.workspace_id AND p.id=d.created_by_id`;

const REVISION_COLUMNS = `r.id,r.decision_id,r.revision,r.title,r.body,r.origin_kind,
  r.origin_question_id,r.origin_answer_revision,r.author_id,
  to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  p.kind AS author_kind,p.display_name AS author_display_name,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('task_id',l.task_id) ORDER BY l.task_id)
     FILTER (WHERE l.task_id IS NOT NULL),'[]'::jsonb)
     FROM public.decision_revision_links AS l
    WHERE l.workspace_id=r.workspace_id AND l.project_id=r.project_id
      AND l.decision_id=r.decision_id AND l.revision=r.revision) AS links`;

const REVISION_FROM = `public.decision_revisions AS r
  LEFT JOIN public.principals AS p
    ON p.workspace_id=r.workspace_id AND p.id=r.author_id`;

const ACTIVITY_COLUMNS = `e.id,e.project_id,e.decision_id,e.event,e.revision,e.state,
  e.actor_id,e.reason,e.metadata,
  to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  p.kind AS actor_kind,p.display_name AS actor_display_name`;

const ACTIVITY_FROM = `public.decision_events AS e
  LEFT JOIN public.principals AS p
    ON p.workspace_id=e.workspace_id AND p.id=e.actor_id`;

function actorOf(
  id: string | null,
  kind: string | null,
  displayName: string | null,
): { id: string; kind: 'human' | 'agent'; display_name: string } | null {
  if (id === null || kind === null || displayName === null) return null;
  return { id, kind, display_name: displayName } as {
    id: string;
    kind: 'human' | 'agent';
    display_name: string;
  };
}

/**
 * pg returns timestamptz columns as JS Date values, while the decision wire
 * schemas require ISO-8601 strings. Normalize raw driver output the same way
 * the question history projection does.
 */
const instant = (value: unknown) =>
  new Date(value as string | Date).toISOString();

function originOf(row: {
  origin_kind: DecisionOriginKind;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
}): DecisionOrigin {
  return {
    origin_kind: row.origin_kind,
    origin_question_id: row.origin_question_id,
    origin_answer_revision: row.origin_answer_revision,
  };
}

function decisionDetailFromRow(row: DecisionRow): Decision {
  const createdBy = actorOf(
    row.created_by_id,
    row.created_by_kind,
    row.created_by_display_name,
  );
  if (createdBy === null) throw new DomainError('not_found');
  return decisionDetailSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    revision: row.revision,
    state: row.state,
    title: row.title,
    body: row.body,
    origin: originOf(row),
    predecessor_id: row.predecessor_id,
    successor_id: row.successor_id,
    version: row.version,
    created_by_id: row.created_by_id,
    created_by: createdBy,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
    links: row.links,
  });
}

function historyItemFromRow(row: HistoryRow): DecisionHistoryItem {
  return decisionHistoryItemSchema.parse({
    id: row.id,
    decision_id: row.decision_id,
    event: row.event,
    revision: row.revision,
    state: row.state,
    actor_id: row.actor_id ?? '',
    actor: actorOf(row.actor_id, row.actor_kind, row.actor_display_name),
    reason: row.reason,
    metadata: row.metadata,
    created_at: row.created_at,
  });
}

function revisionFromRow(row: RevisionRow): DecisionRevision {
  const author = actorOf(
    row.author_id,
    row.author_kind,
    row.author_display_name,
  );
  if (author === null) throw new DomainError('not_found');
  return decisionRevisionSchema.parse({
    id: row.id,
    decision_id: row.decision_id,
    revision: row.revision,
    title: row.title,
    body: row.body,
    origin: originOf(row),
    author_id: row.author_id,
    author,
    created_at: row.created_at,
    links: row.links,
  });
}

async function decisionDetail(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  decisionId: string,
): Promise<Decision> {
  const result = await client.query<DecisionRow>(
    `SELECT ${DECISION_COLUMNS} FROM ${DECISION_FROM}
    WHERE d.workspace_id=$1 AND d.project_id=$2 AND d.id=$3`,
    [actor.workspaceId, projectId, decisionId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new DomainError('not_found');
  return decisionDetailFromRow(row);
}

/**
 * Binding decision commands require an active human session plus current owner
 * or project maintainer access. `authorizedProject` alone accepts a bearer
 * token with write access, so the session predicate is explicit. `owner` is
 * the fenced workspace-owner flag supplied by `asActor`, so this does not
 * re-derive it. The check runs on every call, including an idempotent replay,
 * because the actor is re-fenced inside the same project-locked transaction.
 */
async function authorizeDecisionCommand(
  client: PoolClient,
  actor: Actor,
  owner: boolean,
  projectId: string,
  action: AgentAction,
): Promise<ProjectRow> {
  const project = await authorizedProject(
    client,
    actor,
    owner,
    projectId,
    'maintain',
    false,
    action,
  );
  if (actor.proof.kind !== 'session') throw new DomainError('forbidden');
  return project;
}

/** `positiveVersion` is a predicate, so the supplied number is retained. */
function decisionVersion(suppliedVersion: number): number {
  if (!positiveVersion(suppliedVersion))
    throw new DomainError('validation_failed');
  return suppliedVersion;
}

async function resolveOrigin(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  origin: {
    origin_kind: DecisionOriginKind;
    origin_question_id?: string | null;
    origin_answer_revision?: number | null;
  },
): Promise<{
  origin_kind: DecisionOriginKind;
  origin_question_id: string | null;
  origin_answer_revision: number | null;
}> {
  if (origin.origin_kind === 'prose')
    return {
      origin_kind: 'prose',
      origin_question_id: null,
      origin_answer_revision: null,
    };
  if (origin.origin_kind === 'question') {
    const questionId = origin.origin_question_id;
    if (questionId === undefined || questionId === null)
      throw new DomainError('validation_failed');
    const result = await client.query(
      `SELECT 1 FROM public.questions
      WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
      [actor.workspaceId, projectId, questionId],
    );
    if (result.rowCount !== 1) throw new DomainError('not_found');
    return {
      origin_kind: 'question',
      origin_question_id: questionId,
      origin_answer_revision: null,
    };
  }
  const questionId = origin.origin_question_id;
  const answerRevision = origin.origin_answer_revision;
  if (questionId === undefined || questionId === null)
    throw new DomainError('validation_failed');
  if (answerRevision === undefined || answerRevision === null)
    throw new DomainError('validation_failed');
  const result = await client.query(
    `SELECT 1 FROM public.answer_revisions
    WHERE workspace_id=$1 AND project_id=$2 AND question_id=$3 AND revision=$4`,
    [actor.workspaceId, projectId, questionId, answerRevision],
  );
  if (result.rowCount !== 1) throw new DomainError('not_found');
  return {
    origin_kind: 'answer',
    origin_question_id: questionId,
    origin_answer_revision: answerRevision,
  };
}

async function resolveTaskLinks(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskIds: string[],
): Promise<string[]> {
  const unique = [...new Set(taskIds)];
  if (unique.length === 0) return [];
  const result = await client.query<{ id: string }>(
    `SELECT id FROM public.tasks
    WHERE workspace_id=$1 AND project_id=$2 AND trashed_at IS NULL AND id = ANY($3::uuid[])`,
    [actor.workspaceId, projectId, unique],
  );
  if (result.rowCount !== unique.length) throw new DomainError('not_found');
  return unique;
}

async function insertRevision(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  decisionId: string,
  revision: number,
  content: { title: string; body: string; origin: DecisionOrigin },
  authorId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO public.decision_revisions
      (id,workspace_id,project_id,decision_id,revision,title,body,origin_kind,
       origin_question_id,origin_answer_revision,author_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      randomUUID(),
      actor.workspaceId,
      projectId,
      decisionId,
      revision,
      content.title,
      content.body,
      content.origin.origin_kind,
      content.origin.origin_question_id,
      content.origin.origin_answer_revision,
      authorId,
    ],
  );
}

/**
 * Links belong to the freshly inserted revision, so they are append-only.
 * The runtime role holds SELECT/INSERT on the immutable link table (no
 * DELETE), and the revision number is new, so no prior rows exist for it.
 */
async function insertRevisionLinks(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  decisionId: string,
  revision: number,
  taskIds: string[],
): Promise<void> {
  for (const taskId of taskIds) {
    await client.query(
      `INSERT INTO public.decision_revision_links
        (workspace_id,project_id,decision_id,revision,task_id)
      VALUES ($1,$2,$3,$4,$5)`,
      [actor.workspaceId, projectId, decisionId, revision, taskId],
    );
  }
}

async function insertEvent(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  decisionId: string,
  event: string,
  revision: number,
  state: DecisionState,
  reason: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.decision_events
      (id,workspace_id,project_id,decision_id,event,revision,state,actor_id,reason,metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
    [
      randomUUID(),
      actor.workspaceId,
      projectId,
      decisionId,
      event,
      revision,
      state,
      actor.principalId,
      reason,
      JSON.stringify(metadata),
    ],
  );
}

export async function listDecisions(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
) {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const input = pageInput(decisionListQuerySchema, supplied);
    const page = await listDecisionPage(client, current, projectId, {
      limit: input.limit,
      cursor: input.cursor,
      state: input.state,
      taskId: input.task_id,
    });
    return decisionListResponseSchema.parse({
      decisions: page.decisions,
      returned: page.returned,
      next_cursor: page.next_cursor,
    });
  });
}

/**
 * Shared decision page query. Callers own the transaction and access check.
 * Kept separate so the read-only startup projection and the HTTP list agree on
 * ordering, cursor scope and continuation exactly.
 */
async function listDecisionPage(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  input: {
    limit: number;
    cursor?: string | undefined;
    state?: string | undefined;
    taskId?: string | undefined;
  },
): Promise<{
  decisions: Decision[];
  returned: number;
  total: number;
  next_cursor: string | null;
}> {
  // The task relation and the state are part of the page scope, so a filtered
  // list produces its own continuation rather than mixing an unfiltered cursor.
  const bound = fingerprint(actor, projectId, 'decisions', [
    input.state ?? null,
    input.taskId ?? null,
  ]);
  const selected = decodeCursor(input.cursor, bound, 'time');
  if (selected !== null && !('at' in selected))
    throw new DomainError('validation_failed');
  const result = await client.query<DecisionRow>(
    `SELECT ${DECISION_COLUMNS} FROM ${DECISION_FROM}
    WHERE d.workspace_id=$1 AND d.project_id=$2
      AND ($3::text IS NULL OR d.state=$3::text)
      AND ($7::uuid IS NULL OR EXISTS (
        SELECT 1 FROM public.decision_revision_links AS l
        WHERE l.decision_id=d.id AND l.revision=d.revision AND l.task_id=$7::uuid
      ))
      AND ($4::timestamptz IS NULL OR (d.created_at,d.id)<($4,$5::uuid))
    ORDER BY d.created_at DESC,d.id DESC LIMIT $6`,
    [
      actor.workspaceId,
      projectId,
      input.state ?? null,
      selected?.at ?? null,
      selected?.id ?? null,
      input.limit + 1,
      input.taskId ?? null,
    ],
  );
  const page = result.rows.slice(0, input.limit);
  const last = page.at(-1);
  const total = await client
    .query<{ total: number }>(
      `SELECT count(*)::int AS total FROM public.decisions AS d
      WHERE d.workspace_id=$1 AND d.project_id=$2
        AND ($3::text IS NULL OR d.state=$3::text)
        AND ($4::uuid IS NULL OR EXISTS (
          SELECT 1 FROM public.decision_revision_links AS l
          WHERE l.decision_id=d.id AND l.revision=d.revision AND l.task_id=$4::uuid
        ))`,
      [actor.workspaceId, projectId, input.state ?? null, input.taskId ?? null],
    )
    .then((counted) => counted.rows[0]?.total ?? 0);
  return {
    decisions: page.map(decisionDetailFromRow),
    returned: page.length,
    total,
    next_cursor:
      result.rows.length > input.limit && last !== undefined
        ? encode({
            f: bound,
            at: last.cursor_at,
            id: last.id,
          })
        : null,
  };
}

/**
 * Bounded current-accepted decisions for the opt-in startup projection.
 * Runs inside the caller's read-only transaction; access is already checked.
 */
export async function listAcceptedDecisionsForContext(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  supplied: unknown,
): Promise<{
  decisions: Decision[];
  returned: number;
  total: number;
  next_cursor: string | null;
}> {
  const input = pageInput(
    decisionListQuerySchema,
    record(supplied)
      ? { ...supplied, state: 'accepted' }
      : { state: 'accepted' },
  );
  return listDecisionPage(client, actor, projectId, {
    limit: input.limit,
    cursor: input.cursor,
    state: 'accepted',
  });
}

export async function getDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
): Promise<Decision> {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    return decisionDetail(client, current, projectId, decisionId);
  });
}

export async function createDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedInput: unknown,
  suppliedKey: string,
) {
  const projectId = uuid(suppliedProjectId);
  const input = parsed(decisionCreateSchema, suppliedInput);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
      false,
      'decision.propose',
    );
    await writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'decision.create',
      key,
      { project_id: projectId, input },
      201,
      decisionWriteResponseSchema,
      async () => {
        const origin = await resolveOrigin(
          client,
          current,
          projectId,
          input.origin,
        );
        const taskIds = await resolveTaskLinks(
          client,
          current,
          projectId,
          input.links.map((link) => link.task_id),
        );
        const id = randomUUID();
        await client.query(
          `INSERT INTO public.decisions
            (id,workspace_id,project_id,revision,state,title,body,origin_kind,
             origin_question_id,origin_answer_revision,version,created_by_id)
          VALUES ($1,$2,$3,1,'proposed',$4,$5,$6,$7,$8,1,$9)`,
          [
            id,
            current.workspaceId,
            projectId,
            input.title,
            input.body,
            origin.origin_kind,
            origin.origin_question_id,
            origin.origin_answer_revision,
            current.principalId,
          ],
        );
        await insertRevision(
          client,
          current,
          projectId,
          id,
          1,
          { title: input.title, body: input.body, origin },
          current.principalId,
        );
        await insertRevisionLinks(client, current, projectId, id, 1, taskIds);
        await insertEvent(
          client,
          current,
          projectId,
          id,
          'proposed',
          1,
          'proposed',
          '',
          {},
        );
        await audit(client, current, 'decision_proposed', id, {
          project_id: projectId,
          revision: 1,
        });
        return {
          decision: await decisionDetail(client, current, projectId, id),
        };
      },
      (value) => value.decision.id,
    );
  });
}

export async function updateDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  suppliedVersion: number,
  suppliedInput: unknown,
  suppliedKey: string,
) {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  const expectedVersion = decisionVersion(suppliedVersion);
  const input = parsed(decisionEditSchema, suppliedInput);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
      false,
      'decision.revise',
    );
    await writable(project);
    const before = await decisionDetail(client, current, projectId, decisionId);
    if (before.created_by_id !== current.principalId)
      throw new DomainError('forbidden');
    return idempotent(
      client,
      current,
      projectId,
      'decision.edit',
      key,
      {
        project_id: projectId,
        decision_id: decisionId,
        expected_version: expectedVersion,
        input,
      },
      200,
      decisionWriteResponseSchema,
      async () => {
        if (before.state !== 'proposed')
          throw new DomainError('invalid_transition');
        if (before.version !== expectedVersion)
          throw new DomainError('conflict_stale_version');
        const content = {
          title: input.title ?? before.title,
          body: input.body ?? before.body,
          origin: input.origin ?? before.origin,
        };
        const origin = await resolveOrigin(
          client,
          current,
          projectId,
          content.origin,
        );
        const taskIds = await resolveTaskLinks(
          client,
          current,
          projectId,
          (input.links ?? before.links).map((link) => link.task_id),
        );
        const revision = before.revision + 1;
        const updated = await client.query(
          `UPDATE public.decisions
            SET revision=$1,title=$2,body=$3,origin_kind=$4,origin_question_id=$5,
                origin_answer_revision=$6,version=version+1,updated_at=clock_timestamp()
          WHERE id=$7 AND workspace_id=$8 AND project_id=$9 AND version=$10`,
          [
            revision,
            content.title,
            content.body,
            origin.origin_kind,
            origin.origin_question_id,
            origin.origin_answer_revision,
            decisionId,
            current.workspaceId,
            projectId,
            expectedVersion,
          ],
        );
        if (updated.rowCount !== 1)
          throw new DomainError('conflict_stale_version');
        await insertRevision(
          client,
          current,
          projectId,
          decisionId,
          revision,
          { title: content.title, body: content.body, origin },
          current.principalId,
        );
        await insertRevisionLinks(
          client,
          current,
          projectId,
          decisionId,
          revision,
          taskIds,
        );
        await insertEvent(
          client,
          current,
          projectId,
          decisionId,
          'revised',
          revision,
          'proposed',
          '',
          {},
        );
        await audit(client, current, 'decision_revised', decisionId, {
          project_id: projectId,
          revision,
        });
        return {
          decision: await decisionDetail(
            client,
            current,
            projectId,
            decisionId,
          ),
        };
      },
      (value) => value.decision.id,
    );
  });
}

async function bindDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  suppliedVersion: number,
  suppliedInput: unknown,
  suppliedKey: string,
  action: 'accepted' | 'rejected',
) {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  const expectedVersion = decisionVersion(suppliedVersion);
  const input = parsed(decisionReasonSchema, suppliedInput);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizeDecisionCommand(
      client,
      current,
      owner,
      projectId,
      action === 'accepted' ? 'decision.accept' : 'decision.reject',
    );
    await writable(project);
    return idempotent(
      client,
      current,
      projectId,
      `decision.${action}`,
      key,
      {
        project_id: projectId,
        decision_id: decisionId,
        expected_version: expectedVersion,
        reason: input.reason,
      },
      200,
      decisionWriteResponseSchema,
      async () => {
        const before = await decisionDetail(
          client,
          current,
          projectId,
          decisionId,
        );
        if (before.state !== 'proposed')
          throw new DomainError('invalid_transition');
        if (before.version !== expectedVersion)
          throw new DomainError('conflict_stale_version');
        const updated = await client.query(
          `UPDATE public.decisions
            SET state=$1,version=version+1,updated_at=clock_timestamp()
          WHERE id=$2 AND workspace_id=$3 AND project_id=$4 AND version=$5`,
          [action, decisionId, current.workspaceId, projectId, expectedVersion],
        );
        if (updated.rowCount !== 1)
          throw new DomainError('conflict_stale_version');
        await insertEvent(
          client,
          current,
          projectId,
          decisionId,
          action,
          before.revision,
          action,
          input.reason,
          {},
        );
        await audit(client, current, `decision_${action}`, decisionId, {
          project_id: projectId,
          revision: before.revision,
          state: action,
        });
        return {
          decision: await decisionDetail(
            client,
            current,
            projectId,
            decisionId,
          ),
        };
      },
      (value) => value.decision.id,
    );
  });
}

export async function acceptDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  suppliedVersion: number,
  suppliedInput: unknown,
  suppliedKey: string,
) {
  return bindDecision(
    pool,
    actor,
    suppliedProjectId,
    suppliedDecisionId,
    suppliedVersion,
    suppliedInput,
    suppliedKey,
    'accepted',
  );
}

export async function rejectDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  suppliedVersion: number,
  suppliedInput: unknown,
  suppliedKey: string,
) {
  return bindDecision(
    pool,
    actor,
    suppliedProjectId,
    suppliedDecisionId,
    suppliedVersion,
    suppliedInput,
    suppliedKey,
    'rejected',
  );
}

export async function supersedeDecision(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  suppliedVersion: number,
  suppliedInput: unknown,
  suppliedKey: string,
) {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  const expectedVersion = decisionVersion(suppliedVersion);
  const input = parsed(decisionSupersedeSchema, suppliedInput);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizeDecisionCommand(
      client,
      current,
      owner,
      projectId,
      'decision.supersede',
    );
    await writable(project);
    return idempotent(
      client,
      current,
      projectId,
      'decision.supersede',
      key,
      {
        project_id: projectId,
        decision_id: decisionId,
        expected_version: expectedVersion,
        input,
      },
      200,
      decisionWriteResponseSchema,
      async () => {
        const before = await decisionDetail(
          client,
          current,
          projectId,
          decisionId,
        );
        if (before.state !== 'accepted')
          throw new DomainError('invalid_transition');
        if (before.version !== expectedVersion)
          throw new DomainError('conflict_stale_version');
        const origin = await resolveOrigin(
          client,
          current,
          projectId,
          input.origin,
        );
        const taskIds = await resolveTaskLinks(
          client,
          current,
          projectId,
          input.links.map((link) => link.task_id),
        );
        const successorId = randomUUID();
        await client.query(
          `INSERT INTO public.decisions
            (id,workspace_id,project_id,revision,state,title,body,origin_kind,
             origin_question_id,origin_answer_revision,predecessor_id,version,created_by_id)
          VALUES ($1,$2,$3,1,'accepted',$4,$5,$6,$7,$8,$9,1,$10)`,
          [
            successorId,
            current.workspaceId,
            projectId,
            input.title,
            input.body,
            origin.origin_kind,
            origin.origin_question_id,
            origin.origin_answer_revision,
            decisionId,
            current.principalId,
          ],
        );
        await insertRevision(
          client,
          current,
          projectId,
          successorId,
          1,
          { title: input.title, body: input.body, origin },
          current.principalId,
        );
        await insertRevisionLinks(
          client,
          current,
          projectId,
          successorId,
          1,
          taskIds,
        );
        await insertEvent(
          client,
          current,
          projectId,
          successorId,
          'accepted',
          1,
          'accepted',
          input.reason,
          {},
        );
        const updated = await client.query(
          `UPDATE public.decisions
            SET state='superseded',successor_id=$1,version=version+1,updated_at=clock_timestamp()
          WHERE id=$2 AND workspace_id=$3 AND project_id=$4 AND version=$5
            AND state='accepted' AND successor_id IS NULL`,
          [
            successorId,
            decisionId,
            current.workspaceId,
            projectId,
            expectedVersion,
          ],
        );
        if (updated.rowCount !== 1)
          throw new DomainError('conflict_stale_version');
        await insertEvent(
          client,
          current,
          projectId,
          decisionId,
          'superseded',
          before.revision,
          'superseded',
          input.reason,
          { successor_id: successorId },
        );
        await audit(client, current, 'decision_superseded', decisionId, {
          project_id: projectId,
          revision: before.revision,
          state: 'superseded',
          successor_id: successorId,
        });
        return {
          decision: await decisionDetail(
            client,
            current,
            projectId,
            successorId,
          ),
        };
      },
      (value) => value.decision.id,
    );
  });
}

export async function listDecisionHistory(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  supplied: unknown,
) {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  const input = pageInput(decisionHistoryQuerySchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    await decisionDetail(client, current, projectId, decisionId);
    const bound = fingerprint(
      current,
      projectId,
      'decision-history',
      decisionId,
    );
    const selected = decodeCursor(input.cursor, bound, 'time');
    if (selected !== null && !('at' in selected))
      throw new DomainError('validation_failed');
    const result = await client.query<HistoryRow>(
      `SELECT e.id,e.decision_id,e.event,e.revision,e.state,e.actor_id,e.reason,e.metadata,
          to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          p.kind AS actor_kind,p.display_name AS actor_display_name
        FROM public.decision_events AS e
        LEFT JOIN public.principals AS p
          ON p.workspace_id=e.workspace_id AND p.id=e.actor_id
        WHERE e.workspace_id=$1 AND e.project_id=$2 AND e.decision_id=$3
          AND ($4::timestamptz IS NULL OR (e.created_at,e.id)<($4,$5::uuid))
        ORDER BY e.created_at DESC,e.id DESC LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        decisionId,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return decisionHistoryResponseSchema.parse({
      decision_id: decisionId,
      history: page.map(historyItemFromRow),
      returned: page.length,
      next_cursor:
        result.rows.length > input.limit && last !== undefined
          ? encode({
              f: bound,
              at: last.created_at,
              id: last.id,
            })
          : null,
    });
  });
}

export async function listDecisionRevisions(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  suppliedDecisionId: string,
  supplied: unknown,
) {
  const projectId = uuid(suppliedProjectId);
  const decisionId = uuid(suppliedDecisionId);
  const input = pageInput(decisionRevisionListQuerySchema, supplied);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    await decisionDetail(client, current, projectId, decisionId);
    const bound = fingerprint(
      current,
      projectId,
      'decision-revisions',
      decisionId,
    );
    const selected = decodeCursor(input.cursor, bound, 'time');
    if (selected !== null && !('at' in selected))
      throw new DomainError('validation_failed');
    const result = await client.query<RevisionRow>(
      `SELECT ${REVISION_COLUMNS} FROM ${REVISION_FROM}
        WHERE r.workspace_id=$1 AND r.project_id=$2 AND r.decision_id=$3
          AND ($4::timestamptz IS NULL OR (r.created_at,r.id)<($4,$5::uuid))
        ORDER BY r.created_at DESC,r.id DESC LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        decisionId,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return decisionRevisionListResponseSchema.parse({
      decision_id: decisionId,
      revisions: page.map(revisionFromRow),
      returned: page.length,
      next_cursor:
        result.rows.length > input.limit && last !== undefined
          ? encode({ f: bound, at: last.created_at, id: last.id })
          : null,
    });
  });
}

export async function listDecisionActivity(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
) {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    await authorizedProject(client, current, owner, projectId, 'read');
    const input = pageInput(decisionActivityQuerySchema, supplied);
    const bound = fingerprint(current, projectId, 'decision-activity', [
      input.state ?? null,
      input.event ?? null,
    ]);
    const selected = decodeCursor(input.cursor, bound, 'time');
    if (selected !== null && !('at' in selected))
      throw new DomainError('validation_failed');
    const storedEvent = input.event?.replace(/^decision_/, '') ?? null;
    const result = await client.query<ActivityRow>(
      `SELECT ${ACTIVITY_COLUMNS} FROM ${ACTIVITY_FROM}
        WHERE e.workspace_id=$1 AND e.project_id=$2
          AND ($3::text IS NULL OR e.state=$3::text)
          AND ($4::text IS NULL OR e.event=$4::text)
          AND ($5::timestamptz IS NULL OR (e.created_at,e.id)<($5,$6::uuid))
        ORDER BY e.created_at DESC,e.id DESC LIMIT $7`,
      [
        current.workspaceId,
        projectId,
        input.state ?? null,
        storedEvent,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return decisionActivityListResponseSchema.parse({
      activity: page.map((row) => ({
        id: row.id,
        project_id: row.project_id,
        decision_id: row.decision_id,
        event: `decision_${row.event}`,
        revision: row.revision,
        state: row.state,
        actor: actorOf(row.actor_id, row.actor_kind, row.actor_display_name),
        reason: row.reason,
        metadata: row.metadata,
        created_at: row.created_at,
      })),
      returned: page.length,
      next_cursor:
        result.rows.length > input.limit && last !== undefined
          ? encode({ f: bound, at: last.created_at, id: last.id })
          : null,
    });
  });
}

export async function searchProjectDecisions(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  supplied: unknown,
) {
  const projectId = uuid(suppliedProjectId);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'read',
    );
    const input = pageInput(searchDecisionQuerySchema, supplied);
    const bound = fingerprint(current, projectId, 'decision-search', [
      input.state ?? null,
      input.q,
    ]);
    const selected = decodeCursor(input.cursor, bound, 'id');
    if (selected !== null && 'at' in selected)
      throw new DomainError('validation_failed');
    const selectedId =
      selected !== null && 'id' in selected ? selected.id : null;
    const result = await client.query<{
      id: string;
      project_id: string;
      title: string;
      state: DecisionState;
      revision: number;
      created_at: string;
    }>(
      `SELECT d.id,d.project_id,d.title,d.state,d.revision,
          to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM public.decisions AS d
        WHERE d.workspace_id=$1 AND d.project_id=$2::uuid
          AND ($3::text IS NULL OR d.state=$3::text)
          AND strpos(lower(concat_ws(E'\n',d.title,d.body)),lower($4))>0
          AND ($5::uuid IS NULL OR d.id>$5)
        ORDER BY d.id LIMIT $6`,
      [
        current.workspaceId,
        projectId,
        input.state ?? null,
        input.q,
        selectedId,
        input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit);
    const last = page.at(-1);
    return searchDecisionResponseSchema.parse({
      items: page.map((row) => ({
        kind: 'decision',
        id: row.id,
        project_id: row.project_id,
        project_title: project.name,
        title: row.title,
        state: row.state,
        revision: row.revision,
        detail: `/api/v1/projects/${projectId}/decisions/${row.id}`,
      })),
      returned: page.length,
      next_cursor:
        result.rows.length > input.limit && last !== undefined
          ? encode({ f: bound, id: last.id })
          : null,
    });
  });
}
