import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  setProjectAccess: vi.fn(),
  revokeProjectAccess: vi.fn(),
}));

vi.mock('@arkebraid/db', () => ({
  createDatabase: mocks.createDatabase,
}));

vi.mock('@arkebraid/domain', () => ({
  setProjectAccess: mocks.setProjectAccess,
  revokeProjectAccess: mocks.revokeProjectAccess,
}));

import {
  parseAccessCliArguments,
  runAccessCli,
  type AccessCliIo,
} from './admin-cli.js';

const databaseUrl = 'postgresql://127.0.0.1:5432/arkebraid_test';
const projectId = '00000000-0000-4000-8000-000000000010';
const agentId = '00000000-0000-4000-8000-000000000020';

function createIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: AccessCliIo = {
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: (text) => {
      stderr.push(text);
    },
  };
  return { stdout, stderr, io };
}

function fakeDatabase() {
  return {
    pool: {},
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function validGrantEnv(): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: databaseUrl,
    PROJECT_ID: projectId,
    AGENT_ID: agentId,
    PROJECT_ACCESS_LEVEL: 'write',
  };
}

describe('project access CLI argument validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['unknown command', ['node', 'cli', 'bogus'], validGrantEnv()],
    [
      'extra arguments',
      ['node', 'cli', 'grant-project', 'extra'],
      validGrantEnv(),
    ],
    [
      'missing database URL',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), DATABASE_URL: undefined },
    ],
    [
      'blank database URL',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), DATABASE_URL: '   ' },
    ],
    [
      'invalid project id',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), PROJECT_ID: 'not-a-uuid' },
    ],
    [
      'invalid agent id',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), AGENT_ID: 'not-a-uuid' },
    ],
    [
      'missing access level',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), PROJECT_ACCESS_LEVEL: undefined },
    ],
    [
      'invalid access level',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), PROJECT_ACCESS_LEVEL: 'admin' },
    ],
    [
      'read access with pull enabled',
      ['node', 'cli', 'grant-project'],
      {
        ...validGrantEnv(),
        PROJECT_ACCESS_LEVEL: 'read',
        PROJECT_PULL_ENABLED: 'true',
      },
    ],
    [
      'invalid pull flag',
      ['node', 'cli', 'grant-project'],
      { ...validGrantEnv(), PROJECT_PULL_ENABLED: 'yes' },
    ],
  ])('rejects %s before opening the database', async (_name, argv, env) => {
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      argv as readonly string[],
      env as NodeJS.ProcessEnv,
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      `${JSON.stringify({ ok: false, error: 'invalid_arguments' })}\n`,
    ]);
    expect(mocks.createDatabase).not.toHaveBeenCalled();
  });

  it('parses only the two supported environment-driven commands', () => {
    expect(
      parseAccessCliArguments(
        ['node', 'cli', 'grant-project'],
        validGrantEnv(),
      ),
    ).toEqual({
      ok: true,
      command: 'grant-project',
      databaseUrl,
      projectId,
      agentId,
      level: 'write',
      pullEnabled: false,
    });
    expect(
      parseAccessCliArguments(['node', 'cli', 'revoke-project'], {
        DATABASE_URL: databaseUrl,
        PROJECT_ID: projectId,
        AGENT_ID: agentId,
      }),
    ).toEqual({
      ok: true,
      command: 'revoke-project',
      databaseUrl,
      projectId,
      agentId,
    });
    expect(
      parseAccessCliArguments(['node', 'cli', 'grant-project'], {
        DATABASE_URL: databaseUrl,
        PROJECT_ID: 'bad',
        AGENT_ID: agentId,
      }),
    ).toEqual({ ok: false });
  });
});

describe('project access CLI commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('grants access with the exact validated inputs', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.setProjectAccess.mockResolvedValue({ changed: true });
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'grant-project'],
      {
        ...validGrantEnv(),
        PROJECT_ACCESS_LEVEL: 'read',
        PROJECT_PULL_ENABLED: 'false',
      },
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout).toEqual([
      `${JSON.stringify({ ok: true, changed: true })}\n`,
    ]);
    expect(mocks.createDatabase).toHaveBeenCalledWith(databaseUrl);
    expect(mocks.setProjectAccess).toHaveBeenCalledWith(database.pool, {
      projectId,
      principalId: agentId,
      level: 'read',
      pullEnabled: false,
    });
    expect(mocks.revokeProjectAccess).not.toHaveBeenCalled();
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it('defaults pull eligibility to false when unset', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.setProjectAccess.mockResolvedValue({ changed: false });
    const { stdout, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'grant-project'],
      validGrantEnv(),
      io,
    );

    expect(code).toBe(0);
    expect(stdout).toEqual([
      `${JSON.stringify({ ok: true, changed: false })}\n`,
    ]);
    expect(mocks.setProjectAccess).toHaveBeenCalledWith(
      database.pool,
      expect.objectContaining({ pullEnabled: false }),
    );
  });

  it('revokes access without requiring an access level', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.revokeProjectAccess.mockResolvedValue({ changed: true });
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'revoke-project'],
      {
        DATABASE_URL: databaseUrl,
        PROJECT_ID: projectId,
        AGENT_ID: agentId,
      },
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout).toEqual([
      `${JSON.stringify({ ok: true, changed: true })}\n`,
    ]);
    expect(mocks.revokeProjectAccess).toHaveBeenCalledWith(database.pool, {
      projectId,
      principalId: agentId,
    });
    expect(mocks.setProjectAccess).not.toHaveBeenCalled();
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it('reports a generic operation failure and never echoes inputs', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.setProjectAccess.mockRejectedValue(
      new Error(`${databaseUrl} ${projectId} ${agentId}`),
    );
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'grant-project'],
      validGrantEnv(),
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      `${JSON.stringify({ ok: false, error: 'operation_failed' })}\n`,
    ]);
    expect(stderr.join('')).not.toContain(databaseUrl);
    expect(stderr.join('')).not.toContain(projectId);
    expect(stderr.join('')).not.toContain(agentId);
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it('reports a connection failure generically without closing an unopened pool', async () => {
    mocks.createDatabase.mockImplementation(() => {
      throw new Error(`cannot connect to ${databaseUrl}`);
    });
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'grant-project'],
      validGrantEnv(),
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      `${JSON.stringify({ ok: false, error: 'operation_failed' })}\n`,
    ]);
    expect(stderr.join('')).not.toContain(databaseUrl);
  });

  it('fails the command when the pool cannot be closed', async () => {
    const database = fakeDatabase();
    database.close.mockRejectedValue(new Error('close failed'));
    mocks.createDatabase.mockReturnValue(database);
    mocks.revokeProjectAccess.mockResolvedValue({ changed: true });
    const { stdout, stderr, io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'revoke-project'],
      {
        DATABASE_URL: databaseUrl,
        PROJECT_ID: projectId,
        AGENT_ID: agentId,
      },
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      `${JSON.stringify({ ok: false, error: 'operation_failed' })}\n`,
    ]);
    expect(database.close).toHaveBeenCalledTimes(1);
  });

  it('never reads standard input', async () => {
    const source = readFileSync(
      new URL('./admin-cli.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toContain('stdin');

    const on = vi
      .spyOn(process.stdin, 'on')
      .mockImplementation(() => process.stdin);
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.setProjectAccess.mockResolvedValue({ changed: true });
    const { io } = createIo();

    const code = await runAccessCli(
      ['node', 'cli', 'grant-project'],
      validGrantEnv(),
      io,
    );

    expect(code).toBe(0);
    expect(on).not.toHaveBeenCalled();
    on.mockRestore();
  });
});
