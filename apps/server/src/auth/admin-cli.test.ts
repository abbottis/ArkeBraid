import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  revokeAgentToken: vi.fn(),
  provisionOwnerCredentials: vi.fn(),
  createAgentCredentials: vi.fn(),
  issueAgentCredentials: vi.fn(),
}));

vi.mock('@arkebraid/db', () => ({
  createDatabase: mocks.createDatabase,
  revokeAgentToken: mocks.revokeAgentToken,
}));

vi.mock('./credentials.js', () => ({
  provisionOwnerCredentials: mocks.provisionOwnerCredentials,
  createAgentCredentials: mocks.createAgentCredentials,
  issueAgentCredentials: mocks.issueAgentCredentials,
}));

import {
  parseExpiresAt,
  parseUuid,
  readPasswordLine,
  readPasswordInput,
  runAdminCli,
  type AdminCliIo,
} from './admin-cli.js';

describe('bounded credential input stream', () => {
  it('waits for all chunks and preserves split Unicode and a leading BOM', async () => {
    const original = '\uFEFF😀 correct horse battery\r\n';
    const bytes = Buffer.from(original);
    async function* chunks() {
      yield bytes.subarray(0, 5);
      await new Promise<void>((resolve) => setImmediate(resolve));
      yield bytes.subarray(5);
    }
    expect(await readPasswordInput(chunks())).toBe(original);
  });

  it('rejects an oversized stream even when its first chunk is a valid password', async () => {
    async function* chunks() {
      yield Buffer.alloc(20, 0x61);
      await new Promise<void>((resolve) => setImmediate(resolve));
      yield Buffer.alloc(495, 0x61);
    }
    await expect(readPasswordInput(chunks())).rejects.toThrow(
      'standard input is too long',
    );
  });

  it('rejects malformed UTF-8 instead of silently replacing password bytes', async () => {
    async function* chunks() {
      yield Buffer.from([0xff, 0x61]);
    }
    await expect(readPasswordInput(chunks())).rejects.toThrow(
      'standard input must be valid UTF-8',
    );
  });
});

