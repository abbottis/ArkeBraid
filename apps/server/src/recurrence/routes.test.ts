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
  recurrencePreviewResultSchema,
  recurrenceSeriesDetailSchema,
  recurrenceSeriesListResponseSchema,
} from '@arkebraid/contracts';
import {
  authorizeProject,
  createRecurrenceSeries,
  editRecurrenceSeries,
  endRecurrenceSeries,
  getRecurrenceSeries,
  listRecurrenceSeries,
  pauseRecurrenceSeries,
  previewRecurrence,
  reauthorizeRecurrenceSeries,
  resumeRecurrenceSeries,
  type Actor,
} from '@arkebraid/domain';
import { buildApp } from '../app.js';
import { authenticateRequest } from '../auth/identity.js';

vi.mock('@arkebraid/domain', async (original) => ({
  ...(await original<typeof import('@arkebraid/domain')>()),
  authorizeProject: vi.fn(),
  createRecurrenceSeries: vi.fn(),
  editRecurrenceSeries: vi.fn(),
  endRecurrenceSeries: vi.fn(),
  getRecurrenceSeries: vi.fn(),
  listRecurrenceSeries: vi.fn(),
  pauseRecurrenceSeries: vi.fn(),
  previewRecurrence: vi.fn(),
  reauthorizeRecurrenceSeries: vi.fn(),
  resumeRecurrenceSeries: vi.fn(),
}));
vi.mock('../auth/identity.js', () => ({ authenticateRequest: vi.fn() }));

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const [workspaceId, principalId, projectId, tokenId, seriesId] = [
  1, 2, 3, 4, 5,
].map(id) as [string, string, string, string, string];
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
const series = {
  id: seriesId,
  workspace_id: workspaceId,
  project_id: projectId,
  state: 'active' as const,
  version: 3,
  current_revision: 2,
  next_local_date: '2026-11-20',
  skipped_through_local_date: null,
};
const revision = {
  workspace_id: workspaceId,
  project_id: projectId,
  series_id: seriesId,
  template_revision: 2,
  cadence: 'daily' as const,
  interval: 1,
  weekday: null,
  month_day: null,
  start_local_date: '2026-11-19',
  end_local_date: null,
  timezone: 'UTC',
  due_date_offset_days: 0,
  planned: {
    title: 'Daily sweep',
    description: '',
    acceptance_criteria: '',
    priority: 'normal' as const,
    assignee_id: null,
    pull_enabled: false,
  },
  created_by_id: principalId,
};
const detail = recurrenceSeriesDetailSchema.parse({ series, revision });
const pool = {
  query: vi.fn(async () => ({
    rows: [{ current: 1, ttl: 60_000 }],
    rowCount: 1,
  })),
} as unknown as Database['pool'];
const base = `/api/v1/projects/${projectId}/recurrence-series`;
const key = 'recurrence-fixture-key-01';

describe('recurring series HTTP integration', () => {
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
    vi.mocked(getRecurrenceSeries).mockResolvedValue(detail);
    vi.mocked(listRecurrenceSeries).mockResolvedValue(
      recurrenceSeriesListResponseSchema.parse({
        series: [{ ...series, planned_title: 'Daily sweep' }],
        returned: 1,
        next_cursor: null,
      }),
    );
    vi.mocked(previewRecurrence).mockResolvedValue(
      recurrencePreviewResultSchema.parse({
        series_id: seriesId,
        project_id: projectId,
        local_dates: ['2026-11-20'],
      }),
    );
    vi.mocked(createRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
    vi.mocked(editRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
    vi.mocked(pauseRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
    vi.mocked(resumeRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
    vi.mocked(endRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
    vi.mocked(reauthorizeRecurrenceSeries).mockResolvedValue({
      value: series,
      replayed: false,
    });
  });

  it('lists series with the project read policy and carries the continuation', async () => {
    const result = await request({ method: 'GET', url: base });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ returned: 1, next_cursor: null });
    // The listing carries the current revision's authored title so a reader can
    // tell series apart without a detail request per row.
    expect(result.json().series[0]?.planned_title).toBe('Daily sweep');
    expect(
      recurrenceSeriesListResponseSchema.safeParse(result.json()).success,
    ).toBe(true);
  });

  it('rejects an undeclared query on detail without reading or mutating', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${seriesId}?limit=10`,
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(getRecurrenceSeries).not.toHaveBeenCalled();
  });

  it('rejects an undeclared query on a write without mutating', async () => {
    const result = await request({
      method: 'POST',
      url: `${base}/${seriesId}/pause?force=true`,
      headers: { 'if-match': '"3"', 'idempotency-key': key },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(pauseRecurrenceSeries).not.toHaveBeenCalled();
  });

  it('rejects an undeclared query on create before any write', async () => {
    const result = await request({
      method: 'POST',
      url: `${base}?unexpected=true`,
      headers: { 'idempotency-key': key },
      payload: {
        cadence: 'daily',
        interval: 1,
        start_local_date: '2026-11-20',
        timezone: 'UTC',
        planned: { title: 'Daily sweep' },
      },
    });
    expect(result.statusCode).toBe(400);
    expect(result.json().error.code).toBe('validation_failed');
    expect(createRecurrenceSeries).not.toHaveBeenCalled();
  });

  it('reads back the exact current series version as a strong ETag', async () => {
    const result = await request({
      method: 'GET',
      url: `${base}/${seriesId}`,
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers.etag).toBe(`"${series.version}"`);
    expect(recurrenceSeriesDetailSchema.safeParse(result.json()).success).toBe(
      true,
    );
  });
});
