import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1') {
  throw new Error(
    'Authentication assertions require an explicit disposable database guard.',
  );
}
let databaseUrl;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
} catch {
  throw new Error(
    'Authentication assertions require a disposable DATABASE_URL.',
  );
}
if (
  !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
  decodeURIComponent(databaseUrl.pathname) !== '/arkebraid_test' ||
  decodeURIComponent(databaseUrl.username) !== 'arkebraid_test'
) {
  throw new Error(
    'Authentication assertions require the arkebraid_test database and user.',
  );
}

const {
  bootstrapOwner,
  checkDatabase,
  createDatabase,
  getAgentIdentity,
  getOwnerAccount,
  INITIAL_OWNER_ID,
  INITIAL_WORKSPACE_ID,
  provisionOwnerAccount,
  revokeAgentToken,
  runMigrations,
} = await import('../packages/db/dist/index.js');
const { buildApp } = await import('../apps/server/dist/app.js');
const { loadAuthConfig, sessionCookieName } =
  await import('../apps/server/dist/auth/config.js');
const {
  createAgentCredentials,
  generateAgentToken,
  hashAgentToken,
  issueAgentCredentials,
  provisionOwnerCredentials,
} = await import('../apps/server/dist/auth/credentials.js');
const {
  consumeRateLimit,
  createRateLimitStore,
  PostgresSessionStore,
  pruneExpiredAuthRecords,
} = await import('../apps/server/dist/auth/stores.js');
const { AUTH_LIMITS, errorEnvelopeSchema, identityResponseSchema } =
  await import('../packages/contracts/dist/index.js');

const database = createDatabase(process.env.DATABASE_URL);
const competingDatabase = createDatabase(process.env.DATABASE_URL);
const { pool } = database;
const migrationsDirectory = fileURLToPath(
  new URL('../packages/db/migrations/', import.meta.url),
);
const sessionSecret = randomBytes(48).toString('base64url');
const config = loadAuthConfig({
  NODE_ENV: 'test',
  SESSION_SECRET: sessionSecret,
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://arkebraid.test',
  TRUSTED_PROXIES: '',
});
const login = `owner-${randomBytes(8).toString('hex')}@example.test`;
const ownerPassword = `  ${randomBytes(24).toString('base64url')} e\u0301😀  `;
const replacementPassword = `${randomBytes(32).toString('base64url')} 😀`;
const plaintextSecrets = new Set([
  sessionSecret,
  ownerPassword,
  replacementPassword,
]);
const applications = [];
let passedChecks = 0;
let currentCheck = 'disposable database setup';
let ownerCredential;
let anonymousBrowser;
let ownerBrowser;
let secondOwnerBrowser;
let agent;
let additionalToken;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function check(name, assertion) {
  currentCheck = name;
  await assertion();
  passedChecks += 1;
  console.log(`PASS ${name}`);
}

function makeApp(appPool = pool, authConfig = config) {
  const app = buildApp({
    logger: false,
    auth: { pool: appPool, config: authConfig },
    database: {
      check: () => checkDatabase(appPool, { migrationsDirectory }),
      // The assertion script owns both pools and closes them after all instances.
      close: async () => {},
    },
  });
  applications.push(app);
  return app;
}

function setCookieLines(response) {
  const header = response.headers['set-cookie'];
  return Array.isArray(header) ? header : header ? [header] : [];
}

function cookieFrom(response, authConfig = config) {
  const name = sessionCookieName(authConfig);
  const line = setCookieLines(response).find((value) =>
    value.startsWith(`${name}=`),
  );
  assert.ok(line, 'the response must set the session cookie');
  const cookie = line.split(';', 1)[0];
  assert.ok(cookie, 'the session cookie must be nonempty');
  return { cookie, line };
}

function expectStatus(response, statusCode) {
  assert.equal(response.statusCode, statusCode, 'unexpected HTTP status');
}

function expectError(response, statusCode, code) {
  expectStatus(response, statusCode);
  const body = response.json();
  assert.ok(
    errorEnvelopeSchema.safeParse(body).success,
    'errors must use the public envelope',
  );
  assert.equal(body.error.code, code);
  assert.ok(
    body.error.request_id.length > 0,
    'errors must include a request reference',
  );
  return body.error;
}

function expectIdentity(response, id, kind) {
  expectStatus(response, 200);
  const body = identityResponseSchema.parse(response.json());
  assert.equal(body.principal.id, id);
  assert.equal(body.principal.workspace_id, INITIAL_WORKSPACE_ID);
  assert.equal(body.principal.kind, kind);
  assert.equal(response.headers['cache-control'], 'no-store');
  return body;
}

async function csrfBrowser(app, options = {}) {
  const response = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/csrf',
    ...options,
  });
  expectStatus(response, 200);
  const body = response.json();
  assert.ok(typeof body.csrf_token === 'string' && body.csrf_token.length > 0);
  return { ...cookieFrom(response), csrf: body.csrf_token };
}

async function loginBrowser(
  app,
  browser,
  password = ownerPassword,
  options = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: {
      cookie: browser.cookie,
      'x-csrf-token': browser.csrf,
      origin: config.origin,
    },
    payload: { login, password },
    ...options,
  });
}

async function clearRateLimits() {
  // This is permitted only after the explicit URL and current-database guards.
  await pool.query('TRUNCATE auth_rate_limits');
}

async function metadataSnapshot() {
  const rows = await Promise.all(
    ['workspaces', 'principals', 'memberships', 'preferences'].map((table) =>
      pool.query(
        table === 'preferences'
          ? 'SELECT row_to_json(record) AS data FROM (SELECT workspace_id, principal_id, locale, timezone, theme FROM preferences) AS record'
          : `SELECT row_to_json(record) AS data FROM ${table} AS record`,
      ),
    ),
  );
  return rows.map((result) => result.rows.map((row) => row.data));
}

async function administrativeCounts() {
  const result = await pool.query(`SELECT
    (SELECT count(*)::integer FROM principals) AS principals,
    (SELECT count(*)::integer FROM auth_accounts) AS accounts,
    (SELECT count(*)::integer FROM activity_log) AS audit`);
  return result.rows[0];
}

