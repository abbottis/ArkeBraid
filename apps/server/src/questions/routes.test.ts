import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { AuthIdentity, Database } from '@arkebraid/db';
import { questionSchema, taskSchema } from '@arkebraid/contracts';
import {
  answerQuestion,
  authorizeProject,
  createProjectQuestion,
  createTaskQuestion,
  DomainError,
  getQuestion,
  getTask,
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
import { buildApp } from '../app.js';
import { AuthHttpError } from '../auth/errors.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  getTask: vi.fn(),
  getQuestion: vi.fn(),
  createProjectQuestion: vi.fn(),
  createTaskQuestion: vi.fn(),
  listProjectQuestions: vi.fn(),
  listInboxPreview: vi.fn(),
  listQuestionRecipients: vi.fn(),
  listTaskQuestions: vi.fn(),
  answerQuestion: vi.fn(),
  withdrawQuestion: vi.fn(),
  reopenQuestion: vi.fn(),
  reassignQuestion: vi.fn(),
  listQuestionAnswers: vi.fn(),
  listQuestionHistory: vi.fn(),
  saveTaskResult: vi.fn(),
  handoffTask: vi.fn(),
  listTaskProgress: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const generation = '00000000-0000-4000-8000-000000000005';
const questionId = '00000000-0000-4000-8000-000000000007';
const addresseeId = '00000000-0000-4000-8000-000000000008';
const origin = 'https://api.example.test';
const instant = '2026-11-16T00:00:00.000Z';
const actor: Actor = {
  workspaceId,
  principalId,
  proof: {
    kind: 'api_token',
    tokenId: '00000000-0000-4000-8000-000000000006',
    tokenHash: '0'.repeat(64),
  },
};
const identity: AuthIdentity = {
  workspaceId,
  principalId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId: '00000000-0000-4000-8000-000000000006',
};
const project = {
  id: projectId,
  workspace_id: workspaceId,
  name: 'Fixture project',
  description: '',
  objective: '',
  working_rules: '',
  repo_url: null,
  repo_default_branch: null,
  repo_monorepo_dir: null,
  readiness_policy: {
    mode: 'advisory' as const,
    require_description: true,
    require_acceptance_criteria: false,
  },
  status: 'active' as const,
  version: 2,
  created_at: instant,
  updated_at: instant,
};
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Fixture task',
  description: '',
  acceptance_criteria: '',
  lifecycle: 'in_progress',
  assignee_id: principalId,
  assignee: { id: principalId, kind: 'agent', display_name: 'Fixture agent' },
  pull_enabled: false,
  priority: 'normal',
  position: 1,
  due_date: null,
  version: 7,
  created_by_id: principalId,
  trashed_at: null,
  trashed_by_id: null,
  created_at: instant,
  updated_at: instant,
});
const question = questionSchema.parse({
  id: questionId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  requester_id: principalId,
  requester: { id: principalId, kind: 'agent', display_name: 'Fixture agent' },
  addressee_id: addresseeId,
  addressee: { id: addresseeId, kind: 'human', display_name: 'Fixture owner' },
  text: 'Which audience?',
  choices: ['Developers', 'Designers'],
  blocking: true,
  state: 'open',
  version: 3,
  answer_revision: 0,
  current_answer: null,
  created_at: instant,
  updated_at: instant,
});
const progress = {
  id: '00000000-0000-4000-8000-000000000009',
  task_id: taskId,
  generation,
  author_id: principalId,
  kind: 'result' as const,
  note: 'Saved progress',
  question_id: null,
  released: false,
  handoff_receipt: null,
  created_at: instant,
};
const nextTask = { ...task, version: 8, blocking_question_count: 1 };
const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];
const key = 'questions-fixture-001';
const headers = { 'if-match': '"3"', 'idempotency-key': key };
const taskHeaders = { ...headers, 'if-match': '"7"' };
const questionActions = [
  {
    action: 'answers',
    command: answerQuestion,
    body: { answer: '  Designers\n' },
    input: { answer: '  Designers\n', choice: null },
  },
  {
    action: 'withdraw',
    command: withdrawQuestion,
    body: { reason: '  No longer needed\n' },
    input: { reason: '  No longer needed\n' },
  },
  {
    action: 'reopen',
    command: reopenQuestion,
    body: { reason: 'Need clarification' },
    input: { reason: 'Need clarification' },
  },
  {
    action: 'reassign',
    command: reassignQuestion,
    body: { addressee_id: principalId, reason: 'Different reviewer' },
    input: { addressee_id: principalId, reason: 'Different reviewer' },
  },
] as const;
const progressActions = [
  {
    action: 'results',
    command: saveTaskResult,
    body: { generation, result: '  Résultat 💡\n' },
    input: { generation, result: '  Résultat 💡\n' },
  },
  {
    action: 'handoff',
    command: handoffTask,
    body: {
      generation,
      question: {
        addressee_id: addresseeId,
        text: 'Next audience?',
        blocking: true,
      },
    },
    input: {
      generation,
      note: '',
      release: true,
      question: {
        addressee_id: addresseeId,
        text: 'Next audience?',
        blocking: true,
        choices: [],
      },
    },
  },
] as const;
const writes = [
  createProjectQuestion,
  createTaskQuestion,
  ...questionActions.map((x) => x.command),
  saveTaskResult,
  handoffTask,
];

