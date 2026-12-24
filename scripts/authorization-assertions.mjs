import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1') {
  throw new Error(
    'Authorization assertions require an explicit disposable database guard.',
  );
}
let databaseUrl;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
} catch {
  throw new Error(
    'Authorization assertions require a disposable DATABASE_URL.',
  );
}
if (
  !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
  decodeURIComponent(databaseUrl.pathname) !== '/arkebraid_test' ||
  decodeURIComponent(databaseUrl.username) !== 'arkebraid_test'
) {
  throw new Error(
    'Authorization assertions require the arkebraid_test database and user.',
  );
}

const db = await import('../packages/db/dist/index.js');
const domain = await import('../packages/domain/dist/index.js');
const { buildApp } = await import('../apps/server/dist/app.js');
const { loadAuthConfig, sessionCookieName } =
  await import('../apps/server/dist/auth/config.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');
const { errorEnvelopeSchema } =
  await import('../packages/contracts/dist/index.js');
const database = db.createDatabase(process.env.DATABASE_URL);
const competing = db.createDatabase(process.env.DATABASE_URL);
const { pool } = database;
const workspace = db.INITIAL_WORKSPACE_ID;
const ownerId = db.INITIAL_OWNER_ID;
const migrationsDirectory = fileURLToPath(
  new URL('../packages/db/migrations/', import.meta.url),
);
const config = loadAuthConfig({
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://arkebraid.test',
  TRUSTED_PROXIES: '',
});
const login = `access-${randomBytes(8).toString('hex')}@example.test`;
let password = randomBytes(32).toString('base64url');
const secrets = new Set([password, config.sessionSecret]);
const publicFields = [
  'id',
  'workspace_id',
  'name',
  'description',
  'objective',
  'working_rules',
  'readiness_policy',
  'repo_url',
  'repo_default_branch',
  'repo_monorepo_dir',
  'status',
  'version',
  'created_at',
  'updated_at',
].sort();
const ids = Object.fromEntries(
  [
    'hiddenA',
    'shared',
    'hiddenB',
    'second',
    'paused',
    'archived',
    'audit',
    'race',
  ].map((name, index) => [
    name,
    `10000000-0000-4000-8000-${String((index + 1) * 10).padStart(12, '0')}`,
  ]),
);
const foreign = {
  workspace: randomUUID(),
  principal: randomUUID(),
  project: '10000000-0000-4000-8000-000000000005',
};
let appA, appB, owner, writer, reader, outsider;
let currentCheck = 'disposable database setup';
let ready = false;
let passed = 0;

async function check(name, operation) {
  currentCheck = name;
  if (ready) await pool.query('TRUNCATE auth_rate_limits');
  await operation();
  passed += 1;
  console.log(`PASS ${name}`);
}
function status(response, expected) {
  assert.equal(response.statusCode, expected);
}
function error(response, expected, code) {
  status(response, expected);
  const body = response.json();
  assert.ok(errorEnvelopeSchema.safeParse(body).success);
  assert.equal(body.error.code, code);
  assert.ok(
    typeof body.error.request_id === 'string' &&
      body.error.request_id.length > 0,
  );
  return { code: body.error.code, message: body.error.message };
}
function project(response) {
  status(response, 200);
  const value = response.json();
  assertProjectKeys(value);
  assert.equal(response.headers.etag, `"${value.version}"`);
  assert.equal(response.headers['cache-control'], 'no-store');
  return value;
}
function assertProjectKeys(value) {
  const actual = Object.keys(value)
    .filter((key) => key !== 'current_role')
    .sort();
  assert.deepEqual(actual, publicFields);
}
function cookie(response) {
  const values = response.headers['set-cookie'];
  const line = (Array.isArray(values) ? values : [values]).find((value) =>
    value?.startsWith(`${sessionCookieName(config)}=`),
  );
  assert.ok(line);
  return line.split(';', 1)[0];
}
async function request(who, method, url, options = {}) {
  const {
    body,
    version,
    csrf = true,
    headers = {},
    app = appA,
    ...rest
  } = options;
  const authHeaders = who?.token
    ? { authorization: `Bearer ${who.token}` }
    : who?.cookie
      ? { cookie: who.cookie, ...(csrf ? { 'x-csrf-token': who.csrf } : {}) }
      : {};
  if (version !== undefined)
    authHeaders['if-match'] =
      typeof version === 'number' ? `"${version}"` : version;
  return app.inject({
    method,
    url,
    ...rest,
    headers: { ...authHeaders, ...headers },
    ...(body !== undefined ? { payload: body } : {}),
  });
}
const get = (who, id, options) =>
  request(who, 'GET', `/api/v1/projects/${id}`, options);
const patch = (who, id, body, version, options = {}) =>
  request(who, 'PATCH', `/api/v1/projects/${id}`, {
    body,
    version,
    ...options,
  });
const rawProject = async (id) =>
  (await pool.query('SELECT * FROM projects WHERE id = $1', [id])).rows[0];
const auditRows = async (id) =>
  (
    await pool.query(
      'SELECT * FROM activity_log WHERE subject_id = $1 ORDER BY created_at, id',
      [id],
    )
  ).rows;
