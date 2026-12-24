import type { PoolClient } from 'pg';
import {
  answerRevisionSchema,
  idempotencyKeySchema,
  inboxPreviewResponseSchema,
  projectQuestionCreateSchema,
  questionAnswerSchema,
  questionHistoryQuerySchema,
  questionHistorySchema,
  questionListQuerySchema,
  questionReasonSchema,
  questionReassignSchema,
  questionRecipientListResponseSchema,
  questionSchema,
  questionWriteResponseSchema,
  taskHandoffSchema,
  taskHandoffResponseSchema,
  taskProgressResponseSchema,
  taskProgressSchema,
  taskQuestionCreateSchema,
  taskResultSchema,
  type AgentAction,
  type AnswerRevision,
  type HandoffReceipt,
  type InboxPreviewItem,
  type InboxPreviewResponse,
  type Question,
  type QuestionHistory,
  type QuestionRecipient,
  type QuestionRecipientListResponse,
  type QuestionWriteResponse,
  type Task,
  type TaskHandoffResponse,
  type TaskProgress,
  type TaskProgressResponse,
  type TaskQuestionCreate,
} from '@arkebraid/contracts';
import {
  type AccessLevel,
  type Actor,
  type Pool,
  type ProjectRow,
  DomainError,
  MAX_VERSION,
  actorInput,
  asActor,
  authorizedProject,
  currentProof,
  positiveVersion,
  record,
  transaction,
  uuid,
} from './context.js';
import {
  type WriteResult,
  asTask,
  audit,
  idempotent,
  parsed,
  purgeExpired,
  taskRow,
  versioned,
  writable,
} from './core.js';
import { writeQuestionNotification } from './notification-writer.js';
import { enqueueWebhookEvent } from './webhook-writer.js';
import {
  cursor,
  encode,
  fingerprint,
  pageInput,
  type Page,
} from './pagination.js';

const QUESTION_COLUMNS = `q.*,r.kind AS requester_kind,r.display_name AS requester_name,
  a.kind AS addressee_kind,a.display_name AS addressee_name,
  to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
  latest.data AS latest_answer`;
const QUESTION_FROM = `public.questions q
  JOIN public.principals r ON r.workspace_id=q.workspace_id AND r.id=q.requester_id
  JOIN public.principals a ON a.workspace_id=q.workspace_id AND a.id=q.addressee_id
  LEFT JOIN LATERAL (SELECT to_jsonb(v) AS data FROM public.answer_revisions v
    WHERE v.workspace_id=q.workspace_id AND v.project_id=q.project_id AND v.question_id=q.id
    ORDER BY v.revision DESC LIMIT 1) latest ON TRUE`;
type QuestionRow = Omit<
  Question,
  'requester' | 'addressee' | 'current_answer' | 'created_at' | 'updated_at'
> & {
  requester_kind: 'human' | 'agent';
  requester_name: string;
  addressee_kind: 'human' | 'agent';
  addressee_name: string;
  latest_answer: unknown;
  created_at: Date | string;
  updated_at: Date | string;
  cursor_at: string;
};
const instant = (value: unknown) =>
  new Date(value as string | Date).toISOString();

