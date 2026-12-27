import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  type ApiClient,
  type RequestOptions,
} from './client.js';
import { registerArkeBraidResources, registerArkeBraidTools } from './tools.js';

const projectId = '10000000-0000-4000-8000-000000000001';
const actorId = '10000000-0000-4000-8000-000000000002';
const taskId = '10000000-0000-4000-8000-000000000003';
const questionId = '10000000-0000-4000-8000-000000000004';
const ideaId = '10000000-0000-4000-8000-00000000000a';
const prerequisiteId = '10000000-0000-4000-8000-00000000000b';
const labelId = '10000000-0000-4000-8000-00000000000d';
const linkId = '10000000-0000-4000-8000-00000000000e';
const decisionId = '10000000-0000-4000-8000-00000000000f';
const ownerId = '10000000-0000-4000-8000-000000000005';
const workspaceId = '10000000-0000-4000-8000-000000000006';
const generation = '10000000-0000-4000-8000-000000000007';
const version = 5;
const key = 'fixture-original-key';
const instant = '2026-11-17T18:00:00.000Z';
const fullAnswer = '💡'.repeat(601);

const project = {
  id: projectId,
  workspace_id: workspaceId,
  name: 'Test project',
  description: '',
  objective: 'Verify adapter routing',
  working_rules: 'No external writes',
  readiness_policy: {
    mode: 'advisory',
    require_description: true,
    require_acceptance_criteria: false,
  },
  status: 'active',
  version: 1,
  created_at: instant,
  updated_at: instant,
} as const;
const principal = {
  id: actorId,
  kind: 'agent',
  display_name: 'Test agent',
} as const;
const task = {
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Verify a task',
  description: 'Hidden in summary but available in full detail',
  acceptance_criteria: '',
  lifecycle: 'in_progress',
  assignee_id: actorId,
  assignee: principal,
  pull_enabled: false,
  priority: 'normal',
  position: 1,
  due_date: null,
  version,
  created_by_id: ownerId,
  trashed_at: null,
  trashed_by_id: null,
  created_at: instant,
  updated_at: instant,
  active_claim: {
    generation,
    principal_id: actorId,
    principal,
    acquired_at: instant,
    last_progress_at: null,
    acknowledged_handoff_id: null,
  },
  completion: null,
  blocking_question_count: 0,
  external_link_count: 0,
  readiness: { ready_for_handoff: true, policy_mode: 'advisory', missing: [] },
} as const;
const question = {
  id: questionId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  requester_id: actorId,
  requester: principal,
  addressee_id: ownerId,
  addressee: { id: ownerId, kind: 'human', display_name: 'Test owner' },
  text: 'The question?',
  choices: [],
  blocking: true,
  state: 'answered',
  version: 3,
  answer_revision: 2,
  current_answer: {
    id: '10000000-0000-4000-8000-000000000008',
    question_id: questionId,
    revision: 2,
    question_version: 3,
    author_id: ownerId,
    answer: fullAnswer,
    choice: null,
    choice_text: null,
    created_at: instant,
  },
  created_at: instant,
  updated_at: instant,
} as const;
const progress = {
  id: '10000000-0000-4000-8000-000000000009',
  task_id: taskId,
  generation,
  author_id: actorId,
  kind: 'handoff',
  note: 'Fixture progress',
  question_id: questionId,
  released: true,
  created_at: instant,
} as const;
const questionPage = {
  questions: [question],
  returned: 1,
  next_cursor: 'more-questions',
};
const idea = {
  id: ideaId,
  workspace_id: workspaceId,
  project_id: projectId,
  title: 'Verify an idea',
  description: '',
  created_by_id: actorId,
  version: 1,
  created_at: instant,
  updated_at: instant,
  converted_at: null,
  converted_by_id: null,
  converted_task_id: null,
  trashed_at: null,
  trashed_by_id: null,
} as const;
const label = {
  id: labelId,
  workspace_id: workspaceId,
  project_id: projectId,
  name: 'Bug',
  color: 'red',
  description: 'Something is broken',
  version: 1,
  created_at: instant,
  updated_at: instant,
} as const;
const link = {
  id: linkId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  progress_id: null,
  provider: 'github',
  kind: 'pull_request',
  repo_owner: 'acme',
  repo_name: 'api',
  external_ref: '123',
  url: 'https://github.com/acme/api/pull/123',
  title: 'Fixture link',
  cached_state: 'open',
  cached_synced_at: instant,
  created_by_id: actorId,
  created_at: instant,
} as const;
const artifactReferenceId = '10000000-0000-4000-8000-000000000010';
const artifactReference = {
  id: artifactReferenceId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  progress_id: generation,
  provider: 'github',
  kind: 'ci_run',
  repo_owner: 'acme',
  repo_name: 'api',
  external_ref: '99',
  url: 'https://github.com/acme/api/actions/runs/99',
  title: '',
  label: null,
  source: 'user',
  revision: null,
  commit: null,
  version: null,
  cached_state: null,
  cached_synced_at: null,
  created_by_id: actorId,
  created_at: instant,
} as const;
const submissionId = '10000000-0000-4000-8000-000000000011';
const evidenceId = '10000000-0000-4000-8000-000000000012';
const criterionDigest = 'a'.repeat(64);
const taskSubmission = {
  id: submissionId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  task_version: version,
  submitter_id: actorId,
  criterion_ref: 'acceptance_criteria',
  criterion_version: String(version),
  criterion_digest: criterionDigest,
  criterion_text: 'It works',
  criteria_missing: false,
  result: 'done',
  restored: false,
  created_at: instant,
} as const;
const taskEvidence = {
  id: evidenceId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  provenance: 'self_report',
  artifact_id: artifactReferenceId,
  author_id: actorId,
  subject_id: null,
  evidence_id: null,
  submission_id: null,
  progress_id: null,
  task_version: version,
  artifact: {
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'acme',
    repo_name: 'api',
    external_ref: '99',
    url: 'https://github.com/acme/api/actions/runs/99',
    revision: null,
    commit: null,
    observed_state: null,
  },
  criterion_ref: 'acceptance_criteria',
  criterion_version: String(version),
  criterion_digest: criterionDigest,
  criterion_text: 'It works',
  criteria_missing: false,
  verdict: 'satisfied',
  restored: false,
  created_at: instant,
} as const;
const decision = {
  id: decisionId,
  workspace_id: workspaceId,
  project_id: projectId,
  revision: 1,
  state: 'proposed',
  title: 'Use the shared decision record',
  body: '',
  origin: {
    origin_kind: 'prose',
    origin_question_id: null,
    origin_answer_revision: null,
  },
  predecessor_id: null,
  successor_id: null,
  version: 3,
  created_by_id: actorId,
  created_by: { id: actorId, kind: 'human', display_name: 'Ada' },
  created_at: instant,
  updated_at: instant,
  links: [],
} as const;
const comment = {
  id: '10000000-0000-4000-8000-00000000000c',
  project_id: projectId,
  task_id: taskId,
  question_id: null,
  author_id: actorId,
  author: principal,
  text: 'A comment',
  created_at: instant,
} as const;
const preferences = {
  preferences: {
    locale: 'en',
    theme: 'system',
    timezone: 'UTC',
    version: 2,
    timezone_fallback: false,
  },
} as const;
const viewPreferences = {
  preferences: {
    surface: 'list',
    list_mode: 'tree',
    board_order: 'manual',
    expanded_task_ids: [],
    version: 0,
  },
} as const;
const contextTask = {
  ...task,
  description_truncated: false,
  acceptance_criteria_truncated: false,
  detail: `/api/v1/tasks/${taskId}`,
} as const;
const contextReadyTask = {
  ...contextTask,
  selection_reason: 'assigned_resume',
} as const;
const contextQuestion = {
  id: question.id,
  version: question.version,
  task_id: question.task_id,
  requester: question.requester,
  addressee: question.addressee,
  text: question.text,
  text_truncated: false,
  blocking: question.blocking,
  state: question.state,
  answer_revision: question.answer_revision,
  current_answer: {
    revision: 2,
    question_version: 3,
    author_id: ownerId,
    answer: fullAnswer,
    truncated: true,
    choice: null,
    choice_text: null,
    created_at: instant,
    detail: `/api/v1/questions/${questionId}`,
  },
  detail: `/api/v1/questions/${questionId}`,
} as const;
const contextHandoff = {
  ...progress,
  note_truncated: false,
  task: {
    id: taskId,
    number: 1,
    title: 'Verify a task',
    lifecycle: 'in_progress',
    version,
    trashed: false,
    detail: `/api/v1/tasks/${taskId}`,
  },
} as const;
const contextSection = (
  section: string,
  returned: number,
  next_cursor: string | null,
) => ({
  section,
  limit: 1,
  returned,
  total: returned,
  truncated: next_cursor !== null,
  next_cursor,
});
const contextFixture = {
  identity: {
    principal: { ...principal, workspace_id: workspaceId },
    access: { level: 'write', pull_enabled: false },
  },
  project: { ...project, detail: `/api/v1/projects/${projectId}` },
  assigned_work: {
    limit: 1,
    returned: 1,
    total: 1,
    truncated: true,
    next_cursor: 'more-assigned',
    continuation: {
      path: '/api/v1/tasks',
      query: {
        project_id: projectId,
        limit: 1,
        assignee_id: actorId,
        trashed: 'false',
        cursor: 'more-assigned',
      },
    },
    items: [contextTask],
  },
  ready_work: {
    status: 'available',
    scope: 'eligible_flat_leaf',
    limit: 1,
    returned: 1,
    total: 1,
    truncated: true,
    next_cursor: 'more-ready',
    continuation: {
      path: '/api/v1/tasks/ready',
      query: { project_id: projectId, limit: 1, cursor: 'more-ready' },
    },
    items: [contextReadyTask],
  },
  addressed_questions: {
    limit: 1,
    returned: 0,
    total: 0,
    truncated: false,
    next_cursor: null,
    continuation: null,
    items: [],
  },
  requested_questions: {
    limit: 1,
    returned: 1,
    total: 1,
    truncated: true,
    next_cursor: 'more-questions',
    continuation: {
      path: `/api/v1/projects/${projectId}/questions`,
      query: {
        project_id: projectId,
        limit: 1,
        requester_id: 'me',
        cursor: 'more-questions',
      },
    },
    items: [contextQuestion],
  },
  recent_handoffs: {
    limit: 1,
    returned: 1,
    total: 1,
    truncated: true,
    next_cursor: 'more-handoffs',
    continuation: {
      path: `/api/v1/projects/${projectId}/context`,
      query: {
        project_id: projectId,
        limit: 1,
        handoff_cursor: 'more-handoffs',
      },
    },
    items: [contextHandoff],
  },
  prerequisites_blockers: {
    limit: 1,
    returned: 0,
    total: 0,
    truncated: false,
    next_cursor: null,
    continuation: null,
    items: [],
  },
  truncation: {
    sections: [
      contextSection('assigned_work', 1, 'more-assigned'),
      contextSection('ready_work', 1, 'more-ready'),
      contextSection('addressed_questions', 0, null),
      contextSection('requested_questions', 1, 'more-questions'),
      contextSection('recent_handoffs', 1, 'more-handoffs'),
      contextSection('prerequisites_blockers', 0, null),
    ],
  },
  freshness: {
    as_of: instant,
    mode: 'repeatable_read_snapshot',
    consistency: 'single_read_transaction',
    read_only: true,
    guarantees: ['all sections share one read transaction snapshot'],
    does_not_guarantee: ['later commits are not reflected'],
  },
} as const;
type Handler = (path: string, options?: RequestOptions) => unknown;
const defaultRoute: Handler = (path, options) => {
  const endpoint = path.split('?')[0];
  if (endpoint === `/projects/${projectId}/context`) return contextFixture;
  if (path === '/me')
    return { principal: { ...principal, workspace_id: workspaceId } };
  if (path === `/projects/${projectId}`) return project;
  if (endpoint === '/tasks/ready')
    return {
      tasks: [{ ...task, selection_reason: 'assigned_resume' }],
      returned: 1,
      next_cursor: 'more-ready',
      scope: 'eligible_flat_leaf',
    };
  if (endpoint === '/tasks' && options?.method !== 'POST')
    return { tasks: [task], returned: 1, next_cursor: 'more-assigned' };
  if (endpoint === `/questions/${questionId}`) return question;
  if (endpoint === `/questions/${questionId}/history`)
    return { history: [], returned: 0, next_cursor: null };
  if (endpoint?.startsWith(`/projects/${projectId}/question-recipients`))
    return { recipients: [principal], returned: 1, next_cursor: null };
  if (endpoint?.endsWith('/history'))
    return { history: [], returned: 0, next_cursor: null };
  if (endpoint === '/search')
    return { items: [], returned: 0, next_cursor: null };
  if (endpoint === '/preferences') return preferences;
  if (endpoint === '/projects')
    return options?.method === 'POST'
      ? project
      : { projects: [project], returned: 1, next_cursor: null };
  if (endpoint === `/projects/${projectId}/view-preferences`)
    return viewPreferences;
  if (endpoint === `/projects/${projectId}/activity`)
    return { activity: [], returned: 0, next_cursor: null };
  if (endpoint === `/tasks/${taskId}/activity`)
    return { activity: [], returned: 0, next_cursor: null };
  if (endpoint === `/projects/${projectId}/ideas`)
    return options?.method === 'POST'
      ? idea
      : { ideas: [idea], returned: 1, next_cursor: null };
  if (endpoint === `/ideas/${ideaId}/restore`) return idea;
  if (endpoint === `/ideas/${ideaId}/convert`) return task;
  if (endpoint === `/ideas/${ideaId}`) return idea;
  if (endpoint === `/projects/${projectId}/labels`)
    return options?.method === 'POST'
      ? label
      : { labels: [label], returned: 1 };
  if (endpoint === `/projects/${projectId}/labels/${labelId}`) return label;
  if (endpoint === `/tasks/${taskId}/labels`) return task;
  if (endpoint === `/tasks/${taskId}/links`)
    return options?.method === 'POST' ? link : { links: [link], returned: 1 };
  if (endpoint === `/tasks/${taskId}/links/${linkId}`) return link;
  if (endpoint === `/tasks/${taskId}/dependencies`)
    return !options || options.method === 'GET'
      ? { items: [], returned: 0, next_cursor: null }
      : task;
  if (endpoint === `/tasks/${taskId}/blocker`) return task;
  if (
    endpoint === `/questions/${questionId}/reopen` ||
    endpoint === `/questions/${questionId}/reassign`
  )
    return { question, task };
  if (
    ['pause', 'resume', 'archive', 'unarchive'].some((action) =>
      endpoint?.endsWith(`/${action}`),
    )
  )
    return project;
  if (endpoint?.endsWith('/comments'))
    return options?.method === 'POST'
      ? comment
      : { comments: [comment], returned: 1, next_cursor: null };
  if (endpoint?.endsWith('/questions'))
    return options?.method === 'POST'
      ? { question, task: endpoint.startsWith('/tasks') ? task : null }
      : questionPage;
  if (endpoint === `/projects/${projectId}/decisions`)
    return options?.method === 'POST'
      ? { decision }
      : { decisions: [decision], returned: 1, next_cursor: null };
  if (endpoint === `/projects/${projectId}/decisions/${decisionId}`)
    return decision;
  if (endpoint?.endsWith('/handoff')) return { task, progress, question };
  return task;
};

