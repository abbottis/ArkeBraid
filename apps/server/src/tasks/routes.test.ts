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
import { taskSchema } from '@arkebraid/contracts';
import {
  addTaskDependency,
  cancelTask,
  claimTask,
  clearTaskManualBlocker,
  completeTask,
  DomainError,
  getTask,
  listTaskActivity,
  listTaskDependencies,
  moveTask,
  recoverTask,
  releaseTask,
  removeTaskDependency,
  reopenTask,
  setTaskManualBlocker,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { AuthHttpError } from '../auth/errors.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  addTaskDependency: vi.fn(),
  claimTask: vi.fn(),
  clearTaskManualBlocker: vi.fn(),
  releaseTask: vi.fn(),
  completeTask: vi.fn(),
  recoverTask: vi.fn(),
  moveTask: vi.fn(),
  cancelTask: vi.fn(),
  reopenTask: vi.fn(),
  removeTaskDependency: vi.fn(),
  setTaskManualBlocker: vi.fn(),
  getTask: vi.fn(),
  listTaskActivity: vi.fn(),
  listTaskDependencies: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const generation = '00000000-0000-4000-8000-000000000005';
const parentId = '00000000-0000-4000-8000-000000000007';
const origin = 'https://api.example.test';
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
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Fixture task',
  description: '',
  acceptance_criteria: '',
  lifecycle: 'open',
  assignee_id: principalId,
  assignee: { id: principalId, kind: 'agent', display_name: 'Fixture agent' },
  pull_enabled: false,
  priority: 'normal',
  position: 1,
  due_date: null,
  version: 1,
  created_by_id: principalId,
  trashed_at: null,
  trashed_by_id: null,
  created_at: '2026-11-15T00:00:00.000Z',
  updated_at: '2026-11-15T00:00:00.000Z',
});
// Only the existing HTTP rate limiter touches this pool; execution is a domain boundary.
const query = vi.fn(async () => ({
  rows: [{ current: 1, ttl: 60_000 }],
  rowCount: 1,
}));
const pool = { query } as unknown as Database['pool'];
const headers = {
  'if-match': '"1"',
  'idempotency-key': 'execution-fixture-001',
};
const dependencyIntent = {
  prerequisite_task_id: parentId,
  prerequisite_version: 3,
};
const blockerIntent = { reason: '  En attente e\u0301\r\n💡  ' };
const cases = [
  { method: 'POST', action: 'claim', command: claimTask, body: {}, parsed: {} },
  {
    method: 'POST',
    action: 'release',
    command: releaseTask,
    body: { generation },
    parsed: { generation },
  },
  {
    method: 'POST',
    action: 'complete',
    command: completeTask,
    body: { mode: 'claimed', generation },
    parsed: { mode: 'claimed', generation, result: '' },
  },
  {
    method: 'POST',
    action: 'recover',
    command: recoverTask,
    body: { action: 'start', generation: null, reason: 'Owner intervention' },
    parsed: { action: 'start', generation: null, reason: 'Owner intervention' },
  },
  {
    method: 'POST',
    action: 'move',
    command: moveTask,
    body: { parent_id: parentId, parent_version: 3, position: 0 },
    parsed: { parent_id: parentId, parent_version: 3, position: 0 },
  },
  { method: 'POST', action: 'cancel', command: cancelTask, body: {} },
  { method: 'POST', action: 'reopen', command: reopenTask, body: {} },
  {
    method: 'POST',
    action: 'dependencies',
    command: addTaskDependency,
    body: dependencyIntent,
    parsed: dependencyIntent,
  },
  {
    method: 'DELETE',
    action: 'dependencies',
    command: removeTaskDependency,
    body: dependencyIntent,
    parsed: dependencyIntent,
  },
  {
    method: 'PUT',
    action: 'blocker',
    command: setTaskManualBlocker,
    body: blockerIntent,
    parsed: blockerIntent,
  },
  {
    method: 'DELETE',
    action: 'blocker',
    command: clearTaskManualBlocker,
    body: {},
  },
] as const;