function answer(value: unknown): AnswerRevision {
  if (!record(value)) throw new DomainError('service_unavailable');
  return answerRevisionSchema.parse({
    id: value.id,
    question_id: value.question_id,
    revision: value.revision,
    question_version: value.question_version,
    author_id: value.author_id,
    answer: value.answer,
    choice: value.choice,
    choice_text: value.choice_text,
    created_at: instant(value.created_at),
  });
}
function question(row: QuestionRow): Question {
  return questionSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    task_id: row.task_id,
    requester_id: row.requester_id,
    requester: {
      id: row.requester_id,
      kind: row.requester_kind,
      display_name: row.requester_name,
    },
    addressee_id: row.addressee_id,
    addressee: {
      id: row.addressee_id,
      kind: row.addressee_kind,
      display_name: row.addressee_name,
    },
    text: row.text,
    choices: row.choices,
    blocking: row.blocking,
    state: row.state,
    version: row.version,
    answer_revision: row.answer_revision,
    current_answer:
      row.latest_answer === null ? null : answer(row.latest_answer),
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
  });
}
async function questionRow(
  client: PoolClient,
  actor: Actor,
  id: string,
  projectId: string,
  write = false,
): Promise<Question> {
  const result = await client.query<QuestionRow>(
    `SELECT ${QUESTION_COLUMNS} FROM ${QUESTION_FROM}
    WHERE q.workspace_id=$1 AND q.project_id=$2 AND q.id=$3 ${write ? 'FOR UPDATE OF q' : ''}`,
    [actor.workspaceId, projectId, id],
  );
  if (!result.rows[0]) throw new DomainError('not_found');
  return question(result.rows[0]);
}
export async function asQuestion<T>(
  pool: Pool,
  supplied: Actor,
  suppliedId: string,
  level: AccessLevel,
  action: AgentAction,
  execute: (
    client: PoolClient,
    actor: Actor,
    project: ProjectRow,
    previous: Question,
    owner: boolean,
  ) => Promise<T>,
): Promise<T> {
  const actor = actorInput(supplied);
  const id = uuid(suppliedId);
  let projectId: string | undefined;
  try {
    const found = await transaction(pool, (client) =>
      client.query<{ project_id: string }>(
        'SELECT project_id FROM public.questions WHERE workspace_id=$1 AND id=$2',
        [actor.workspaceId, id],
      ),
    );
    projectId = found.rows[0]?.project_id;
  } catch {
    throw new DomainError('service_unavailable');
  }
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (!projectId) throw new DomainError('not_found');
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      level,
      false,
      action,
    );
    const previous = await questionRow(
      client,
      current,
      id,
      projectId,
      level === 'write',
    );
    return execute(client, current, project, previous, owner);
  });
}
export async function getQuestion(
  pool: Pool,
  actor: Actor,
  id: string,
  level: AccessLevel = 'read',
): Promise<Question> {
  if (level !== 'read' && level !== 'write')
    throw new DomainError('validation_failed');
  return asQuestion(
    pool,
    actor,
    id,
    level,
    'read',
    async (_client, _current, _project, previous) => previous,
  );
}