const version = async (id) => (await rawProject(id)).version;
const tokenActor = (value, workspaceId = workspace) => ({
  principalId: value.principalId,
  workspaceId,
  proof: {
    kind: 'api_token',
    tokenId: value.tokenId,
    tokenHash: credentials.hashAgentToken(value.token),
  },
});
async function agent(name) {
  const value = await credentials.createAgentCredentials(pool, {
    name: `${name} ${randomUUID()}`,
    label: 'Authorization fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return { ...value, actor: tokenActor(value) };
}
async function extraToken() {
  const value = await credentials.issueAgentCredentials(pool, {
    principalId: writer.principalId,
    label: 'Race fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return { ...value, actor: tokenActor(value) };
}
async function ownerLogin(existing) {
  let browser = existing;
  if (!browser) {
    const csrf = await request(null, 'GET', '/api/v1/auth/csrf');
    status(csrf, 200);
    browser = { cookie: cookie(csrf), csrf: csrf.json().csrf_token };
  }
  const response = await request(browser, 'POST', '/api/v1/auth/login', {
    body: { login, password },
  });
  status(response, 200);
  const result = await pool.query(
    `SELECT session_hash, credential_version, data FROM sessions
    WHERE principal_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [ownerId],
  );
  const row = result.rows[0];
  assert.ok(
    row && typeof row.data.__fastifySessionMetadata?.generation === 'string',
  );
  return {
    cookie: cookie(response),
    csrf: response.json().csrf_token,
    actor: {
      principalId: ownerId,
      workspaceId: workspace,
      proof: {
        kind: 'session',
        credentialVersion: row.credential_version,
        sessionHash: row.session_hash,
        generation: row.data.__fastifySessionMetadata.generation,
      },
    },
  };
}
async function grant(
  projectId,
  principalId,
  level = 'write',
  pullEnabled = false,
  preset,
) {
  return domain.setProjectAccess(pool, {
    projectId,
    principalId,
    level,
    pullEnabled,
    ...(preset === undefined ? {} : { preset }),
  });
}
async function freshProject(name) {
  const id = randomUUID();
  await pool.query(
    'INSERT INTO projects (id, workspace_id, name) VALUES ($1, $2, $3)',
    [id, workspace, name],
  );
  return id;
}
async function denied(operation, code) {
  await assert.rejects(operation, (failure) => failure?.code === code);
}
async function unchanged(id, operation) {
  const before = { row: await rawProject(id), audit: await auditRows(id) };
  await operation();
  assert.deepEqual(
    { row: await rawProject(id), audit: await auditRows(id) },
    before,
  );
}
async function auditFailure(predicate, operation) {
  await pool.query(
    "CREATE FUNCTION p14_reject_fixture_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Fixture audit unavailable'; END $$",
  );
  try {
    await pool.query(
      `CREATE TRIGGER p14_fixture_audit_failure BEFORE INSERT ON activity_log FOR EACH ROW WHEN (${predicate}) EXECUTE FUNCTION p14_reject_fixture_audit()`,
    );
    await operation();
  } finally {
    await pool.query(
      'DROP TRIGGER IF EXISTS p14_fixture_audit_failure ON activity_log',
    );
    await pool.query('DROP FUNCTION p14_reject_fixture_audit()');
  }
}
async function rejectActor(actor, code = 'unauthenticated') {
  await unchanged(ids.shared, async () => {
    await denied(() => domain.listProjects(pool, actor, { limit: 10 }), code);
    await denied(() => domain.getProject(pool, actor, ids.shared), code);
    await denied(
      () => domain.authorizeProject(pool, actor, ids.shared, 'write'),
      code,
    );
    await denied(
      () =>
        domain.updateProject(pool, actor, ids.shared, 1, {
          name: 'Rejected stale proof',
        }),
      code,
    );
  });
}
async function rejectedCredential(value) {
  for (const [method, url, options] of [
    ['GET', '/api/v1/projects', {}],
    ['GET', `/api/v1/projects/${ids.shared}`, {}],
    [
      'PATCH',
      `/api/v1/projects/${ids.shared}`,
      {
        version: await version(ids.shared),
        body: { name: 'Rejected identity' },
      },
    ],
    ...['pause', 'resume', 'archive', 'unarchive'].map((action) => [
      'POST',
      `/api/v1/projects/${ids.shared}/${action}`,
      { version: 1, body: action === 'unarchive' ? { status: 'active' } : {} },
    ]),
  ]) {
    error(await request(value, method, url, options), 401, 'unauthenticated');
  }
  const head = await request(value, 'HEAD', `/api/v1/projects/${ids.shared}`);
  status(head, 401);
  assert.equal(head.payload, '');
}
async function waitForBlocker(pid, settled) {
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const result = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
      WHERE datname = current_database() AND $1::integer = ANY(pg_blocking_pids(pid))) AS blocked`,
      [pid],
    );
    if (result.rows[0].blocked) return;
    assert.ok(
      !settled(),
      'the operation must wait for the observed database lock',
    );
    await delay(10);
  }
  assert.fail('the operation did not enter the expected database lock wait');
}
async function barrierRace(actor, projectId, lock, revoke, code) {
  const before = await rawProject(projectId);
  const holder = await pool.connect();
  let pending,
    settled = false,
    inTransaction = false;
  try {
    await holder.query('BEGIN');
    inTransaction = true;
    await holder.query("SET LOCAL statement_timeout = '5s'");
    const pid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0]
      .pid;
    await lock(holder);
    pending = domain
      .updateProject(competing.pool, actor, projectId, before.version, {
        name: 'Must not survive revocation',
      })
      .then(
        (value) => {
          settled = true;
          return { value };
        },
        (failure) => {
          settled = true;
          return { failure };
        },
      );
    await waitForBlocker(pid, () => settled);
    await revoke(holder);
    await holder.query('COMMIT');
    inTransaction = false;
    const outcome = await pending;
    assert.equal(outcome.failure?.code, code);
    assert.deepEqual(await rawProject(projectId), before);
    assert.equal(
      (await auditRows(projectId)).filter(
        (row) => row.event === 'project_updated',
      ).length,
      0,
    );
  } finally {
    if (inTransaction) await holder.query('ROLLBACK').catch(() => {});
    holder.release();
    if (pending) await pending;
  }
}
const lockProject = (id) => (client) =>
  client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    domain.projectLockKey(id),
  ]);