function createIo() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: AdminCliIo = {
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

const databaseUrl = 'postgresql://127.0.0.1:5432/arkebraid_test';

describe('admin CLI pure helpers', () => {
  it('removes exactly one final newline delimiter', () => {
    expect(readPasswordLine('secret\n')).toBe('secret');
    expect(readPasswordLine('secret\r\n')).toBe('secret');
    expect(readPasswordLine('secret')).toBe('secret');
    expect(readPasswordLine('  secret  \n')).toBe('  secret  ');
  });

  it('rejects extra lines', () => {
    expect(() => readPasswordLine('secret\nmore')).toThrow();
    expect(() => readPasswordLine('secret\n\n')).toThrow();
  });

  it('parses a valid expiry and rejects an invalid one', () => {
    expect(parseExpiresAt('2027-01-01T00:00:00.000Z').toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
    expect(() => parseExpiresAt('not-a-date')).toThrow();
    expect(() => parseExpiresAt(undefined)).toThrow();
  });

  it('parses UUID arguments only', () => {
    const uuid = '00000000-0000-4000-8000-000000000001';
    expect(parseUuid(uuid, 'AGENT_ID')).toBe(uuid);
    expect(() => parseUuid('not-a-uuid', 'AGENT_ID')).toThrow();
  });
});

describe('admin CLI commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('provisions owner credentials and does not echo the password', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.provisionOwnerCredentials.mockResolvedValue({
      credentialId: 'credential-1',
      version: 1,
    });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'provision-owner'],
      { DATABASE_URL: databaseUrl, OWNER_LOGIN: 'owner' },
      '  s3cret password  \n',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({
      ok: true,
      credentialId: 'credential-1',
      version: 1,
    });
    expect(stdout.join('')).not.toContain('s3cret');
    expect(mocks.provisionOwnerCredentials).toHaveBeenCalledWith(
      database.pool,
      { login: 'owner', password: '  s3cret password  ' },
    );
    expect(database.close).toHaveBeenCalled();
  });

  it('rejects a multi-line password without echoing it', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'provision-owner'],
      { DATABASE_URL: databaseUrl, OWNER_LOGIN: 'owner' },
      'first\nsecond\n',
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr.join(''))).toEqual({
      ok: false,
      error: 'invalid_arguments',
    });
    expect(stderr.join('')).not.toContain('first');
    expect(mocks.provisionOwnerCredentials).not.toHaveBeenCalled();
    expect(database.close).toHaveBeenCalled();
  });

  it('creates an agent and prints the raw token only on success', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const expiresAt = new Date('2027-01-01T00:00:00.000Z');
    mocks.createAgentCredentials.mockResolvedValue({
      principalId: 'principal-1',
      tokenId: 'token-1',
      expiresAt,
      token: 'ab_raw_token',
    });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'create-agent'],
      {
        DATABASE_URL: databaseUrl,
        AGENT_NAME: 'Agent',
        TOKEN_LABEL: 'label',
        TOKEN_EXPIRES_AT: '2027-01-01T00:00:00.000Z',
      },
      '',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({
      ok: true,
      principalId: 'principal-1',
      tokenId: 'token-1',
      expiresAt: '2027-01-01T00:00:00.000Z',
      token: 'ab_raw_token',
    });
    expect(mocks.createAgentCredentials).toHaveBeenCalledWith(database.pool, {
      name: 'Agent',
      label: 'label',
      expiresAt,
    });
  });

  it('validates an agent id for issue-token without echoing it', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'issue-token'],
      {
        DATABASE_URL: databaseUrl,
        AGENT_ID: 'not-a-uuid',
        TOKEN_EXPIRES_AT: '2027-01-01T00:00:00.000Z',
      },
      '',
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr.join(''))).toEqual({
      ok: false,
      error: 'invalid_arguments',
    });
    expect(stderr.join('')).not.toContain('not-a-uuid');
    expect(mocks.issueAgentCredentials).not.toHaveBeenCalled();
  });

  it('revokes a token and reports the canonical result', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    mocks.revokeAgentToken.mockResolvedValue(true);
    const { stdout, stderr, io } = createIo();
    const tokenId = '00000000-0000-4000-8000-000000000001';

    const code = await runAdminCli(
      ['node', 'cli', 'revoke-token'],
      { DATABASE_URL: databaseUrl, TOKEN_ID: tokenId },
      '',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({ ok: true, revoked: true });
    expect(mocks.revokeAgentToken).toHaveBeenCalledWith(database.pool, tokenId);
  });

  it('rejects unknown commands, extra arguments and a missing database URL', async () => {
    const { io: unknownIo } = createIo();
    expect(await runAdminCli(['node', 'cli', 'bogus'], {}, '', unknownIo)).toBe(
      1,
    );

    const { io: extraIo } = createIo();
    expect(
      await runAdminCli(
        ['node', 'cli', 'provision-owner', 'extra'],
        { DATABASE_URL: databaseUrl },
        '',
        extraIo,
      ),
    ).toBe(1);

    const { io: missingIo } = createIo();
    expect(
      await runAdminCli(['node', 'cli', 'provision-owner'], {}, '', missingIo),
    ).toBe(1);
    expect(mocks.createDatabase).not.toHaveBeenCalled();
  });

  it('emits a generic error and never echoes database details', async () => {
    mocks.createDatabase.mockImplementation(() => {
      throw new Error(`cannot connect to ${databaseUrl}`);
    });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'provision-owner'],
      { DATABASE_URL: databaseUrl, OWNER_LOGIN: 'owner' },
      'password\n',
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    const payload = JSON.parse(stderr.join(''));
    expect(payload).toEqual({ ok: false, error: 'operation_failed' });
    expect(stderr.join('')).not.toContain(databaseUrl);
    expect(stderr.join('')).not.toContain('owner');
  });
});
