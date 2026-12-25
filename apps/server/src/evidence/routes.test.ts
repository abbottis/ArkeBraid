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
import { taskEvidenceSchema, taskSubmissionSchema } from '@arkebraid/contracts';
import {
  DomainError,
  getTask,
  listTaskEvidence,
  listTaskSubmissions,
  observeEvidence,
  recordEvidence,
  recordSubmission,
  verifyEvidence,
  type Actor,
} from '@arkebraid/domain';
import { taskSchema } from '@arkebraid/contracts';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  getTask: vi.fn(),
  listTaskEvidence: vi.fn(),
  listTaskSubmissions: vi.fn(),
  observeEvidence: vi.fn(),
  recordEvidence: vi.fn(),
  recordSubmission: vi.fn(),
  verifyEvidence: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [
  workspaceId,
  principalId,
  projectId,
  taskId,
  artifactId,
  submissionId,
  evidenceId,
  tokenId,
] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const origin = 'https://api.example.test';
const instant = '2026-11-19T00:00:00.000Z';
const digest = 'a'.repeat(64);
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
const task = taskSchema.parse({
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Fixture task',
  description: '',
  acceptance_criteria: 'It works',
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
  created_at: instant,
  updated_at: instant,
});
const submission = taskSubmissionSchema.parse({
  id: submissionId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  task_version: 1,
  submitter_id: principalId,
  criterion_ref: 'acceptance_criteria',
  criterion_version: '1',
  criterion_digest: digest,
  criterion_text: 'It works',
  criteria_missing: false,
  result: 'done',
  created_at: instant,
});
const evidence = taskEvidenceSchema.parse({
  id: evidenceId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  provenance: 'self_report',
  artifact_id: artifactId,
  author_id: principalId,
  subject_id: null,
  evidence_id: null,
  submission_id: null,
  progress_id: null,
  task_version: 1,
  artifact: {
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'fixture-owner',
    repo_name: 'fixture-repo',
    external_ref: '12',
    url: 'https://github.com/fixture-owner/fixture-repo/pull/12',
    revision: null,
    commit: null,
    observed_state: null,
  },
  criterion_ref: 'acceptance_criteria',
  criterion_version: '1',
  criterion_digest: digest,
  criterion_text: 'It works',
  criteria_missing: false,
  verdict: 'satisfied',
  created_at: instant,
});
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const config = {
  origin,
  sessionSecret: 'fixture-only-session-secret-private-0123456789',
  cookieSecure: true,
  trustedProxies: [] as string[],
};
const submissions = `/api/v1/tasks/${taskId}/submissions`;
const evidenceCollection = `/api/v1/tasks/${taskId}/evidence`;
const observations = `${evidenceCollection}/observations`;
const verifications = `${evidenceCollection}/verifications`;
const key = 'evidence-fixture-key-01';
const headers = { 'idempotency-key': key };