try {
  assert.deepEqual(
    (
      await pool.query(
        'SELECT current_database() AS database, current_user AS username',
      )
    ).rows,
    [{ database: 'arkebraid_test', username: 'arkebraid_test' }],
  );
  await db.runMigrations(pool, {
    migrationsDirectory,
    appliedBy: 'p14-authorization-assertions',
  });
  await db.bootstrapOwner(pool, {
    workspaceName: 'Authorization workspace',
    ownerDisplayName: 'Authorization owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  writer = await agent('Writer');
  reader = await agent('Reader');
  outsider = await agent('No access');
  for (const [name, id] of Object.entries(ids))
    await pool.query(
      'INSERT INTO projects (id, workspace_id, name, status, repo_url) VALUES ($1, $2, $3, $4, $5)',
      [
        id,
        workspace,
        `Fixture ${name}`,
        name === 'paused'
          ? 'paused'
          : name === 'archived'
            ? 'archived'
            : 'active',
        'https://example.test/private-repository',
      ],
    );
  const foreignToken = credentials.generateAgentToken();
  secrets.add(foreignToken);
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2)', [
    foreign.workspace,
    'Foreign workspace',
  ]);
  await pool.query(
    "INSERT INTO principals (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent', 'Foreign agent')",
    [foreign.principal, foreign.workspace],
  );
  await pool.query(
    "INSERT INTO memberships (workspace_id, principal_id, role) VALUES ($1, $2, 'member')",
    [foreign.workspace, foreign.principal],
  );
  await pool.query(
    'INSERT INTO projects (id, workspace_id, name) VALUES ($1, $2, $3)',
    [foreign.project, foreign.workspace, 'Confidential foreign project'],
  );
  await pool.query(
    "INSERT INTO project_access (workspace_id, project_id, principal_id, level, role) VALUES ($1, $2, $3, 'write', 'contributor')",
    [foreign.workspace, foreign.project, foreign.principal],
  );
  const foreignCredential = (
    await pool.query(
      "INSERT INTO auth_accounts (workspace_id, principal_id, kind, secret_hash, expires_at) VALUES ($1, $2, 'api_token', $3, clock_timestamp() + interval '1 hour') RETURNING id",
      [
        foreign.workspace,
        foreign.principal,
        credentials.hashAgentToken(foreignToken),
      ],
    )
  ).rows[0].id;
  foreign.identity = {
    token: foreignToken,
    principalId: foreign.principal,
    tokenId: foreignCredential,
  };
  appA = buildApp({ logger: false, auth: { pool, config } });
  appB = buildApp({ logger: false, auth: { pool: competing.pool, config } });
  await Promise.all([appA.ready(), appB.ready()]);
  ready = true;
  owner = await ownerLogin();

  await check(
    'unauthenticated project reads, writes and HEAD fail closed',
    async () => {
      await rejectedCredential(null);
    },
  );
  await check(
    'owner reads own-workspace projects with scoped repository metadata',
    async () => {
      const response = await request(owner, 'GET', '/api/v1/projects');
      status(response, 200);
      const body = response.json();
      assert.deepEqual(Object.keys(body).sort(), [
        'next_cursor',
        'projects',
        'returned',
      ]);
      assert.equal(body.returned, Object.keys(ids).length);
      assert.equal(body.next_cursor, null);
      assert.deepEqual(
        body.projects.map((value) => value.id).sort(),
        Object.values(ids).sort(),
      );
      for (const value of body.projects) {
        assertProjectKeys(value);
        assert.equal(value.repo_url, 'https://example.test/private-repository');
        assert.equal(value.repo_default_branch, null);
        assert.equal(value.repo_monorepo_dir, null);
      }
      assert.equal(
        project(await get(owner, ids.hiddenA)).workspace_id,
        workspace,
      );
      error(await get(owner, foreign.project), 404, 'not_found');
    },
  );
  await check(
    'agents start without access and local grants establish explicit read/write scopes',
    async () => {
      status(await request(outsider, 'GET', '/api/v1/projects'), 200);
      assert.deepEqual(
        (await request(outsider, 'GET', '/api/v1/projects')).json(),
        { projects: [], returned: 0, next_cursor: null },
      );
      for (const id of [ids.shared, ids.second, ids.paused, ids.archived]) {
        assert.equal(
          (await grant(id, reader.principalId, 'read')).changed,
          true,
        );
        assert.equal((await grant(id, writer.principalId)).changed, true);
      }
      for (const id of [ids.audit, ids.race])
        await grant(id, writer.principalId);
      project(await get(reader, ids.shared));
      project(await get(writer, ids.shared));
    },
  );
  await check(
    'legacy repository URLs with URL credentials are omitted from public reads',
    async () => {
      const id = ids.hiddenA;
      const legacyUrl =
        'https://fixture:legacy-sensitive@example.test/example.git?key=fixture';
      const existing = 'https://example.test/private-repository';
      await pool.query('UPDATE projects SET repo_url = $2 WHERE id = $1', [
        id,
        legacyUrl,
      ]);
      try {
        assert.equal(project(await get(owner, id)).repo_url, null);
        const list = await request(owner, 'GET', '/api/v1/projects');
        status(list, 200);
        assert.equal(
          list.json().projects.find((value) => value.id === id)?.repo_url,
          null,
        );
        const stored = await pool.query(
          'SELECT repo_url FROM projects WHERE id = $1',
          [id],
        );
        assert.equal(stored.rows[0]?.repo_url, legacyUrl);
      } finally {
        await pool.query('UPDATE projects SET repo_url = $2 WHERE id = $1', [
          id,
          existing,
        ]);
      }
    },
  );
  await check(
    'read-only, inaccessible, foreign and missing project selectors remain bounded',
    async () => {
      const missing = randomUUID();
      const deniedDetails = [];
      for (const id of [ids.hiddenA, foreign.project, missing])
        deniedDetails.push(error(await get(reader, id), 404, 'not_found'));
      assert.deepEqual(
        deniedDetails,
        deniedDetails.map(() => deniedDetails[0]),
      );
      error(
        await patch(reader, ids.shared, { name: 'Reader cannot write' }, 1),
        403,
        'forbidden',
      );
      error(
        await patch(outsider, ids.shared, { name: 'Unknown scope' }, 1),
        404,
        'not_found',
      );
      error(
        await patch(owner, foreign.project, { name: 'Foreign write' }, 1),
        404,
        'not_found',
      );
    },
  );
  await check(
    'list filtering precedes pagination and cursors expose only visible project IDs',
    async () => {
      const expected = [ids.shared, ids.second, ids.paused, ids.archived];
      const seen = [];
      let cursor;
      do {
        const response = await request(
          reader,
          'GET',
          `/api/v1/projects?limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        );
        status(response, 200);
        const page = response.json();
        assert.equal(page.returned, 1);
        assert.equal(page.projects.length, 1);
        seen.push(page.projects[0].id);
        cursor = page.next_cursor;
        if (cursor !== null) assert.ok(expected.includes(cursor));
        assert.ok(seen.length <= expected.length);
      } while (cursor !== null);
      assert.deepEqual(seen, expected);
      for (const cursorId of [ids.hiddenA, foreign.project, randomUUID()]) {
        const response = await request(
          reader,
          'GET',
          `/api/v1/projects?limit=100&cursor=${cursorId}`,
        );
        status(response, 200);
        for (const value of response.json().projects)
          assert.ok(expected.includes(value.id));
        assert.ok(!response.payload.includes('Confidential foreign'));
      }
    },
  );
  await check(
    'query bounds and unknown selectors reject attribution and malformed pagination',
    async () => {
      for (const query of [
        'limit=0',
        'limit=101',
        'limit=1.5',
        'limit=abc',
        'cursor=invalid',
        'limit=1&limit=2',
        `workspace_id=${foreign.workspace}`,
        `principal_id=${writer.principalId}`,
        'include_hidden=true',
      ])
        error(
          await request(owner, 'GET', `/api/v1/projects?${query}`),
          400,
          'validation_failed',
        );
      error(await get(owner, 'not-a-uuid'), 400, 'validation_failed');
    },
  );
  await check(
    'HEAD uses the same project guards and emits no response body',
    async () => {
      for (const [who, id, expected] of [
        [owner, ids.hiddenA, 200],
        [writer, ids.shared, 200],
        [reader, ids.shared, 200],
        [outsider, ids.shared, 404],
        [owner, foreign.project, 404],
      ]) {
        const response = await request(who, 'HEAD', `/api/v1/projects/${id}`);
        status(response, expected);
        assert.equal(response.payload, '');
      }
    },
  );
  await check(
    'bearer project writes use current identity and need no browser CSRF token',
    async () => {
      const before = await version(ids.shared);
      const result = project(
        await patch(
          writer,
          ids.shared,
          {
            name: 'Agent planned project',
            description: 'Private description for audit exclusion',
          },
          before,
          {
            headers: {
              'x-principal-id': ownerId,
              'x-workspace-id': foreign.workspace,
              'x-actor-id': ownerId,
            },
          },
        ),
      );
      assert.equal(result.version, before + 1);
      assert.equal(result.name, 'Agent planned project');
      const rows = (await auditRows(ids.shared)).filter(
        (row) => row.event === 'project_updated',
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actor_id, writer.principalId);
      assert.equal(rows[0].workspace_id, workspace);
      assert.deepEqual(Object.keys(rows[0].metadata).sort(), [
        'changed_fields',
        'previous_version',
        'version',
      ]);
      assert.deepEqual(rows[0].metadata.changed_fields.sort(), [
        'description',
        'name',
      ]);
      assert.equal(rows[0].metadata.previous_version, before);
      assert.equal(rows[0].metadata.version, before + 1);
      assert.ok(
        !JSON.stringify(rows).includes(
          'Private description for audit exclusion',
        ),
      );
    },
  );
  await check(
    'owner project writes require CSRF and the allowed Origin',
    async () => {
      await unchanged(ids.shared, async () => {
        const current = await version(ids.shared);
        error(
          await patch(
            owner,
            ids.shared,
            { objective: 'Rejected CSRF' },
            current,
            { csrf: false },
          ),
          403,
          'forbidden',
        );
        error(
          await patch(
            owner,
            ids.shared,
            { objective: 'Rejected CSRF' },
            current,
            { headers: { 'x-csrf-token': 'invalid' } },
          ),
          403,
          'forbidden',
        );
        error(
          await patch(
            owner,
            ids.shared,
            { objective: 'Rejected origin' },
            current,
            { headers: { origin: 'https://foreign.example' } },
          ),
          403,
          'forbidden',
        );
      });
      project(
        await patch(
          owner,
          ids.shared,
          { objective: 'Owner planning' },
          await version(ids.shared),
          { headers: { origin: config.origin } },
        ),
      );
    },
  );
  await check(
    'failed login and logout audit inserts roll back their session changes',
    async () => {
      const sessionRows = async () =>
        (
          await pool.query(
            'SELECT * FROM sessions WHERE principal_id = $1 ORDER BY session_hash',
            [ownerId],
          )
        ).rows;
      const setup = await request(null, 'GET', '/api/v1/auth/csrf');
      status(setup, 200);
      const anonymous = {
        cookie: cookie(setup),
        csrf: setup.json().csrf_token,
      };
      const beforeLogin = await sessionRows();
      await auditFailure("NEW.event = 'owner_login_succeeded'", async () => {
        const failure = await request(anonymous, 'POST', '/api/v1/auth/login', {
          body: { login, password },
        });
        error(failure, 500, 'internal_error');
        assert.deepEqual(await sessionRows(), beforeLogin);
        error(await get(anonymous, ids.shared), 401, 'unauthenticated');
        const retry = await request(owner, 'POST', '/api/v1/auth/login', {
          body: { login, password },
        });
        error(retry, 500, 'internal_error');
        assert.deepEqual(await sessionRows(), beforeLogin);
        const followed = {
          ...owner,
          cookie: retry.headers['set-cookie'] ? cookie(retry) : owner.cookie,
        };
        project(await get(followed, ids.shared, { app: appB }));
      });
      const beforeLogout = await sessionRows();
      await auditFailure("NEW.event = 'owner_logged_out'", async () => {
        const failure = await request(owner, 'POST', '/api/v1/auth/logout');
        error(failure, 500, 'internal_error');
        assert.deepEqual(await sessionRows(), beforeLogout);
        const lines = failure.headers['set-cookie'];
        assert.ok(
          !(Array.isArray(lines) ? lines : lines ? [lines] : []).some((line) =>
            /(?:Max-Age=0|Expires=Thu, 01 Jan 1970)/i.test(line),
          ),
        );
        const followed = {
          ...owner,
          cookie: failure.headers['set-cookie']
            ? cookie(failure)
            : owner.cookie,
        };
        project(await get(followed, ids.shared, { app: appB }));
      });
    },
  );
  await check(
    'server-managed, administrative and execution PATCH fields are rejected atomically',
    async () => {
      await unchanged(ids.shared, async () => {
        for (const field of [
          'workspace_id',
          'principal_id',
          'workspaceId',
          'principalId',
          'actor',
          'actor_id',
          'status',
          'version',
          'claim',
          'claim_id',
          'generation',
          'proof',
          'credentialVersion',
          'tokenId',
          'tokenHash',
          'access',
          'audit',
          'id',
          'created_at',
          'updated_at',
        ])
          error(
            await patch(
              writer,
              ids.shared,
              {
                name: 'Must not persist',
                [field]: field === 'version' ? 99 : 'untrusted',
              },
              await version(ids.shared),
            ),
            400,
            'validation_failed',
          );
      });
    },
  );
  await check(
    'project PATCH bounds and nonempty object validation preserve existing data',
    async () => {
      await unchanged(ids.shared, async () => {
        for (const body of [
          {},
          null,
          [],
          { name: '' },
          { name: ' \n\t' },
          { name: 'a'.repeat(201) },
          { description: 'a'.repeat(20_001) },
          { objective: 'a'.repeat(20_001) },
          { working_rules: 'a'.repeat(20_001) },
          { description: 123 },
        ])
          error(
            await patch(writer, ids.shared, body, await version(ids.shared)),
            400,
            'validation_failed',
          );
      });
      const value = project(
        await patch(
          writer,
          ids.shared,
          { name: 'a'.repeat(200), working_rules: 'a'.repeat(20_000) },
          await version(ids.shared),
        ),
      );
      assert.equal(value.name.length, 200);
      assert.equal(value.working_rules.length, 20_000);
    },
  );
  await check(
    'writes require one strong numeric If-Match and reject stale versions',
    async () => {
      await unchanged(ids.shared, async () => {
        for (const match of [
          undefined,
          '*',
          'W/"1"',
          '"1", "2"',
          '1',
          '"0"',
          '"-1"',
          '"1.5"',
          '"abc"',
          '"9007199254740992"',
        ])
          error(
            await patch(
              writer,
              ids.shared,
              { name: 'Rejected precondition' },
              match,
            ),
            409,
            'conflict_stale_version',
          );
        error(
          await patch(writer, ids.shared, { name: 'Stale' }, 1),
          409,
          'conflict_stale_version',
        );
      });
    },
  );
  await check(
    'concurrent HTTP writes with one version produce one winner and one audit event',
    async () => {
      const before = await version(ids.shared);
      const audit = (await auditRows(ids.shared)).length;
      const responses = await Promise.all([
        patch(writer, ids.shared, { objective: 'First writer' }, before),
        patch(writer, ids.shared, { objective: 'Second writer' }, before, {
          app: appB,
        }),
      ]);
      assert.deepEqual(
        responses.map((value) => value.statusCode).sort(),
        [200, 409],
      );
      project(responses.find((value) => value.statusCode === 200));
      error(
        responses.find((value) => value.statusCode === 409),
        409,
        'conflict_stale_version',
      );
      assert.equal(await version(ids.shared), before + 1);
      assert.equal((await auditRows(ids.shared)).length, audit + 1);
    },
  );
  await check(
    'paused projects allow planning while archived projects reject every writer',
    async () => {
      project(
        await patch(
          writer,
          ids.paused,
          { objective: 'Paused planning' },
          await version(ids.paused),
        ),
      );
      await unchanged(ids.archived, async () => {
        for (const who of [writer, owner])
          error(
            await patch(
              who,
              ids.archived,
              { objective: 'Archived planning' },
              await version(ids.archived),
            ),
            409,
            'project_archived',
          );
      });
    },
  );
  await check(
    'foreign workspace tokens remain isolated in both HTTP and direct domain reads',
    async () => {
      const response = await request(
        foreign.identity,
        'GET',
        '/api/v1/projects',
      );
      status(response, 200);
      assert.deepEqual(
        response.json().projects.map((value) => value.id),
        [foreign.project],
      );
      error(await get(foreign.identity, ids.shared), 404, 'not_found');
      error(
        await patch(
          foreign.identity,
          ids.shared,
          { name: 'Cross-workspace' },
          await version(ids.shared),
        ),
        404,
        'not_found',
      );
      await denied(
        () =>
          domain.getProject(
            pool,
            tokenActor(foreign.identity, foreign.workspace),
            ids.shared,
          ),
        'not_found',
      );
    },
  );
  await check(
    'revoked, expired and disabled credentials fail every project route',
    async () => {
      const revoked = await extraToken();
      await db.revokeAgentToken(pool, revoked.tokenId);
      await rejectedCredential(revoked);
      await rejectActor(revoked.actor);
      const expired = await extraToken();
      await pool.query(
        "UPDATE auth_accounts SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [expired.tokenId],
      );
      await rejectedCredential(expired);
      await rejectActor(expired.actor);
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [writer.principalId],
      );
      try {
        await rejectedCredential(writer);
        await rejectActor(writer.actor);
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [writer.principalId],
        );
      }
    },
  );
  await check(
    'changed membership roles invalidate existing token and session identities',
    async () => {
      await pool.query(
        "UPDATE memberships SET role = 'member' WHERE principal_id = $1",
        [ownerId],
      );
      try {
        await pool.query(
          "UPDATE memberships SET role = 'owner' WHERE principal_id = $1",
          [writer.principalId],
        );
        await rejectedCredential(writer);
        await rejectActor(writer.actor);
        const list = await request(owner, 'GET', '/api/v1/projects');
        status(list, 200);
        assert.deepEqual(list.json(), {
          projects: [],
          returned: 0,
          next_cursor: null,
        });
        error(await get(owner, ids.shared), 404, 'not_found');
        error(await request(owner, 'GET', '/api/v1/agents'), 403, 'forbidden');
        await denied(
          () => domain.getProject(pool, owner.actor, ids.shared),
          'not_found',
        );
        await denied(
          () =>
            domain.updateProject(pool, owner.actor, ids.shared, 1, {
              name: 'Demoted member',
            }),
          'not_found',
        );
      } finally {
        await pool.query(
          "UPDATE memberships SET role = 'member' WHERE principal_id = $1",
          [writer.principalId],
        );
        await pool.query(
          "UPDATE memberships SET role = 'owner' WHERE principal_id = $1",
          [ownerId],
        );
      }
    },
  );
  await check(
    'Authorization headers cannot fall back to owner cookies or client attribution',
    async () => {
      for (const authorization of ['', 'Basic invalid', 'Bearer invalid'])
        error(
          await get(owner, ids.hiddenA, { headers: { authorization } }),
          401,
          'unauthenticated',
        );
      error(
        await get(owner, ids.hiddenA, {
          headers: { authorization: `Bearer ${reader.token}` },
        }),
        404,
        'not_found',
      );
      error(
        await patch(
          reader,
          ids.shared,
          { objective: 'Forged owner' },
          await version(ids.shared),
          {
            headers: { 'x-principal-id': ownerId, 'x-workspace-id': workspace },
          },
        ),
        403,
        'forbidden',
      );
    },
  );
  await check(
    'ACL changes are immediate, idempotent and audited only when state changes',
    async () => {
      const id = await freshProject('ACL changes');
      const initial = (await auditRows(id)).length;
      assert.equal(
        (await grant(id, outsider.principalId, 'read')).changed,
        true,
      );
      assert.equal(
        (await grant(id, outsider.principalId, 'read')).changed,
        false,
      );
      project(await get(outsider, id));
      error(
        await patch(outsider, id, { name: 'Read only' }, 1),
        403,
        'forbidden',
      );
      assert.equal(
        (await grant(id, outsider.principalId, 'write', true)).changed,
        true,
      );
      project(await patch(outsider, id, { name: 'Granted write' }, 1));
      assert.equal(
        (
          await domain.revokeProjectAccess(pool, {
            projectId: id,
            principalId: outsider.principalId,
          })
        ).changed,
        true,
      );
      assert.equal(
        (
          await domain.revokeProjectAccess(competing.pool, {
            projectId: id,
            principalId: outsider.principalId,
          })
        ).changed,
        false,
      );
      error(await get(outsider, id, { app: appB }), 404, 'not_found');
      assert.equal((await auditRows(id)).length, initial + 4);
    },
  );
  await check(
    'owner session grant read exposes the stored preset and fail-closed capabilities',
    async () => {
      const id = await freshProject('Owner grant capabilities');
      const name = 'Owner grant capabilities';
      const agentId = outsider.principalId;
      const url = `/api/v1/projects/${id}/grants/${agentId}`;
      const latestGrantAudit = async () => {
        const rows = (await auditRows(id)).filter(
          (row) =>
            row.event === 'project_access_granted' &&
            row.metadata.target_principal_id === agentId,
        );
        return rows[rows.length - 1];
      };
      // A missing grant is an explicit not_found, never a guessed grant.
      error(await request(owner, 'GET', url), 404, 'not_found');
      // A legacy NULL preset reports the legacy reach and a null preset.
      await grant(id, agentId, 'write', false);
      let response = await request(owner, 'GET', url);
      status(response, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.json(), {
        grant: {
          project_id: id,
          project_name: name,
          level: 'write',
          pull_enabled: false,
          preset: null,
          capabilities: [
            'read',
            'plan',
            'reference',
            'collaborate',
            'execute',
            'propose',
            'maintain',
          ],
        },
      });
      // The owner selects a worker preset over real HTTP. The legacy PUT
      // response keeps its exact schema and never grows a preset key.
      response = await request(owner, 'PUT', url, {
        body: { level: 'write', pull_enabled: false, preset: 'worker' },
        headers: { origin: config.origin },
      });
      status(response, 200);
      assert.deepEqual(Object.keys(response.json()).sort(), [
        'changed',
        'grant',
      ]);
      assert.deepEqual(Object.keys(response.json().grant).sort(), [
        'level',
        'project_id',
        'project_name',
        'pull_enabled',
      ]);
      // The audit proves the real preset transition: the legacy grant has no
      // preset key and the opted-in grant carries the validated preset.
      const workerAudit = await latestGrantAudit();
      assert.deepEqual(workerAudit.metadata.before, {
        level: 'write',
        pull_enabled: false,
      });
      assert.deepEqual(workerAudit.metadata.after, {
        level: 'write',
        pull_enabled: false,
        preset: 'worker',
      });
      // The explicit read reports the stored preset and its capabilities.
      response = await request(owner, 'GET', url);
      assert.equal(response.json().grant.preset, 'worker');
      assert.deepEqual(response.json().grant.capabilities, [
        'read',
        'reference',
        'collaborate',
        'execute',
      ]);
      // A read downgrade keeps the stored preset dormant; only read is live.
      response = await request(owner, 'PUT', url, {
        body: { level: 'read', pull_enabled: false },
        headers: { origin: config.origin },
      });
      status(response, 200);
      response = await request(owner, 'GET', url);
      assert.deepEqual(response.json().grant, {
        project_id: id,
        project_name: name,
        level: 'read',
        pull_enabled: false,
        preset: 'worker',
        capabilities: ['read'],
      });
      // The dormant downgrade keeps the opted-in preset on both sides.
      const dormantAudit = await latestGrantAudit();
      assert.deepEqual(dormantAudit.metadata.before, {
        level: 'write',
        pull_enabled: false,
        preset: 'worker',
      });
      assert.deepEqual(dormantAudit.metadata.after, {
        level: 'read',
        pull_enabled: false,
        preset: 'worker',
      });
      // An explicit null clears the preset back to legacy.
      response = await request(owner, 'PUT', url, {
        body: { level: 'read', pull_enabled: false, preset: null },
        headers: { origin: config.origin },
      });
      status(response, 200);
      response = await request(owner, 'GET', url);
      assert.equal(response.json().grant.preset, null);
      // The explicit clear drops the preset from the after state, so the
      // legacy shape returns on that side of the transition.
      const clearedAudit = await latestGrantAudit();
      assert.deepEqual(clearedAudit.metadata.before, {
        level: 'read',
        pull_enabled: false,
        preset: 'worker',
      });
      assert.deepEqual(clearedAudit.metadata.after, {
        level: 'read',
        pull_enabled: false,
      });
      // A read grant keeps only read live even with a cleared preset; the
      // broad legacy reach only returns once the level is raised again.
      assert.deepEqual(response.json().grant.capabilities, ['read']);
      response = await request(owner, 'PUT', url, {
        body: { level: 'write', pull_enabled: false, preset: null },
        headers: { origin: config.origin },
      });
      status(response, 200);
      response = await request(owner, 'GET', url);
      assert.deepEqual(response.json().grant, {
        project_id: id,
        project_name: name,
        level: 'write',
        pull_enabled: false,
        preset: null,
        capabilities: [
          'read',
          'plan',
          'reference',
          'collaborate',
          'execute',
          'propose',
          'maintain',
        ],
      });
      // The level-only upgrade is legacy on both sides: no preset key.
      const upgradedAudit = await latestGrantAudit();
      assert.deepEqual(upgradedAudit.metadata.before, {
        level: 'read',
        pull_enabled: false,
      });
      assert.deepEqual(upgradedAudit.metadata.after, {
        level: 'write',
        pull_enabled: false,
      });
      // Unknown presets and pull without write stay rejected by the contract.
      error(
        await request(owner, 'PUT', url, {
          body: { level: 'write', pull_enabled: false, preset: 'owner' },
          headers: { origin: config.origin },
        }),
        400,
        'validation_failed',
      );
      error(
        await request(owner, 'PUT', url, {
          body: { level: 'read', pull_enabled: true },
          headers: { origin: config.origin },
        }),
        400,
        'validation_failed',
      );
      // The owner-only route is closed to the agent token itself.
      error(await request(outsider, 'GET', url), 403, 'forbidden');
    },
  );
  await check(
    'local ACL administration rejects foreign, human, inactive and disabled-owner targets',
    async () => {
      const before = (
        await pool.query(
          'SELECT * FROM project_access ORDER BY project_id, principal_id',
        )
      ).rows;
      for (const [projectId, principalId] of [
        [foreign.project, writer.principalId],
        [ids.shared, foreign.principal],
        [ids.shared, ownerId],
      ])
        await assert.rejects(() => grant(projectId, principalId));
      await assert.rejects(() =>
        grant(ids.shared, reader.principalId, 'read', true),
      );
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [outsider.principalId],
      );
      try {
        await assert.rejects(() => grant(ids.shared, outsider.principalId));
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [outsider.principalId],
        );
      }
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [ownerId],
      );
      try {
        await assert.rejects(() => grant(ids.shared, outsider.principalId));
        await assert.rejects(() =>
          domain.revokeProjectAccess(pool, {
            projectId: ids.shared,
            principalId: writer.principalId,
          }),
        );
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [ownerId],
        );
      }
      assert.deepEqual(
        (
          await pool.query(
            'SELECT * FROM project_access ORDER BY project_id, principal_id',
          )
        ).rows,
        before,
      );
    },
  );
  await check(
    'disabled agent access can be revoked without reactivating its identity',
    async () => {
      const id = await freshProject('Disabled access cleanup');
      await grant(id, outsider.principalId, 'write');
      await pool.query("UPDATE principals SET status='disabled' WHERE id=$1", [
        outsider.principalId,
      ]);
      try {
        assert.equal(
          (
            await domain.revokeProjectAccess(pool, {
              projectId: id,
              principalId: outsider.principalId,
            })
          ).changed,
          true,
        );
        assert.equal(
          (
            await domain.revokeProjectAccess(pool, {
              projectId: id,
              principalId: outsider.principalId,
            })
          ).changed,
          false,
        );
        await assert.rejects(() => grant(id, outsider.principalId, 'write'));
      } finally {
        await pool.query("UPDATE principals SET status='active' WHERE id=$1", [
          outsider.principalId,
        ]);
      }
      error(await get(outsider, id), 404, 'not_found');
    },
  );
  await check(
    'project writes roll back if their required audit insert fails',
    async () => {
      await auditFailure(`NEW.subject_id = '${ids.audit}'::uuid`, () =>
        unchanged(ids.audit, () =>
          assert.rejects(() =>
            domain.updateProject(pool, writer.actor, ids.audit, 1, {
              objective: 'Must roll back',
            }),
          ),
        ),
      );
    },
  );
  await check(
    'existing activity cannot be updated, deleted or truncated',
    async () => {
      const before = (
        await pool.query('SELECT * FROM activity_log ORDER BY id')
      ).rows;
      for (const statement of [
        'UPDATE activity_log SET event = event',
        'DELETE FROM activity_log',
        'TRUNCATE activity_log',
      ])
        await assert.rejects(() => pool.query(statement), { code: '55000' });
      assert.deepEqual(
        (await pool.query('SELECT * FROM activity_log ORDER BY id')).rows,
        before,
      );
    },
  );
  await check(
    'shared domain writes reject server-managed fields and forged proof identities',
    async () => {
      await unchanged(ids.shared, async () => {
        const current = await version(ids.shared);
        await denied(
          () =>
            domain.updateProject(pool, writer.actor, ids.shared, current, {
              status: 'archived',
            }),
          'validation_failed',
        );
        for (const actor of [
          { ...writer.actor, principalId: ownerId },
          { ...writer.actor, workspaceId: foreign.workspace },
          {
            ...writer.actor,
            proof: { ...writer.actor.proof, tokenId: randomUUID() },
          },
        ])
          await denied(
            () =>
              domain.updateProject(pool, actor, ids.shared, current, {
                name: 'Forged actor',
              }),
            'unauthenticated',
          );
      });
    },
  );
  await check(
    'session logout invalidates captured domain proof before any transaction write',
    async () => {
      const captured = owner.actor;
      status(await request(owner, 'POST', '/api/v1/auth/logout'), 204);
      await rejectActor(captured);
      owner = await ownerLogin();
    },
  );
  await check(
    'session regeneration rejects a previously captured generation under the same stable key',
    async () => {
      const captured = owner.actor;
      const replacement = await ownerLogin(owner);
      assert.ok(
        replacement.actor.proof.sessionHash === captured.proof.sessionHash,
      );
      assert.ok(
        replacement.actor.proof.generation !== captured.proof.generation,
      );
      await rejectActor(captured);
      owner = replacement;
    },
  );
  await check(
    'owner credential rotation invalidates captured session proof and existing cookies',
    async () => {
      const captured = owner.actor;
      const old = owner;
      password = randomBytes(32).toString('base64url');
      secrets.add(password);
      await credentials.provisionOwnerCredentials(pool, { login, password });
      await rejectActor(captured);
      error(await get(old, ids.shared), 401, 'unauthenticated');
      owner = await ownerLogin();
    },
  );
  await check(
    'revoking a captured token proof is rechecked inside domain transactions',
    async () => {
      const value = await extraToken();
      await domain.getProject(pool, value.actor, ids.shared);
      await db.revokeAgentToken(competing.pool, value.tokenId);
      await rejectActor(value.actor);
    },
  );
  await check(
    'ACL revocation commits before a project-lock-blocked update and prevents mutation',
    async () => {
      const id = await freshProject('ACL revocation race');
      await grant(id, writer.principalId);
      await barrierRace(
        writer.actor,
        id,
        lockProject(id),
        (client) =>
          client.query(
            'DELETE FROM project_access WHERE project_id = $1 AND principal_id = $2',
            [id, writer.principalId],
          ),
        'not_found',
      );
    },
  );
  await check(
    'credential revocation commits before a project-lock-blocked update and prevents mutation',
    async () => {
      const id = await freshProject('Credential revocation race');
      const value = await extraToken();
      await grant(id, writer.principalId);
      await barrierRace(
        value.actor,
        id,
        lockProject(id),
        (client) =>
          client.query(
            'UPDATE auth_accounts SET revoked_at = clock_timestamp() WHERE id = $1',
            [value.tokenId],
          ),
        'unauthenticated',
      );
    },
  );
  await check(
    'credential-row contention rechecks revocation after the waiting transaction resumes',
    async () => {
      const id = await freshProject('Credential row race');
      const value = await extraToken();
      await grant(id, writer.principalId);
      await barrierRace(
        value.actor,
        id,
        (client) =>
          client.query(
            'SELECT id FROM auth_accounts WHERE id = $1 FOR UPDATE',
            [value.tokenId],
          ),
        (client) =>
          client.query(
            'UPDATE auth_accounts SET revoked_at = clock_timestamp() WHERE id = $1',
            [value.tokenId],
          ),
        'unauthenticated',
      );
    },
  );
  await check(
    'concurrent grant, revoke and versioned writes serialize without deadlocks or duplicate audit',
    async () => {
      const id = await freshProject('Mixed lock ordering');
      await grant(id, writer.principalId);
      const before = (await auditRows(id)).length;
      const operations = [
        () => grant(id, writer.principalId, 'read'),
        () =>
          domain.revokeProjectAccess(competing.pool, {
            projectId: id,
            principalId: writer.principalId,
          }),
        () => grant(id, writer.principalId),
        () =>
          domain.revokeProjectAccess(pool, {
            projectId: id,
            principalId: writer.principalId,
          }),
        () =>
          domain.updateProject(pool, writer.actor, id, 1, {
            objective: 'Concurrent first',
          }),
        () =>
          domain.updateProject(competing.pool, writer.actor, id, 1, {
            objective: 'Concurrent second',
          }),
      ];
      const outcomes = await Promise.allSettled(
        operations.map((operation) => operation()),
      );
      for (const result of outcomes.slice(0, 4))
        assert.equal(result.status, 'fulfilled');
      const writes = outcomes.slice(4);
      for (const result of writes)
        if (result.status === 'rejected')
          assert.ok(
            ['not_found', 'forbidden', 'conflict_stale_version'].includes(
              result.reason.code,
            ),
          );
      const succeeded = writes.filter(
        (result) => result.status === 'fulfilled',
      ).length;
      assert.ok(succeeded <= 1);
      assert.equal(await version(id), 1 + succeeded);
      const changed = outcomes
        .slice(0, 4)
        .filter((result) => result.value.changed).length;
      assert.equal((await auditRows(id)).length, before + changed + succeeded);
      await grant(id, writer.principalId);
      project(await get(writer, id, { app: appB }));
    },
  );
  await check(
    'excluded project deletion, access administration, audit and repository operations stay closed',
    async () => {
      for (const [method, path] of [
        ['DELETE', `/api/v1/projects/${ids.shared}`],
        ['PATCH', `/api/v1/projects/${ids.shared}/access`],
        ['DELETE', '/api/v1/audit'],
        ['POST', `/api/v1/projects/${ids.shared}/repository`],
        ['POST', '/api/v1/tasks/00000000-0000-4000-8000-000000000001/handoff'],
      ])
        status(await request(owner, method, path, { body: {} }), 404);
    },
  );
  await check(
    'project lifecycle commands enforce write scope and cookie CSRF',
    async () => {
      await unchanged(ids.shared, async () => {
        const versionNumber = await version(ids.shared);
        for (const action of ['pause', 'resume', 'archive', 'unarchive']) {
          const path = `/api/v1/projects/${ids.shared}/${action}`;
          const options = {
            version: versionNumber,
            body: action === 'unarchive' ? { status: 'active' } : {},
          };
          error(await request(reader, 'POST', path, options), 403, 'forbidden');
          error(
            await request(outsider, 'POST', path, options),
            404,
            'not_found',
          );
          error(
            await request(owner, 'POST', path, { ...options, csrf: false }),
            403,
            'forbidden',
          );
        }
      });
    },
  );
  await check(
    'audit payloads retain actor and version metadata without credential or project content',
    async () => {
      const rows = (await pool.query('SELECT * FROM activity_log')).rows;
      const text = JSON.stringify(rows);
      for (const secret of secrets)
        assert.ok(!text.includes(secret), 'audit must exclude credentials');
      for (const row of rows.filter(
        (value) => value.event === 'project_updated',
      )) {
        assert.equal(row.workspace_id, workspace);
        assert.ok(
          [ownerId, writer.principalId, outsider.principalId].includes(
            row.actor_id,
          ),
        );
        assert.deepEqual(Object.keys(row.metadata).sort(), [
          'changed_fields',
          'previous_version',
          'version',
        ]);
        assert.equal(row.metadata.version, row.metadata.previous_version + 1);
        assert.ok(
          row.metadata.changed_fields.every((field) =>
            [
              'name',
              'description',
              'objective',
              'working_rules',
              'repo_url',
              'repo_default_branch',
              'repo_monorepo_dir',
            ].includes(field),
          ),
        );
      }
      for (const row of rows.filter((value) =>
        ['project_access_granted', 'project_access_revoked'].includes(
          value.event,
        ),
      )) {
        assert.equal(row.actor_id, ownerId);
        assert.equal(row.workspace_id, workspace);
        assert.deepEqual(Object.keys(row.metadata).sort(), [
          'after',
          'before',
          'target_principal_id',
        ]);
        for (const state of [row.metadata.before, row.metadata.after]) {
          if (state === null) continue;
          // Legacy grants keep the exact historical shape; only an opted-in
          // grant carries a validated non-null preset.
          assert.deepEqual(
            Object.keys(state).sort(),
            state.preset === undefined
              ? ['level', 'pull_enabled']
              : ['level', 'preset', 'pull_enabled'],
          );
          if (state.preset !== undefined)
            assert.ok(['planner', 'worker', 'reviewer'].includes(state.preset));
          assert.ok(['read', 'write'].includes(state.level));
          assert.equal(typeof state.pull_enabled, 'boolean');
          assert.ok(!state.pull_enabled || state.level === 'write');
        }
      }
      await db.checkDatabase(pool, { migrationsDirectory });
    },
  );
  console.log(`Authorization assertions passed (${passed} checks).`);
} catch (failure) {
  const detail =
    typeof failure?.actual === 'number' && typeof failure?.expected === 'number'
      ? ` (expected ${failure.expected}, received ${failure.actual})`
      : typeof failure?.code === 'string' &&
          /^[A-Z0-9_]{1,40}$/.test(failure.code)
        ? ` (${failure.code})`
        : '';
  console.error(`FAIL ${currentCheck}${detail}`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([appA?.close(), appB?.close()]);
  await Promise.allSettled([database.close(), competing.close()]);
}