describe('execution HTTP integration', () => {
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
    vi.mocked(getTask).mockResolvedValue(task);
    vi.mocked(listTaskActivity).mockResolvedValue({
      activity: [],
      returned: 0,
      next_cursor: null,
    });
    vi.mocked(listTaskDependencies).mockResolvedValue({
      items: [],
      returned: 0,
      next_cursor: null,
    });
    for (const { command } of cases)
      vi.mocked(command).mockResolvedValue({
        value: { ...task, version: 2 },
        replayed: false,
      });
  });

  it.each(cases)(
    'delegates $method $action parsed intent with current write access',
    async (entry) => {
      const { method, action, command, body } = entry;
      const response = await app.inject({
        method,
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"2"');
      expect(response.headers['idempotency-replayed']).toBe('false');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual({ ...task, version: 2 });
      expect(authenticateRequest).toHaveBeenCalledOnce();
      expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
      expect(command).toHaveBeenCalledExactlyOnceWith(
        pool,
        actor,
        taskId,
        1,
        headers['idempotency-key'],
        ...('parsed' in entry ? [entry.parsed] : []),
      );
    },
  );

  it('delegates typed dependency queries with current read access', async () => {
    const url = `/api/v1/tasks/${taskId}/dependencies`;
    for (const [query, expected] of [
      ['', { direction: 'prerequisites', limit: 25 }],
      [
        '?direction=dependents&limit=2&cursor=abc_2',
        { direction: 'dependents', limit: 2, cursor: 'abc_2' },
      ],
    ]) {
      const response = await app.inject({ method: 'GET', url: url + query });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual({
        items: [],
        returned: 0,
        next_cursor: null,
      });
      expect(getTask).toHaveBeenLastCalledWith(pool, actor, taskId, 'read');
      expect(listTaskDependencies).toHaveBeenLastCalledWith(
        pool,
        actor,
        taskId,
        expected,
      );
    }
    const invalid = await app.inject({
      method: 'GET',
      url: url + '?direction=all',
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('validation_failed');
    vi.mocked(getTask).mockRejectedValueOnce(new DomainError('not_found'));
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    expect(listTaskDependencies).toHaveBeenCalledTimes(2);
  });

  it('reads task activity under read scope, rejects invalid queries and acknowledges handoffs on claim', async () => {
    const url = `/api/v1/tasks/${taskId}/activity`;
    const activity = {
      id: '00000000-0000-4000-8000-000000000100',
      project_id: projectId,
      event: 'task_created',
      subject_id: taskId,
      subject_kind: 'task',
      actor: null,
      created_at: '2026-11-15T00:00:00.001Z',
    } as const;
    vi.mocked(listTaskActivity).mockResolvedValueOnce({
      activity: [activity],
      returned: 1,
      next_cursor: 'YQ',
    });

    const first = await app.inject({ method: 'GET', url });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json()).toEqual({
      activity: [activity],
      returned: 1,
      next_cursor: 'YQ',
    });
    expect(getTask).toHaveBeenLastCalledWith(pool, actor, taskId, 'read');

    const second = await app.inject({
      method: 'GET',
      url: `${url}?limit=2&cursor=Yg`,
    });
    expect(second.statusCode).toBe(200);
    expect(listTaskActivity).toHaveBeenLastCalledWith(pool, actor, taskId, {
      limit: 2,
      cursor: 'Yg',
    });

    const invalid = await app.inject({
      method: 'GET',
      url: `${url}?direction=all`,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('validation_failed');
    expect(listTaskActivity).toHaveBeenCalledTimes(2);

    const acknowledgedHandoffId = '00000000-0000-4000-8000-000000000101';
    const claim = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers,
      payload: { acknowledged_handoff_id: acknowledgedHandoffId },
    });
    expect(claim.statusCode).toBe(200);
    expect(claimTask).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      1,
      headers['idempotency-key'],
      { acknowledged_handoff_id: acknowledgedHandoffId },
    );
  });

  it('normalizes omitted claim body and a strict empty object to the same intent', async () => {
    for (const payload of [undefined, {}]) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/claim`,
        headers,
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode).toBe(200);
      expect(claimTask).toHaveBeenLastCalledWith(
        pool,
        actor,
        taskId,
        1,
        headers['idempotency-key'],
        {},
      );
    }
  });

  it.each(cases)(
    'preserves $method $action historical result before current task checks',
    async ({ method, action, command, body }) => {
      const later = {
        ...task,
        version: 99,
        lifecycle: 'in_progress' as const,
        active_claim: {
          generation: '00000000-0000-4000-8000-000000000099',
          principal_id: principalId,
          principal: {
            id: principalId,
            kind: 'agent' as const,
            display_name: 'Fixture agent',
          },
          acquired_at: '2026-11-15T00:30:00.000Z',
          last_progress_at: null,
          acknowledged_handoff_id: null,
        },
      };
      vi.mocked(getTask).mockResolvedValue(later);
      vi.mocked(command).mockResolvedValue({
        value: { ...task, version: 2 },
        replayed: true,
      });
      const response = await app.inject({
        method,
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toBe('"2"');
      expect(response.headers['idempotency-replayed']).toBe('true');
      expect(response.json()).toEqual({ ...task, version: 2 });
      expect(command).toHaveBeenCalledOnce();
    },
  );

  it.each(cases)(
    'rejects $method $action invalid strong versions and keys before domain writes',
    async ({ method, action, command, body }) => {
      for (const version of [
        undefined,
        '1',
        '*',
        'W/"1"',
        '"0"',
        '"1", "2"',
        '"2147483648"',
      ]) {
        const response = await app.inject({
          method,
          url: `/api/v1/tasks/${taskId}/${action}`,
          headers: {
            'idempotency-key': headers['idempotency-key'],
            ...(version === undefined ? {} : { 'if-match': version }),
          },
          payload: body,
        });
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('conflict_stale_version');
      }
      for (const key of [undefined, 'short', 'invalid/key', 'a'.repeat(129)]) {
        const response = await app.inject({
          method,
          url: `/api/v1/tasks/${taskId}/${action}`,
          headers: {
            'if-match': '"1"',
            ...(key === undefined ? {} : { 'idempotency-key': key }),
          },
          payload: body,
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe('validation_failed');
      }
      expect(command).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['claim', null],
    ['claim', []],
    ['claim', { generation }],
    ['claim', { actor_id: principalId }],
    ['release', undefined],
    ['release', {}],
    ['release', { generation: null }],
    ['release', { generation: 'old-generation' }],
    ['release', { generation, lifecycle: 'open' }],
    ['complete', undefined],
    ['complete', { mode: 'claimed' }],
    ['complete', { mode: 'claimed', generation: 'old-generation' }],
    ['complete', { mode: 'quick', generation }],
    ['complete', { mode: 'grouping', generation }],
    ['complete', { mode: 'quick', result: 'invalid\0text' }],
    ['complete', { mode: 'quick', result: 'x'.repeat(20_001) }],
    ['move', undefined],
    ['move', { parent_id: parentId }],
    ['move', { parent_id: null, parent_version: 3 }],
    ['move', { parent_id: parentId, parent_version: 0 }],
    ['move', { parent_id: null, project_id: projectId }],
    ['cancel', { generation }],
    ['reopen', { lifecycle: 'open' }],
    ['recover', undefined],
    ['recover', { action: 'start', reason: 'Owner intervention' }],
    [
      'recover',
      { action: 'release', generation: null, reason: 'Owner intervention' },
    ],
    ['recover', { action: 'start', generation: null, reason: ' \n\t' }],
    [
      'recover',
      { action: 'start', generation: null, reason: 'x'.repeat(1001) },
    ],
    [
      'recover',
      {
        action: 'start',
        generation: null,
        reason: 'Owner intervention',
        actor_id: principalId,
      },
    ],
    [
      'recover',
      {
        action: 'complete',
        generation: null,
        reason: 'Owner intervention',
        result: '\ud800',
      },
    ],
  ])('rejects strict %s input %#', async (action, payload) => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/${String(action)}`,
      headers,
      ...(payload === undefined
        ? {}
        : {
            payload: JSON.stringify(payload),
            headers: { ...headers, 'content-type': 'application/json' },
          }),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_failed');
    for (const { command } of cases) expect(command).not.toHaveBeenCalled();
  });

  it('defaults quick, grouping and recovery completion results without adding generations', async () => {
    for (const [action, body, command, parsed] of [
      [
        'complete',
        { mode: 'grouping' },
        completeTask,
        { mode: 'grouping', result: '' },
      ],
      [
        'complete',
        { mode: 'quick' },
        completeTask,
        { mode: 'quick', result: '' },
      ],
      [
        'recover',
        { action: 'complete', generation: null, reason: 'Owner intervention' },
        recoverTask,
        {
          action: 'complete',
          generation: null,
          reason: 'Owner intervention',
          result: '',
        },
      ],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(command).toHaveBeenCalledWith(
        pool,
        actor,
        taskId,
        1,
        headers['idempotency-key'],
        parsed,
      );
    }
  });

  it.each([
    ['POST', 'dependencies', undefined, addTaskDependency],
    [
      'POST',
      'dependencies',
      { prerequisite_task_id: parentId },
      addTaskDependency,
    ],
    ['DELETE', 'dependencies', {}, removeTaskDependency],
    ['PUT', 'blocker', { reason: '  \t' }, setTaskManualBlocker],
    [
      'PUT',
      'blocker',
      { ...blockerIntent, set_by_id: principalId },
      setTaskManualBlocker,
    ],
    ['DELETE', 'blocker', blockerIntent, clearTaskManualBlocker],
  ] as const)(
    'rejects invalid %s %s bodies before domain writes',
    async (method, action, payload, command) => {
      const response = await app.inject({
        method,
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('validation_failed');
      expect(command).not.toHaveBeenCalled();
    },
  );

  it('preserves authored result and recovery reason whitespace and Unicode', async () => {
    const result = '  Résultat e\u0301\n\t💡  ';
    const reason = '  Owner intervention\n\tÜbernahme  ';
    for (const [action, command, body] of [
      ['complete', completeTask, { mode: 'claimed', generation, result }],
      [
        'recover',
        recoverTask,
        { action: 'complete', generation: null, reason, result },
      ],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(command).toHaveBeenCalledWith(
        pool,
        actor,
        taskId,
        1,
        headers['idempotency-key'],
        body,
      );
    }
  });

  it.each([
    'project_paused',
    'conflict_existing_claim',
    'conflict_foreign_claim',
    'claim_required',
    'claim_invalid_generation',
    'conflict_stale_version',
    'idempotency_conflict',
    'task_grouping',
    'conflict_open_children',
    'conflict_hierarchy',
    'blocked_prerequisite',
    'blocked_manual',
    'conflict_dependency_cycle',
    'conflict_dependency_exists',
    'conflict_cross_project_dependency',
  ] as const)(
    'maps domain %s to the stable 409 error envelope',
    async (code) => {
      vi.mocked(completeTask).mockRejectedValue(new DomainError(code));
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/complete`,
        headers,
        payload: { mode: 'claimed', generation },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: {
          code,
          message: expect.any(String),
          request_id: expect.any(String),
        },
      });
    },
  );

  it.each(['recover', 'complete'] as const)(
    'delegates agent %s authority and maps domain denial to 403',
    async (action) => {
      const selected = cases.find((entry) => entry.action === action)!;
      vi.mocked(selected.command).mockRejectedValue(
        new DomainError('forbidden'),
      );
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: action === 'complete' ? { mode: 'quick' } : selected.body,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('forbidden');
      expect(selected.command).toHaveBeenCalledOnce();
    },
  );

  it.each(cases)(
    'keeps current credentials, write scope and CSRF ahead of $method $action',
    async ({ method, action, command, body }) => {
      const options: InjectOptions = {
        method,
        url: `/api/v1/tasks/${taskId}/${action}`,
        headers,
        payload: body,
      };
      vi.mocked(authenticateRequest).mockRejectedValueOnce(
        new AuthHttpError(401, 'unauthenticated', 'Authentication required.'),
      );
      expect((await app.inject(options)).statusCode).toBe(401);
      expect(getTask).not.toHaveBeenCalled();

      for (const code of ['not_found', 'forbidden'] as const) {
        vi.mocked(getTask).mockRejectedValueOnce(new DomainError(code));
        const denied = await app.inject(options);
        expect(denied.statusCode).toBe(code === 'not_found' ? 404 : 403);
        expect(denied.json().error.code).toBe(code);
      }
      vi.mocked(getTask).mockClear();
      vi.mocked(authenticateRequest).mockImplementationOnce(async (request) => {
        request.authIdentity = identity;
        request.authActor = actor;
        request.authMethod = 'session';
        return identity;
      });
      const csrf = await app.inject(options);
      expect(csrf.statusCode).toBe(403);
      expect(csrf.json().error.code).toBe('forbidden');
      expect(getTask).not.toHaveBeenCalled();
      expect(command).not.toHaveBeenCalled();
    },
  );

  it('keeps malformed JSON, route size limits and selectors in the error contract', async () => {
    for (const options of [
      { url: `/api/v1/tasks/${taskId}/claim`, payload: '{' },
      {
        url: `/api/v1/tasks/${taskId}/claim`,
        payload: JSON.stringify({ value: 'x'.repeat(4096) }),
      },
      { url: '/api/v1/tasks/not-a-uuid/claim', payload: '{}' },
    ]) {
      const response = await app.inject({
        method: 'POST',
        ...options,
        headers: { ...headers, 'content-type': 'application/json' },
      });
      expect([400, 413]).toContain(response.statusCode);
      expect(response.json().error.code).toBe('validation_failed');
    }
    expect(claimTask).not.toHaveBeenCalled();
  });
});