function callStore(store, method, ...args) {
  return new Promise((resolve, reject) => {
    store[method](...args, (error, result) =>
      error ? reject(error) : resolve(result),
    );
  });
}

function sessionData(
  generation = randomBytes(24).toString('base64url'),
  extra = {},
) {
  return {
    cookie: {
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      originalMaxAge: 24 * 60 * 60_000,
      expires: new Date(Date.now() + 24 * 60 * 60_000),
    },
    _csrf: randomBytes(24).toString('base64url'),
    __fastifySessionMetadata: { generation },
    ...extra,
  };
}

function rememberToken(credentials) {
  plaintextSecrets.add(credentials.token);
  return credentials;
}

async function bearer(app, token, options = {}) {
  return app.inject({
    method: 'GET',
    url: '/api/v1/me',
    ...options,
    headers: { ...options.headers, authorization: `Bearer ${token}` },
  });
}

try {
  const identity = await pool.query(
    'SELECT current_database() AS database, current_user AS username',
  );
  assert.deepEqual(identity.rows, [
    { database: 'arkebraid_test', username: 'arkebraid_test' },
  ]);
  await check(
    'P1.2 metadata survives the real P1.3 authentication migration',
    async () => {
      const temporary = await mkdtemp(join(tmpdir(), 'arkebraid-p13-upgrade-'));
      try {
        const journal = JSON.parse(
          await readFile(
            join(migrationsDirectory, 'meta', '_journal.json'),
            'utf8',
          ),
        );
        assert.ok(journal.entries.length >= 2);
        assert.equal(journal.entries[1].tag, '0001_authentication');
        const foundation = journal.entries[0];
        assert.equal(foundation.tag, '0000_foundation');
        await mkdir(join(temporary, 'meta'));
        await copyFile(
          join(migrationsDirectory, `${foundation.tag}.sql`),
          join(temporary, `${foundation.tag}.sql`),
        );
        await writeFile(
          join(temporary, 'meta', '_journal.json'),
          `${JSON.stringify({ ...journal, entries: [foundation] })}\n`,
        );
        const initial = await runMigrations(pool, {
          migrationsDirectory: temporary,
          appliedBy: 'p13-foundation-upgrade-fixture',
        });
        assert.equal(initial.applied, 1);
        assert.equal(initial.total, 1);
        await bootstrapOwner(pool, {
          workspaceName: 'Authentication test workspace',
          ownerDisplayName: 'Authentication test owner',
        });
        await pool.query(
          "UPDATE preferences SET locale = 'de', timezone = 'Europe/Berlin', theme = 'dark' WHERE principal_id = $1",
          [INITIAL_OWNER_ID],
        );
        const before = await metadataSnapshot();
        const upgraded = await runMigrations(pool, {
          migrationsDirectory,
          appliedBy: 'p13-authentication-assertions',
        });
        assert.equal(upgraded.applied, journal.entries.length - 1);
        assert.equal(upgraded.total, journal.entries.length);
        assert.deepEqual(await metadataSnapshot(), before);
        const repeated = await runMigrations(competingDatabase.pool, {
          migrationsDirectory,
          appliedBy: 'p13-upgrade-replay',
        });
        assert.equal(repeated.applied, 0);
        await checkDatabase(pool, { migrationsDirectory });
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
  );
  await clearRateLimits();

  await check(
    'owner credentials use a separate Argon2id provision and no plaintext',
    async () => {
      ownerCredential = await provisionOwnerCredentials(pool, {
        login,
        password: ownerPassword,
      });
      const account = await getOwnerAccount(pool, login);
      assert.ok(
        account && account.credentialVersion === ownerCredential.version,
      );
      assert.ok(
        account.passwordHash.startsWith('$argon2id$v=19$m=65536,t=3,p=1$'),
      );
      assert.ok(account.passwordHash !== ownerPassword);
      const record = await pool.query(
        'SELECT login, kind, expires_at FROM auth_accounts WHERE id = $1',
        [ownerCredential.credentialId],
      );
      assert.deepEqual(record.rows, [
        { login, kind: 'password', expires_at: null },
      ]);
    },
  );

  await check(
    'invalid owner login administration makes no credential or audit changes',
    async () => {
      const account = await getOwnerAccount(pool, login);
      const before = await administrativeCounts();
      for (const invalidLogin of [
        'ab',
        'x'.repeat(129),
        'has space',
        'owner/name',
      ]) {
        await assert.rejects(() =>
          provisionOwnerAccount(pool, {
            login: invalidLogin,
            passwordHash: account.passwordHash,
          }),
        );
      }
      assert.deepEqual(await administrativeCounts(), before);
      const preserved = await getOwnerAccount(pool, login);
      assert.ok(preserved.passwordHash === account.passwordHash);
      assert.equal(preserved.credentialVersion, account.credentialVersion);
    },
  );

  const appA = makeApp();
  const appB = makeApp(competingDatabase.pool);
  await Promise.all([appA.ready(), appB.ready()]);

  await check(
    'CSRF issuance persists only an anonymous session and private cookie',
    async () => {
      const before = await pool.query('SELECT session_hash FROM sessions');
      const existing = new Set(before.rows.map((row) => row.session_hash));
      anonymousBrowser = await csrfBrowser(appA);
      assert.match(anonymousBrowser.line, /; HttpOnly(?:;|$)/i);
      assert.match(anonymousBrowser.line, /; SameSite=Lax(?:;|$)/i);
      assert.match(anonymousBrowser.line, /; Path=\/(?:;|$)/i);
      const after = await pool.query('SELECT * FROM sessions');
      const created = after.rows.filter(
        (row) => !existing.has(row.session_hash),
      );
      assert.equal(created.length, 1);
      const row = created[0];
      assert.match(row.session_hash, /^[0-9a-f]{64}$/);
      assert.equal(row.workspace_id, null);
      assert.equal(row.principal_id, null);
      assert.equal(row.credential_version, null);
      assert.ok(typeof row.data._csrf === 'string');
      assert.ok(
        typeof row.data.__fastifySessionMetadata.generation === 'string',
      );
      assert.ok(
        row.expires_at.getTime() <= row.created_at.getTime() + 10 * 60_000,
      );
      anonymousBrowser.sessionHash = row.session_hash;
      anonymousBrowser.generation =
        row.data.__fastifySessionMetadata.generation;
      expectError(
        await appA.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: anonymousBrowser.cookie },
        }),
        401,
        'unauthenticated',
      );
    },
  );

  await check(
    'login rejects missing or wrong CSRF and a foreign Origin',
    async () => {
      for (const headers of [
        { cookie: anonymousBrowser.cookie },
        { cookie: anonymousBrowser.cookie, 'x-csrf-token': 'invalid-csrf' },
        { 'x-csrf-token': anonymousBrowser.csrf },
        {
          cookie: anonymousBrowser.cookie,
          'x-csrf-token': anonymousBrowser.csrf,
          origin: 'https://foreign.example',
        },
      ]) {
        expectError(
          await appA.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            headers,
            payload: { login, password: ownerPassword },
          }),
          403,
          'forbidden',
        );
      }
    },
  );

  await check(
    'strict login validation rejects client attribution and oversized payloads',
    async () => {
      expectError(
        await loginBrowser(appA, anonymousBrowser, ownerPassword, {
          payload: {
            login,
            password: ownerPassword,
            principalId: INITIAL_OWNER_ID,
          },
        }),
        400,
        'validation_failed',
      );
      expectError(
        await loginBrowser(appA, anonymousBrowser, ownerPassword, {
          payload: { login, password: 'x'.repeat(5_000) },
        }),
        413,
        'validation_failed',
      );
    },
  );

  await clearRateLimits();
  await check(
    'password whitespace is preserved and login rotates its public session generation',
    async () => {
      expectError(
        await loginBrowser(appA, anonymousBrowser, ownerPassword.trim()),
        401,
        'unauthenticated',
      );
      const response = await loginBrowser(
        appA,
        anonymousBrowser,
        ownerPassword,
        {
          payload: {
            login: `  ${login.toUpperCase()}  `,
            password: ownerPassword,
          },
        },
      );
      expectStatus(response, 200);
      const body = response.json();
      assert.equal(body.principal.id, INITIAL_OWNER_ID);
      ownerBrowser = { ...cookieFrom(response), csrf: body.csrf_token };
      assert.ok(
        ownerBrowser.cookie !== anonymousBrowser.cookie,
        'login must rotate the public cookie',
      );
      assert.ok(
        ownerBrowser.csrf !== anonymousBrowser.csrf,
        'login must rotate the CSRF token',
      );
      const persisted = await pool.query(
        'SELECT * FROM sessions WHERE session_hash = $1',
        [anonymousBrowser.sessionHash],
      );
      assert.equal(persisted.rows.length, 1);
      const row = persisted.rows[0];
      assert.equal(row.workspace_id, INITIAL_WORKSPACE_ID);
      assert.equal(row.principal_id, INITIAL_OWNER_ID);
      assert.equal(row.credential_version, ownerCredential.version);
      assert.ok(
        row.data.__fastifySessionMetadata.generation !==
          anonymousBrowser.generation,
      );
      assert.ok(
        row.expires_at.getTime() <= row.created_at.getTime() + 12 * 60 * 60_000,
      );
      expectError(
        await appB.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: anonymousBrowser.cookie },
        }),
        401,
        'unauthenticated',
      );
      expectIdentity(
        await appA.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        INITIAL_OWNER_ID,
        'human',
      );
    },
  );

  await check(
    'a separate application instance restores the PostgreSQL session',
    async () => {
      expectIdentity(
        await appB.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        INITIAL_OWNER_ID,
        'human',
      );
      const restarted = makeApp(competingDatabase.pool);
      await restarted.ready();
      expectIdentity(
        await restarted.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        INITIAL_OWNER_ID,
        'human',
      );
    },
  );

  await check(
    'registration and credential administration have no HTTP endpoints',
    async () => {
      for (const url of [
        '/api/v1/register',
        '/api/v1/auth/register',
        '/api/v1/auth/owner',
        '/api/v1/auth/agents',
        '/api/v1/auth/tokens',
        '/api/v1/admin/tokens',
      ]) {
        expectError(
          await appA.inject({
            method: 'POST',
            url,
            headers: {
              cookie: ownerBrowser.cookie,
              'x-csrf-token': ownerBrowser.csrf,
            },
            payload: {},
          }),
          404,
          'not_found',
        );
      }
    },
  );

  await check(
    'missing, malformed and unknown bearer credentials have the same denial',
    async () => {
      const missing = expectError(
        await appA.inject({ method: 'GET', url: '/api/v1/me' }),
        401,
        'unauthenticated',
      );
      for (const authorization of [
        '',
        'Basic invalid',
        'Bearer invalid',
        `Bearer ${generateAgentToken()}`,
      ]) {
        const failure = expectError(
          await appA.inject({
            method: 'GET',
            url: '/api/v1/me',
            headers: { authorization },
          }),
          401,
          'unauthenticated',
        );
        assert.equal(failure.message, missing.message);
      }
    },
  );

  await check(
    'agent creation stores a token hash and grants a named member identity',
    async () => {
      agent = rememberToken(
        await createAgentCredentials(pool, {
          name: `Assertion agent ${randomUUID()}`,
          label: 'Initial assertion token',
          expiresAt: new Date(Date.now() + 60 * 60_000),
        }),
      );
      assert.match(agent.token, /^ab_[A-Za-z0-9_-]{43}$/);
      const stored = await pool.query(
        'SELECT a.secret_hash, a.login, a.kind, a.issued_by_id, p.kind AS principal_kind, m.role FROM auth_accounts a JOIN principals p ON p.id = a.principal_id JOIN memberships m ON m.workspace_id = a.workspace_id AND m.principal_id = a.principal_id WHERE a.id = $1',
        [agent.tokenId],
      );
      assert.ok(stored.rows[0].secret_hash === hashAgentToken(agent.token));
      assert.deepEqual(
        { ...stored.rows[0], secret_hash: '<digest>' },
        {
          secret_hash: '<digest>',
          login: null,
          kind: 'api_token',
          issued_by_id: INITIAL_OWNER_ID,
          principal_kind: 'agent',
          role: 'member',
        },
      );
      expectIdentity(
        await bearer(appA, agent.token),
        agent.principalId,
        'agent',
      );
    },
  );

  await check(
    'a second token is independent and token revocation is immediate and idempotent',
    async () => {
      additionalToken = rememberToken(
        await issueAgentCredentials(pool, {
          principalId: agent.principalId,
          label: 'Additional assertion token',
          expiresAt: new Date(Date.now() + 60 * 60_000),
        }),
      );
      assert.ok(additionalToken.token !== agent.token);
      assert.ok(additionalToken.tokenId !== agent.tokenId);
      expectIdentity(
        await bearer(appB, additionalToken.token),
        agent.principalId,
        'agent',
      );
      const revoked = rememberToken(
        await issueAgentCredentials(pool, {
          principalId: agent.principalId,
          label: 'Revoked assertion token',
          expiresAt: new Date(Date.now() + 60 * 60_000),
        }),
      );
      expectIdentity(
        await bearer(appA, revoked.token),
        agent.principalId,
        'agent',
      );
      assert.equal(await revokeAgentToken(pool, revoked.tokenId), true);
      assert.equal(await revokeAgentToken(pool, revoked.tokenId), false);
      expectError(await bearer(appB, revoked.token), 401, 'unauthenticated');
      expectIdentity(
        await bearer(appB, additionalToken.token),
        agent.principalId,
        'agent',
      );
    },
  );

  await check(
    'database-clock token expiry rejects an otherwise valid token',
    async () => {
      const expired = rememberToken(
        await issueAgentCredentials(pool, {
          principalId: agent.principalId,
          label: 'Expired assertion token',
          expiresAt: new Date(Date.now() + 60 * 60_000),
        }),
      );
      await pool.query(
        "UPDATE auth_accounts SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [expired.tokenId],
      );
      expectError(await bearer(appA, expired.token), 401, 'unauthenticated');
      assert.equal(
        await getAgentIdentity(pool, hashAgentToken(expired.token)),
        null,
      );
    },
  );

  await check(
    'disabled owners cannot provision credentials, create agents, issue or revoke tokens',
    async () => {
      const account = await getOwnerAccount(pool, login);
      const before = await administrativeCounts();
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [INITIAL_OWNER_ID],
      );
      try {
        for (const operation of [
          () =>
            provisionOwnerAccount(pool, {
              login,
              passwordHash: account.passwordHash,
            }),
          () =>
            createAgentCredentials(pool, {
              name: `Rejected agent ${randomUUID()}`,
              label: 'Rejected create',
              expiresAt: new Date(Date.now() + 60_000),
            }),
          () =>
            issueAgentCredentials(pool, {
              principalId: agent.principalId,
              label: 'Rejected issue',
              expiresAt: new Date(Date.now() + 60_000),
            }),
          () => revokeAgentToken(pool, agent.tokenId),
        ])
          await assert.rejects(operation);
        assert.deepEqual(await administrativeCounts(), before);
        const token = await pool.query(
          'SELECT revoked_at FROM auth_accounts WHERE id = $1',
          [agent.tokenId],
        );
        assert.equal(token.rows[0].revoked_at, null);
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [INITIAL_OWNER_ID],
        );
      }
      const preserved = await getOwnerAccount(pool, login);
      assert.equal(preserved.credentialVersion, account.credentialVersion);
    },
  );

  await check(
    'disabling an agent denies tokens and further issuance',
    async () => {
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [agent.principalId],
      );
      try {
        expectError(await bearer(appB, agent.token), 401, 'unauthenticated');
        await assert.rejects(() =>
          issueAgentCredentials(pool, {
            principalId: agent.principalId,
            label: 'Rejected issuance',
            expiresAt: new Date(Date.now() + 60_000),
          }),
        );
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [agent.principalId],
        );
      }
      expectIdentity(
        await bearer(appA, agent.token),
        agent.principalId,
        'agent',
      );
    },
  );

  await check(
    'owner status and changed membership roles invalidate existing identities',
    async () => {
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [INITIAL_OWNER_ID],
      );
      try {
        expectError(
          await appA.inject({
            method: 'GET',
            url: '/api/v1/me',
            headers: { cookie: ownerBrowser.cookie },
          }),
          401,
          'unauthenticated',
        );
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [INITIAL_OWNER_ID],
        );
      }
      await pool.query(
        "UPDATE memberships SET role = 'member' WHERE principal_id = $1",
        [INITIAL_OWNER_ID],
      );
      try {
        const demoted = expectIdentity(
          await appB.inject({
            method: 'GET',
            url: '/api/v1/me',
            headers: { cookie: ownerBrowser.cookie },
          }),
          INITIAL_OWNER_ID,
          'human',
        );
        assert.equal(demoted.workspace_role, 'member');
        expectError(
          await appB.inject({
            method: 'GET',
            url: '/api/v1/agents',
            headers: { cookie: ownerBrowser.cookie },
          }),
          403,
          'forbidden',
        );
        await pool.query(
          "UPDATE memberships SET role = 'owner' WHERE principal_id = $1",
          [agent.principalId],
        );
        expectError(await bearer(appA, agent.token), 401, 'unauthenticated');
      } finally {
        await pool.query(
          "UPDATE memberships SET role = 'member' WHERE principal_id = $1",
          [agent.principalId],
        );
        await pool.query(
          "UPDATE memberships SET role = 'owner' WHERE principal_id = $1",
          [INITIAL_OWNER_ID],
        );
      }
      expectIdentity(
        await appB.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        INITIAL_OWNER_ID,
        'human',
      );
    },
  );

  await check(
    'Authorization never falls back to an authenticated browser cookie',
    async () => {
      for (const authorization of [
        '',
        'Basic invalid',
        'Bearer invalid',
        `Bearer ${generateAgentToken()}`,
      ]) {
        expectError(
          await appA.inject({
            method: 'GET',
            url: '/api/v1/me',
            headers: { cookie: ownerBrowser.cookie, authorization },
          }),
          401,
          'unauthenticated',
        );
      }
      expectIdentity(
        await bearer(appA, agent.token, {
          headers: { cookie: ownerBrowser.cookie },
        }),
        agent.principalId,
        'agent',
      );
      for (const url of ['/api/v1/auth/login', '/api/v1/auth/logout']) {
        expectError(
          await appA.inject({
            method: 'POST',
            url,
            headers: {
              cookie: ownerBrowser.cookie,
              'x-csrf-token': ownerBrowser.csrf,
              authorization: `Bearer ${agent.token}`,
            },
            payload: { login, password: ownerPassword },
          }),
          403,
          'forbidden',
        );
      }
    },
  );

  await clearRateLimits();
  await check(
    'logout requires fresh CSRF, clears its cookie and revokes the stored session',
    async () => {
      for (const csrfToken of [undefined, anonymousBrowser.csrf]) {
        const headers = { cookie: ownerBrowser.cookie };
        if (csrfToken !== undefined) headers['x-csrf-token'] = csrfToken;
        expectError(
          await appA.inject({
            method: 'POST',
            url: '/api/v1/auth/logout',
            headers,
          }),
          403,
          'forbidden',
        );
      }
      const logout = await appA.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          cookie: ownerBrowser.cookie,
          'x-csrf-token': ownerBrowser.csrf,
          origin: config.origin,
        },
      });
      expectStatus(logout, 204);
      assert.ok(
        setCookieLines(logout).some(
          (line) =>
            line.startsWith(`${sessionCookieName(config)}=`) &&
            /(?:Max-Age=0|Expires=Thu, 01 Jan 1970)/i.test(line),
        ),
      );
      expectError(
        await appB.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        401,
        'unauthenticated',
      );
      const revoked = await pool.query(
        'SELECT revoked_at, expires_at, data FROM sessions WHERE session_hash = $1',
        [anonymousBrowser.sessionHash],
      );
      assert.ok(revoked.rows[0].revoked_at instanceof Date);
      assert.deepEqual(revoked.rows[0].data, {});
    },
  );

  await check(
    'owner credential rotation invalidates both application sessions',
    async () => {
      for (const app of [appA, appB]) {
        const browser = await csrfBrowser(app);
        const response = await loginBrowser(app, browser);
        expectStatus(response, 200);
        const authenticated = {
          ...cookieFrom(response),
          csrf: response.json().csrf_token,
        };
        if (app === appA) ownerBrowser = authenticated;
        else secondOwnerBrowser = authenticated;
      }
      const rotation = await provisionOwnerCredentials(competingDatabase.pool, {
        login,
        password: replacementPassword,
      });
      assert.equal(rotation.version, ownerCredential.version + 1);
      ownerCredential = rotation;
      for (const [app, browser] of [
        [appA, ownerBrowser],
        [appB, secondOwnerBrowser],
      ]) {
        expectError(
          await app.inject({
            method: 'GET',
            url: '/api/v1/me',
            headers: { cookie: browser.cookie },
          }),
          401,
          'unauthenticated',
        );
      }
      const live = await pool.query(
        'SELECT count(*)::integer AS count FROM sessions WHERE principal_id = $1 AND revoked_at IS NULL',
        [INITIAL_OWNER_ID],
      );
      assert.equal(live.rows[0].count, 0);
      const browser = await csrfBrowser(appB);
      expectError(
        await loginBrowser(appB, browser, ownerPassword),
        401,
        'unauthenticated',
      );
      const response = await loginBrowser(appB, browser, replacementPassword);
      expectStatus(response, 200);
      ownerBrowser = {
        ...cookieFrom(response),
        csrf: response.json().csrf_token,
      };
      expectIdentity(
        await appA.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { cookie: ownerBrowser.cookie },
        }),
        INITIAL_OWNER_ID,
        'human',
      );
    },
  );

  await clearRateLimits();
  await check(
    'login IP limits cannot be bypassed with caller-supplied forwarding headers',
    async () => {
      const browser = await csrfBrowser(appA, {
        remoteAddress: '198.51.100.10',
      });
      for (let index = 0; index < AUTH_LIMITS.loginIpMax; index += 1) {
        expectError(
          await appA.inject({
            method: 'POST',
            url: '/api/v1/auth/login',
            remoteAddress: '198.51.100.10',
            headers: {
              cookie: browser.cookie,
              'x-csrf-token': browser.csrf,
              'x-forwarded-for': `203.0.113.${index + 1}`,
            },
            payload: { malformed: true },
          }),
          400,
          'validation_failed',
        );
      }
      expectError(
        await appB.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          remoteAddress: '198.51.100.10',
          headers: {
            cookie: browser.cookie,
            'x-csrf-token': browser.csrf,
            'x-forwarded-for': '203.0.113.250',
          },
          payload: { malformed: true },
        }),
        429,
        'rate_limited',
      );
    },
  );

  await clearRateLimits();
  await check('login ignores the retired global account counter', async () => {
    await pool.query(
      `INSERT INTO auth_rate_limits (key_hash, hits, expires_at)
       VALUES ($1, $2, statement_timestamp() + interval '1 minute')`,
      [sha256(`login-account:${login}`), AUTH_LIMITS.loginIpMax + 1],
    );
    const options = { remoteAddress: '198.51.100.250' };
    const browser = await csrfBrowser(appA, options);
    expectStatus(
      await loginBrowser(appB, browser, replacementPassword, options),
      200,
    );
  });

  await clearRateLimits();
  await check('CSRF and login route counters remain independent', async () => {
    let browser;
    for (let index = 0; index < AUTH_LIMITS.csrfMax; index += 1)
      browser = await csrfBrowser(appA, { remoteAddress: '198.51.100.90' });
    expectError(
      await appB.inject({
        method: 'GET',
        url: '/api/v1/auth/csrf',
        remoteAddress: '198.51.100.90',
      }),
      429,
      'rate_limited',
    );
    expectError(
      await appA.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '198.51.100.90',
        headers: { cookie: browser.cookie, 'x-csrf-token': browser.csrf },
        payload: { malformed: true },
      }),
      400,
      'validation_failed',
    );
  });

  await clearRateLimits();
  await check(
    'per-token rate limits are atomic across instances and independent between tokens',
    async () => {
      for (let offset = 0; offset < AUTH_LIMITS.agentTokenMax; offset += 12) {
        const length = Math.min(12, AUTH_LIMITS.agentTokenMax - offset);
        const responses = await Promise.all(
          Array.from({ length }, (_, index) =>
            bearer((offset + index) % 2 === 0 ? appA : appB, agent.token, {
              remoteAddress: `198.51.100.${((offset + index) % 200) + 1}`,
            }),
          ),
        );
        for (const response of responses)
          expectIdentity(response, agent.principalId, 'agent');
      }
      const denied = await bearer(appB, agent.token, {
        remoteAddress: '203.0.113.10',
      });
      expectError(denied, 429, 'rate_limited');
      assert.ok(Number(denied.headers['retry-after']) >= 1);
      expectIdentity(
        await bearer(appA, additionalToken.token, {
          remoteAddress: '203.0.113.10',
        }),
        agent.principalId,
        'agent',
      );
      const buckets = await pool.query(
        'SELECT hits FROM auth_rate_limits WHERE key_hash = $1',
        [sha256(`agent-token:${agent.tokenId}`)],
      );
      assert.equal(buckets.rows[0].hits, AUTH_LIMITS.agentTokenMax + 1);
    },
  );

  await clearRateLimits();
  await check(
    'the shared PostgreSQL rate primitive has no lost increments and resets by database expiry',
    async () => {
      const key = `assertion:${randomUUID()}`;
      const outcomes = await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          consumeRateLimit(
            index % 2 === 0 ? pool : competingDatabase.pool,
            key,
            60_000,
          ),
        ),
      );
      assert.deepEqual(
        outcomes.map((value) => value.current).sort((a, b) => a - b),
        Array.from({ length: 40 }, (_, index) => index + 1),
      );
      for (const value of outcomes)
        assert.ok(value.ttl > 0 && value.ttl <= 60_000);
      await pool.query(
        "UPDATE auth_rate_limits SET expires_at = clock_timestamp() - interval '1 second' WHERE key_hash = $1",
        [sha256(key)],
      );
      const reset = await consumeRateLimit(competingDatabase.pool, key, 60_000);
      assert.equal(reset.current, 1);
      assert.ok(reset.ttl > 0 && reset.ttl <= 60_000);
      const stored = await pool.query('SELECT key_hash FROM auth_rate_limits');
      assert.deepEqual(stored.rows, [{ key_hash: sha256(key) }]);
    },
  );

  await check(
    'plugin stores isolate HTTP methods and URLs without mutating parent options',
    async () => {
      const Store = createRateLimitStore(pool, `assertion:${randomUUID()}`);
      const options = Object.freeze({ max: 2, timeWindow: 60_000 });
      const parent = new Store(options);
      const route = (method, url) =>
        Object.freeze({ routeInfo: Object.freeze({ method, url }) });
      const first = parent.child(route('GET', '/first'));
      const sibling = parent.child(route('GET', '/second'));
      const otherMethod = parent.child(route('POST', '/first'));
      const increment = (store) =>
        new Promise((resolve, reject) =>
          store.incr(
            '198.51.100.120',
            (error, result) => (error ? reject(error) : resolve(result)),
            60_000,
            2,
          ),
        );
      assert.equal((await increment(first)).current, 1);
      assert.equal((await increment(first)).current, 2);
      assert.equal((await increment(sibling)).current, 1);
      assert.equal((await increment(otherMethod)).current, 1);
      assert.deepEqual(options, { max: 2, timeWindow: 60_000 });
    },
  );

  const storeA = new PostgresSessionStore(pool);
  const storeB = new PostgresSessionStore(competingDatabase.pool);

  await check(
    'session persistence hashes stable keys and allowlists cookie, CSRF and plugin metadata',
    async () => {
      const key = randomBytes(32).toString('base64url');
      const data = sessionData();
      const cookie = { ...data.cookie, unwanted: ownerPassword };
      data.cookie = { toJSON: () => cookie };
      data.password = ownerPassword;
      data.token = agent.token;
      await callStore(storeA, 'set', key, data);
      const persisted = await pool.query(
        'SELECT * FROM sessions WHERE session_hash = $1',
        [sha256(key)],
      );
      assert.equal(persisted.rows.length, 1);
      const row = persisted.rows[0];
      assert.deepEqual(Object.keys(row.data).sort(), [
        '__fastifySessionMetadata',
        '_csrf',
        'cookie',
      ]);
      assert.ok(!('unwanted' in row.data.cookie));
      assert.ok(!JSON.stringify(row).includes(key));
      assert.ok(
        row.data.__fastifySessionMetadata.generation ===
          data.__fastifySessionMetadata.generation,
      );
      assert.ok((await callStore(storeB, 'get', key))._csrf === data._csrf);
    },
  );

  await check(
    'generation CAS has one winner and rejects all stale saves across pools',
    async () => {
      const key = randomBytes(32).toString('base64url');
      const initial = sessionData();
      await callStore(storeA, 'set', key, initial);
      const first = sessionData();
      const second = sessionData();
      const outcomes = await Promise.allSettled([
        callStore(
          storeA,
          'compareAndSet',
          key,
          initial.__fastifySessionMetadata.generation,
          first,
        ),
        callStore(
          storeB,
          'compareAndSet',
          key,
          initial.__fastifySessionMetadata.generation,
          second,
        ),
      ]);
      assert.equal(
        outcomes.filter((value) => value.status === 'fulfilled').length,
        1,
      );
      const rejected = outcomes.find((value) => value.status === 'rejected');
      assert.equal(rejected.reason.code, 'ENOENT');
      await assert.rejects(
        () =>
          callStore(
            storeA,
            'compareAndSet',
            key,
            initial.__fastifySessionMetadata.generation,
            sessionData(),
          ),
        { code: 'ENOENT' },
      );
      const loaded = await callStore(storeB, 'get', key);
      const winner = outcomes[0].status === 'fulfilled' ? first : second;
      assert.ok(
        loaded.__fastifySessionMetadata.generation ===
          winner.__fastifySessionMetadata.generation,
      );
    },
  );

  await check(
    'legacy sessions use the stable key as their generation only until upgraded',
    async () => {
      const key = randomBytes(32).toString('base64url');
      const legacy = sessionData();
      delete legacy.__fastifySessionMetadata;
      await callStore(storeA, 'set', key, legacy);
      const replacement = sessionData();
      await callStore(storeB, 'compareAndSet', key, key, replacement);
      await assert.rejects(
        () => callStore(storeA, 'compareAndSet', key, key, sessionData()),
        { code: 'ENOENT' },
      );
      const loaded = await callStore(storeA, 'get', key);
      assert.ok(
        loaded.__fastifySessionMetadata.generation ===
          replacement.__fastifySessionMetadata.generation,
      );
    },
  );

  await check(
    'logout tombstones block stale CAS and delayed initial saves without resurrection',
    async () => {
      const key = randomBytes(32).toString('base64url');
      const data = sessionData();
      await callStore(storeA, 'set', key, data);
      await callStore(storeB, 'destroy', key);
      await assert.rejects(
        () =>
          callStore(
            storeA,
            'compareAndSet',
            key,
            data.__fastifySessionMetadata.generation,
            sessionData(),
          ),
        { code: 'ENOENT' },
      );
      await assert.rejects(() => callStore(storeA, 'set', key, data), {
        code: 'ENOENT',
      });
      assert.equal(await callStore(storeA, 'get', key), null);
      const neverSavedKey = randomBytes(32).toString('base64url');
      await callStore(storeA, 'destroy', neverSavedKey);
      await assert.rejects(
        () => callStore(storeB, 'set', neverSavedKey, sessionData()),
        { code: 'ENOENT' },
      );
      await callStore(storeB, 'destroy', neverSavedKey);
      const rows = await pool.query(
        'SELECT revoked_at, data, workspace_id, principal_id, credential_version FROM sessions WHERE session_hash = ANY($1::text[])',
        [[sha256(key), sha256(neverSavedKey)]],
      );
      assert.equal(rows.rows.length, 2);
      for (const row of rows.rows) {
        assert.ok(row.revoked_at instanceof Date);
        assert.deepEqual(row.data, {});
        assert.equal(row.workspace_id, null);
        assert.equal(row.principal_id, null);
        assert.equal(row.credential_version, null);
      }
    },
  );

  await check(
    'auth cleanup skips locked rows and retains live or recent sessions',
    async () => {
      const ids = Array.from({ length: 8 }, () => sha256(randomUUID()));
      const [
        expiredRate,
        lockedRate,
        liveRate,
        expiredSession,
        liveSession,
        recentSession,
        recentRevocation,
        expiredRevocation,
      ] = ids;
      await pool.query(
        `INSERT INTO auth_rate_limits (key_hash, hits, expires_at) VALUES
       ($1, 1, now() - interval '1 minute'),
       ($2, 1, now() - interval '1 minute'),
       ($3, 1, now() + interval '1 minute')`,
        [expiredRate, lockedRate, liveRate],
      );
      await pool.query(
        `INSERT INTO sessions (session_hash, data, expires_at, revoked_at) VALUES
       ($1, '{}', now() - interval '25 hours', NULL),
       ($2, '{}', now() + interval '1 hour', NULL),
       ($3, '{}', now() - interval '1 minute', NULL),
       ($4, '{}', now() - interval '25 hours', now() - interval '1 minute'),
       ($5, '{}', now() - interval '25 hours', now() - interval '25 hours')`,
        [
          expiredSession,
          liveSession,
          recentSession,
          recentRevocation,
          expiredRevocation,
        ],
      );
      const lockClient = await competingDatabase.pool.connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(
          'SELECT 1 FROM auth_rate_limits WHERE key_hash = $1 FOR UPDATE',
          [lockedRate],
        );
        await storeA.withTransaction(pruneExpiredAuthRecords);
        const remaining = await pool.query(
          'SELECT key_hash FROM auth_rate_limits WHERE key_hash = ANY($1::text[])',
          [ids],
        );
        assert.deepEqual(
          new Set(remaining.rows.map((row) => row.key_hash)),
          new Set([lockedRate, liveRate]),
        );
      } finally {
        await lockClient.query('ROLLBACK');
        lockClient.release();
      }
      await storeA.withTransaction(pruneExpiredAuthRecords);
      const remaining = await pool.query(
        'SELECT session_hash FROM sessions WHERE session_hash = ANY($1::text[])',
        [ids],
      );
      assert.deepEqual(
        new Set(remaining.rows.map((row) => row.session_hash)),
        new Set([liveSession, recentSession, recentRevocation]),
      );
      const retainedRates = await pool.query(
        'SELECT key_hash FROM auth_rate_limits WHERE key_hash = ANY($1::text[])',
        [ids],
      );
      assert.deepEqual(retainedRates.rows, [{ key_hash: liveRate }]);
    },
  );

  await check(
    'session lifetimes enforce anonymous and owner absolute caps plus shorter cookies',
    async () => {
      const anonymousKey = randomBytes(32).toString('base64url');
      const authenticatedKey = randomBytes(32).toString('base64url');
      const shortKey = randomBytes(32).toString('base64url');
      const anonymous = sessionData();
      await callStore(storeA, 'set', anonymousKey, anonymous);
      await callStore(
        storeA,
        'set',
        authenticatedKey,
        sessionData(undefined, {
          principalId: INITIAL_OWNER_ID,
          workspaceId: INITIAL_WORKSPACE_ID,
          credentialVersion: ownerCredential.version,
        }),
      );
      const shorter = sessionData();
      const cookieExpiry = new Date(Date.now() + 60_000);
      shorter.cookie.expires = cookieExpiry;
      await callStore(storeA, 'set', shortKey, shorter);
      const result = await pool.query(
        'SELECT session_hash, created_at, expires_at FROM sessions WHERE session_hash = ANY($1::text[])',
        [[sha256(anonymousKey), sha256(authenticatedKey), sha256(shortKey)]],
      );
      const rows = new Map(result.rows.map((row) => [row.session_hash, row]));
      assert.ok(
        rows.get(sha256(anonymousKey)).expires_at.getTime() <=
          rows.get(sha256(anonymousKey)).created_at.getTime() + 10 * 60_000,
      );
      assert.ok(
        rows.get(sha256(authenticatedKey)).expires_at.getTime() <=
          rows.get(sha256(authenticatedKey)).created_at.getTime() +
            12 * 60 * 60_000,
      );
      assert.equal(
        rows.get(sha256(shortKey)).expires_at.getTime(),
        cookieExpiry.getTime(),
      );
      await pool.query(
        "UPDATE sessions SET created_at = clock_timestamp() - interval '11 minutes' WHERE session_hash = $1",
        [sha256(anonymousKey)],
      );
      await assert.rejects(
        () =>
          callStore(
            storeB,
            'compareAndSet',
            anonymousKey,
            anonymous.__fastifySessionMetadata.generation,
            anonymous,
          ),
        { code: 'ENOENT' },
      );
      await pool.query(
        "UPDATE sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE session_hash = $1",
        [sha256(shortKey)],
      );
      assert.equal(await callStore(storeB, 'get', shortKey), null);
      await assert.rejects(
        () =>
          callStore(
            storeB,
            'compareAndSet',
            shortKey,
            shorter.__fastifySessionMetadata.generation,
            shorter,
          ),
        { code: 'ENOENT' },
      );
    },
  );

  await clearRateLimits();
  await check(
    'production cookies have Secure, HttpOnly, SameSite and __Host constraints',
    async () => {
      const productionConfig = loadAuthConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: sessionSecret,
        SESSION_COOKIE_SECURE: 'true',
        APP_ORIGIN: 'https://arkebraid.test',
        TRUSTED_PROXIES: '127.0.0.1',
      });
      const secureApp = makeApp(pool, productionConfig);
      await secureApp.ready();
      const response = await secureApp.inject({
        method: 'GET',
        url: '/api/v1/auth/csrf',
        remoteAddress: '127.0.0.1',
        headers: {
          host: 'arkebraid.test',
          'x-forwarded-proto': 'https',
          origin: productionConfig.origin,
        },
      });
      expectStatus(response, 200);
      const { line } = cookieFrom(response, productionConfig);
      assert.ok(line.startsWith('__Host-arkebraid-session='));
      assert.match(line, /; Secure(?:;|$)/i);
      assert.match(line, /; HttpOnly(?:;|$)/i);
      assert.match(line, /; SameSite=Lax(?:;|$)/i);
      assert.match(line, /; Path=\/(?:;|$)/i);
      assert.doesNotMatch(line, /; Domain=/i);
    },
  );

  await check(
    'closed database pools fail closed with sanitized store and HTTP errors',
    async () => {
      const closedDatabase = createDatabase(process.env.DATABASE_URL);
      await closedDatabase.close();
      const unavailableStore = new PostgresSessionStore(closedDatabase.pool);
      for (const operation of [
        () => callStore(unavailableStore, 'get', randomUUID()),
        () => callStore(unavailableStore, 'set', randomUUID(), sessionData()),
        () => callStore(unavailableStore, 'destroy', randomUUID()),
        () =>
          consumeRateLimit(
            closedDatabase.pool,
            'closed-pool-assertion',
            60_000,
          ),
      ]) {
        await assert.rejects(
          operation,
          (error) =>
            error.code === 'AUTH_STORAGE_UNAVAILABLE' &&
            error.message === 'Authentication storage is unavailable' &&
            error.cause === undefined,
        );
      }
      const unavailableApp = makeApp(closedDatabase.pool);
      await unavailableApp.ready();
      expectError(
        await unavailableApp.inject({
          method: 'GET',
          url: '/api/v1/auth/csrf',
        }),
        503,
        'service_unavailable',
      );
    },
  );

  await check(
    'credential actions and owner login/logout have attributed audit records',
    async () => {
      const audit = await pool.query(
        'SELECT workspace_id, actor_id, event, subject_id, metadata FROM activity_log',
      );
      const events = new Set(audit.rows.map((row) => row.event));
      for (const event of [
        'owner_credentials_provisioned',
        'owner_login_succeeded',
        'owner_logged_out',
        'agent_created',
        'agent_token_issued',
        'agent_token_revoked',
      ])
        assert.ok(events.has(event));
      for (const row of audit.rows) {
        assert.equal(row.workspace_id, INITIAL_WORKSPACE_ID);
        assert.equal(row.actor_id, INITIAL_OWNER_ID);
        assert.ok(typeof row.metadata === 'object' && row.metadata !== null);
        if (row.event === 'agent_token_issued') {
          const credential = await pool.query(
            'SELECT principal_id FROM auth_accounts WHERE id = $1 AND kind = $2',
            [row.subject_id, 'api_token'],
          );
          assert.equal(
            credential.rows.length,
            1,
            'issuance audit must identify its exact credential',
          );
          assert.equal(
            row.metadata.principalId,
            credential.rows[0].principal_id,
          );
        }
      }
    },
  );

  await check(
    'no plaintext password, bearer token or session signing secret reaches storage',
    async () => {
      const records = await Promise.all(
        ['auth_accounts', 'sessions', 'auth_rate_limits', 'activity_log'].map(
          (table) =>
            pool.query(
              `SELECT row_to_json(record) AS data FROM ${table} AS record`,
            ),
        ),
      );
      const serialized = JSON.stringify(records.map((record) => record.rows));
      for (const secret of plaintextSecrets)
        assert.ok(
          !serialized.includes(secret),
          'a plaintext credential must never be persisted',
        );
      const hashes = await pool.query(
        'SELECT secret_hash FROM auth_accounts WHERE kind = $1',
        ['api_token'],
      );
      for (const row of hashes.rows)
        assert.match(row.secret_hash, /^[0-9a-f]{64}$/);
      const buckets = await pool.query('SELECT key_hash FROM auth_rate_limits');
      for (const row of buckets.rows)
        assert.match(row.key_hash, /^[0-9a-f]{64}$/);
      await checkDatabase(pool, { migrationsDirectory });
    },
  );

  console.log(`Authentication assertions passed (${passedChecks} checks).`);
} catch (error) {
  // Never dump assertion values, SQL details, cookies, credentials or DATABASE_URL.
  const publicDetails =
    typeof error.actual === 'number' && typeof error.expected === 'number'
      ? ` (expected ${error.expected}, received ${error.actual})`
      : typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
        ? ` (${error.code})`
        : '';
  console.error(`FAIL ${currentCheck}${publicDetails}`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled(applications.map((app) => app.close()));
  await Promise.allSettled([database.close(), competingDatabase.close()]);
}