describe('task evidence HTTP integration', () => {
  let app: FastifyInstance;
  const request = (options: InjectOptions) => app.inject(options);
  beforeAll(async () => {
    app = buildApp({
      logger: false,
      auth: {
        pool,
        config: { ...config, githubReadonlyToken: 'ghp_fixture_token' },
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
    vi.mocked(listTaskSubmissions).mockResolvedValue({
      submissions: [submission],
    });
    vi.mocked(listTaskEvidence).mockResolvedValue({ evidence: [evidence] });
    vi.mocked(recordSubmission).mockResolvedValue({
      value: submission,
      replayed: false,
    });
    vi.mocked(recordEvidence).mockResolvedValue({
      value: evidence,
      replayed: false,
    });
    vi.mocked(observeEvidence).mockResolvedValue({
      value: evidence,
      replayed: true,
    });
    vi.mocked(verifyEvidence).mockResolvedValue({
      value: evidence,
      replayed: false,
    });
  });

  it('lists submissions under the read ACL', async () => {
    const result = await request({ method: 'GET', url: submissions });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ submissions: [submission] });
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'read');
    expect(listTaskSubmissions).toHaveBeenCalledWith(pool, actor, taskId);
  });

  it('records a submission without a task version or ETag', async () => {
    const result = await request({
      method: 'POST',
      url: submissions,
      headers,
      payload: { result: 'done' },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`${submissions}/${submissionId}`);
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(result.headers.etag).toBeUndefined();
    expect(result.json()).toEqual(submission);
    expect(getTask).toHaveBeenCalledWith(pool, actor, taskId, 'write');
    expect(recordSubmission).toHaveBeenCalledWith(pool, actor, taskId, key, {
      result: 'done',
    });
  });

  it('lists evidence with a bounded limit', async () => {
    const result = await request({
      method: 'GET',
      url: `${evidenceCollection}?limit=5`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ evidence: [evidence] });
    expect(listTaskEvidence).toHaveBeenCalledWith(pool, actor, taskId, {
      limit: 5,
    });
  });

  it('records self-reported evidence from an exact artifact id', async () => {
    const result = await request({
      method: 'POST',
      url: evidenceCollection,
      headers,
      payload: { artifact_id: artifactId, verdict: 'satisfied' },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers.location).toBe(`${evidenceCollection}/${evidenceId}`);
    expect(result.json()).toEqual(evidence);
    expect(recordEvidence).toHaveBeenCalledWith(pool, actor, taskId, key, {
      artifact_id: artifactId,
      progress_id: null,
      submission_id: null,
      verdict: 'satisfied',
    });
  });

  it('records a server-attributed observation with the configured token', async () => {
    const result = await request({
      method: 'POST',
      url: observations,
      headers,
      payload: { reference_id: artifactId },
    });
    expect(result.statusCode).toBe(201);
    expect(result.headers['idempotency-replayed']).toBe('true');
    expect(observeEvidence).toHaveBeenCalledWith(
      pool,
      actor,
      taskId,
      key,
      { reference_id: artifactId },
      { githubToken: 'ghp_fixture_token' },
    );
  });

  it('records a human verification without an ETag', async () => {
    const result = await request({
      method: 'POST',
      url: verifications,
      headers,
      payload: {
        evidence_id: evidenceId,
        submission_id: submissionId,
        verdict: 'satisfied',
      },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBeUndefined();
    expect(result.headers['idempotency-replayed']).toBe('false');
    expect(verifyEvidence).toHaveBeenCalledWith(pool, actor, taskId, key, {
      evidence_id: evidenceId,
      submission_id: submissionId,
      verdict: 'satisfied',
    });
  });

  it('rejects a forged source or an invalid selector before the domain call', async () => {
    const forged = await request({
      method: 'POST',
      url: evidenceCollection,
      headers,
      payload: {
        artifact_id: artifactId,
        verdict: 'satisfied',
        url: 'https://example.test/forged',
      },
    });
    expect(forged.statusCode).toBe(400);
    expect(forged.json().error.code).toBe('validation_failed');
    expect(recordEvidence).not.toHaveBeenCalled();

    const badLimit = await request({
      method: 'GET',
      url: `${evidenceCollection}?limit=101`,
    });
    expect(badLimit.statusCode).toBe(400);
    expect(badLimit.json().error.code).toBe('validation_failed');
  });

  it('requires an idempotency key on mutating evidence routes', async () => {
    const result = await request({
      method: 'POST',
      url: evidenceCollection,
      payload: { artifact_id: artifactId, verdict: 'satisfied' },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
  });

  it('maps a domain conflict to 409 and an unavailable provider to 503', async () => {
    vi.mocked(observeEvidence).mockRejectedValueOnce(
      new DomainError('conflict_stale_version'),
    );
    const conflict = await request({
      method: 'POST',
      url: observations,
      headers,
      payload: { reference_id: artifactId },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('conflict_stale_version');

    vi.mocked(observeEvidence).mockRejectedValueOnce(
      new DomainError('service_unavailable'),
    );
    const unavailable = await request({
      method: 'POST',
      url: observations,
      headers,
      payload: { reference_id: artifactId },
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().error.code).toBe('service_unavailable');
  });
});
