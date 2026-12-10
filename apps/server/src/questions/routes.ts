import type {
  FastifyInstance,
  FastifyPluginAsync,
  FastifyRequest,
} from 'fastify';
import type { Database } from '@arkebraid/db';
import {
  projectQuestionCreateSchema,
  questionAnswerSchema,
  questionHistoryQuerySchema,
  questionListQuerySchema,
  questionReasonSchema,
  questionReassignSchema,
  taskHandoffSchema,
  taskQuestionCreateSchema,
  taskResultSchema,
  type QuestionWriteResponse,
} from '@arkebraid/contracts';
import {
  answerQuestion,
  createProjectQuestion,
  createTaskQuestion,
  handoffTask,
  listInboxPreview,
  listProjectQuestions,
  listQuestionAnswers,
  listQuestionHistory,
  listQuestionRecipients,
  listTaskProgress,
  listTaskQuestions,
  reassignQuestion,
  reopenQuestion,
  saveTaskResult,
  withdrawQuestion,
  type Actor,
} from '@arkebraid/domain';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from '../authorization/projects.js';
import {
  authenticatedActor,
  idempotencyKey,
} from '../authorization/requests.js';

type Pool = Database['pool'];
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function parsed<T>(schema: Schema<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AuthHttpError(400, 'validation_failed', message);
  return result.data;
}

function selectedProject(request: FastifyRequest): string {
  if (!request.authorizedProject)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return request.authorizedProject.id;
}
function selectedTask(request: FastifyRequest): string {
  if (!request.authorizedTask)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return request.authorizedTask.id;
}
function selectedQuestion(request: FastifyRequest): string {
  if (!request.authorizedQuestion)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return request.authorizedQuestion.id;
}

function registerQuestionAction<T>(
  app: FastifyInstance,
  pool: Pool,
  action: string,
  schema: Schema<T>,
  command: (
    pool: Pool,
    actor: Actor,
    id: string,
    version: number,
    key: string,
    input: T,
  ) => Promise<{ value: QuestionWriteResponse; replayed: boolean }>,
): void {
  app.post(
    `/questions/:question_id/${action}`,
    {
      bodyLimit: action === 'answers' ? 262_144 : 16_384,
      config: { accessPolicy: 'question:write' },
    },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        schema,
        request.body,
        'Invalid question action request.',
      );
      const result = await command(
        pool,
        authenticatedActor(request),
        selectedQuestion(request),
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.question.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
}

export const questionRoutes: FastifyPluginAsync<{ pool: Pool }> = async (
  app,
  { pool },
) => {
  app.get(
    '/projects/:project_id/question-recipients',
    { config: { accessPolicy: 'project:write' } },
    async (request) =>
      listQuestionRecipients(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          questionHistoryQuerySchema,
          request.query,
          'Invalid question recipient query.',
        ),
      ),
  );
  app.get(
    '/projects/:project_id/inbox-preview',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listInboxPreview(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          questionHistoryQuerySchema,
          request.query,
          'Invalid inbox preview query.',
        ),
      ),
  );
  app.get(
    '/projects/:project_id/questions',
    { config: { accessPolicy: 'project:read' } },
    async (request) =>
      listProjectQuestions(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        parsed(
          questionListQuerySchema,
          request.query,
          'Invalid question query.',
        ),
      ),
  );
  app.post(
    '/projects/:project_id/questions',
    { bodyLimit: 262_144, config: { accessPolicy: 'project:write' } },
    async (request, reply) => {
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        projectQuestionCreateSchema,
        request.body,
        'Invalid project question request.',
      );
      const result = await createProjectQuestion(
        pool,
        authenticatedActor(request),
        selectedProject(request),
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/questions/${result.value.question.id}`)
        .header('ETag', `"${result.value.question.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/tasks/:task_id/questions',
    { config: { accessPolicy: 'task:read' } },
    async (request) =>
      listTaskQuestions(
        pool,
        authenticatedActor(request),
        selectedTask(request),
        parsed(
          questionListQuerySchema,
          request.query,
          'Invalid question query.',
        ),
      ),
  );
  app.post(
    '/tasks/:task_id/questions',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskQuestionCreateSchema,
        request.body,
        'Invalid task question request.',
      );
      const result = await createTaskQuestion(
        pool,
        authenticatedActor(request),
        selectedTask(request),
        version,
        key,
        input,
      );
      return reply
        .code(201)
        .header('Location', `/api/v1/questions/${result.value.question.id}`)
        .header('ETag', `"${result.value.question.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/questions/:question_id',
    { config: { accessPolicy: 'question:read' } },
    async (request, reply) => {
      selectedQuestion(request);
      return reply
        .header('ETag', `"${request.authorizedQuestion!.version}"`)
        .send(request.authorizedQuestion);
    },
  );
  app.get(
    '/questions/:question_id/answers',
    { config: { accessPolicy: 'question:read' } },
    async (request) =>
      listQuestionAnswers(
        pool,
        authenticatedActor(request),
        selectedQuestion(request),
        parsed(
          questionHistoryQuerySchema,
          request.query,
          'Invalid answer history query.',
        ),
      ),
  );
  app.get(
    '/questions/:question_id/history',
    { config: { accessPolicy: 'question:read' } },
    async (request) =>
      listQuestionHistory(
        pool,
        authenticatedActor(request),
        selectedQuestion(request),
        parsed(
          questionHistoryQuerySchema,
          request.query,
          'Invalid question history query.',
        ),
      ),
  );
  registerQuestionAction(
    app,
    pool,
    'answers',
    questionAnswerSchema,
    answerQuestion,
  );
  registerQuestionAction(
    app,
    pool,
    'withdraw',
    questionReasonSchema,
    withdrawQuestion,
  );
  registerQuestionAction(
    app,
    pool,
    'reopen',
    questionReasonSchema,
    reopenQuestion,
  );
  registerQuestionAction(
    app,
    pool,
    'reassign',
    questionReassignSchema,
    reassignQuestion,
  );

  app.post(
    '/tasks/:task_id/results',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskResultSchema,
        request.body,
        'Invalid task result request.',
      );
      const result = await saveTaskResult(
        pool,
        authenticatedActor(request),
        selectedTask(request),
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.task.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.post(
    '/tasks/:task_id/handoff',
    { bodyLimit: 262_144, config: { accessPolicy: 'task:write' } },
    async (request, reply) => {
      const version = expectedVersion(request.headers['if-match']);
      const key = idempotencyKey(request.headers['idempotency-key']);
      const input = parsed(
        taskHandoffSchema,
        request.body,
        'Invalid task handoff request.',
      );
      const result = await handoffTask(
        pool,
        authenticatedActor(request),
        selectedTask(request),
        version,
        key,
        input,
      );
      return reply
        .header('ETag', `"${result.value.task.version}"`)
        .header('Idempotency-Replayed', String(result.replayed))
        .send(result.value);
    },
  );
  app.get(
    '/tasks/:task_id/progress',
    { config: { accessPolicy: 'task:read' } },
    async (request) =>
      listTaskProgress(
        pool,
        authenticatedActor(request),
        selectedTask(request),
        parsed(
          questionHistoryQuerySchema,
          request.query,
          'Invalid task progress query.',
        ),
      ),
  );
};
