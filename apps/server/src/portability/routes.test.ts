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
import {
  projectExportSchema,
  projectExportV4Schema,
  projectExportV5Schema,
  projectExportV6Schema,
  projectExportV7Schema,
  projectImportResponseSchema,
  projectImportV4ResponseSchema,
} from '@arkebraid/contracts';
import {
  authorizeProject,
  DomainError,
  exportProject,
  importProjectCreate,
  importProjectMerge,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  exportProject: vi.fn(),
  importProjectCreate: vi.fn(),
  importProjectMerge: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId] = [1, 2, 3, 4].map(id) as [
  string,
  string,
  string,
  string,
];
const origin = 'https://api.example.test';
const instant = '2026-11-19T00:00:00.000Z';
const actor: Actor = {
  workspaceId,
  principalId,
  proof: { kind: 'api_token', tokenId, tokenHash: '0'.repeat(64) },
};
const identity: AuthIdentity = {
  workspaceId,
  principalId,
  kind: 'agent',
  displayName: 'Fixture agent',
  credentialVersion: 1,
  workspaceRole: 'owner',
  tokenId,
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
const bundle = projectExportSchema.parse({
  format: 'arkebraid.project.export',
  schema_version: 1,
  exported_at: instant,
  project: {
    id: projectId,
    name: 'Fixture project',
    description: '',
    objective: '',
    working_rules: '',
    status: 'active',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    created_at: instant,
    updated_at: instant,
  },
  participants: [],
  ideas: [],
  tasks: [],
  dependencies: [],
  manual_blockers: [],
  task_completions: [],
  questions: [],
  answer_revisions: [],
  question_events: [],
  task_progress: [],
  comments: [],
});
const importCounts = {
  labels: 0,
  ideas: 0,
  tasks: 0,
  dependencies: 0,
  manual_blockers: 0,
  task_completions: 0,
  questions: 0,
  answer_revisions: 0,
  question_events: 0,
  task_progress: 0,
  comments: 0,
};
const importResponse = projectImportResponseSchema.parse({
  strategy: 'create_new',
  dry_run: true,
  project_id: null,
  created: importCounts,
  skipped: importCounts,
  appended_history: {
    answer_revisions: 0,
    question_events: 0,
    task_progress: 0,
    comments: 0,
  },
  warnings: [],
});
const mergeResponse = projectImportResponseSchema.parse({
  ...importResponse,
  strategy: 'merge_append_only',
});

const v4Bundle = projectExportV4Schema.parse({
  format: 'arkebraid.project.export',
  schema_version: 4,
  exported_at: instant,
  project: {
    id: projectId,
    name: 'Fixture project',
    description: '',
    objective: '',
    working_rules: '',
    status: 'active',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    created_at: instant,
    updated_at: instant,
  },
  participants: [],
  labels: [],
  ideas: [],
  tasks: [],
  dependencies: [],
  external_dependencies: [],
  manual_blockers: [],
  task_completions: [],
  questions: [],
  answer_revisions: [],
  question_events: [],
  task_progress: [],
  comments: [],
  decisions: [],
  decision_revisions: [],
  decision_revision_links: [],
  decision_events: [],
  artifact_references: [],
  task_submissions: [],
  task_evidence: [],
});
const v5Bundle = projectExportV5Schema.parse({
  ...v4Bundle,
  schema_version: 5,
  review_policies: [],
  review_requests: [],
  review_decisions: [],
});
const v6Bundle = projectExportV6Schema.parse({
  ...v5Bundle,
  schema_version: 6,
  recurrence_series: [],
  recurrence_series_revisions: [],
  recurrence_occurrences: [],
});
const milestoneId = id(5);
const milestoneTaskId = id(6);
// A real, complete strict V7 fixture: the V6 collections plus a milestone and
// one membership that names a task carried by the same bundle.
const v7Bundle = projectExportV7Schema.parse({
  ...v6Bundle,
  schema_version: 7,
  tasks: [
    {
      id: milestoneTaskId,
      number: 1,
      title: 'Fixture task',
      description: '',
      acceptance_criteria: '',
      lifecycle: 'open',
      priority: 'normal',
      position: 0,
      due_date: null,
      pull_enabled: false,
      parent_id: null,
      origin_idea_id: null,
      assignee_id: null,
      created_by_id: principalId,
      label_ids: [],
      trashed_at: null,
      trashed_by_id: null,
      created_at: instant,
      updated_at: instant,
    },
  ],
  milestones: [
    {
      id: milestoneId,
      name: 'Fixture milestone',
      description: '',
      target_date: '2027-03-04',
      state: 'active',
      version: 1,
      created_by_id: principalId,
      created_at: instant,
      archived_by_id: null,
      archived_at: null,
    },
  ],
  task_milestone_links: [
    {
      milestone_id: milestoneId,
      task_id: milestoneTaskId,
      created_by_id: principalId,
      created_at: instant,
    },
  ],
});
const v4Counts = {
  labels: 0,
  ideas: 0,
  tasks: 0,
  dependencies: 0,
  manual_blockers: 0,
  task_completions: 0,
  questions: 0,
  answer_revisions: 0,
  question_events: 0,
  task_progress: 0,
  comments: 0,
  external_links: 0,
  decisions: 0,
  decision_revisions: 0,
  decision_revision_links: 0,
  decision_events: 0,
  artifact_references: 0,
  task_submissions: 0,
  task_evidence: 0,
};
const v4Response = projectImportV4ResponseSchema.parse({
  strategy: 'merge_append_only',
  dry_run: true,
  project_id: projectId,
  created: v4Counts,
  skipped: v4Counts,
  appended_history: {
    answer_revisions: 0,
    question_events: 0,
    task_progress: 0,
    comments: 0,
    decision_revisions: 0,
    decision_events: 0,
  },
  warnings: [],
  schema_version: 4,
});
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const exportUrl = `/api/v1/projects/${projectId}/export`;
const createUrl = '/api/v1/projects/import';
const mergeUrl = `/api/v1/projects/${projectId}/import`;
const key = 'import-fixture-key-01';

describe('portability HTTP integration', () => {
  let app: FastifyInstance;
  const request = (options: InjectOptions) => app.inject(options);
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
    vi.mocked(exportProject).mockResolvedValue(bundle);
    vi.mocked(importProjectCreate).mockResolvedValue({
      value: importResponse,
      replayed: false,
    });
    vi.mocked(importProjectMerge).mockResolvedValue({
      value: mergeResponse,
      replayed: false,
    });
  });

  it('exports a project bundle with an attachment name and no-store', async () => {
    const result = await request({ method: 'GET', url: exportUrl });
    expect(result.statusCode).toBe(200);
    expect(result.headers['content-disposition']).toContain(
      `arkebraid-project-${projectId}.json`,
    );
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.json()).toMatchObject({
      format: 'arkebraid.project.export',
      schema_version: 1,
    });
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'read',
    );
    expect(exportProject).toHaveBeenCalledWith(pool, actor, projectId, 'v1');
  });

  it('exports an explicitly requested V4 bundle', async () => {
    vi.mocked(exportProject).mockResolvedValueOnce(v4Bundle);
    const result = await request({
      method: 'GET',
      url: `${exportUrl}?format=v4`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ schema_version: 4 });
    expect(exportProject).toHaveBeenCalledWith(pool, actor, projectId, 'v4');
  });

  it('exports an explicitly requested V5 bundle', async () => {
    vi.mocked(exportProject).mockResolvedValueOnce(v5Bundle);
    const result = await request({
      method: 'GET',
      url: `${exportUrl}?format=v5`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ schema_version: 5 });
    expect(exportProject).toHaveBeenCalledWith(pool, actor, projectId, 'v5');
  });

  it('exports an explicitly requested V6 bundle', async () => {
    vi.mocked(exportProject).mockResolvedValueOnce(v6Bundle);
    const result = await request({
      method: 'GET',
      url: `${exportUrl}?format=v6`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ schema_version: 6 });
    expect(exportProject).toHaveBeenCalledWith(pool, actor, projectId, 'v6');
  });

  it('rejects an unsupported export format', async () => {
    const result = await request({
      method: 'GET',
      url: `${exportUrl}?format=v8`,
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(exportProject).not.toHaveBeenCalled();
  });

  it('accepts the explicit V7 milestone export format', async () => {
    vi.mocked(exportProject).mockResolvedValueOnce(v7Bundle);
    const result = await request({
      method: 'GET',
      url: `${exportUrl}?format=v7`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      schema_version: 7,
      milestones: [{ id: milestoneId, target_date: '2027-03-04' }],
      task_milestone_links: [{ milestone_id: milestoneId }],
    });
    expect(exportProject).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      projectId,
      'v7',
    );
    expect(result.json().schema_version).toBe(7);
  });

  it('returns the V4 response shape for a V4 merge import', async () => {
    vi.mocked(importProjectMerge).mockResolvedValueOnce({
      value: v4Response,
      replayed: false,
    });
    const result = await request({
      method: 'POST',
      url: mergeUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle: v4Bundle, dry_run: true, restore_decisions: true },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      schema_version: 4,
      created: { task_submissions: 0, task_evidence: 0 },
    });
  });

  it('creates a dry-run import and reports no replay', async () => {
    const result = await request({
      method: 'POST',
      url: createUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle, dry_run: true },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.json()).toEqual(importResponse);
    expect(importProjectCreate).toHaveBeenCalledWith(pool, actor, key, {
      strategy: 'create_new',
      dry_run: true,
      bundle,
    });
  });

  it('reports a replayed create import', async () => {
    vi.mocked(importProjectCreate).mockResolvedValueOnce({
      value: importResponse,
      replayed: true,
    });
    const result = await request({
      method: 'POST',
      url: createUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle, dry_run: false },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('true');
    expect(result.json()).toEqual(importResponse);
    expect(importProjectCreate).toHaveBeenCalledWith(pool, actor, key, {
      strategy: 'create_new',
      dry_run: false,
      bundle,
    });
  });

  it('rejects an invalid create bundle with validation_failed', async () => {
    const result = await request({
      method: 'POST',
      url: createUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle: {}, dry_run: true },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(importProjectCreate).not.toHaveBeenCalled();
  });

  it('maps a forbidden create import to 403', async () => {
    vi.mocked(importProjectCreate).mockRejectedValueOnce(
      new DomainError('forbidden'),
    );
    const result = await request({
      method: 'POST',
      url: createUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle, dry_run: true },
    });
    expect(result.statusCode).toBe(403);
    expect(result.json().error.code).toBe('forbidden');
  });

  it('merges a bundle into the target project and reports no replay', async () => {
    const result = await request({
      method: 'POST',
      url: mergeUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle, dry_run: false },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.json()).toEqual(mergeResponse);
    expect(authorizeProject).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      'write',
    );
    expect(importProjectMerge).toHaveBeenCalledWith(
      pool,
      actor,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        bundle,
      },
    );
  });

  it('maps an archived merge target to 409', async () => {
    vi.mocked(importProjectMerge).mockRejectedValueOnce(
      new DomainError('project_archived'),
    );
    const result = await request({
      method: 'POST',
      url: mergeUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle, dry_run: false },
    });
    expect(result.statusCode).toBe(409);
    expect(result.json().error.code).toBe('project_archived');
  });

  it('rejects an invalid merge bundle with validation_failed', async () => {
    const result = await request({
      method: 'POST',
      url: mergeUrl,
      headers: { 'idempotency-key': key },
      payload: { bundle: {}, dry_run: false },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(importProjectMerge).not.toHaveBeenCalled();
  });
});
