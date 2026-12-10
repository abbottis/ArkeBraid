import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { bootstrapOwner } from './bootstrap.js';

const neverConnectingPool = {
  connect: () => {
    throw new Error('connect should not be called during input validation');
  },
} as unknown as Pool;

describe('bootstrapOwner', () => {
  it('rejects blank workspace and owner names without connecting', async () => {
    await expect(
      bootstrapOwner(neverConnectingPool, {
        workspaceName: '   ',
        ownerDisplayName: 'Owner',
      }),
    ).rejects.toThrow(/workspaceName/);

    await expect(
      bootstrapOwner(neverConnectingPool, {
        workspaceName: 'Workspace',
        ownerDisplayName: '',
      }),
    ).rejects.toThrow(/ownerDisplayName/);
  });

  it('rejects names longer than 200 characters without connecting', async () => {
    const longName = 'x'.repeat(201);
    await expect(
      bootstrapOwner(neverConnectingPool, {
        workspaceName: longName,
        ownerDisplayName: 'Owner',
      }),
    ).rejects.toThrow(/workspaceName/);

    await expect(
      bootstrapOwner(neverConnectingPool, {
        workspaceName: 'Workspace',
        ownerDisplayName: longName,
      }),
    ).rejects.toThrow(/ownerDisplayName/);
  });
});
