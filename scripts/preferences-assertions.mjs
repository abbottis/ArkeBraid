import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Preferences assertions require an explicit disposable database guard.',
  );
let databaseUrl;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
} catch {
  throw new Error('Preferences assertions require a disposable DATABASE_URL.');
}
if (
  !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
  decodeURIComponent(databaseUrl.pathname) !== '/arkebraid_test' ||
  decodeURIComponent(databaseUrl.username) !== 'arkebraid_test'
)
  throw new Error(
    'Preferences assertions require the arkebraid_test database and user.',
  );

const db = await import('../packages/db/dist/index.js');
const domain = await import('../packages/domain/dist/index.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');
const { buildApp } = await import('../apps/server/dist/app.js');
const { loadAuthConfig, sessionCookieName } =
  await import('../apps/server/dist/auth/config.js');
const {
  defaultProjectViewPreferences,
  errorEnvelopeSchema,
  projectViewPreferencesResponseSchema,
} = await import('../packages/contracts/dist/index.js');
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
const login = `preferences-${randomBytes(8).toString('hex')}@example.test`;
let password = randomBytes(32).toString('base64url');
const secrets = new Set([password, config.sessionSecret]);
const fields = [
  'locale',
  'theme',
  'timezone',
  'version',
  'timezone_fallback',
].sort();
const statusByCode = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  conflict_stale_version: 409,
  service_unavailable: 503,
};
let appA, appB, owner, agentA, agentB;
let passed = 0;
let ready = false;
let currentCheck = 'preferences fixture setup';