describe('question and progress HTTP integration', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: {
          origin,
          sessionSecret: 'fixture-only-session-secret-private-0123456789',
          cookieSecure: true,
          trustedProxies: [],
        },
      },
    });
    await app.ready();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    vi.mocked(authenticateRequest).mockImplementation(async (request) => {
      request.authIdentity = identity;
      request.authMethod = 'bearer';
      request.authActor = actor;
      return identity;
    });
    vi.mocked(authorizeProject).mockResolvedValue(project);
    vi.mocked(getTask).mockResolvedValue(task);
    vi.mocked(getQuestion).mockResolvedValue(question);
    vi.mocked(createProjectQuestion).mockResolvedValue({
      value: {
        question: { ...question, task_id: null, blocking: false, version: 1 },
        task: null,
      },
      replayed: false,
    });
    vi.mocked(createTaskQuestion).mockResolvedValue({
      value: { question: { ...question, version: 1 }, task: nextTask },
      replayed: false,
    });
    for (const { command } of questionActions)
      vi.mocked(command).mockResolvedValue({
        value: { question: { ...question, version: 4 }, task: nextTask },
        replayed: false,
      });
    vi.mocked(saveTaskResult).mockResolvedValue({
      value: { task: nextTask, progress },
      replayed: false,
    });
    vi.mocked(handoffTask).mockResolvedValue({
      value: {
        task: nextTask,
        progress: {
          ...progress,
          kind: 'handoff',
          question_id: questionId,
          released: true,
        },
        question,
      },
      replayed: false,
    });
    for (const fn of [listProjectQuestions, listTaskQuestions])
      vi.mocked(fn).mockResolvedValue({
        questions: [question],
        returned: 1,
        next_cursor: null,
      });
    vi.mocked(listQuestionAnswers).mockResolvedValue({
      answers: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(listQuestionHistory).mockResolvedValue({
      history: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(listTaskProgress).mockResolvedValue({
      progress: [progress],
      returned: 1,
      next_cursor: null,
    });
  });

  it('creates a task-free project question without a version header and returns question identity/version', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/questions`,
      headers: { 'idempotency-key': key },
      payload: { addressee_id: addresseeId, text: '  Projet e\u0301\n💡 ' },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers.location).toBe(`/api/v1/questions/${questionId}`);
    expect(response.headers.etag).toBe('"1"');
    expect(response.headers['idempotency-replayed']).toBe('false');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json().task).toBeNull();
    expect(authorizeProject).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      projectId,
      'write',
    );
    expect(createProjectQuestion).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      projectId,
      key,
      {
        addressee_id: addresseeId,
        text: '  Projet e\u0301\n💡 ',
        choices: [],
        blocking: false,
      },
    );
  });

  it('uses task If-Match for question creation but returns the new question ETag and updated task', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/questions`,
      headers: taskHeaders,
      payload: {
        addressee_id: addresseeId,
        text: 'Which audience?',
        blocking: true,
      },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    expect(response.json().task.version).toBe(8);
    expect(getTask).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      taskId,
      'write',
    );
    expect(createTaskQuestion).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      taskId,
      7,
      key,
      {
        addressee_id: addresseeId,
        text: 'Which audience?',
        choices: [],
        blocking: true,
      },
    );
  });

  it.each(questionActions)(
    'delegates $action with current question write scope, its own version and parsed intent',
    async ({ action, command, body, input }) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/questions/${questionId}/${action}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"4"');
      expect(response.headers['idempotency-replayed']).toBe('false');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(getQuestion).toHaveBeenCalledExactlyOnceWith(
        pool,
        actor,
        questionId,
        'write',
      );
      expect(command).toHaveBeenCalledExactlyOnceWith(
        pool,
        actor,
        questionId,
        3,
        key,
        input,
      );
    },
  );

  it.each(progressActions)(
    'delegates $action with task version/generation and returns task ETag',
    async ({ action, command, body, input }) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers: taskHeaders,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"8"');
      expect(response.headers['idempotency-replayed']).toBe('false');
      expect(getTask).toHaveBeenCalledExactlyOnceWith(
        pool,
        actor,
        taskId,
        'write',
      );
      expect(command).toHaveBeenCalledExactlyOnceWith(
        pool,
        actor,
        taskId,
        7,
        key,
        input,
      );
    },
  );

  it('permits choice-only answer input and preserves the zero-based choice', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/questions/${questionId}/answers`,
      headers,
      payload: { choice: 0 },
    });
    expect(response.statusCode).toBe(200);
    expect(answerQuestion).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      questionId,
      3,
      key,
      { answer: '', choice: 0 },
    );
  });

  it('keeps a recorded question response/version rather than replacing it with current precheck state', async () => {
    vi.mocked(getQuestion).mockResolvedValue({
      ...question,
      version: 99,
      addressee_id: principalId,
      addressee: question.requester,
    });
    vi.mocked(answerQuestion).mockResolvedValue({
      value: { question: { ...question, version: 4 }, task },
      replayed: true,
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/questions/${questionId}/answers`,
      headers,
      payload: { answer: 'Saved answer' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"4"');
    expect(response.headers['idempotency-replayed']).toBe('true');
    expect(response.json().question.version).toBe(4);
    expect(answerQuestion).toHaveBeenCalledOnce();
  });

  it('keeps historical handoff response instead of a newer claim generation from its precheck', async () => {
    vi.mocked(getTask).mockResolvedValue({ ...task, version: 99 });
    vi.mocked(handoffTask).mockResolvedValue({
      value: {
        task,
        progress: { ...progress, kind: 'handoff', released: true },
        question: null,
      },
      replayed: true,
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/handoff`,
      headers: taskHeaders,
      payload: { generation, note: 'Progress' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"7"');
    expect(response.headers['idempotency-replayed']).toBe('true');
    expect(response.json().progress.generation).toBe(generation);
    expect(handoffTask).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      taskId,
      7,
      key,
      { generation, note: 'Progress', release: true },
    );
  });

  it.each([
    ['projects', projectId, listProjectQuestions],
    ['tasks', taskId, listTaskQuestions],
  ] as const)(
    'filters %s question lists through their scoped read policies before domain listing',
    async (area, id, command) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/${area}/${id}/questions?limit=2&state=open&addressee_id=me&requester_id=${principalId}`,
      });
      expect(response.statusCode).toBe(200);
      expect(command).toHaveBeenCalledExactlyOnceWith(pool, actor, id, {
        limit: 2,
        state: 'open',
        addressee_id: 'me',
        requester_id: principalId,
      });
      expect(
        area === 'projects' ? authorizeProject : getTask,
      ).toHaveBeenCalledExactlyOnceWith(pool, actor, id, 'read');
    },
  );

  it('reads a scoped question and gives generated HEAD the same guard/ETag', async () => {
    for (const method of ['GET', 'HEAD'] as const) {
      const response = await app.inject({
        method,
        url: `/api/v1/questions/${questionId}`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"3"');
      if (method === 'HEAD') expect(response.body).toBe('');
      else expect(response.json()).toEqual(question);
    }
    expect(getQuestion).toHaveBeenCalledTimes(2);
    expect(getQuestion).toHaveBeenLastCalledWith(
      pool,
      actor,
      questionId,
      'read',
    );
  });

  it('selects eligible recipients under project write access and passes bounded pagination', async () => {
    const page = {
      recipients: [question.addressee],
      returned: 1,
      next_cursor: 'YQ',
    };
    vi.mocked(listQuestionRecipients).mockResolvedValueOnce(page);
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/question-recipients?limit=1&cursor=Yg`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(page);
    expect(authorizeProject).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      projectId,
      'write',
    );
    expect(listQuestionRecipients).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      projectId,
      { limit: 1, cursor: 'Yg' },
    );
  });

  it('shares the inbox read policy across GET and HEAD and respects the domain owner guard', async () => {
    const url = `/api/v1/projects/${projectId}/inbox-preview`;
    for (const method of ['GET', 'HEAD'] as const) {
      vi.mocked(listInboxPreview).mockRejectedValueOnce(
        new DomainError('forbidden'),
      );
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(403);
      if (method === 'HEAD') expect(response.body).toBe('');
    }
    expect(authorizeProject).toHaveBeenCalledTimes(2);
    expect(authorizeProject).toHaveBeenLastCalledWith(
      pool,
      actor,
      projectId,
      'read',
    );
    expect(listInboxPreview).toHaveBeenCalledTimes(2);
    expect(listInboxPreview).toHaveBeenLastCalledWith(pool, actor, projectId, {
      limit: 25,
    });
  });

  it('rejects caller-supplied inbox recipients and denies an inaccessible project before reading', async () => {
    const url = `/api/v1/projects/${projectId}/inbox-preview`;
    expect(
      (await app.inject({ url: `${url}?recipient_id=${principalId}` }))
        .statusCode,
    ).toBe(400);
    vi.mocked(authorizeProject).mockRejectedValueOnce(
      new DomainError('not_found'),
    );
    expect((await app.inject({ url })).statusCode).toBe(404);
    expect(listInboxPreview).not.toHaveBeenCalled();
  });

  it.each([
    [`questions/${questionId}/answers`, listQuestionAnswers, questionId],
    [`questions/${questionId}/history`, listQuestionHistory, questionId],
    [`tasks/${taskId}/progress`, listTaskProgress, taskId],
  ] as const)(
    'passes bounded pagination for %s to the authorised detail query',
    async (path, command, id) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/${path}?limit=2&cursor=YWJj`,
      });
      expect(response.statusCode).toBe(200);
      expect(command).toHaveBeenCalledExactlyOnceWith(pool, actor, id, {
        limit: 2,
        cursor: 'YWJj',
      });
    },
  );

  it.each([
    [
      `projects/${projectId}/questions`,
      { addressee_id: addresseeId, text: 'Question', blocking: true },
    ],
    [
      `projects/${projectId}/questions`,
      { addressee_id: addresseeId, text: 'Question', task_id: taskId },
    ],
    [
      `tasks/${taskId}/questions`,
      { addressee_id: addresseeId, text: 'Question', generation },
    ],
    [
      `tasks/${taskId}/questions`,
      {
        addressee_id: addresseeId,
        text: 'Question',
        requester_id: principalId,
      },
    ],
    [
      `tasks/${taskId}/questions`,
      {
        addressee_id: addresseeId,
        text: 'Question',
        choices: ['same', 'same'],
      },
    ],
    [`questions/${questionId}/answers`, {}],
    [`questions/${questionId}/answers`, { answer: ' \n\t' }],
    [`questions/${questionId}/answers`, { choice: 20 }],
    [`questions/${questionId}/answers`, { answer: 'Answer', revision: 2 }],
    [`questions/${questionId}/withdraw`, { reason: '' }],
    [`questions/${questionId}/reopen`, { reason: 'Reason', state: 'answered' }],
    [
      `questions/${questionId}/reassign`,
      { addressee_id: 'other', reason: 'Reason' },
    ],
    [`tasks/${taskId}/results`, { generation, result: '' }],
    [`tasks/${taskId}/results`, { generation: 'old', result: 'Result' }],
    [`tasks/${taskId}/results`, { generation, result: 'Result\0' }],
    [
      `tasks/${taskId}/results`,
      { generation, result: 'Result', author_id: principalId },
    ],
    [`tasks/${taskId}/handoff`, { generation }],
    [`tasks/${taskId}/handoff`, { generation, note: 'Note', release: 'false' }],
    [`tasks/${taskId}/handoff`, { generation, note: '\ud800' }],
  ])(
    'rejects managed, malformed or empty input for %s %#',
    async (path, body) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/${path}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('validation_failed');
      for (const command of writes) expect(command).not.toHaveBeenCalled();
    },
  );

  it.each(questionActions)(
    'requires strong question versions and valid idempotency keys for $action',
    async ({ action, command, body }) => {
      const url = `/api/v1/questions/${questionId}/${action}`;
      for (const version of [
        undefined,
        '3',
        'W/"3"',
        '*',
        '"0"',
        '"3","4"',
        '"2147483648"',
      ]) {
        const response = await app.inject({
          method: 'POST',
          url,
          payload: body,
          headers: {
            'idempotency-key': key,
            ...(version === undefined ? {} : { 'if-match': version }),
          },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('conflict_stale_version');
      }
      for (const badKey of [
        undefined,
        'short',
        'invalid/key',
        'x'.repeat(129),
      ]) {
        const response = await app.inject({
          method: 'POST',
          url,
          payload: body,
          headers: {
            'if-match': '"3"',
            ...(badKey === undefined ? {} : { 'idempotency-key': badKey }),
          },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe('validation_failed');
      }
      expect(command).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      `projects/${projectId}/questions`,
      { addressee_id: addresseeId, text: 'Question' },
      undefined,
    ],
    [
      `tasks/${taskId}/questions`,
      { addressee_id: addresseeId, text: 'Question' },
      '"7"',
    ],
    [`tasks/${taskId}/results`, { generation, result: 'Result' }, '"7"'],
    [`tasks/${taskId}/handoff`, { generation, note: 'Note' }, '"7"'],
  ] as const)(
    'requires a creation/progress key for %s',
    async (path, payload, version) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/${path}`,
        payload,
        headers: version === undefined ? {} : { 'if-match': version },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('validation_failed');
      for (const command of writes) expect(command).not.toHaveBeenCalled();
    },
  );

  it.each(['forbidden', 'not_found', 'unauthenticated'] as const)(
    'keeps current question access %s before commands and private details',
    async (code) => {
      vi.mocked(getQuestion).mockRejectedValue(new DomainError(code));
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/questions/${questionId}/answers`,
        headers,
        payload: { answer: 'Answer' },
      });
      expect(response.statusCode).toBe(
        code === 'forbidden' ? 403 : code === 'not_found' ? 404 : 401,
      );
      expect(response.json().error.code).toBe(code);
      expect(response.body).not.toContain(question.text);
      expect(answerQuestion).not.toHaveBeenCalled();
    },
  );

  it.each([
    'blocked_question',
    'claim_invalid_generation',
    'conflict_stale_version',
    'project_archived',
    'idempotency_conflict',
  ] as const)(
    'maps current domain %s to409 without bypassing the execution fence',
    async (code) => {
      vi.mocked(handoffTask).mockRejectedValue(new DomainError(code));
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/handoff`,
        headers: taskHeaders,
        payload: { generation, note: 'Note' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe(code);
    },
  );

  it('maps addressed/requester authority denial to403 after current scoped precheck', async () => {
    vi.mocked(answerQuestion).mockRejectedValue(new DomainError('forbidden'));
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/questions/${questionId}/answers`,
      headers,
      payload: { answer: 'Answer' },
    });
    expect(response.statusCode).toBe(403);
    expect(getQuestion).toHaveBeenCalledExactlyOnceWith(
      pool,
      actor,
      questionId,
      'write',
    );
    expect(answerQuestion).toHaveBeenCalledOnce();
  });

  it.each<{ path: string; payload: Record<string, unknown> }>([
    {
      path: `projects/${projectId}/questions`,
      payload: { addressee_id: addresseeId, text: 'Question' },
    },
    {
      path: `tasks/${taskId}/questions`,
      payload: { addressee_id: addresseeId, text: 'Question' },
    },
    ...questionActions.map((x) => ({
      path: `questions/${questionId}/${x.action}`,
      payload: x.body,
    })),
    ...progressActions.map((x) => ({
      path: `tasks/${taskId}/${x.action}`,
      payload: x.body,
    })),
  ])(
    'keeps authentication and cookie CSRF ahead of $path',
    async ({ path, payload }) => {
      const options: InjectOptions = {
        method: 'POST',
        url: `/api/v1/${path}`,
        headers,
        payload,
      };
      vi.mocked(authenticateRequest).mockRejectedValueOnce(
        new AuthHttpError(401, 'unauthenticated', 'Authentication required.'),
      );
      expect((await app.inject(options)).statusCode).toBe(401);
      expect(getQuestion).not.toHaveBeenCalled();
      expect(getTask).not.toHaveBeenCalled();
      expect(authorizeProject).not.toHaveBeenCalled();
      vi.mocked(authenticateRequest).mockImplementationOnce(async (request) => {
        request.authIdentity = identity;
        request.authActor = actor;
        request.authMethod = 'session';
        return identity;
      });
      const response = await app.inject(options);
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('forbidden');
      expect(getQuestion).not.toHaveBeenCalled();
      expect(getTask).not.toHaveBeenCalled();
      expect(authorizeProject).not.toHaveBeenCalled();
      for (const command of writes) expect(command).not.toHaveBeenCalled();
    },
  );

  it('rejects malformed selectors/query/JSON and oversized bodies without exposing submitted content', async () => {
    for (const options of [
      { method: 'GET', url: '/api/v1/questions/not-a-uuid' },
      {
        method: 'GET',
        url: `/api/v1/projects/${projectId}/questions?state=done`,
      },
      {
        method: 'GET',
        url: `/api/v1/questions/${questionId}/answers?limit=101`,
      },
      { method: 'GET', url: `/api/v1/tasks/${taskId}/progress?unknown=true` },
      {
        method: 'POST',
        url: `/api/v1/questions/${questionId}/answers`,
        payload: '{',
      },
      {
        method: 'POST',
        url: `/api/v1/questions/${questionId}/answers`,
        payload: JSON.stringify({ answer: 'x'.repeat(262_144) }),
      },
    ] as const) {
      const response = await app.inject({
        ...options,
        headers: { ...headers, 'content-type': 'application/json' },
      });
      expect([400, 413]).toContain(response.statusCode);
      expect(response.json().error.code).toBe('validation_failed');
      expect(response.body).not.toContain('x'.repeat(100));
    }
    for (const command of writes) expect(command).not.toHaveBeenCalled();
  });
});
