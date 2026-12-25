import { describe, expect, it, vi } from 'vitest';
import { projectListResponseSchema, projectSchema } from '@arkebraid/contracts';
import type { ApiClient } from './api.js';
import {
  AGENT_PROJECT_PAGE_LIMIT,
  agentProjectPageUrl,
  appendAgentProjects,
  grantUpdateBody,
  orderedCapabilities,
  requestAgentProjectPage,
} from './Agents.js';

type Project = ReturnType<typeof projectSchema.parse>;

function project(id: string, name: string): Project {
  return {
    id,
    workspace_id: '44444444-4444-4444-8444-444444444444',
    name,
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    status: 'active',
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

const cursor = '55555555-5555-4555-8555-555555555555';

describe('agent project pagination', () => {
  it('keeps the exact first-page request options', () => {
    expect(agentProjectPageUrl(null)).toBe('/projects?limit=100');
    expect(AGENT_PROJECT_PAGE_LIMIT).toBe(100);
  });

  it('appends the cursor page by page', () => {
    expect(agentProjectPageUrl(cursor)).toBe(
      `/projects?limit=100&cursor=${cursor}`,
    );
  });

  it('appends a page without duplicating already loaded projects', () => {
    const first = [project('11111111-1111-4111-8111-111111111111', 'One')];
    const next = [
      project('11111111-1111-4111-8111-111111111111', 'One'),
      project('22222222-2222-4222-8222-222222222222', 'Two'),
    ];
    const merged = appendAgentProjects(first, next);
    expect(merged.map((item) => item.id)).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]);
  });

  it('requests a page with the shared signal and exact URL', async () => {
    const controller = new AbortController();
    const page = {
      projects: [project(cursor, 'Next')],
      returned: 1,
      next_cursor: null,
    };
    const request = vi.fn(async () => page);
    const api = { request } as unknown as Pick<ApiClient, 'request'>;
    await expect(
      requestAgentProjectPage(api, cursor, controller.signal),
    ).resolves.toEqual(page);
    expect(request).toHaveBeenCalledWith(
      `/projects?limit=100&cursor=${cursor}`,
      projectListResponseSchema,
      { signal: controller.signal },
    );
  });

  it('rejects a page response that arrives after cancellation', async () => {
    const controller = new AbortController();
    let resolve!: (value: unknown) => void;
    const request = vi.fn(
      () =>
        new Promise((pending) => {
          resolve = pending;
        }),
    );
    const api = { request } as unknown as Pick<ApiClient, 'request'>;
    const pending = requestAgentProjectPage(api, null, controller.signal);
    controller.abort();
    resolve({
      projects: [],
      returned: 0,
      next_cursor: null,
    });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('agent grant preset handling', () => {
  it('omits an untouched preset so an older client never overwrites one', () => {
    expect(
      grantUpdateBody({
        level: 'write',
        pullEnabled: true,
        preset: 'worker',
        presetTouched: false,
      }),
    ).toEqual({ level: 'write', pull_enabled: true });
  });

  it('sends the selected preset and an explicit null to clear to legacy', () => {
    expect(
      grantUpdateBody({
        level: 'write',
        pullEnabled: false,
        preset: 'planner',
        presetTouched: true,
      }),
    ).toEqual({ level: 'write', pull_enabled: false, preset: 'planner' });
    expect(
      grantUpdateBody({
        level: 'read',
        pullEnabled: false,
        preset: null,
        presetTouched: true,
      }),
    ).toEqual({ level: 'read', pull_enabled: false, preset: null });
  });

  it('lists capabilities in the fixed order, never the server order', () => {
    expect(
      orderedCapabilities(['execute', 'read', 'reference', 'collaborate']),
    ).toEqual(['read', 'reference', 'collaborate', 'execute']);
    expect(orderedCapabilities(['read'])).toEqual(['read']);
    expect(orderedCapabilities([])).toEqual([]);
  });
});
