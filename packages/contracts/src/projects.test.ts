import { describe, expect, it } from 'vitest';
import {
  projectCreateSchema,
  projectListQuerySchema,
  projectPatchSchema,
  projectSchema,
} from './index.js';

describe('project boundaries', () => {
  it.each([
    'workspace_id',
    'principal_id',
    'actor_id',
    'version',
    'status',
    'claim',
    'generation',
    'project_access',
    'audit',
    '__proto__',
    'id',
  ])(
    'rejects client-supplied protected field %s without dropping it',
    (field) => {
      expect(
        projectPatchSchema.safeParse({ name: 'Valid name', [field]: 'forged' })
          .success,
      ).toBe(false);
    },
  );
  it('preserves authored whitespace and accepts paused-planning descriptive data', () => {
    expect(
      projectPatchSchema.parse({
        name: '  Plan  ',
        description: '  User text\n',
      }),
    ).toEqual({ name: '  Plan  ', description: '  User text\n' });
  });
  it.each([
    {},
    { name: '   ' },
    { name: 'x'.repeat(201) },
    { description: 'x'.repeat(20_001) },
    { objective: null },
    { working_rules: 42 },
  ])('rejects empty/invalid/oversized patches', (patch) => {
    expect(projectPatchSchema.safeParse(patch).success).toBe(false);
  });
  it('bounds pagination and rejects client workspace selectors', () => {
    expect(projectListQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(projectListQuerySchema.parse({ limit: '100' })).toEqual({
      limit: 100,
    });
    for (const query of [
      { limit: '101' },
      { limit: '0' },
      { limit: '1e2' },
      { limit: ['1', '2'] },
      { workspace_id: 'forged' },
    ])
      expect(projectListQuerySchema.safeParse(query).success).toBe(false);
  });

  it('accepts optional repository metadata and clears fields independently', () => {
    const metadata = {
      repo_url: 'https://example.test/team/plan.git',
      repo_default_branch: 'release/v1',
      repo_monorepo_dir: 'products/Plan online',
    };
    expect(
      projectCreateSchema.parse({ name: 'Plan', ...metadata }),
    ).toMatchObject(metadata);
    expect(projectPatchSchema.parse(metadata)).toEqual(metadata);
    expect(projectPatchSchema.parse({ repo_url: null })).toEqual({
      repo_url: null,
    });
    expect(projectCreateSchema.parse({ name: 'Plan' })).not.toHaveProperty(
      'repo_url',
    );
  });

  it.each([
    { repo_url: 'https://user:secret@example.test/team/plan.git' },
    { repo_url: 'ssh://git@example.test/team/plan.git' },
    { repo_url: 'https://example.test/team/plan.git?token=secret' },
    { repo_url: 'https://example.test/team/plan.git#secret' },
    { repo_url: 'https://example.test/team/plan.git\n' },
    { repo_url: 'https:///example.test/team/plan.git' },
    { repo_url: 'file:///local/plan.git' },
    { repo_default_branch: 'release//v1' },
    { repo_default_branch: 'release/@{1}' },
    { repo_default_branch: 'release/v1.lock' },
    { repo_default_branch: 'release .. v1' },
    { repo_monorepo_dir: '/apps/client' },
    { repo_monorepo_dir: '../apps/client' },
    { repo_monorepo_dir: 'apps/.. /client' },
    { repo_monorepo_dir: 'apps/./client' },
    { repo_monorepo_dir: 'apps//client' },
    { repo_monorepo_dir: 'C:\\apps\\client' },
  ])(
    'rejects malformed repository metadata %j on create and patch',
    (fields) => {
      expect(
        projectCreateSchema.safeParse({ name: 'Plan', ...fields }).success,
      ).toBe(false);
      expect(projectPatchSchema.safeParse(fields).success).toBe(false);
    },
  );

  it('accepts an optional readiness policy on create and patch', () => {
    const readinessPolicy = {
      mode: 'strict',
      require_description: false,
      require_acceptance_criteria: true,
    };
    expect(projectCreateSchema.parse({ name: 'Plan' })).not.toHaveProperty(
      'readiness_policy',
    );
    expect(
      projectCreateSchema.parse({
        name: 'Plan',
        readiness_policy: readinessPolicy,
      }),
    ).toMatchObject({ readiness_policy: readinessPolicy });
    expect(
      projectPatchSchema.parse({ readiness_policy: readinessPolicy }),
    ).toEqual({ readiness_policy: readinessPolicy });
    for (const value of [
      { readiness_policy: { mode: 'blocking' } },
      { readiness_policy: { require_description: 'yes' } },
      { readiness_policy: { unknown: true } },
      { readiness_policy: undefined },
    ])
      expect(projectPatchSchema.safeParse(value).success).toBe(false);
  });

  it('fills repository fields when replaying a pre-P3.4 project projection', () => {
    const oldProject = {
      id: '00000000-0000-4000-8000-000000000001',
      workspace_id: '00000000-0000-4000-8000-000000000002',
      name: 'Plan',
      description: '',
      objective: '',
      working_rules: '',
      status: 'active',
      version: 1,
      created_at: '2026-11-19T12:00:00.000Z',
      updated_at: '2026-11-19T12:00:00.000Z',
    };
    expect(projectSchema.parse(oldProject)).toEqual({
      ...oldProject,
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      readiness_policy: {
        mode: 'advisory',
        require_description: true,
        require_acceptance_criteria: false,
      },
    });
    expect(
      projectSchema.safeParse({
        ...oldProject,
        repo_url: 'https://example.test/team/plan.git?token=secret',
      }).success,
    ).toBe(false);
  });
});