const disposables: (Client | McpServer)[] = [];
async function testPair(route: Handler = defaultRoute) {
  const seen = vi.fn(route);
  const api: Pick<ApiClient, 'request'> = {
    async request(path, responseSchema, options) {
      return {
        data: responseSchema.parse(seen(path, options)),
        replayed: options?.idempotencyKey ? true : null,
      };
    },
  };
  const server = new McpServer({ name: 'test-arkebraid', version: '1.0.0' });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  disposables.push(client, server);
  registerArkeBraidTools(server, api);
  registerArkeBraidResources(server, api);
  const [serverTransport, clientTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, seen };
}

afterEach(async () => {
  await Promise.all(disposables.splice(0).map(async (item) => item.close()));
});

describe('P2.5 MCP tool mapping', () => {
  it('lists project tasks with bounded filters and an opaque continuation', async () => {
    const { client, seen } = await testPair();
    const arguments_ = {
      project_id: projectId,
      parent_id: 'root',
      lifecycle: 'open',
      sort: 'manual',
      limit: 1,
      cursor: 'next-page',
    };

    const result = await client.callTool({
      name: 'list_project_tasks',
      arguments: arguments_,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: { tasks: [{ id: taskId }], next_cursor: 'more-assigned' },
    });
    const requested = new URL(
      seen.mock.calls[0]![0],
      'https://api.example.test',
    );
    expect(requested.pathname).toBe('/tasks');
    expect(Object.fromEntries(requested.searchParams)).toEqual({
      ...arguments_,
      limit: '1',
    });
  });

  it('passes the ready task filter through with the documented scope', async () => {
    const { client, seen } = await testPair();
    const result = await client.callTool({
      name: 'list_ready_tasks',
      arguments: { project_id: projectId, limit: 25 },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: {
        tasks: [{ id: taskId, selection_reason: 'assigned_resume' }],
        returned: 1,
        next_cursor: 'more-ready',
        scope: 'eligible_flat_leaf',
      },
    });
    const requested = new URL(
      seen.mock.calls[0]![0],
      'https://api.example.test',
    );
    expect(requested.pathname).toBe('/tasks/ready');
    expect(Object.fromEntries(requested.searchParams)).toEqual({
      project_id: projectId,
      limit: '25',
    });
  });

  it('rejects malformed ready filters through the same strict schema', async () => {
    const { client } = await testPair();
    const result = await client.callTool({
      name: 'list_ready_tasks',
      arguments: { project_id: 'not-a-uuid', limit: 25 },
    });
    expect(result.isError).toBe(true);
  });

  it('passes decision list and detail reads through', async () => {
    const { client, seen } = await testPair();
    const listed = await client.callTool({
      name: 'list_decisions',
      arguments: { project_id: projectId, limit: 5 },
    });
    expect(listed.isError).not.toBe(true);
    expect(listed.structuredContent).toMatchObject({
      data: { decisions: [{ id: decisionId }], returned: 1, next_cursor: null },
    });
    const listedRequest = new URL(
      seen.mock.calls[0]![0],
      'https://api.example.test',
    );
    expect(listedRequest.pathname).toBe(`/projects/${projectId}/decisions`);
    expect(Object.fromEntries(listedRequest.searchParams)).toEqual({
      limit: '5',
    });

    const detail = await client.callTool({
      name: 'get_decision',
      arguments: { project_id: projectId, decision_id: decisionId },
    });
    expect(detail.isError).not.toBe(true);
    expect(detail.structuredContent).toMatchObject({
      data: { id: decisionId },
    });
    const detailRequest = new URL(
      seen.mock.calls[1]![0],
      'https://api.example.test',
    );
    expect(detailRequest.pathname).toBe(
      `/projects/${projectId}/decisions/${decisionId}`,
    );
    expect(detailRequest.searchParams.toString()).toBe('');
  });

  it('proposes a decision as a keyed write', async () => {
    const { client, seen } = await testPair();
    const result = await client.callTool({
      name: 'propose_decision',
      arguments: {
        project_id: projectId,
        title: 'Use the shared decision record',
        body: 'Body',
        idempotency_key: 'decision-key',
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: { id: decisionId, state: 'proposed' },
      replayed: true,
    });
    expect(seen.mock.calls[0]![1]).toMatchObject({
      method: 'POST',
      idempotencyKey: 'decision-key',
    });
  });

  it('forwards a progress-bearing artifact reference add', async () => {
    const route: Handler = (path, options) => {
      if (path.split('?')[0] === `/tasks/${taskId}/references`)
        return artifactReference;
      return defaultRoute(path, options);
    };
    const { client, seen } = await testPair(route);
    const result = await client.callTool({
      name: 'manage_task_reference',
      arguments: {
        task_id: taskId,
        action: 'add',
        expected_version: version,
        idempotency_key: key,
        kind: 'ci_run',
        ref: 'acme/api#99',
        progress_id: generation,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/references`,
      {
        method: 'POST',
        version,
        idempotencyKey: key,
        body: {
          kind: 'ci_run',
          ref: 'acme/api#99',
          progress_id: generation,
        },
      },
    ]);
  });

  it('forwards a minimal artifact reference remove', async () => {
    const route: Handler = (path, options) => {
      if (
        path.split('?')[0] ===
        `/tasks/${taskId}/references/${artifactReferenceId}`
      )
        return artifactReference;
      return defaultRoute(path, options);
    };
    const { client, seen } = await testPair(route);
    const result = await client.callTool({
      name: 'manage_task_reference',
      arguments: {
        task_id: taskId,
        action: 'remove',
        expected_version: version,
        idempotency_key: key,
        reference_id: artifactReferenceId,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/references/${artifactReferenceId}`,
      { method: 'DELETE', version, idempotencyKey: key },
    ]);
  });

  it('records an immutable submission without a task version', async () => {
    const route: Handler = (path, options) => {
      if (path === `/tasks/${taskId}/submissions`) return taskSubmission;
      return defaultRoute(path, options);
    };
    const { client, seen } = await testPair(route);
    const result = await client.callTool({
      name: 'record_task_submission',
      arguments: { task_id: taskId, idempotency_key: key, result: 'done' },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: { id: submissionId },
      replayed: true,
    });
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/submissions`,
      { method: 'POST', idempotencyKey: key, body: { result: 'done' } },
    ]);
    expect(seen.mock.calls[0]![1]).not.toHaveProperty('version');
  });

  it('forwards an exact scoped reference id when recording self-reported evidence', async () => {
    const route: Handler = (path, options) => {
      if (path === `/tasks/${taskId}/evidence`) return taskEvidence;
      return defaultRoute(path, options);
    };
    const { client, seen } = await testPair(route);
    const result = await client.callTool({
      name: 'record_task_evidence',
      arguments: {
        task_id: taskId,
        idempotency_key: key,
        artifact_id: artifactReferenceId,
        verdict: 'satisfied',
      },
    });
    expect(result.isError).not.toBe(true);
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/evidence`,
      {
        method: 'POST',
        idempotencyKey: key,
        body: { artifact_id: artifactReferenceId, verdict: 'satisfied' },
      },
    ]);
  });

  it('forwards an observation selector and lists evidence', async () => {
    const route: Handler = (path, options) => {
      if (path === `/tasks/${taskId}/evidence/observations`)
        return taskEvidence;
      if (path.split('?')[0] === `/tasks/${taskId}/evidence`)
        return { evidence: [taskEvidence] };
      if (path === `/tasks/${taskId}/submissions`)
        return { submissions: [taskSubmission] };
      return defaultRoute(path, options);
    };
    const { client, seen } = await testPair(route);
    const observed = await client.callTool({
      name: 'observe_task_evidence',
      arguments: {
        task_id: taskId,
        idempotency_key: key,
        reference_id: artifactReferenceId,
      },
    });
    expect(observed.isError).not.toBe(true);
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/evidence/observations`,
      {
        method: 'POST',
        idempotencyKey: key,
        body: { reference_id: artifactReferenceId },
      },
    ]);
    const listed = await client.callTool({
      name: 'list_task_evidence',
      arguments: { task_id: taskId, limit: 5 },
    });
    expect(listed.isError).not.toBe(true);
    expect(seen.mock.calls[1]![0]).toBe(`/tasks/${taskId}/evidence?limit=5`);
    const submissions = await client.callTool({
      name: 'list_task_submissions',
      arguments: { task_id: taskId },
    });
    expect(submissions.isError).not.toBe(true);
    expect(seen.mock.calls[2]![0]).toBe(`/tasks/${taskId}/submissions`);
  });

  it('advertises strict tool schemas and distinguishes reads, keyed commands and PATCH', async () => {
    const { client } = await testPair();
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(tools).toHaveLength(83);
    expect(byName.get('list_task_references')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('manage_task_reference')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('list_task_submissions')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('record_task_submission')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('record_task_evidence')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('observe_task_evidence')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('record_task_evidence')?.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: expect.arrayContaining([
        'task_id',
        'idempotency_key',
        'artifact_id',
        'verdict',
      ]),
    });
    expect(byName.get('list_project_references')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(byName.has('recover_task')).toBe(false);
    expect(byName.has('create_project')).toBe(false);
    expect(byName.has('list_notifications')).toBe(false);
    expect(byName.get('complete_grouping_task')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('search_workspace')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('update_project')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(byName.get('add_comment')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(byName.get('get_me')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('handoff')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(byName.get('handoff')?.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: expect.arrayContaining([
        'task_id',
        'expected_version',
        'generation',
        'idempotency_key',
      ]),
    });
    expect(byName.get('update_task')?.annotations?.idempotentHint).toBe(false);
    expect(
      (await client.listResourceTemplates()).resourceTemplates
        .map(({ uriTemplate }) => uriTemplate)
        .sort(),
    ).toEqual([
      'arkebraid://context/summary{?project_id}',
      'arkebraid://question/{id}',
      'arkebraid://task/{id}',
      'arkebraid://task/{id}/review',
    ]);
  });

  it('keeps the caller key, task version and generation on repeated atomic handoffs', async () => {
    const { client, seen } = await testPair();
    const args = {
      task_id: taskId,
      expected_version: version,
      generation,
      idempotency_key: key,
      note: 'Save the current state',
      question: {
        addressee_id: ownerId,
        text: 'Confirm this?',
        blocking: true,
      },
    };
    const first = await client.callTool({ name: 'handoff', arguments: args });
    const second = await client.callTool({ name: 'handoff', arguments: args });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({
      replayed: true,
      data: { progress, question },
    });
    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(seen.mock.calls).toEqual(
      Array.from({ length: 2 }, () => [
        `/tasks/${taskId}/handoff`,
        {
          method: 'POST',
          version,
          idempotencyKey: key,
          body: {
            generation,
            note: 'Save the current state',
            release: true,
            question: {
              addressee_id: ownerId,
              text: 'Confirm this?',
              blocking: true,
              choices: [],
            },
          },
        },
      ]),
    );
  });

  it('routes task and project question creation with the correct condition and rejects ambiguous scope', async () => {
    const { client, seen } = await testPair();
    const base = {
      addressee_id: ownerId,
      text: 'Which release?',
      idempotency_key: key,
    };
    expect(
      (
        await client.callTool({
          name: 'ask_question',
          arguments: {
            ...base,
            task_id: taskId,
            expected_version: version,
            blocking: true,
          },
        })
      ).isError,
    ).not.toBe(true);
    expect(
      (
        await client.callTool({
          name: 'ask_question',
          arguments: { ...base, project_id: projectId },
        })
      ).isError,
    ).not.toBe(true);
    expect(
      (
        await client.callTool({
          name: 'ask_question',
          arguments: {
            ...base,
            project_id: projectId,
            task_id: taskId,
            expected_version: version,
          },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'ask_question',
          arguments: { ...base, project_id: projectId, blocking: true },
        })
      ).isError,
    ).toBe(true);
    expect(seen.mock.calls).toEqual([
      [
        `/tasks/${taskId}/questions`,
        {
          method: 'POST',
          idempotencyKey: key,
          version,
          body: {
            text: base.text,
            addressee_id: ownerId,
            choices: [],
            blocking: true,
          },
        },
      ],
      [
        `/projects/${projectId}/questions`,
        {
          method: 'POST',
          idempotencyKey: key,
          body: {
            text: base.text,
            addressee_id: ownerId,
            choices: [],
            blocking: false,
          },
        },
      ],
    ]);
  });

  it('preserves stable failures and never exposes details of an unexpected exception', async () => {
    const { client } = await testPair((path) => {
      if (path.endsWith('/claim'))
        throw new ApiClientError('conflict_stale_version', 409);
      throw new Error('Secret generated only inside the mock');
    });
    const stale = await client.callTool({
      name: 'start_task',
      arguments: {
        task_id: taskId,
        expected_version: version,
        idempotency_key: key,
      },
    });
    expect(stale).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: 'conflict_stale_version', status: 409 },
      },
    });
    const unknown = await client.callTool({ name: 'get_me' });
    expect(unknown).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'internal_error', status: null } },
    });
    expect(JSON.stringify(unknown)).not.toContain('Secret');
  });

  it('makes bounded current-state reads and links a truncated answer to full detail', async () => {
    const { client, seen } = await testPair();
    const r = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: projectId, limit: 1 },
    });
    expect(r).toMatchObject({
      structuredContent: {
        replayed: null,
        data: {
          consistency: 'single_read_transaction',
          limits: { items_per_section: 1, preview_code_points: 600 },
          assigned_tasks: {
            items: [
              { id: taskId, detail: `arkebraid://task/${taskId}`, version },
            ],
            truncated: true,
            continuation: {
              tool: 'list_assigned_tasks',
              arguments: {
                project_id: projectId,
                limit: 1,
                cursor: 'more-assigned',
              },
            },
          },
          requested_questions: {
            items: [
              {
                id: questionId,
                answer_revision: 2,
                detail: `arkebraid://question/${questionId}`,
                current_answer: {
                  answer: '💡'.repeat(600),
                  truncated: true,
                  revision: 2,
                },
              },
            ],
            continuation: {
              tool: 'list_questions',
              arguments: {
                project_id: projectId,
                requester_id: 'me',
                limit: 1,
                cursor: 'more-questions',
              },
            },
          },
        },
      },
    });
    const expected = [`/projects/${projectId}/context?limit=1`];
    expect(seen.mock.calls.map(([path]) => path)).toEqual(expected);
    const full = await client.readResource({
      uri: `arkebraid://question/${questionId}`,
    });
    expect(full.contents).toEqual([
      {
        uri: `arkebraid://question/${questionId}`,
        mimeType: 'application/json',
        text: JSON.stringify(question),
      },
    ]);
    const context = await client.readResource({
      uri: `arkebraid://context/summary?project_id=${projectId}`,
    });
    expect(context.contents[0]).toMatchObject({
      mimeType: 'application/json',
      text: expect.stringContaining('"single_read_transaction"'),
    });
  });

  it('opts into the evidence projection while keeping the default request intact', async () => {
    const evidenceItem = {
      id: '00000000-0000-4000-8000-0000000000e1',
      provenance: 'external_observation',
      verdict: 'unknown',
      task: {
        id: taskId,
        number: 7,
        title: 'Fixture task',
        detail: `/api/v1/tasks/${taskId}`,
      },
      artifact: null,
      criterion_ref: null,
      criterion_version: null,
      criterion_digest: null,
      criteria_missing: null,
      submission_id: null,
      created_at: instant,
      detail: `/api/v1/tasks/${taskId}/evidence`,
    };
    const { client, seen } = await testPair((path, options) => {
      if (path.startsWith(`/projects/${projectId}/context`))
        return {
          ...contextFixture,
          evidence: {
            status: 'available',
            scope: 'project_evidence',
            limit: 1,
            returned: 1,
            total: 1,
            truncated: true,
            next_cursor: 'more-evidence',
            continuation: {
              path: `/api/v1/projects/${projectId}/context`,
              query: {
                project_id: projectId,
                limit: 1,
                evidence: 'true',
                evidence_cursor: 'more-evidence',
              },
            },
            items: [evidenceItem],
          },
        };
      return defaultRoute(path, options);
    });
    const opted = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: projectId, limit: 1, evidence: true },
    });
    expect(opted.isError).not.toBe(true);
    expect(seen.mock.calls.map(([path]) => path)).toEqual([
      `/projects/${projectId}/context?limit=1&evidence=true`,
    ]);
    expect(opted.structuredContent).toMatchObject({
      data: {
        evidence: {
          status: 'available',
          scope: 'project_evidence',
          returned: 1,
          truncated: true,
          items: [evidenceItem],
          continuation: {
            tool: 'get_project_context',
            arguments: {
              project_id: projectId,
              limit: 1,
              evidence: true,
              evidence_cursor: 'more-evidence',
            },
          },
        },
      },
    });
    const plain = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: projectId, limit: 1 },
    });
    expect(plain.isError).not.toBe(true);
    expect(seen.mock.calls[1]?.[0]).toBe(
      `/projects/${projectId}/context?limit=1`,
    );
  });

  it('returns the read-only context and stops before listing data for an inaccessible project', async () => {
    const { client, seen } = await testPair((path, options) => {
      if (path.startsWith(`/projects/${projectId}/context`))
        return {
          ...contextFixture,
          ready_work: {
            status: 'forbidden',
            limit: 5,
            returned: 0,
            total: 0,
            truncated: false,
            next_cursor: null,
            continuation: null,
            items: [],
          },
        };
      if (path.startsWith(`/projects/${workspaceId}/context`))
        throw new ApiClientError('not_found', 404);
      return defaultRoute(path, options);
    });
    const limited = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: projectId },
    });
    expect(limited.structuredContent).toMatchObject({
      data: { ready_tasks: { status: 'forbidden' } },
    });
    seen.mockClear();
    const inaccessible = await client.callTool({
      name: 'get_project_context',
      arguments: { project_id: workspaceId },
    });
    expect(inaccessible).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'not_found', status: 404 } },
    });
    expect(seen.mock.calls.map(([path]) => path)).toEqual([
      `/projects/${workspaceId}/context?limit=5`,
    ]);
  });

  it('preserves multibyte authored content byte-for-byte and rejects unsupported encoding', async () => {
    const title = 'Idée 漢字 🚀';
    const description = 'Grüße, café — naïve façade';
    const text = 'Réponse : ünïcødé ✅';
    const { client, seen } = await testPair((path, options) => {
      if (
        path === `/projects/${projectId}/ideas` &&
        options?.method === 'POST'
      ) {
        const body = options.body as { title: string; description: string };
        return { ...idea, title: body.title, description: body.description };
      }
      if (path === `/tasks/${taskId}/comments` && options?.method === 'POST') {
        return {
          ...comment,
          text: (options.body as { text: string }).text,
        };
      }
      return defaultRoute(path, options);
    });
    const created = await client.callTool({
      name: 'create_idea',
      arguments: {
        project_id: projectId,
        title,
        description,
        idempotency_key: key,
      },
    });
    expect(created).toMatchObject({
      structuredContent: {
        data: { title, description },
        replayed: true,
      },
    });
    const commented = await client.callTool({
      name: 'add_comment',
      arguments: { task_id: taskId, text, idempotency_key: key },
    });
    expect(commented).toMatchObject({
      structuredContent: { data: { text }, replayed: true },
    });
    expect(seen.mock.calls[0]?.[1]?.body).toMatchObject({ title, description });
    expect(seen.mock.calls[1]?.[1]?.body).toMatchObject({ text });
    const invalid = await client.callTool({
      name: 'create_idea',
      arguments: {
        project_id: projectId,
        title: 'Bad \uD800 surrogate',
        idempotency_key: key,
      },
    });
    expect(invalid.isError).toBe(true);
  });

  it('routes project lifecycle and task administration through their documented entry points', async () => {
    const { client, seen } = await testPair();
    const calls = [
      client.callTool({
        name: 'complete_grouping_task',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
          result: 'Group closed',
        },
      }),
      client.callTool({
        name: 'update_project',
        arguments: {
          project_id: projectId,
          expected_version: version,
          patch: { objective: 'Updated objective' },
        },
      }),
      client.callTool({
        name: 'transition_project',
        arguments: {
          project_id: projectId,
          action: 'archive',
          expected_version: version,
          idempotency_key: key,
        },
      }),
      client.callTool({
        name: 'transition_project',
        arguments: {
          project_id: projectId,
          action: 'unarchive',
          status: 'paused',
          expected_version: version,
          idempotency_key: key,
        },
      }),
      client.callTool({
        name: 'delete_task',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
        },
      }),
      client.callTool({
        name: 'move_task',
        arguments: {
          task_id: taskId,
          parent_id: null,
          expected_version: version,
          idempotency_key: key,
          position: 2,
        },
      }),
      client.callTool({
        name: 'add_task_dependency',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
          prerequisite_task_id: prerequisiteId,
          prerequisite_version: 3,
        },
      }),
      client.callTool({
        name: 'remove_task_dependency',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
          prerequisite_task_id: prerequisiteId,
          prerequisite_version: 3,
        },
      }),
      client.callTool({
        name: 'set_task_blocker',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
          reason: 'Waiting on a review',
        },
      }),
      client.callTool({
        name: 'clear_task_blocker',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
        },
      }),
      client.callTool({
        name: 'list_task_dependencies',
        arguments: { task_id: taskId, direction: 'dependents', limit: 5 },
      }),
    ] as const;
    const results = [];
    for (const call of calls) results.push(await call);
    expect(results.every((result) => result.isError !== true)).toBe(true);
    expect(seen.mock.calls).toEqual([
      [
        `/tasks/${taskId}/complete`,
        {
          method: 'POST',
          body: { mode: 'grouping', result: 'Group closed' },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/projects/${projectId}`,
        { method: 'PATCH', body: { objective: 'Updated objective' }, version },
      ],
      [
        `/projects/${projectId}/archive`,
        { method: 'POST', body: undefined, version, idempotencyKey: key },
      ],
      [
        `/projects/${projectId}/unarchive`,
        {
          method: 'POST',
          body: { status: 'paused' },
          version,
          idempotencyKey: key,
        },
      ],
      [`/tasks/${taskId}`, { method: 'DELETE', version, idempotencyKey: key }],
      [
        `/tasks/${taskId}/move`,
        {
          method: 'POST',
          body: { parent_id: null, position: 2 },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/dependencies`,
        {
          method: 'POST',
          body: {
            prerequisite_task_id: prerequisiteId,
            prerequisite_version: 3,
          },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/dependencies`,
        {
          method: 'DELETE',
          body: {
            prerequisite_task_id: prerequisiteId,
            prerequisite_version: 3,
          },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/blocker`,
        {
          method: 'PUT',
          body: { reason: 'Waiting on a review' },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/blocker`,
        { method: 'DELETE', version, idempotencyKey: key },
      ],
      [`/tasks/${taskId}/dependencies?direction=dependents&limit=5`, undefined],
    ]);
  });

  it('routes question, comment and activity extensions with stable bodies', async () => {
    const { client, seen } = await testPair();
    const first = await client.callTool({
      name: 'list_question_history',
      arguments: { question_id: questionId, limit: 2 },
    });
    const second = await client.callTool({
      name: 'reopen_question',
      arguments: {
        question_id: questionId,
        expected_version: 3,
        idempotency_key: key,
        reason: 'Need more detail',
      },
    });
    const third = await client.callTool({
      name: 'reassign_question',
      arguments: {
        question_id: questionId,
        expected_version: 3,
        idempotency_key: key,
        addressee_id: actorId,
        reason: 'Route to the owner',
      },
    });
    const fourth = await client.callTool({
      name: 'list_project_question_recipients',
      arguments: { project_id: projectId, limit: 2 },
    });
    const fifth = await client.callTool({
      name: 'list_comments',
      arguments: { task_id: taskId, limit: 2 },
    });
    const sixth = await client.callTool({
      name: 'add_comment',
      arguments: {
        question_id: questionId,
        text: 'A comment',
        idempotency_key: key,
      },
    });
    const seventh = await client.callTool({
      name: 'list_activity',
      arguments: { project_id: projectId, limit: 3 },
    });
    expect(
      [first, second, third, fourth, fifth, sixth, seventh].every(
        (result) => result.isError !== true,
      ),
    ).toBe(true);
    expect(seen.mock.calls).toEqual([
      [`/questions/${questionId}/history?limit=2`, undefined],
      [
        `/questions/${questionId}/reopen`,
        {
          method: 'POST',
          body: { reason: 'Need more detail' },
          version: 3,
          idempotencyKey: key,
        },
      ],
      [
        `/questions/${questionId}/reassign`,
        {
          method: 'POST',
          body: { addressee_id: actorId, reason: 'Route to the owner' },
          version: 3,
          idempotencyKey: key,
        },
      ],
      [`/projects/${projectId}/question-recipients?limit=2`, undefined],
      [`/tasks/${taskId}/comments?limit=2`, undefined],
      [
        `/questions/${questionId}/comments`,
        { method: 'POST', body: { text: 'A comment' }, idempotencyKey: key },
      ],
      [`/projects/${projectId}/activity?limit=3`, undefined],
    ]);
  });

  it('routes idea and preference workflows with caller versions and initial view version zero', async () => {
    const { client, seen } = await testPair();
    const results = [
      await client.callTool({
        name: 'list_ideas',
        arguments: { project_id: projectId, state: 'converted', limit: 2 },
      }),
      await client.callTool({
        name: 'create_idea',
        arguments: {
          project_id: projectId,
          title: 'New idea',
          description: 'Describe it',
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'get_idea',
        arguments: { project_id: projectId, idea_id: ideaId },
      }),
      await client.callTool({
        name: 'update_idea',
        arguments: {
          project_id: projectId,
          idea_id: ideaId,
          expected_version: 1,
          patch: { title: 'Renamed idea' },
        },
      }),
      await client.callTool({
        name: 'delete_idea',
        arguments: {
          project_id: projectId,
          idea_id: ideaId,
          expected_version: 1,
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'restore_idea',
        arguments: {
          project_id: projectId,
          idea_id: ideaId,
          expected_version: 1,
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'convert_idea',
        arguments: {
          project_id: projectId,
          idea_id: ideaId,
          idempotency_key: key,
          priority: 'high',
        },
      }),
      await client.callTool({ name: 'get_preferences', arguments: {} }),
      await client.callTool({
        name: 'update_preferences',
        arguments: {
          expected_version: 2,
          patch: { timezone: 'Europe/Berlin' },
        },
      }),
      await client.callTool({
        name: 'get_project_view_preferences',
        arguments: { project_id: projectId },
      }),
      await client.callTool({
        name: 'update_project_view_preferences',
        arguments: {
          project_id: projectId,
          expected_version: 0,
          patch: { surface: 'board' },
        },
      }),
    ];
    expect(results.every((result) => result.isError !== true)).toBe(true);
    expect(seen.mock.calls).toEqual([
      [`/projects/${projectId}/ideas?limit=2&state=converted`, undefined],
      [
        `/projects/${projectId}/ideas`,
        {
          method: 'POST',
          body: {
            title: 'New idea',
            description: 'Describe it',
            label_ids: [],
          },
          idempotencyKey: key,
        },
      ],
      [`/ideas/${ideaId}`, undefined],
      [
        `/ideas/${ideaId}`,
        { method: 'PATCH', body: { title: 'Renamed idea' }, version: 1 },
      ],
      [
        `/ideas/${ideaId}`,
        { method: 'DELETE', version: 1, idempotencyKey: key },
      ],
      [
        `/ideas/${ideaId}/restore`,
        { method: 'POST', version: 1, idempotencyKey: key },
      ],
      [
        `/ideas/${ideaId}/convert`,
        {
          method: 'POST',
          body: { priority: 'high', due_date: null },
          idempotencyKey: key,
        },
      ],
      ['/preferences', undefined],
      [
        '/preferences',
        {
          method: 'PATCH',
          body: { timezone: 'Europe/Berlin' },
          version: 2,
        },
      ],
      [`/projects/${projectId}/view-preferences`, undefined],
      [
        `/projects/${projectId}/view-preferences`,
        { method: 'PATCH', body: { surface: 'board' }, version: 0 },
      ],
    ]);
  });

  it('routes project label, task label and triage filter tools', async () => {
    const { client, seen } = await testPair();
    const results = [
      await client.callTool({
        name: 'list_project_labels',
        arguments: { project_id: projectId },
      }),
      await client.callTool({
        name: 'manage_project_label',
        arguments: {
          project_id: projectId,
          action: 'create',
          name: 'Bug',
          color: 'red',
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'manage_project_label',
        arguments: {
          project_id: projectId,
          action: 'update',
          label_id: labelId,
          expected_version: 1,
          name: 'Defect',
        },
      }),
      await client.callTool({
        name: 'manage_project_label',
        arguments: {
          project_id: projectId,
          action: 'delete',
          label_id: labelId,
          expected_version: 1,
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'set_task_labels',
        arguments: {
          task_id: taskId,
          expected_version: version,
          idempotency_key: key,
          label_ids: [labelId],
        },
      }),
    ];
    expect(results.every((result) => result.isError !== true)).toBe(true);
    expect(seen.mock.calls).toEqual([
      [`/projects/${projectId}/labels`, undefined],
      [
        `/projects/${projectId}/labels`,
        {
          method: 'POST',
          body: { name: 'Bug', color: 'red' },
          idempotencyKey: key,
        },
      ],
      [
        `/projects/${projectId}/labels/${labelId}`,
        { method: 'PATCH', body: { name: 'Defect' }, version: 1 },
      ],
      [
        `/projects/${projectId}/labels/${labelId}`,
        { method: 'DELETE', version: 1, idempotencyKey: key },
      ],
      [
        `/tasks/${taskId}/labels`,
        {
          method: 'PUT',
          body: { label_ids: [labelId] },
          version,
          idempotencyKey: key,
        },
      ],
    ]);
    const triage = await client.callTool({
      name: 'list_project_tasks',
      arguments: {
        project_id: projectId,
        label_id: labelId,
        triage: 'ready_for_handoff',
      },
    });
    expect(triage.isError).not.toBe(true);
    const requested = new URL(
      seen.mock.calls[5]![0],
      'https://api.example.test',
    );
    expect(requested.pathname).toBe('/tasks');
    expect(Object.fromEntries(requested.searchParams)).toEqual({
      project_id: projectId,
      limit: '10',
      label_id: labelId,
      triage: 'ready_for_handoff',
    });
  });

  it('rejects ambiguous or malformed new inputs and preserves shared denial errors', async () => {
    const { client } = await testPair();
    expect(
      (
        await client.callTool({
          name: 'add_comment',
          arguments: {
            task_id: taskId,
            question_id: questionId,
            text: 'Ambiguous',
            idempotency_key: key,
          },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'transition_project',
          arguments: {
            project_id: projectId,
            action: 'unarchive',
            expected_version: version,
            idempotency_key: key,
          },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'update_project',
          arguments: { project_id: projectId, patch: { objective: 'x' } },
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await client.callTool({
          name: 'move_task',
          arguments: {
            task_id: taskId,
            parent_id: null,
            expected_version: version,
            idempotency_key: key,
            position: 1,
            relative: { task_id: prerequisiteId, version: 1, side: 'after' },
          },
        })
      ).isError,
    ).toBe(true);
    const denied = await testPair((path) => {
      if (path === '/projects' || path.startsWith('/projects?'))
        throw new ApiClientError('forbidden', 403);
      throw new ApiClientError('unauthenticated', 401);
    });
    const scoped = await denied.client.callTool({
      name: 'list_projects',
      arguments: {},
    });
    expect(scoped).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'forbidden', status: 403 } },
    });
    const revoked = await denied.client.callTool({
      name: 'search_workspace',
      arguments: { q: 'anything' },
    });
    expect(revoked).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'unauthenticated', status: 401 } },
    });
  });

  it('routes task link listing and add/remove commands', async () => {
    const { client, seen } = await testPair();
    const results = [
      await client.callTool({
        name: 'list_task_links',
        arguments: { task_id: taskId },
      }),
      await client.callTool({
        name: 'manage_task_link',
        arguments: {
          task_id: taskId,
          action: 'add',
          ref: 'https://github.com/acme/api/pull/123',
          progress_id: null,
          title: 'Fixture link',
          expected_version: version,
          idempotency_key: key,
        },
      }),
      await client.callTool({
        name: 'manage_task_link',
        arguments: {
          task_id: taskId,
          action: 'remove',
          link_id: linkId,
          expected_version: version,
          idempotency_key: key,
        },
      }),
    ];
    expect(results.every((result) => result.isError !== true)).toBe(true);
    expect(results[0]?.structuredContent).toMatchObject({
      data: { links: [{ id: linkId }], returned: 1 },
    });
    expect(seen.mock.calls).toEqual([
      [`/tasks/${taskId}/links`, undefined],
      [
        `/tasks/${taskId}/links`,
        {
          method: 'POST',
          body: {
            ref: 'https://github.com/acme/api/pull/123',
            progress_id: null,
            title: 'Fixture link',
          },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/links/${linkId}`,
        { method: 'DELETE', version, idempotencyKey: key },
      ],
    ]);
  });

  it('acknowledges a handoff on claim, forwards structured receipts and scopes activity to a task', async () => {
    const { client, seen } = await testPair();
    const claim = await client.callTool({
      name: 'start_task',
      arguments: {
        task_id: taskId,
        expected_version: version,
        idempotency_key: key,
        acknowledged_handoff_id: generation,
      },
    });
    expect(claim.isError).not.toBe(true);
    const receipt = {
      summary: 'Structured handoff',
      open_items: ['Confirm the release'],
      blockers: [],
      suggested_next_actor_id: ownerId,
    };
    const handedOff = await client.callTool({
      name: 'handoff',
      arguments: {
        task_id: taskId,
        expected_version: version,
        generation,
        idempotency_key: key,
        receipt,
      },
    });
    expect(handedOff.isError).not.toBe(true);
    const activity = await client.callTool({
      name: 'list_activity',
      arguments: { task_id: taskId, limit: 3 },
    });
    expect(activity.isError).not.toBe(true);
    expect(seen.mock.calls).toEqual([
      [
        `/tasks/${taskId}/claim`,
        {
          method: 'POST',
          body: { acknowledged_handoff_id: generation },
          version,
          idempotencyKey: key,
        },
      ],
      [
        `/tasks/${taskId}/handoff`,
        {
          method: 'POST',
          body: { generation, note: '', release: true, receipt },
          version,
          idempotencyKey: key,
        },
      ],
      [`/tasks/${taskId}/activity?limit=3`, undefined],
    ]);
  });
});