/** A selector never grants access. A recipient must currently be an eligible participant. */
async function target(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  id: string,
): Promise<void> {
  const found = await client.query<{
    kind: string;
    status: string;
    role: string;
  }>(
    `SELECT p.kind,p.status,m.role FROM public.principals p JOIN public.memberships m
      ON m.workspace_id=p.workspace_id AND m.principal_id=p.id
    WHERE p.workspace_id=$1 AND p.id=$2 FOR SHARE OF p,m`,
    [actor.workspaceId, id],
  );
  const row = found.rows[0];
  if (!row || row.status !== 'active') throw new DomainError('not_found');
  if (row.kind === 'human' && row.role === 'owner') return;
  if (row.role !== 'member') throw new DomainError('not_found');
  const access = await client.query(
    `SELECT principal_id FROM public.project_access WHERE workspace_id=$1 AND project_id=$2
      AND principal_id=$3 AND level='write' FOR SHARE`,
    [actor.workspaceId, projectId, id],
  );
  if (access.rowCount !== 1) throw new DomainError('not_found');
}
async function linkedTask(
  client: PoolClient,
  actor: Actor,
  q: Question,
): Promise<Task | null> {
  return q.task_id === null
    ? null
    : taskRow(client, actor, q.task_id, q.project_id, true);
}
async function bumpTask(
  client: PoolClient,
  actor: Actor,
  task: Task | null,
): Promise<Task | null> {
  if (task === null) return null;
  versioned(task, task.version);
  await currentProof(client, actor);
  const result = await client.query(
    `UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$4 RETURNING id`,
    [actor.workspaceId, task.project_id, task.id, task.version],
  );
  if (result.rowCount !== 1) throw new DomainError('conflict_stale_version');
  return taskRow(client, actor, task.id, task.project_id);
}
function questionVersion(q: Question, version: number): void {
  if (q.version !== version) throw new DomainError('conflict_stale_version');
  if (q.version === MAX_VERSION) throw new DomainError('service_unavailable');
}
function mayOpen(task: Task | null, blocking: boolean): void {
  if (task !== null && task.trashed_at !== null)
    throw new DomainError('task_trashed');
  if (
    blocking &&
    (!task || (task.lifecycle !== 'open' && task.lifecycle !== 'in_progress'))
  )
    throw new DomainError('invalid_transition');
}
async function history(
  client: PoolClient,
  actor: Actor,
  q: Question,
  event: QuestionHistory['event'],
  reason = '',
): Promise<void> {
  await client.query(
    `INSERT INTO public.question_events(workspace_id,project_id,question_id,question_version,event,
      author_id,reason,state,addressee_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())`,
    [
      actor.workspaceId,
      q.project_id,
      q.id,
      q.version,
      event,
      actor.principalId,
      reason,
      q.state,
      q.addressee_id,
    ],
  );
}
async function insertQuestion(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  task: Task | null,
  input: TaskQuestionCreate,
): Promise<Question> {
  mayOpen(task, input.blocking);
  await target(client, actor, projectId, input.addressee_id);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.questions(workspace_id,project_id,task_id,requester_id,addressee_id,text,choices,blocking,
      created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,clock_timestamp(),clock_timestamp()) RETURNING id`,
    [
      actor.workspaceId,
      projectId,
      task?.id ?? null,
      actor.principalId,
      input.addressee_id,
      input.text,
      JSON.stringify(input.choices),
      input.blocking,
    ],
  );
  const id = inserted.rows[0]?.id;
  if (!id) throw new DomainError('service_unavailable');
  const q = await questionRow(client, actor, id, projectId);
  await history(client, actor, q, 'created');
  await writeQuestionNotification(
    client,
    actor,
    q,
    'question_created',
    q.addressee_id,
  );
  await audit(client, actor, 'question_created', q.id, {
    project_id: projectId,
    task_id: q.task_id,
    version: q.version,
    blocking: q.blocking,
    addressee_id: q.addressee_id,
    ...(task
      ? { previous_task_version: task.version, task_version: task.version + 1 }
      : {}),
  });
  await enqueueWebhookEvent(client, {
    workspaceId: actor.workspaceId,
    projectId,
    eventType: 'question.created',
    data: {
      question_id: q.id,
      task_id: q.task_id,
      blocking: q.blocking,
      addressee_id: q.addressee_id,
    },
  });
  return q;
}

export async function createProjectQuestion(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  suppliedKey: string,
  supplied: unknown,
): Promise<WriteResult<QuestionWriteResponse>> {
  const projectId = uuid(suppliedId);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectQuestionCreateSchema, supplied);
  input.addressee_id = uuid(input.addressee_id);
  await purgeExpired(pool);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    const project = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
      false,
      'question.create',
    );
    return idempotent(
      client,
      current,
      projectId,
      'question.create_project',
      key,
      { project_id: projectId, input },
      201,
      questionWriteResponseSchema,
      async () => {
        writable(project);
        const q = await insertQuestion(client, current, projectId, null, input);
        return { question: q, task: null };
      },
      (value) => value.question.id,
    );
  });
}
export async function createTaskQuestion(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: unknown,
): Promise<WriteResult<QuestionWriteResponse>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(taskQuestionCreateSchema, supplied);
  input.addressee_id = uuid(input.addressee_id);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    id,
    'write',
    'question.create',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'question.create_task',
        key,
        {
          task_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        201,
        questionWriteResponseSchema,
        async () => {
          writable(project);
          versioned(previous, expectedVersion);
          const q = await insertQuestion(
            client,
            current,
            project.id,
            previous,
            input,
          );
          return {
            question: q,
            task: await bumpTask(client, current, previous),
          };
        },
        (value) => value.question.id,
      ),
  );
}

type QuestionAction = 'answer' | 'withdraw' | 'reopen' | 'reassign';
async function changeQuestion(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  action: QuestionAction,
  supplied: unknown,
): Promise<WriteResult<QuestionWriteResponse>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input =
    action === 'answer'
      ? parsed(questionAnswerSchema, supplied)
      : action === 'reassign'
        ? parsed(questionReassignSchema, supplied)
        : parsed(questionReasonSchema, supplied);
  if ('addressee_id' in input) input.addressee_id = uuid(input.addressee_id);
  await purgeExpired(pool);
  // The question operation fixes the authorizing action.
  const capabilityAction: AgentAction =
    action === 'answer'
      ? 'question.answer'
      : action === 'withdraw'
        ? 'question.withdraw'
        : action === 'reopen'
          ? 'question.reopen'
          : 'question.reassign';
  return asQuestion(
    pool,
    actor,
    id,
    'write',
    capabilityAction,
    async (client, current, project, previous, owner) => {
      // These permissions are deliberately checked before a cached historical response.
      const participant =
        action === 'answer' ? previous.addressee_id : previous.requester_id;
      if (!owner && current.principalId !== participant)
        throw new DomainError('forbidden');
      return idempotent(
        client,
        current,
        project.id,
        `question.${action}`,
        key,
        {
          question_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        200,
        questionWriteResponseSchema,
        async () => {
          writable(project);
          questionVersion(previous, expectedVersion);
          const task = await linkedTask(client, current, previous);
          if (task) versioned(task, task.version);
          let state = previous.state;
          let addressee = previous.addressee_id;
          let revision = previous.answer_revision;
          let reason = '';
          let event: QuestionHistory['event'];
          if (action === 'answer') {
            const answerInput = parsed(questionAnswerSchema, input);
            if (previous.state === 'withdrawn')
              throw new DomainError('invalid_transition');
            if (revision === MAX_VERSION)
              throw new DomainError('service_unavailable');
            const choiceText =
              answerInput.choice === null
                ? null
                : previous.choices[answerInput.choice];
            if (choiceText === undefined)
              throw new DomainError('validation_failed');
            revision += 1;
            state = 'answered';
            event = previous.state === 'answered' ? 'revised' : 'answered';
            await client.query(
              `INSERT INTO public.answer_revisions(workspace_id,project_id,question_id,revision,question_version,
              author_id,answer,choice,choice_text,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())`,
              [
                current.workspaceId,
                project.id,
                previous.id,
                revision,
                previous.version + 1,
                current.principalId,
                answerInput.answer,
                answerInput.choice,
                choiceText,
              ],
            );
          } else if (action === 'withdraw') {
            if (previous.state !== 'open')
              throw new DomainError('invalid_transition');
            reason = parsed(questionReasonSchema, input).reason;
            state = 'withdrawn';
            event = 'withdrawn';
          } else if (action === 'reopen') {
            if (previous.state === 'open')
              throw new DomainError('invalid_transition');
            mayOpen(task, previous.blocking);
            reason = parsed(questionReasonSchema, input).reason;
            state = 'open';
            event = 'reopened';
          } else {
            const reassignment = parsed(questionReassignSchema, input);
            addressee = reassignment.addressee_id;
            reason = reassignment.reason;
            event = 'reassigned';
            if (addressee === previous.addressee_id)
              throw new DomainError('invalid_transition');
            await target(client, current, project.id, addressee);
          }
          await currentProof(client, current);
          const updated = await client.query(
            `UPDATE public.questions SET state=$4,addressee_id=$5,answer_revision=$6,
            version=version+1,updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$7 RETURNING id`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              state,
              addressee,
              revision,
              previous.version,
            ],
          );
          if (updated.rowCount !== 1)
            throw new DomainError('conflict_stale_version');
          const q = await questionRow(client, current, previous.id, project.id);
          await history(client, current, q, event, reason);
          if (action === 'answer')
            await writeQuestionNotification(
              client,
              current,
              q,
              'question_answered',
              q.requester_id,
            );
          else if (action === 'reopen' || action === 'reassign')
            await writeQuestionNotification(
              client,
              current,
              q,
              action === 'reopen' ? 'question_reopened' : 'question_reassigned',
              q.addressee_id,
            );
          await audit(client, current, `question_${event}`, q.id, {
            project_id: project.id,
            task_id: q.task_id,
            previous_version: previous.version,
            version: q.version,
            answer_revision: revision,
            previous_addressee_id: previous.addressee_id,
            addressee_id: q.addressee_id,
            ...(task
              ? {
                  previous_task_version: task.version,
                  task_version: task.version + 1,
                }
              : {}),
          });
          if (action === 'answer')
            await enqueueWebhookEvent(client, {
              workspaceId: current.workspaceId,
              projectId: project.id,
              eventType: 'question.answered',
              data: {
                question_id: q.id,
                task_id: q.task_id,
                answer_revision: revision,
              },
            });
          if (action === 'reopen')
            await enqueueWebhookEvent(client, {
              workspaceId: current.workspaceId,
              projectId: project.id,
              eventType: 'question.reopened',
              data: { question_id: q.id, task_id: q.task_id },
            });
          const updatedTask = await bumpTask(client, current, task);
          if (
            action === 'answer' &&
            q.blocking &&
            project.status === 'active' &&
            updatedTask !== null &&
            updatedTask.trashed_at === null &&
            updatedTask.lifecycle === 'open' &&
            updatedTask.active_claim === null &&
            updatedTask.child_count === 0 &&
            updatedTask.blocking_question_count === 0 &&
            updatedTask.blocking_prerequisite_count === 0 &&
            updatedTask.manual_blocker === null
          )
            await enqueueWebhookEvent(client, {
              workspaceId: current.workspaceId,
              projectId: project.id,
              eventType: 'task.ready',
              data: {
                task_id: updatedTask.id,
                number: updatedTask.number,
                unblocked_by_question_id: q.id,
              },
            });
          return { question: q, task: updatedTask };
        },
        (value) => value.question.id,
      );
    },
  );
}
export const answerQuestion = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: unknown,
) => changeQuestion(pool, actor, id, version, key, 'answer', input);
export const withdrawQuestion = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: unknown,
) => changeQuestion(pool, actor, id, version, key, 'withdraw', input);
export const reopenQuestion = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: unknown,
) => changeQuestion(pool, actor, id, version, key, 'reopen', input);
export const reassignQuestion = (
  pool: Pool,
  actor: Actor,
  id: string,
  version: number,
  key: string,
  input: unknown,
) => changeQuestion(pool, actor, id, version, key, 'reassign', input);

function progress(value: unknown): TaskProgress {
  if (!record(value)) throw new DomainError('service_unavailable');
  return taskProgressSchema.parse({
    id: value.id,
    task_id: value.task_id,
    generation: value.generation,
    author_id: value.author_id,
    kind: value.kind,
    note: value.note,
    question_id: value.question_id,
    released: value.released,
    handoff_receipt: value.handoff_receipt ?? null,
    created_at: instant(value.created_at),
  });
}
function execution(
  task: Task,
  actor: Actor,
  generation: string,
  expectedVersion: number,
): void {
  if (task.trashed_at !== null) throw new DomainError('task_trashed');
  const claim = task.active_claim;
  if (
    !claim ||
    claim.generation !== generation ||
    claim.principal_id !== actor.principalId
  )
    throw new DomainError('claim_invalid_generation');
  versioned(task, expectedVersion);
  if (task.lifecycle !== 'in_progress')
    throw new DomainError('invalid_transition');
  if (task.assignee_id !== actor.principalId)
    throw new DomainError('conflict_foreign_claim');
}
async function insertProgress(
  client: PoolClient,
  actor: Actor,
  task: Task,
  generation: string,
  kind: TaskProgress['kind'],
  note: string,
  questionId: string | null,
  released: boolean,
  handoffReceipt: HandoffReceipt | null = null,
): Promise<TaskProgress> {
  const saved = await client.query(
    `INSERT INTO public.task_progress(workspace_id,project_id,task_id,generation,author_id,kind,note,
      question_id,released,handoff_receipt,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,clock_timestamp()) RETURNING *`,
    [
      actor.workspaceId,
      task.project_id,
      task.id,
      generation,
      actor.principalId,
      kind,
      note,
      questionId,
      released,
      handoffReceipt === null ? null : JSON.stringify(handoffReceipt),
    ],
  );
  return progress(saved.rows[0]);
}
export async function saveTaskResult(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: unknown,
): Promise<WriteResult<TaskProgressResponse>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(taskResultSchema, supplied);
  input.generation = uuid(input.generation);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    id,
    'write',
    'result',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.result',
        key,
        {
          task_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        200,
        taskProgressResponseSchema,
        async () => {
          writable(project);
          execution(previous, current, input.generation, expectedVersion);
          const saved = await insertProgress(
            client,
            current,
            previous,
            input.generation,
            'result',
            input.result,
            null,
            false,
          );
          await client.query(
            `UPDATE public.claims SET last_progress_at=$6 WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4 AND principal_id=$5 AND state='active'`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              input.generation,
              current.principalId,
              saved.created_at,
            ],
          );
          const task = await bumpTask(client, current, previous);
          if (!task) throw new DomainError('service_unavailable');
          await audit(client, current, 'task_result_saved', previous.id, {
            project_id: project.id,
            previous_version: previous.version,
            version: task.version,
            generation: input.generation,
            progress_id: saved.id,
          });
          return { task, progress: saved };
        },
        (value) => value.progress.id,
      ),
  );
}
export async function handoffTask(
  pool: Pool,
  actor: Actor,
  id: string,
  expectedVersion: number,
  suppliedKey: string,
  supplied: unknown,
): Promise<WriteResult<TaskHandoffResponse>> {
  if (!positiveVersion(expectedVersion))
    throw new DomainError('validation_failed');
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(taskHandoffSchema, supplied);
  input.generation = uuid(input.generation);
  if (input.question)
    input.question.addressee_id = uuid(input.question.addressee_id);
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    id,
    'write',
    'handoff',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.handoff',
        key,
        {
          task_id: previous.id,
          project_id: project.id,
          expected_version: expectedVersion,
          input,
        },
        200,
        taskHandoffResponseSchema,
        async () => {
          writable(project);
          execution(previous, current, input.generation, expectedVersion);
          const q = input.question
            ? await insertQuestion(
                client,
                current,
                project.id,
                previous,
                input.question,
              )
            : null;
          const saved = await insertProgress(
            client,
            current,
            previous,
            input.generation,
            'handoff',
            input.note,
            q?.id ?? null,
            input.release,
            input.receipt ?? null,
          );
          // Record progress before an optional release closes the claim so the
          // timestamp survives on the now-released claim row.
          await client.query(
            `UPDATE public.claims SET last_progress_at=$6 WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4 AND principal_id=$5 AND state='active'`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              input.generation,
              current.principalId,
              saved.created_at,
            ],
          );
          if (input.release) {
            const closed = await client.query(
              `UPDATE public.claims SET state='released',closed_at=clock_timestamp(),closed_by_id=$5
            WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4
              AND principal_id=$5 AND state='active' RETURNING generation`,
              [
                current.workspaceId,
                project.id,
                previous.id,
                input.generation,
                current.principalId,
              ],
            );
            if (closed.rowCount !== 1)
              throw new DomainError('claim_invalid_generation');
          }
          const task = await bumpTask(client, current, previous);
          if (!task) throw new DomainError('service_unavailable');
          await audit(client, current, 'task_handed_off', previous.id, {
            project_id: project.id,
            previous_version: previous.version,
            version: task.version,
            generation: input.generation,
            progress_id: saved.id,
            question_id: q?.id ?? null,
            released: input.release,
            has_receipt: input.receipt !== undefined,
          });
          await enqueueWebhookEvent(client, {
            workspaceId: current.workspaceId,
            projectId: project.id,
            eventType: 'task.handed_off',
            data: {
              task_id: previous.id,
              generation: input.generation,
              progress_id: saved.id,
              question_id: q?.id ?? null,
              released: input.release,
            },
          });
          return { task, progress: saved, question: q };
        },
        (value) => value.progress.id,
      ),
  );
}

export async function listQuestionRecipients(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  supplied: unknown,
): Promise<QuestionRecipientListResponse> {
  const id = uuid(suppliedId);
  const input = pageInput(questionHistoryQuerySchema, supplied);
  return asActor(pool, actor, id, async (client, current, owner) => {
    await authorizedProject(client, current, owner, id, 'write', false, 'read');
    const bound = fingerprint(current, id, 'question-recipients', null);
    const selected = cursor(input.cursor, bound, 'id');
    if (selected && !('id' in selected))
      throw new DomainError('validation_failed');
    // Match target(): the active human owner or active agent members with
    // this project's write grant. The actual write revalidates the selection.
    const result = await client.query<QuestionRecipient>(
      `SELECT p.id,p.kind,p.display_name FROM public.principals p
        JOIN public.memberships m ON m.workspace_id=p.workspace_id AND m.principal_id=p.id
        WHERE p.workspace_id=$1 AND p.status='active'
        AND ((p.kind='human' AND m.role='owner') OR
          (p.kind IN ('human', 'agent') AND m.role='member' AND EXISTS (
            SELECT 1 FROM public.project_access a
            WHERE a.workspace_id=p.workspace_id AND a.project_id=$2
            AND a.principal_id=p.id AND a.level='write'
          )))
        AND ($3::uuid IS NULL OR p.id>$3)
        ORDER BY p.id ASC LIMIT $4`,
      [current.workspaceId, id, selected?.id ?? null, input.limit + 1],
    );
    const recipients = result.rows.slice(0, input.limit);
    const last = recipients.at(-1);
    return questionRecipientListResponseSchema.parse({
      recipients,
      returned: recipients.length,
      next_cursor:
        result.rows.length > input.limit && last
          ? encode({ f: bound, id: last.id })
          : null,
    });
  });
}

export async function listInboxPreview(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  supplied: unknown,
): Promise<InboxPreviewResponse> {
  const id = uuid(suppliedId);
  const input = pageInput(questionHistoryQuerySchema, supplied);
  return asActor(pool, actor, id, async (client, current, owner) => {
    await authorizedProject(client, current, owner, id, 'read');
    if (current.proof.kind !== 'session') throw new DomainError('forbidden');
    const bound = fingerprint(current, id, 'inbox-preview', null);
    const selected = cursor(input.cursor, bound, 'time');
    if (selected && !('at' in selected))
      throw new DomainError('validation_failed');
    const result = await client.query<InboxPreviewItem>(
      `SELECT n.id,n.question_id,n.task_id,n.event,
          to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM public.notifications n
        WHERE n.workspace_id=$1 AND n.project_id=$2 AND n.recipient_id=$3
        AND n.question_id IS NOT NULL
        AND ($4::timestamptz IS NULL OR (n.created_at,n.id)<($4,$5::uuid))
        ORDER BY n.created_at DESC,n.id DESC LIMIT $6`,
      [
        current.workspaceId,
        id,
        current.principalId,
        selected?.at ?? null,
        selected?.id ?? null,
        input.limit + 1,
      ],
    );
    const notifications = result.rows.slice(0, input.limit);
    const last = notifications.at(-1);
    return inboxPreviewResponseSchema.parse({
      notifications,
      returned: notifications.length,
      next_cursor:
        result.rows.length > input.limit && last
          ? encode({ f: bound, at: last.created_at, id: last.id })
          : null,
    });
  });
}

export async function listQuestionsIn(
  client: PoolClient,
  actor: Actor,
  projectId: string,
  taskId: string | null,
  supplied: unknown,
) {
  const input = pageInput(questionListQuerySchema, supplied);
  const addressed =
    input.addressee_id === undefined
      ? null
      : input.addressee_id === 'me'
        ? actor.principalId
        : uuid(input.addressee_id);
  const requester =
    input.requester_id === undefined
      ? null
      : input.requester_id === 'me'
        ? actor.principalId
        : uuid(input.requester_id);
  const bound = fingerprint(actor, projectId, 'questions', [
    taskId,
    input.state ?? null,
    addressed,
    requester,
  ]);
  const selected = cursor(input.cursor, bound, 'time');
  if (selected && !('at' in selected))
    throw new DomainError('validation_failed');
  const result = await client.query<QuestionRow>(
    `SELECT ${QUESTION_COLUMNS} FROM ${QUESTION_FROM}
    WHERE q.workspace_id=$1 AND q.project_id=$2 AND ($3::uuid IS NULL OR q.task_id=$3)
      AND ($4::text IS NULL OR q.state=$4) AND ($5::uuid IS NULL OR q.addressee_id=$5)
      AND ($6::uuid IS NULL OR q.requester_id=$6)
      AND ($7::timestamptz IS NULL OR (q.created_at,q.id)<($7,$8::uuid))
    ORDER BY q.created_at DESC,q.id DESC LIMIT $9`,
    [
      actor.workspaceId,
      projectId,
      taskId,
      input.state ?? null,
      addressed,
      requester,
      selected?.at ?? null,
      selected?.id ?? null,
      input.limit + 1,
    ],
  );
  const rows = result.rows.slice(0, input.limit);
  const last = rows.at(-1);
  return {
    questions: rows.map(question),
    returned: rows.length,
    next_cursor:
      result.rows.length > input.limit && last
        ? encode({ f: bound, at: last.cursor_at, id: last.id })
        : null,
  };
}
export async function listProjectQuestions(
  pool: Pool,
  actor: Actor,
  suppliedId: string,
  supplied: unknown,
) {
  const id = uuid(suppliedId);
  // Validate even when a scope is empty; no database identifiers come from the cursor.
  pageInput(questionListQuerySchema, supplied);
  return asActor(pool, actor, id, async (client, current, owner) => {
    await authorizedProject(client, current, owner, id, 'read');
    return listQuestionsIn(client, current, id, null, supplied);
  });
}
export async function listTaskQuestions(
  pool: Pool,
  actor: Actor,
  id: string,
  supplied: unknown,
) {
  pageInput(questionListQuerySchema, supplied);
  return asTask(
    pool,
    actor,
    id,
    'read',
    'read',
    async (client, current, project, task) =>
      listQuestionsIn(client, current, project.id, task.id, supplied),
  );
}
async function questionRecords(
  pool: Pool,
  actor: Actor,
  id: string,
  supplied: unknown,
  kind: 'answers' | 'history',
) {
  const input: Page = pageInput(questionHistoryQuerySchema, supplied);
  return asQuestion(
    pool,
    actor,
    id,
    'read',
    'read',
    async (client, current, project, q) => {
      const bound = fingerprint(current, project.id, kind, q.id);
      const selected = cursor(input.cursor, bound, 'number');
      if (selected && !('n' in selected))
        throw new DomainError('validation_failed');
      // SQL identifiers below come exclusively from this closed internal union.
      const table = kind === 'answers' ? 'answer_revisions' : 'question_events';
      const sequence = kind === 'answers' ? 'revision' : 'question_version';
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.${table} WHERE workspace_id=$1 AND project_id=$2 AND question_id=$3
        AND ($4::integer IS NULL OR ${sequence}>$4) ORDER BY ${sequence} ASC LIMIT $5`,
        [
          current.workspaceId,
          project.id,
          q.id,
          selected?.n ?? null,
          input.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, input.limit);
      const last = rows.at(-1);
      const next =
        result.rows.length > input.limit && last
          ? encode({ f: bound, n: last[sequence] })
          : null;
      if (kind === 'answers')
        return {
          answers: rows.map(answer),
          returned: rows.length,
          next_cursor: next,
        };
      return {
        history: rows.map((row) =>
          questionHistorySchema.parse({
            id: row.id,
            question_id: row.question_id,
            question_version: row.question_version,
            event: row.event,
            author_id: row.author_id,
            reason: row.reason,
            state: row.state,
            addressee_id: row.addressee_id,
            created_at: instant(row.created_at),
          }),
        ),
        returned: rows.length,
        next_cursor: next,
      };
    },
  );
}
export async function listQuestionAnswers(
  pool: Pool,
  actor: Actor,
  id: string,
  input: unknown,
) {
  const result = await questionRecords(pool, actor, id, input, 'answers');
  if (!('answers' in result)) throw new DomainError('service_unavailable');
  return result;
}
export async function listQuestionHistory(
  pool: Pool,
  actor: Actor,
  id: string,
  input: unknown,
) {
  const result = await questionRecords(pool, actor, id, input, 'history');
  if (!('history' in result)) throw new DomainError('service_unavailable');
  return result;
}
export async function listTaskProgress(
  pool: Pool,
  actor: Actor,
  id: string,
  supplied: unknown,
) {
  const input: Page = pageInput(questionHistoryQuerySchema, supplied);
  return asTask(
    pool,
    actor,
    id,
    'read',
    'read',
    async (client, current, project, task) => {
      const bound = fingerprint(current, project.id, 'progress', task.id);
      const selected = cursor(input.cursor, bound, 'time');
      if (selected && !('at' in selected))
        throw new DomainError('validation_failed');
      const result = await client.query<Record<string, unknown>>(
        `SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
      FROM public.task_progress WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
        AND ($4::timestamptz IS NULL OR (created_at,id)<($4,$5::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $6`,
        [
          current.workspaceId,
          project.id,
          task.id,
          selected?.at ?? null,
          selected?.id ?? null,
          input.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, input.limit);
      const last = rows.at(-1);
      return {
        progress: rows.map(progress),
        returned: rows.length,
        next_cursor:
          result.rows.length > input.limit && last
            ? encode({ f: bound, at: last.cursor_at, id: last.id })
            : null,
      };
    },
  );
}
