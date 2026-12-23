import { describe, expect, it, vi } from 'vitest';
import { contextQuerySchema } from '@arkebraid/contracts';
import { encode } from './pagination.js';

const state = vi.hoisted(() => ({
  client: undefined as unknown as {
    query: ReturnType<typeof vi.fn>;
  },
}));

vi.mock('./context.js', async (original) => ({
  ...(await original<typeof import('./context.js')>()),
  readTransaction: vi.fn(
    async (_pool: unknown, run: (client: unknown) => Promise<unknown>) =>
      run(state.client),
  ),
  fenceActor: vi.fn(async () => null),
  authorizedProject: vi.fn(async () => projectRow),
}));

const workspaceId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const referenceId = '00000000-0000-4000-8000-000000000005';
const instant = '2026-12-16T00:00:00.000Z';

const projectRow = {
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
  created_at: new Date(instant),
  updated_at: new Date(instant),
};

const artifactRow = {
  id: referenceId,
  workspace_id: workspaceId,
  project_id: projectId,
  task_id: taskId,
  progress_id: null,
  provider: 'https',
  kind: 'document_url',
  repo_owner: null,
  repo_name: null,
  external_ref: null,
  url: 'https://example.test/spec',
  title: '',
  label: 'Specification',
  source: 'user',
  revision: null,
  commit: null,
  version: null,
  cached_state: null,
  cached_synced_at: null,
  created_by_id: principalId,
  created_at: instant,
  cursor_at: '2026-12-16T00:00:00.000000Z',
};

function makeArtifactRow(index: number): typeof artifactRow {
  return {
    ...artifactRow,
    id: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, '0')}`,
    url: `https://example.test/spec-${index}`,
    cursor_at: `2026-12-16T00:00:${String(index).padStart(2, '0')}.000000Z`,
  };
}

function installClient(count = 1): void {
  state.client = {
    query: vi.fn(async (sql: string) => {
      if (/SELECT now\(\)/.test(sql)) {
        return { rows: [{ now: new Date(instant) }], rowCount: 1 };
      }
      if (/FROM public\.principals/.test(sql)) {
        return {
          rows: [{ kind: 'human', display_name: 'Fixture human' }],
          rowCount: 1,
        };
      }
      if (/FROM public\.project_access/.test(sql)) {
        return {
          rows: [{ level: 'read', pull_enabled: false }],
          rowCount: 1,
        };
      }
      if (/md5\(l\.provider/.test(sql)) {
        return {
          rows:
            count === 1
              ? [artifactRow]
              : Array.from({ length: count }, (_unused, index) =>
                  makeArtifactRow(index),
                ),
          rowCount: count,
        };
      }
      if (/id = ANY\(\$3::uuid\[\]\)/.test(sql)) {
        return {
          rows: [{ id: taskId, number: 12, title: 'Artifact task' }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
}

const { getProjectContext } = await import('./startup-context.js');

const actor = {
  workspaceId,
  principalId,
  proof: {
    kind: 'api_token' as const,
    tokenId: '00000000-0000-4000-8000-0000000000aa',
    tokenHash: '0'.repeat(64),
  },
};

describe('project startup context references opt-in', () => {
  it('omits optional sections by default', async () => {
    installClient();
    const context = await getProjectContext(
      {} as never,
      actor,
      projectId,
      contextQuerySchema.parse({}),
    );
    expect(context.references).toBeUndefined();
    expect(context.decisions).toBeUndefined();
    expect(
      context.truncation.sections.map((section) => section.section),
    ).not.toContain('references');
    expect(
      context.truncation.sections.map((section) => section.section),
    ).not.toContain('decisions');
  });

  it('adds only the references section when selected independently', async () => {
    installClient();
    const context = await getProjectContext(
      {} as never,
      actor,
      projectId,
      contextQuerySchema.parse({ references: true }),
    );
    expect(context.decisions).toBeUndefined();
    expect(context.references).toMatchObject({
      status: 'available',
      scope: 'project_artifact_references',
      returned: 1,
      items: [
        {
          id: referenceId,
          kind: 'document_url',
          label: 'Specification',
          url: 'https://example.test/spec',
          task: { id: taskId, number: 12, title: 'Artifact task' },
        },
      ],
    });
    expect(
      context.truncation.sections.map((section) => section.section),
    ).toContain('references');
  });

  it('combines decisions and references and carries exact continuation metadata', async () => {
    installClient();
    const context = await getProjectContext(
      {} as never,
      actor,
      projectId,
      contextQuerySchema.parse({
        decisions: true,
        references: true,
        limit: 10,
      }),
    );
    expect(context.references?.status).toBe('available');
    expect(context.decisions).toMatchObject({
      status: 'available',
      scope: 'current_accepted_decisions',
    });
    expect(context.references?.continuation).toBeNull();
  });

  it('carries exact project reference continuation for an overflow page', async () => {
    installClient(3);
    const context = await getProjectContext(
      {} as never,
      actor,
      projectId,
      contextQuerySchema.parse({ references: true, limit: 2 }),
    );
    expect(context.references?.returned).toBe(2);
    const continuation = context.references?.continuation;
    expect(continuation?.path).toBe(`/api/v1/projects/${projectId}/references`);
    expect(continuation?.query).toEqual({
      limit: '2',
      cursor: context.references?.next_cursor,
    });
  });

  it('rejects a reference cursor bound to another selector', async () => {
    installClient();
    const foreign = encode({
      f: 'another-bound-value',
      at: '2026-12-16T00:00:00.000000Z',
      id: referenceId,
    });
    await expect(
      getProjectContext(
        {} as never,
        actor,
        projectId,
        contextQuerySchema.parse({
          references: true,
          references_cursor: foreign,
        }),
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