async function check(name, assertion) {
  currentCheck = name;
  if (ready) await pool.query('TRUNCATE auth_rate_limits');
  await assertion();
  passed += 1;
  console.log(`PASS ${name}`);
}
function status(response, expected) {
  assert.equal(response.statusCode, expected);
}
function prefs(response) {
  status(response, 200);
  const body = response.json();
  assert.deepEqual(Object.keys(body), ['preferences']);
  const value = body.preferences;
  assert.deepEqual(Object.keys(value).sort(), fields);
  assert.ok(['en', 'de', 'es', 'fr'].includes(value.locale));
  assert.ok(['system', 'light', 'dark'].includes(value.theme));
  assert.equal(typeof value.timezone, 'string');
  assert.equal(typeof value.timezone_fallback, 'boolean');
  assert.ok(Number.isInteger(value.version) && value.version > 0);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers.etag, `"${value.version}"`);
  return value;
}
function failure(response, code) {
  status(response, statusByCode[code]);
  const body = response.json();
  assert.ok(errorEnvelopeSchema.safeParse(body).success);
  assert.equal(body.error.code, code);
  assert.ok(body.error.request_id.length > 0);
}
function cookie(response) {
  const value = response.headers['set-cookie'];
  const line = (Array.isArray(value) ? value : [value]).find((entry) =>
    entry?.startsWith(`${sessionCookieName(config)}=`),
  );
  assert.ok(line);
  return line.split(';', 1)[0];
}
async function request(who, method, url = '/api/v1/preferences', options = {}) {
  const {
    body,
    version,
    csrf = true,
    headers = {},
    app = appA,
    overHttp = false,
  } = options;
  const auth = who?.token
    ? { authorization: `Bearer ${who.token}` }
    : who?.cookie
      ? { cookie: who.cookie, ...(csrf ? { 'x-csrf-token': who.csrf } : {}) }
      : {};
  if (version !== undefined)
    auth['if-match'] = typeof version === 'number' ? `"${version}"` : version;
  if (overHttp) {
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}${url}`, {
      method,
      headers: {
        ...auth,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.text();
    return {
      statusCode: response.status,
      headers: Object.fromEntries(response.headers),
      json: () => JSON.parse(payload),
    };
  }
  return app.inject({
    method,
    url,
    headers: { ...auth, ...headers },
    ...(body !== undefined ? { payload: body } : {}),
  });
}
const projectPath = (id) => `/api/v1/projects/${id}`;
const viewPath = (id) => `${projectPath(id)}/view-preferences`;
function viewPrefs(response) {
  status(response, 200);
  const { preferences } = projectViewPreferencesResponseSchema.parse(
    response.json(),
  );
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers.etag, `"${preferences.version}"`);
  return preferences;
}
const readView = async (who, id, options) =>
  viewPrefs(
    await request(who, 'GET', viewPath(id), { overHttp: true, ...options }),
  );
const writeView = (who, id, version, body, options) =>
  request(who, 'PATCH', viewPath(id), {
    version,
    body,
    overHttp: true,
    ...options,
  });
const readAccess = (projectId, who) =>
  domain.setProjectAccess(pool, {
    projectId,
    principalId: who.principalId,
    level: 'read',
    pullEnabled: false,
  });
async function create(path, body) {
  const response = await request(owner, 'POST', path, {
    body,
    headers: { 'idempotency-key': randomUUID() },
  });
  status(response, 201);
  return response.json();
}
const createViewProject = (name) => create('/api/v1/projects', { name });
const createViewTask = (projectId) =>
  create('/api/v1/tasks', {
    project_id: projectId,
    title: 'Expansion fixture',
  });
const read = async (who, options) =>
  prefs(await request(who, 'GET', undefined, options));
const write = (who, body, version, options = {}) =>
  request(who, 'PATCH', undefined, { body, version, ...options });
const raw = async (principalId = ownerId) =>
  (
    await pool.query('SELECT * FROM preferences WHERE principal_id = $1', [
      principalId,
    ])
  ).rows[0];
const audit = async (principalId = ownerId) =>
  (
    await pool.query(
      "SELECT * FROM activity_log WHERE event = 'preferences_updated' AND subject_id = $1 ORDER BY created_at, id",
      [principalId],
    )
  ).rows;
const actorFor = (value, workspaceId = workspace) => ({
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
    label: 'Preference fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return { ...value, actor: actorFor(value) };
}
async function ownerLogin(existing) {
  let browser = existing;
  if (!browser) {
    const response = await request(null, 'GET', '/api/v1/auth/csrf');
    status(response, 200);
    browser = { cookie: cookie(response), csrf: response.json().csrf_token };
  }
  const response = await request(browser, 'POST', '/api/v1/auth/login', {
    body: { login, password },
  });
  status(response, 200);
  const row = (
    await pool.query(
      'SELECT * FROM sessions WHERE principal_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
      [ownerId],
    )
  ).rows[0];
  assert.ok(row);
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
async function unchanged(principalId, operation) {
  const before = {
    preferences: await raw(principalId),
    audit: await audit(principalId),
  };
  await operation();
  assert.deepEqual(
    { preferences: await raw(principalId), audit: await audit(principalId) },
    before,
  );
}
async function rejectedProof(actor) {
  await unchanged(actor.principalId, async () => {
    await assert.rejects(() => domain.getPreferences(pool, actor), {
      code: 'unauthenticated',
    });
    const current = (await raw(actor.principalId))?.version ?? 1;
    await assert.rejects(
      () =>
        domain.updatePreferences(competing.pool, actor, current, {
          locale: 'fr',
        }),
      { code: 'unauthenticated' },
    );
  });
}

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
    appliedBy: 'p15-preferences-assertions',
  });
  await db.bootstrapOwner(pool, {
    workspaceName: 'Preferences workspace',
    ownerDisplayName: 'Preferences owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  agentA = await agent('First preference agent');
  agentB = await agent('Second preference agent');
  appA = buildApp({ logger: false, auth: { pool, config } });
  appB = buildApp({ logger: false, auth: { pool: competing.pool, config } });
  await Promise.all(
    [appA, appB].map((app) => app.listen({ host: '127.0.0.1', port: 0 })),
  );
  ready = true;
  owner = await ownerLogin();

  await check(
    'project defaults stay virtual and concurrent first HTTP writes persist exactly once',
    async () => {
      const project = await createViewProject('Versioned view');
      const task = await createViewTask(project.id);
      assert.deepEqual(
        await readView(owner, project.id),
        defaultProjectViewPreferences,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT version FROM project_view_preferences WHERE project_id = $1',
            [project.id],
          )
        ).rowCount,
        0,
      );

      const attempts = await Promise.all([
        writeView(owner, project.id, 0, { surface: 'board' }),
        writeView(owner, project.id, 0, { list_mode: 'flat' }, { app: appB }),
      ]);
      assert.deepEqual(
        attempts.map((result) => result.statusCode).sort(),
        [200, 409],
      );
      const [first, second] = attempts;
      const boardWon = first.statusCode === 200;
      failure(boardWon ? second : first, 'conflict_stale_version');
      const saved = viewPrefs(boardWon ? first : second);
      assert.deepEqual(saved, {
        ...defaultProjectViewPreferences,
        ...(boardWon ? { surface: 'board' } : { list_mode: 'flat' }),
        version: 1,
      });
      assert.deepEqual(await readView(owner, project.id, { app: appB }), saved);
      const updated = viewPrefs(
        await writeView(owner, project.id, 1, {
          board_order: 'priority',
          expanded_task_ids: [task.id.toUpperCase()],
        }),
      );
      assert.deepEqual(updated, {
        ...saved,
        board_order: 'priority',
        expanded_task_ids: [task.id],
        version: 2,
      });
      const profile = await read(owner);
      assert.equal(profile.version, 1);
      for (const [path, version] of [
        [projectPath(project.id), project.version],
        [`/api/v1/tasks/${task.id}`, task.version],
      ]) {
        const response = await request(owner, 'GET', path);
        status(response, 200);
        assert.equal(response.json().version, version);
      }
      const records = await pool.query(
        `SELECT actor_id, metadata FROM activity_log
        WHERE workspace_id = $1 AND subject_id = $2
          AND event = 'project_view_preferences_updated'
        ORDER BY (metadata ->> 'version')::integer`,
        [workspace, project.id],
      );
      assert.deepEqual(records.rows, [
        {
          actor_id: ownerId,
          metadata: {
            changed_fields: [boardWon ? 'surface' : 'list_mode'],
            previous_version: 0,
            version: 1,
          },
        },
        {
          actor_id: ownerId,
          metadata: {
            changed_fields: ['board_order', 'expanded_task_ids'],
            previous_version: 1,
            version: 2,
          },
        },
      ]);
      const activity = await request(
        owner,
        'GET',
        `${projectPath(project.id)}/activity`,
      );
      status(activity, 200);
      assert.ok(
        !JSON.stringify(activity.json()).includes(
          'project_view_preferences_updated',
        ),
      );

      const trash = await request(owner, 'DELETE', `/api/v1/tasks/${task.id}`, {
        version: task.version,
        headers: { 'idempotency-key': randomUUID() },
      });
      status(trash, 200);
      assert.deepEqual(await readView(owner, project.id), updated);
      const savedWithTrash = viewPrefs(
        await writeView(owner, project.id, 2, { expanded_task_ids: [task.id] }),
      );
      assert.deepEqual(savedWithTrash, { ...updated, version: 3 });
      const restore = await request(
        owner,
        'POST',
        `/api/v1/tasks/${task.id}/restore`,
        {
          version: trash.json().version,
          headers: { 'idempotency-key': randomUUID() },
        },
      );
      status(restore, 200);
      assert.deepEqual(await readView(owner, project.id), savedWithTrash);
    },
  );
  await check(
    'view preferences are private by principal and project and require current read access even after archiving',
    async () => {
      const project = await createViewProject('Private views');
      const other = await createViewProject('Separate views');
      await Promise.all([
        readAccess(project.id, agentA),
        readAccess(project.id, agentB),
      ]);
      const saved = viewPrefs(
        await writeView(agentA, project.id, 0, {
          surface: 'board',
          list_mode: 'flat',
        }),
      );
      assert.equal(saved.version, 1);
      assert.deepEqual(
        await readView(owner, project.id),
        defaultProjectViewPreferences,
      );
      assert.deepEqual(
        await readView(agentB, project.id),
        defaultProjectViewPreferences,
      );
      assert.deepEqual(
        await readView(owner, other.id),
        defaultProjectViewPreferences,
      );
      failure(await request(agentA, 'GET', viewPath(other.id)), 'not_found');
      failure(
        await writeView(agentA, other.id, 0, { surface: 'board' }),
        'not_found',
      );
      failure(
        await request(agentA, 'GET', viewPath(randomUUID())),
        'not_found',
      );
      failure(
        await request(null, 'GET', viewPath(project.id)),
        'unauthenticated',
      );

      const archived = await request(
        owner,
        'POST',
        `${projectPath(project.id)}/archive`,
        {
          version: project.version,
        },
      );
      status(archived, 200);
      assert.equal(archived.json().status, 'archived');
      assert.deepEqual(await readView(agentA, project.id), saved);
      const updated = viewPrefs(
        await writeView(agentA, project.id, saved.version, {
          board_order: 'priority',
        }),
      );
      assert.deepEqual(updated, {
        ...saved,
        board_order: 'priority',
        version: 2,
      });
      await domain.revokeProjectAccess(pool, {
        projectId: project.id,
        principalId: agentA.principalId,
      });
      failure(await request(agentA, 'GET', viewPath(project.id)), 'not_found');
      failure(
        await writeView(agentA, project.id, updated.version, {
          surface: 'list',
        }),
        'not_found',
      );
      await readAccess(project.id, agentA);
      assert.deepEqual(await readView(agentA, project.id), updated);
    },
  );
  await check(
    'view preference HTTP transport rejects selectors, invalid preconditions, cross-project expansions and unsafe cookie mutations',
    async () => {
      const project = await createViewProject('Strict view');
      const other = await createViewProject('Foreign task');
      const foreignTask = await createViewTask(other.id);
      const localTask = await createViewTask(project.id);
      failure(
        await request(
          owner,
          'GET',
          `${viewPath(project.id)}?principal_id=${agentA.principalId}`,
        ),
        'validation_failed',
      );
      failure(
        await request(
          owner,
          'PATCH',
          `${viewPath(project.id)}?project_id=${other.id}`,
          {
            body: { surface: 'board' },
            version: 0,
            overHttp: true,
          },
        ),
        'validation_failed',
      );
      failure(
        await request(owner, 'GET', viewPath('invalid')),
        'validation_failed',
      );
      for (const body of [
        {},
        { principal_id: agentA.principalId },
        { project_id: other.id },
        { version: 1 },
        { surface: 'calendar' },
        { expanded_task_ids: [foreignTask.id] },
        { expanded_task_ids: [randomUUID()] },
        { expanded_task_ids: [localTask.id, localTask.id.toUpperCase()] },
      ]) {
        failure(
          await writeView(owner, project.id, 0, body),
          'validation_failed',
        );
      }
      for (const version of [
        undefined,
        '*',
        'W/"0"',
        '"00"',
        '"0", "1"',
        '"2147483648"',
        1,
      ]) {
        failure(
          await writeView(owner, project.id, version, { surface: 'board' }),
          'conflict_stale_version',
        );
      }
      failure(
        await writeView(
          owner,
          project.id,
          0,
          { surface: 'board' },
          { csrf: false },
        ),
        'forbidden',
      );
      failure(
        await writeView(
          owner,
          project.id,
          0,
          { surface: 'board' },
          {
            headers: { origin: 'https://wrong-origin.test' },
          },
        ),
        'forbidden',
      );
      assert.deepEqual(
        await readView(owner, project.id),
        defaultProjectViewPreferences,
      );
    },
  );

  await check(
    'migration and metadata bootstrap provide positive-version English/system/UTC defaults',
    async () => {
      const stored = await raw();
      assert.equal(stored.version, 1);
      assert.deepEqual(
        await read(owner, {
          headers: {
            'accept-language': 'fr-FR',
            'x-timezone': 'Pacific/Auckland',
          },
        }),
        {
          locale: 'en',
          theme: 'system',
          timezone: 'UTC',
          version: 1,
          timezone_fallback: false,
        },
      );
      assert.deepEqual(await raw(), stored);
      assert.equal((await audit()).length, 0);
      const head = await request(owner, 'HEAD');
      status(head, 200);
      assert.equal(head.payload, '');
    },
  );
  await check(
    'preference endpoints require a current identity including HEAD and writes',
    async () => {
      failure(await request(null, 'GET'), 'unauthenticated');
      failure(await write(null, { locale: 'fr' }, 1), 'unauthenticated');
      const head = await request(null, 'HEAD');
      status(head, 401);
      assert.equal(head.payload, '');
    },
  );
  await check(
    'agent preferences are independent of owner and other agent rows without project access',
    async () => {
      const originalOwner = await raw();
      const originalOther = await raw(agentB.principalId);
      const current = await read(agentA);
      assert.equal(current.locale, 'en');
      const changed = prefs(
        await write(
          agentA,
          { locale: 'es', theme: 'dark', timezone: 'Europe/Berlin' },
          current.version,
        ),
      );
      assert.equal(changed.version, current.version + 1);
      assert.equal(changed.locale, 'es');
      assert.deepEqual(await raw(), originalOwner);
      assert.deepEqual(await raw(agentB.principalId), originalOther);
      assert.equal(
        (await domain.getPreferences(competing.pool, agentA.actor)).preferences
          .locale,
        'es',
      );
    },
  );
  await check(
    'locale changes preserve timezone and theme across all four release languages',
    async () => {
      let current = await read(owner);
      current = prefs(
        await write(
          owner,
          { timezone: 'Asia/Tokyo', theme: 'dark' },
          current.version,
        ),
      );
      for (const locale of ['de', 'es', 'fr', 'en']) {
        current = prefs(await write(owner, { locale }, current.version));
        assert.equal(current.locale, locale);
        assert.equal(current.timezone, 'Asia/Tokyo');
        assert.equal(current.theme, 'dark');
      }
      for (const theme of ['light', 'system', 'dark']) {
        current = prefs(await write(owner, { theme }, current.version));
        assert.equal(current.theme, theme);
        assert.equal(current.locale, 'en');
        assert.equal(current.timezone, 'Asia/Tokyo');
      }
    },
  );
  await check(
    'timezone aliases are canonicalized independently of locale',
    async () => {
      const current = await read(owner);
      const changed = prefs(
        await write(owner, { timezone: 'US/Eastern' }, current.version),
      );
      assert.equal(changed.timezone, 'America/New_York');
      assert.equal(changed.timezone_fallback, false);
      assert.equal(changed.locale, current.locale);
      assert.equal((await raw()).timezone, 'America/New_York');
    },
  );
  await check(
    'strict preference payloads reject unknown, invalid and client-attributed values without writes',
    async () => {
      await unchanged(ownerId, async () => {
        const current = await read(owner);
        for (const body of [
          {},
          null,
          [],
          { locale: 'it' },
          { locale: 'en-US' },
          { locale: null },
          { theme: 'automatic' },
          { theme: 1 },
          { timezone: '' },
          { timezone: 'Mars/Olympus' },
          { timezone: '+02:00' },
          { timezone: 'UTC+2' },
          { timezone: 123 },
        ])
          failure(
            await write(owner, body, current.version),
            'validation_failed',
          );
        for (const key of [
          'workspace_id',
          'workspaceId',
          'principal_id',
          'principalId',
          'version',
          'timezone_fallback',
          'actor',
          'proof',
          'audit',
          'preferences',
        ])
          failure(
            await write(
              owner,
              { locale: 'fr', [key]: randomUUID() },
              current.version,
            ),
            'validation_failed',
          );
      });
    },
  );
  await check(
    'query selectors cannot choose another profile and attribution headers grant no access',
    async () => {
      const current = await read(agentA);
      for (const query of [
        `principal_id=${ownerId}`,
        `workspace_id=${randomUUID()}`,
        'include_private=true',
      ])
        failure(
          await request(agentA, 'GET', `/api/v1/preferences?${query}`),
          'validation_failed',
        );
      const response = await read(agentA, {
        headers: { 'x-principal-id': ownerId, 'x-workspace-id': workspace },
      });
      assert.deepEqual(response, current);
      failure(
        await request(owner, 'GET', undefined, {
          headers: { authorization: 'Bearer invalid' },
        }),
        'unauthenticated',
      );
    },
  );
  await check(
    'browser preference changes require CSRF and an allowed Origin while bearer changes do not',
    async () => {
      await unchanged(ownerId, async () => {
        const current = await read(owner);
        failure(
          await write(owner, { locale: 'de' }, current.version, {
            csrf: false,
          }),
          'forbidden',
        );
        failure(
          await write(owner, { locale: 'de' }, current.version, {
            headers: { 'x-csrf-token': 'invalid' },
          }),
          'forbidden',
        );
        failure(
          await write(owner, { locale: 'de' }, current.version, {
            headers: { origin: 'https://foreign.example' },
          }),
          'forbidden',
        );
      });
      const current = await read(agentA);
      prefs(
        await write(agentA, { theme: 'light' }, current.version, {
          csrf: false,
        }),
      );
    },
  );
  await check(
    'strong If-Match versions are required and stale versions leave preferences and audit unchanged',
    async () => {
      await unchanged(ownerId, async () => {
        for (const match of [
          undefined,
          '*',
          'W/"1"',
          '"1", "2"',
          '1',
          '"0"',
          '"-1"',
          '"1.5"',
          '"9007199254740992"',
        ])
          failure(
            await write(owner, { locale: 'fr' }, match),
            'conflict_stale_version',
          );
        failure(
          await write(owner, { locale: 'fr' }, 1),
          'conflict_stale_version',
        );
      });
    },
  );
  await check(
    'simultaneous preference writes have one version winner and one attributed audit event',
    async () => {
      const current = await read(owner);
      const before = (await audit()).length;
      const responses = await Promise.all([
        write(owner, { locale: 'fr' }, current.version),
        write(owner, { locale: 'de' }, current.version, { app: appB }),
      ]);
      assert.deepEqual(
        responses.map((response) => response.statusCode).sort(),
        [200, 409],
      );
      const winner = prefs(
        responses.find((response) => response.statusCode === 200),
      );
      failure(
        responses.find((response) => response.statusCode === 409),
        'conflict_stale_version',
      );
      assert.equal(winner.version, current.version + 1);
      assert.equal((await audit()).length, before + 1);
    },
  );
  await check(
    'accepted same-value writes still advance version once with an empty changed-fields audit',
    async () => {
      const current = await read(owner);
      const next = prefs(
        await write(owner, { locale: current.locale }, current.version),
      );
      assert.equal(next.version, current.version + 1);
      const event = (await audit()).at(-1);
      assert.deepEqual(event.metadata.changed_fields, []);
      assert.equal(event.metadata.previous_version, current.version);
      assert.equal(event.metadata.version, next.version);
    },
  );
  await check(
    'legacy invalid timezones fall back to UTC without implicit database or audit writes',
    async () => {
      await pool.query(
        'UPDATE preferences SET timezone = $1 WHERE principal_id = $2',
        ['Legacy/Invalid_Zone', ownerId],
      );
      await unchanged(ownerId, async () => {
        const current = await read(owner);
        assert.equal(current.timezone, 'UTC');
        assert.equal(current.timezone_fallback, true);
        assert.equal(
          (await domain.getPreferences(pool, owner.actor)).preferences
            .timezone_fallback,
          true,
        );
      });
      const current = await read(owner);
      const next = prefs(
        await write(
          owner,
          { theme: current.theme === 'dark' ? 'light' : 'dark' },
          current.version,
        ),
      );
      assert.equal(next.timezone, 'UTC');
      assert.equal(next.timezone_fallback, true);
      assert.equal((await raw()).timezone, 'Legacy/Invalid_Zone');
      const repaired = prefs(
        await write(owner, { timezone: 'UTC' }, next.version),
      );
      assert.equal(repaired.timezone_fallback, false);
      assert.equal((await raw()).timezone, 'UTC');
    },
  );
  await check(
    'foreign workspace credentials stay scoped for profile and project view preferences',
    async () => {
      const foreign = {
        workspaceId: randomUUID(),
        principalId: randomUUID(),
        tokenId: randomUUID(),
        token: credentials.generateAgentToken(),
      };
      secrets.add(foreign.token);
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2)', [
        foreign.workspaceId,
        'Foreign preferences workspace',
      ]);
      await pool.query(
        "INSERT INTO principals (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent', 'Foreign preference agent')",
        [foreign.principalId, foreign.workspaceId],
      );
      await pool.query(
        "INSERT INTO memberships (workspace_id, principal_id, role) VALUES ($1, $2, 'member')",
        [foreign.workspaceId, foreign.principalId],
      );
      await pool.query(
        'INSERT INTO preferences (workspace_id, principal_id, locale) VALUES ($1, $2, $3)',
        [foreign.workspaceId, foreign.principalId, 'fr'],
      );
      await pool.query(
        "INSERT INTO auth_accounts (id, workspace_id, principal_id, kind, secret_hash, expires_at) VALUES ($1, $2, $3, 'api_token', $4, clock_timestamp() + interval '1 hour')",
        [
          foreign.tokenId,
          foreign.workspaceId,
          foreign.principalId,
          credentials.hashAgentToken(foreign.token),
        ],
      );
      const before = await raw();
      const current = await read(foreign);
      assert.equal(current.locale, 'fr');
      const next = prefs(
        await write(foreign, { theme: 'dark' }, current.version),
      );
      assert.equal(next.theme, 'dark');
      assert.deepEqual(await raw(), before);
      const homeProject = await createViewProject('Home workspace view');
      const foreignProjectId = randomUUID();
      await pool.query(
        'INSERT INTO projects (id, workspace_id, name) VALUES ($1, $2, $3)',
        [foreignProjectId, foreign.workspaceId, 'Foreign workspace view'],
      );
      await pool.query(
        "INSERT INTO project_access (workspace_id, project_id, principal_id, level) VALUES ($1, $2, $3, 'read')",
        [foreign.workspaceId, foreignProjectId, foreign.principalId],
      );
      assert.deepEqual(
        await readView(foreign, foreignProjectId),
        defaultProjectViewPreferences,
      );
      const foreignView = viewPrefs(
        await writeView(foreign, foreignProjectId, 0, { surface: 'board' }),
      );
      assert.equal(foreignView.version, 1);
      failure(
        await writeView(foreign, homeProject.id, 0, { surface: 'board' }),
        'not_found',
      );
      failure(
        await request(owner, 'GET', viewPath(foreignProjectId), {
          overHttp: true,
        }),
        'not_found',
      );
      assert.deepEqual(
        await readView(owner, homeProject.id),
        defaultProjectViewPreferences,
      );
      await rejectedProof({
        ...actorFor(foreign, foreign.workspaceId),
        principalId: ownerId,
      });
    },
  );
  await check(
    'revoked, expired and disabled actor proofs fail HTTP and shared preference operations',
    async () => {
      const value = await credentials.issueAgentCredentials(pool, {
        principalId: agentA.principalId,
        label: 'Revocation fixture',
        expiresAt: new Date(Date.now() + 60_000),
      });
      secrets.add(value.token);
      await db.revokeAgentToken(pool, value.tokenId);
      failure(await request(value, 'GET'), 'unauthenticated');
      await rejectedProof(actorFor(value));
      const expired = await credentials.issueAgentCredentials(pool, {
        principalId: agentA.principalId,
        label: 'Expiry fixture',
        expiresAt: new Date(Date.now() + 60_000),
      });
      secrets.add(expired.token);
      await pool.query(
        "UPDATE auth_accounts SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [expired.tokenId],
      );
      failure(
        await write(
          expired,
          { locale: 'fr' },
          (await raw(agentA.principalId)).version,
        ),
        'unauthenticated',
      );
      await rejectedProof(actorFor(expired));
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [agentA.principalId],
      );
      try {
        failure(await request(agentA, 'GET'), 'unauthenticated');
        await rejectedProof(agentA.actor);
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [agentA.principalId],
        );
      }
    },
  );
  await check(
    'shared preference commands reject proof identity substitutions and untrusted patch fields',
    async () => {
      await unchanged(ownerId, async () => {
        for (const actor of [
          { ...agentA.actor, principalId: ownerId },
          { ...owner.actor, workspaceId: randomUUID() },
          {
            ...owner.actor,
            proof: { ...owner.actor.proof, generation: randomUUID() },
          },
        ]) {
          await assert.rejects(() => domain.getPreferences(pool, actor), {
            code: 'unauthenticated',
          });
          await assert.rejects(
            () => domain.updatePreferences(pool, actor, 1, { locale: 'fr' }),
            { code: 'unauthenticated' },
          );
        }
        await assert.rejects(
          () =>
            domain.updatePreferences(pool, owner.actor, 1, {
              locale: 'fr',
              principalId: agentA.principalId,
            }),
          { code: 'validation_failed' },
        );
      });
    },
  );
  await check(
    'preference and audit writes roll back together when the required event cannot be inserted',
    async () => {
      await pool.query(
        "CREATE FUNCTION p15_reject_preferences_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Fixture audit unavailable'; END $$",
      );
      try {
        await pool.query(
          "CREATE TRIGGER p15_preferences_audit_failure BEFORE INSERT ON activity_log FOR EACH ROW WHEN (NEW.event = 'preferences_updated') EXECUTE FUNCTION p15_reject_preferences_audit()",
        );
        await unchanged(ownerId, async () => {
          const current = await read(owner);
          await assert.rejects(
            () =>
              domain.updatePreferences(
                competing.pool,
                owner.actor,
                current.version,
                { locale: current.locale === 'fr' ? 'de' : 'fr' },
              ),
            { code: 'service_unavailable' },
          );
          failure(
            await write(owner, { theme: 'system' }, current.version),
            'service_unavailable',
          );
        });
      } finally {
        await pool.query(
          'DROP TRIGGER IF EXISTS p15_preferences_audit_failure ON activity_log',
        );
        await pool.query('DROP FUNCTION p15_reject_preferences_audit()');
      }
    },
  );
  await check(
    'session regeneration and logout invalidate proofs captured before the preference transaction',
    async () => {
      let old = owner;
      owner = await ownerLogin(owner);
      assert.ok(owner.actor.proof.sessionHash === old.actor.proof.sessionHash);
      assert.ok(owner.actor.proof.generation !== old.actor.proof.generation);
      await rejectedProof(old.actor);
      old = owner;
      status(await request(owner, 'POST', '/api/v1/auth/logout'), 204);
      await rejectedProof(old.actor);
      owner = await ownerLogin();
    },
  );
  await check(
    'owner credential rotation fences pending profile changes while preserving profile values',
    async () => {
      const old = owner;
      const before = await raw();
      password = randomBytes(32).toString('base64url');
      secrets.add(password);
      await credentials.provisionOwnerCredentials(pool, { login, password });
      await rejectedProof(old.actor);
      failure(await request(old, 'GET'), 'unauthenticated');
      owner = await ownerLogin();
      assert.deepEqual(await raw(), before);
      await read(owner);
    },
  );
  await check(
    'credential-row lock ordering rechecks revocation before a waiting preference write',
    async () => {
      const value = await credentials.issueAgentCredentials(pool, {
        principalId: agentA.principalId,
        label: 'Contended preference proof',
        expiresAt: new Date(Date.now() + 60_000),
      });
      secrets.add(value.token);
      const before = {
        preferences: await raw(agentA.principalId),
        audit: await audit(agentA.principalId),
      };
      const holder = await pool.connect();
      let active = false,
        pending,
        settled = false;
      try {
        await holder.query('BEGIN');
        active = true;
        await holder.query("SET LOCAL statement_timeout = '5s'");
        const pid = (await holder.query('SELECT pg_backend_pid() AS pid'))
          .rows[0].pid;
        await holder.query(
          'SELECT id FROM auth_accounts WHERE id = $1 FOR UPDATE',
          [value.tokenId],
        );
        pending = domain
          .updatePreferences(
            competing.pool,
            actorFor(value),
            before.preferences.version,
            { locale: 'de' },
          )
          .then(
            () => {
              settled = true;
              return null;
            },
            (caught) => {
              settled = true;
              return caught;
            },
          );
        const deadline = Date.now() + 4_000;
        let observed = false;
        while (Date.now() < deadline) {
          observed = (
            await pool.query(
              'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1::integer = ANY(pg_blocking_pids(pid))) AS blocked',
              [pid],
            )
          ).rows[0].blocked;
          if (observed) break;
          assert.ok(!settled);
          await delay(10);
        }
        assert.ok(observed);
        await holder.query(
          'UPDATE auth_accounts SET revoked_at = clock_timestamp() WHERE id = $1',
          [value.tokenId],
        );
        await holder.query('COMMIT');
        active = false;
        assert.equal((await pending)?.code, 'unauthenticated');
        assert.deepEqual(
          {
            preferences: await raw(agentA.principalId),
            audit: await audit(agentA.principalId),
          },
          before,
        );
      } finally {
        if (active) await holder.query('ROLLBACK').catch(() => {});
        holder.release();
        if (pending) await pending;
      }
    },
  );
  await check(
    'preference audit metadata is attributed, bounded and protected by the append-only guard',
    async () => {
      const rows = (
        await pool.query(
          "SELECT * FROM activity_log WHERE event = 'preferences_updated'",
        )
      ).rows;
      assert.ok(rows.length > 0);
      for (const row of rows) {
        assert.equal(row.actor_id, row.subject_id);
        assert.deepEqual(Object.keys(row.metadata).sort(), [
          'changed_fields',
          'previous_version',
          'version',
        ]);
        assert.equal(row.metadata.version, row.metadata.previous_version + 1);
        assert.ok(
          row.metadata.changed_fields.every((field) =>
            ['locale', 'theme', 'timezone'].includes(field),
          ),
        );
      }
      const serialized = JSON.stringify(rows);
      for (const secret of secrets) assert.ok(!serialized.includes(secret));
      await assert.rejects(
        () =>
          pool.query(
            "UPDATE activity_log SET event = event WHERE event = 'preferences_updated'",
          ),
        { code: '55000' },
      );
      await db.checkDatabase(pool, { migrationsDirectory });
    },
  );
  console.log(`Preferences assertions passed (${passed} checks).`);
} catch (caught) {
  const detail =
    typeof caught?.actual === 'number' && typeof caught?.expected === 'number'
      ? ` (expected ${caught.expected}, received ${caught.actual})`
      : typeof caught?.code === 'string' &&
          /^[A-Z0-9_]{1,40}$/.test(caught.code)
        ? ` (${caught.code})`
        : '';
  console.error(`FAIL ${currentCheck}${detail}`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([appA?.close(), appB?.close()]);
  await Promise.allSettled([database.close(), competing.close()]);
}
