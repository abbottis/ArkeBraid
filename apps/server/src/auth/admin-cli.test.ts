import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  revokeAgentToken: vi.fn(),
  provisionOwnerCredentials: vi.fn(),
  createAgentCredentials: vi.fn(),
  issueAgentCredentials: vi.fn(),
  INITIAL_OWNER_ID: '00000000-0000-4000-8000-000000000002',
  INITIAL_WORKSPACE_ID: '00000000-0000-4000-8000-000000000001',
  lockAuthAdmin: vi.fn().mockResolvedValue(undefined),
  writeAuthAudit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@arkebraid/db', () => ({
  createDatabase: mocks.createDatabase,
  revokeAgentToken: mocks.revokeAgentToken,
  INITIAL_OWNER_ID: mocks.INITIAL_OWNER_ID,
  INITIAL_WORKSPACE_ID: mocks.INITIAL_WORKSPACE_ID,
  lockAuthAdmin: mocks.lockAuthAdmin,
  writeAuthAudit: mocks.writeAuthAudit,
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
  const client = {
    query: vi.fn(),
    release: vi.fn(),
  };
  return {
    pool: {
      connect: vi.fn().mockResolvedValue(client),
    },
    client,
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function primeClientQuery(
  database: ReturnType<typeof fakeDatabase>,
  options: {
    principalRows?: ReadonlyArray<Record<string, unknown>>;
    updateRowCount?: number;
    deleteRowCount?: number;
  } = {},
) {
  const principalRows = options.principalRows ?? [{ id: 'principal-1' }];
  database.client.query.mockImplementation((sql: string) => {
    if (sql.includes('FROM public.principals')) {
      return Promise.resolve({
        rows: principalRows,
        rowCount: principalRows.length,
      });
    }
    if (sql.includes('UPDATE public.sessions')) {
      return Promise.resolve({
        rows: [],
        rowCount: options.updateRowCount ?? 2,
      });
    }
    if (sql.includes('DELETE FROM public.mfa_totp_factors')) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    if (sql.includes('DELETE FROM public.mfa_recovery_codes')) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    if (sql.includes('DELETE FROM public.oidc_identities')) {
      return Promise.resolve({
        rows: [],
        rowCount: options.deleteRowCount ?? 3,
      });
    }
    if (sql.includes('INSERT INTO public.oidc_identities')) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }
    return Promise.resolve({ rows: [], rowCount: 0 });
  });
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

describe('admin CLI auth recovery commands', () => {
  const principalId = '00000000-0000-4000-8000-00000000000a';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resets MFA factors, revokes sessions and audits the action', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    primeClientQuery(database, { updateRowCount: 2 });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'reset-mfa'],
      { DATABASE_URL: databaseUrl, PRINCIPAL_ID: principalId },
      '',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({
      ok: true,
      revokedSessions: 2,
    });
    expect(database.client.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM public.mfa_totp_factors'),
      [mocks.INITIAL_WORKSPACE_ID, principalId],
    );
    expect(database.client.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM public.mfa_recovery_codes'),
      [mocks.INITIAL_WORKSPACE_ID, principalId],
    );
    expect(database.client.query).toHaveBeenCalledWith('COMMIT');
    expect(mocks.writeAuthAudit).toHaveBeenCalledWith(database.client, {
      workspaceId: mocks.INITIAL_WORKSPACE_ID,
      actorId: mocks.INITIAL_OWNER_ID,
      event: 'mfa_reset_by_admin',
      subjectId: principalId,
    });
  });

  it('fails reset-mfa when the human principal is unavailable', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    primeClientQuery(database, { principalRows: [] });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'reset-mfa'],
      { DATABASE_URL: databaseUrl, PRINCIPAL_ID: principalId },
      '',
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr.join(''))).toEqual({
      ok: false,
      error: 'operation_failed',
    });
    expect(database.client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mocks.writeAuthAudit).not.toHaveBeenCalled();
  });

  it('unlinks an OIDC identity and audits the action', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    primeClientQuery(database, { deleteRowCount: 1 });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'unlink-oidc'],
      { DATABASE_URL: databaseUrl, PRINCIPAL_ID: principalId },
      '',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({ ok: true, unlinked: 1 });
    expect(database.client.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM public.oidc_identities'),
      [mocks.INITIAL_WORKSPACE_ID, principalId],
    );
    expect(mocks.writeAuthAudit).toHaveBeenCalledWith(database.client, {
      workspaceId: mocks.INITIAL_WORKSPACE_ID,
      actorId: mocks.INITIAL_OWNER_ID,
      event: 'oidc_unlinked_by_admin',
      subjectId: principalId,
    });
  });

  it('links an OIDC identity for an active human principal and audits it', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    primeClientQuery(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'link-oidc'],
      {
        DATABASE_URL: databaseUrl,
        PRINCIPAL_ID: principalId,
        OIDC_ISSUER: 'https://issuer.example',
        OIDC_SUBJECT: 'subject-1',
      },
      '',
      io,
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toEqual({ ok: true, linked: true });
    expect(database.client.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.oidc_identities'),
      [
        mocks.INITIAL_WORKSPACE_ID,
        principalId,
        'https://issuer.example',
        'subject-1',
      ],
    );
    expect(mocks.writeAuthAudit).toHaveBeenCalledWith(database.client, {
      workspaceId: mocks.INITIAL_WORKSPACE_ID,
      actorId: mocks.INITIAL_OWNER_ID,
      event: 'oidc_linked_by_admin',
      subjectId: principalId,
    });
  });

  it('rejects a non-https OIDC issuer without opening a transaction', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'link-oidc'],
      {
        DATABASE_URL: databaseUrl,
        PRINCIPAL_ID: principalId,
        OIDC_ISSUER: 'http://issuer.example',
        OIDC_SUBJECT: 'subject-1',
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
    expect(database.pool.connect).not.toHaveBeenCalled();
    expect(mocks.writeAuthAudit).not.toHaveBeenCalled();
  });

  it('rejects a blank OIDC subject', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'link-oidc'],
      {
        DATABASE_URL: databaseUrl,
        PRINCIPAL_ID: principalId,
        OIDC_ISSUER: 'https://issuer.example',
        OIDC_SUBJECT: '   ',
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
    expect(database.pool.connect).not.toHaveBeenCalled();
  });

  it('rejects an invalid PRINCIPAL_ID for unlink-oidc', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'unlink-oidc'],
      { DATABASE_URL: databaseUrl, PRINCIPAL_ID: 'not-a-uuid' },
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
    expect(database.pool.connect).not.toHaveBeenCalled();
  });

  it('fails link-oidc when the human principal is not active', async () => {
    const database = fakeDatabase();
    mocks.createDatabase.mockReturnValue(database);
    primeClientQuery(database, { principalRows: [] });
    const { stdout, stderr, io } = createIo();

    const code = await runAdminCli(
      ['node', 'cli', 'link-oidc'],
      {
        DATABASE_URL: databaseUrl,
        PRINCIPAL_ID: principalId,
        OIDC_ISSUER: 'https://issuer.example',
        OIDC_SUBJECT: 'subject-1',
      },
      '',
      io,
    );

    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(JSON.parse(stderr.join(''))).toEqual({
      ok: false,
      error: 'operation_failed',
    });
    expect(database.client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mocks.writeAuthAudit).not.toHaveBeenCalled();
  });
});