describe('review tools', () => {
  const submissionId = '10000000-0000-4000-8000-000000000020';
  const requestId = '10000000-0000-4000-8000-000000000021';
  const digest = 'a'.repeat(64);
  const review = {
    request: {
      id: requestId,
      workspace_id: workspaceId,
      project_id: projectId,
      task_id: taskId,
      submission_id: submissionId,
      mode: 'claimed',
      request_version: 1,
      task_version: 5,
      expected_task_version: 6,
      criterion_ref: 'acceptance_criteria',
      criterion_version: '5',
      criterion_digest: digest,
      criterion_text: 'It works',
      criteria_missing: false,
      generation,
      requested_by_id: actorId,
      requested_at: instant,
      restored: false,
    },
    decision: null,
    status: 'pending',
  } as const;
  const policy = {
    project_id: projectId,
    mode: 'review',
    revision_id: '10000000-0000-4000-8000-000000000022',
    revision_version: 1,
    actor_id: ownerId,
    changed_at: instant,
  } as const;
  const reviewRoute: Handler = (path, options) => {
    if (path === `/projects/${projectId}/review-policy`) return policy;
    if (path.split('?')[0] === '/review-queue')
      return { items: [], next_cursor: null, has_more: false };
    if (path.split('?')[0] === `/tasks/${taskId}/review/history`)
      return { items: [review], next_cursor: null, has_more: false };
    if (path === `/tasks/${taskId}/review`) return review;
    if (path === `/tasks/${taskId}/review/submit`) return review;
    return defaultRoute(path, options);
  };

  it('submits claimed work with the pinned generation and idempotency key', async () => {
    const { client, seen } = await testPair(reviewRoute);
    const result = await client.callTool({
      name: 'submit_task_review',
      arguments: {
        task_id: taskId,
        mode: 'claimed',
        generation,
        result: 'implemented',
        expected_version: version,
        idempotency_key: key,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: { request: { id: requestId }, status: 'pending' },
    });
    expect(seen.mock.calls[0]).toMatchObject([
      `/tasks/${taskId}/review/submit`,
      {
        method: 'POST',
        version,
        idempotencyKey: key,
        body: { mode: 'claimed', generation, result: 'implemented' },
      },
    ]);
  });

  it('reads the latest review and the bounded history', async () => {
    const { client, seen } = await testPair(reviewRoute);
    const latest = await client.callTool({
      name: 'get_task_review',
      arguments: { task_id: taskId },
    });
    expect(latest.isError).not.toBe(true);
    expect(latest.structuredContent).toMatchObject({
      data: { request: { id: requestId } },
    });

    const history = await client.callTool({
      name: 'list_task_review_history',
      arguments: { task_id: taskId, limit: 10, order: 'oldest' },
    });
    expect(history.isError).not.toBe(true);
    expect(seen.mock.calls[1]).toMatchObject([
      `/tasks/${taskId}/review/history?limit=10&order=oldest`,
      undefined,
    ]);
  });

  it('reads the project policy and never advertises the scoped review queue', async () => {
    const { client, seen } = await testPair(reviewRoute);
    const readPolicy = await client.callTool({
      name: 'get_project_review_policy',
      arguments: { project_id: projectId },
    });
    expect(readPolicy.isError).not.toBe(true);
    expect(readPolicy.structuredContent).toMatchObject({
      data: { mode: 'review' },
    });

    // The human review queue is intentionally excluded from the MCP surface:
    // it is not advertised, and calling it must not reach the HTTP route.
    const advertised = await client.listTools();
    expect(advertised.tools.map((tool) => tool.name)).not.toContain(
      'list_review_queue',
    );
    const refused = await client.callTool({
      name: 'list_review_queue',
      arguments: { limit: 5, order: 'newest' },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('-32602');
    expect(seen.mock.calls).toHaveLength(1);
    expect(seen.mock.calls[0]).toMatchObject([
      `/projects/${projectId}/review-policy`,
      undefined,
    ]);
  });
});

describe('WP14 historical claim context through get_task', () => {
  const progressId = '10000000-0000-4000-8000-000000000009';
  const claimContext = {
    state: 'captured',
    task_id: taskId,
    generation,
    schema_version: 1,
    captured_at: instant,
    author_id: actorId,
    project_version: 2,
    task_version: version,
    metadata: {
      decisions: [{ id: decisionId, revision: 1 }],
      dependencies: [{ prerequisite_task_id: prerequisiteId, satisfied: true }],
      handoffs: [{ progress_id: progressId }],
      artifacts: [{ artifact_id: linkId }],
      evidence: [],
      redacted_cross_project: true,
      truncated_sections: [],
      missing_sections: [],
    },
    text: {
      state: 'captured',
      working_rules: 'No external writes',
      acceptance_criteria: 'The criterion holds',
    },
  } as const;

  it('keeps the current read unchanged when no generation is supplied', async () => {
    const { client, seen } = await testPair();
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: { id: taskId, version, active_claim: { generation } },
    });
    expect(seen.mock.calls[0]![0]).toBe(`/tasks/${taskId}`);
  });

  it('reads the exact historical generation through the scoped route', async () => {
    const { client, seen } = await testPair((path) =>
      path === `/tasks/${taskId}/claim-context/${generation}`
        ? claimContext
        : task,
    );
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId, claim_generation: generation },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      data: {
        state: 'captured',
        generation,
        schema_version: 1,
        captured_at: instant,
        author_id: actorId,
        project_version: 2,
        task_version: version,
        metadata: { redacted_cross_project: true },
        text: { state: 'captured' },
      },
    });
    expect(seen.mock.calls[0]![0]).toBe(
      `/tasks/${taskId}/claim-context/${generation}`,
    );
  });

  it('reports a legacy claim as legacy rather than reconstructing it', async () => {
    const { client } = await testPair(() => ({
      state: 'legacy',
      task_id: taskId,
      generation,
    }));
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId, claim_generation: generation },
    });
    expect(result.structuredContent).toMatchObject({
      data: { state: 'legacy', task_id: taskId, generation },
    });
  });

  it('reports a restricted reader without any copied text', async () => {
    const { client } = await testPair(() => ({
      ...claimContext,
      text: { state: 'restricted' },
    }));
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId, claim_generation: generation },
    });
    expect(result.structuredContent).toMatchObject({
      data: { state: 'captured', text: { state: 'restricted' } },
    });
    expect(JSON.stringify(result)).not.toContain('No external writes');
  });

  it('keeps an authorization failure a tool error without leaking detail', async () => {
    const { client, seen } = await testPair(() => {
      throw new ApiClientError('not_found', 404);
    });
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId, claim_generation: generation },
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'not_found', status: 404 } },
    });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed generation before any request', async () => {
    const { client, seen } = await testPair();
    const result = await client.callTool({
      name: 'get_task',
      arguments: { task_id: taskId, claim_generation: 'not-a-uuid' },
    });
    expect(result.isError).toBe(true);
    expect(seen).not.toHaveBeenCalled();
  });
});
