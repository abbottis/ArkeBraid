import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import type { AgentAction, AgentPreset } from '@arkebraid/contracts';
import { DomainError, authorizedProject, type Actor } from './context.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const agentId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const tokenHash = 'b'.repeat(64);

interface Acl {
  level: 'read' | 'write';
  preset: AgentPreset | null;
}

const agent: Actor = {
  workspaceId,
  principalId: agentId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/**
 * The lock order, fencing and credential checks are exercised by the existing
 * authorization suites; this fake only feeds the two rows `authorizedProject`
 * reads so the capability gate itself can be asserted in isolation.
 */
function fakeClient(acl: Acl): PoolClient {
  const query = async (
    sql: string,
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
    const normalized = normalize(sql);
    if (
      normalized === 'BEGIN' ||
      normalized === 'COMMIT' ||
      normalized === 'ROLLBACK' ||
      normalized.startsWith('SET LOCAL') ||
      normalized.includes('pg_advisory_xact_lock')
    )
      return { rows: [], rowCount: 0 };
    if (normalized.includes('FROM public.projects AS p'))
      return {
        rows: [
          {
            id: projectId,
            workspace_id: workspaceId,
            name: 'Fixture project',
            status: 'active',
            version: 1,
          },
        ],
        rowCount: 1,
      };
    if (normalized.includes('FROM public.project_access'))
      return {
        rows: [
          {
            level: acl.level,
            role: acl.level === 'write' ? 'contributor' : 'viewer',
            pull_enabled: false,
            preset: acl.preset,
          },
        ],
        rowCount: 1,
      };
    throw new Error(`Unrouted SQL: ${normalized}`);
  };
  return {
    query,
    release() {},
    on() {},
    off() {},
  } as unknown as PoolClient;
}

function run(
  acl: Acl,
  level: 'read' | 'write' | 'maintain',
  action?: AgentAction,
  owner = false,
) {
  return authorizedProject(
    fakeClient(acl),
    agent,
    owner,
    projectId,
    level,
    false,
    action,
  );
}

describe('locked domain capability enforcement', () => {
  it('lets a legacy NULL grant reach every classified action', async () => {
    const acl: Acl = { level: 'write', preset: null };
    for (const action of [
      'read',
      'task.create',
      'claim',
      'result',
      'comment.create',
      'decision.propose',
      'project.update',
      'member.grant',
      'import',
      'link.sync',
      'reference.add',
    ] as AgentAction[])
      await expect(run(acl, 'write', action)).resolves.toBeDefined();
  });

  it('fails closed when a write-like agent call carries no classified action', async () => {
    await expect(
      run({ level: 'write', preset: null }, 'write'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      run({ level: 'write', preset: null }, 'maintain'),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('restricts a worker preset to execute and collaborate', async () => {
    const acl: Acl = { level: 'write', preset: 'worker' };
    await expect(run(acl, 'write', 'claim')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'result')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'comment.create')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'task.create')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(run(acl, 'write', 'project.update')).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('gives a worker the narrow reference.add grant but not reference.remove', async () => {
    const worker: Acl = { level: 'write', preset: 'worker' };
    await expect(run(worker, 'write', 'reference.add')).resolves.toBeDefined();
    await expect(
      run(worker, 'write', 'reference.remove'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const reviewer: Acl = { level: 'write', preset: 'reviewer' };
    await expect(run(reviewer, 'write', 'reference.add')).rejects.toMatchObject(
      { code: 'forbidden' },
    );
  });

  it('classifies link.sync as its own action, allowed with creation', async () => {
    await expect(
      run({ level: 'write', preset: null }, 'write', 'link.sync'),
    ).resolves.toBeDefined();
    await expect(
      run({ level: 'write', preset: 'planner' }, 'write', 'link.sync'),
    ).resolves.toBeDefined();
    // link.sync shares link.create's `plan` category, so an execute-only
    // worker preset cannot reach it either.
    await expect(
      run({ level: 'write', preset: 'worker' }, 'write', 'link.sync'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      run({ level: 'write', preset: 'reviewer' }, 'write', 'link.sync'),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('never lets a preset or a legacy grant reach recovery or quick completion', async () => {
    for (const preset of [null, 'planner', 'worker', 'reviewer'] as const) {
      await expect(
        run({ level: 'write', preset }, 'write', 'recover'),
      ).rejects.toMatchObject({ code: 'forbidden' });
      await expect(
        run({ level: 'write', preset }, 'write', 'task.quick-complete'),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('restricts a planner preset to plan and collaborate', async () => {
    const acl: Acl = { level: 'write', preset: 'planner' };
    await expect(run(acl, 'write', 'task.create')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'question.answer')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'claim')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(run(acl, 'write', 'import')).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('restricts a reviewer preset to read and nonbinding collaboration', async () => {
    const acl: Acl = { level: 'write', preset: 'reviewer' };
    await expect(run(acl, 'write', 'read')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'question.answer')).resolves.toBeDefined();
    await expect(run(acl, 'write', 'claim')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(run(acl, 'maintain', 'decision.accept')).rejects.toMatchObject(
      {
        code: 'forbidden',
      },
    );
  });

  it('stays dormant while the grant is read-level', async () => {
    const acl: Acl = { level: 'read', preset: 'planner' };
    // A read-level call is never gated, even without a classified action.
    await expect(run(acl, 'read')).resolves.toBeDefined();
    // A read grant still cannot write, regardless of the preset.
    await expect(run(acl, 'write', 'read')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(run(acl, 'maintain', 'read')).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('gates maintain-level agent calls by the preset under the same lock', async () => {
    await expect(
      run({ level: 'write', preset: null }, 'maintain', 'project.update'),
    ).resolves.toBeDefined();
    await expect(
      run({ level: 'write', preset: 'worker' }, 'maintain', 'project.update'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      run({ level: 'write', preset: 'planner' }, 'maintain', 'project.update'),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('fails closed for an unknown stored preset', async () => {
    const acl = { level: 'write', preset: 'bogus' } as unknown as Acl;
    await expect(run(acl, 'write', 'task.create')).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('never gates the workspace owner', async () => {
    const acl: Acl = { level: 'read', preset: 'reviewer' };
    await expect(run(acl, 'maintain', undefined, true)).resolves.toBeDefined();
  });

  it('still enforces the level check before the capability check', async () => {
    await expect(
      run({ level: 'read', preset: 'worker' }, 'write', 'claim'),
    ).rejects.toBeInstanceOf(DomainError);
  });
});
