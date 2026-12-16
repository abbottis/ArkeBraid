#!/usr/bin/env node
// Focused P7.6 personal saved project view verification against a disposable
// local PostgreSQL instance and the real HTTP/server/domain stack. It never
// touches production, provider services or another worktree.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Saved-view assertions require an explicit disposable database guard.',
  );

const PG_ROOT = `${process.env.HOME}/.local/state/arkebraid/pg-tools`;
const PG_BIN = `${PG_ROOT}/usr/lib/postgresql/18/bin`;
const PG_LIB = `${PG_ROOT}/usr/lib/x86_64-linux-gnu`;
const PG_SHARE = `${PG_ROOT}/usr/share/postgresql/18`;
const migrationsDirectory = fileURLToPath(
  new URL('../packages/db/migrations/', import.meta.url),
);

function pgEnv() {
  return { ...process.env, LD_LIBRARY_PATH: PG_LIB };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate a port.')));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function startPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'arkebraid-p76-saved-views.'));
  const socket = join(dir, 'socket');
  const data = join(dir, 'data');
  const env = pgEnv();
  const port = process.env.ARKEBRAID_PG_PORT
    ? Number(process.env.ARKEBRAID_PG_PORT)
    : await freePort();
  try {
    await mkdir(socket, { mode: 0o700 });
    const init = spawnSync(
      `${PG_BIN}/initdb`,
      [
        '-D',
        data,
        '-L',
        PG_SHARE,
        '-A',
        'trust',
        '-U',
        'agent',
        '-N',
        '--locale=C',
      ],
      { env, encoding: 'utf8' },
    );
    if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
    const start = spawnSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        data,
        '-o',
        `-p ${port} -k ${socket} -c unix_socket_permissions=0700`,
        '-l',
        join(dir, 'server.log'),
        '-w',
        'start',
      ],
      { env, encoding: 'utf8' },
    );
    if (start.status !== 0)
      throw new Error(`pg_ctl start failed: ${start.stderr}`);
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const ready = spawnSync(
        `${PG_BIN}/pg_isready`,
        ['-h', '127.0.0.1', '-p', String(port), '-U', 'agent'],
        { env, encoding: 'utf8' },
      );
      if (ready.status === 0) break;
      if (attempt === 49)
        throw new Error('Local PostgreSQL did not become ready.');
    }
    const created = spawnSync(
      `${PG_BIN}/createdb`,
      ['-h', '127.0.0.1', '-p', String(port), '-U', 'agent', 'arkebraid_test'],
      { env, encoding: 'utf8' },
    );
    if (created.status !== 0)
      throw new Error(`createdb failed: ${created.stderr}`);
    return {
      url: `postgresql://agent@127.0.0.1:${port}/arkebraid_test`,
      async stop() {
        spawnSync(
          `${PG_BIN}/pg_ctl`,
          ['-D', data, '-m', 'immediate', '-w', 'stop'],
          { env, encoding: 'utf8' },
        );
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    spawnSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-m', 'immediate', '-w', 'stop'],
      {
        env,
        encoding: 'utf8',
      },
    );
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

const postgres = await startPostgres();
process.env.DATABASE_URL = postgres.url;

const db = await import('../packages/db/dist/index.js');
const domain = await import('../packages/domain/dist/index.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');
const { buildApp } = await import('../apps/server/dist/app.js');
const { loadAuthConfig, sessionCookieName } =
  await import('../apps/server/dist/auth/config.js');
const { errorEnvelopeSchema, savedViewResponseSchema } =
  await import('../packages/contracts/dist/index.js');

const database = db.createDatabase(postgres.url);
const competing = db.createDatabase(postgres.url);
const { pool } = database;
const workspace = db.INITIAL_WORKSPACE_ID;
const ownerId = db.INITIAL_OWNER_ID;
const config = loadAuthConfig({
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://arkebraid.test',
  TRUSTED_PROXIES: '',
});
const login = `saved-views-${randomBytes(8).toString('hex')}@example.test`;
const password = randomBytes(32).toString('base64url');
const secrets = new Set([password, config.sessionSecret]);
const statusByCode = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  conflict_stale_version: 409,
  service_unavailable: 503,
};

let passed = 0;
let currentCheck = 'saved views fixture setup';
async function check(name, assertion) {
  currentCheck = name;
  await assertion();
  passed += 1;
  console.log(`PASS ${name}`);
}
function status(response, expected) {
  assert.equal(response.statusCode, expected);
}
function failure(response, code) {
  status(response, statusByCode[code]);
  const body = response.json();
  assert.ok(errorEnvelopeSchema.safeParse(body).success);
  assert.equal(body.error.code, code);
  assert.ok(body.error.request_id.length > 0);
  return body;
}
function cookie(response) {
  const value = response.headers['set-cookie'];
  const line = (Array.isArray(value) ? value : [value]).find((entry) =>
    entry?.startsWith(`${sessionCookieName(config)}=`),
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
    overHttp = false,
  } = options;
  const auth =
    who?.token != null
      ? { authorization: `Bearer ${who.token}` }
      : who?.cookie != null
        ? { cookie: who.cookie, ...(csrf ? { 'x-csrf-token': who.csrf } : {}) }
        : {};
  if (version !== undefined)
    auth['if-match'] = typeof version === 'number' ? `"${version}"` : version;
  const allHeaders = { ...auth, ...headers };
  if (overHttp) {
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}${url}`, {
      method,
      headers: {
        ...allHeaders,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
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
    headers: allHeaders,
    ...(body !== undefined ? { payload: body } : {}),
  });
}
const projectPath = (id) => `/api/v1/projects/${id}`;
const viewsPath = (id) => `${projectPath(id)}/saved-views`;

function viewBody(response) {
  status(response, 200);
  const { view } = savedViewResponseSchema.parse(response.json());
  assert.equal(typeof response.headers.etag, 'string');
  assert.equal(response.headers.etag, `"${view.version}"`);
  return view;
}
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
    label: 'Saved view fixture',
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
async function create(path, body) {
  const response = await request(owner, 'POST', path, {
    body,
    headers: { 'idempotency-key': randomUUID() },
  });
  status(response, 201);
  return response.json();
}
const createProject = (name) => create('/api/v1/projects', { name });
const createTask = (projectId) =>
  create('/api/v1/tasks', { project_id: projectId, title: 'Fixture task' });
const readAccess = (projectId, who) =>
  domain.setProjectAccess(pool, {
    projectId,
    principalId: who.principalId,
    level: 'read',
    pullEnabled: false,
  });
const savedViews = async (who, projectId) => {
  const response = await request(who, 'GET', viewsPath(projectId));
  if (response.statusCode !== 200)
    if (response.statusCode !== 200)
      throw new Error(
        `savedViews unexpected ${response.statusCode}: ${response.payload ?? JSON.stringify(response.json())}`,
      );
  return response.json().views;
};
const rawViews = (principalId) =>
  pool.query(
    'SELECT * FROM project_saved_views WHERE principal_id = $1 ORDER BY updated_at, id',
    [principalId],
  );
const rawProjectViews = (projectId) =>
  pool.query(
    'SELECT * FROM project_saved_views WHERE project_id = $1 ORDER BY updated_at, id',
    [projectId],
  );

let appA;
let appB;
let owner;
let agentA;
let agentB;

try {
  assert.deepEqual(
    (
      await pool.query(
        'SELECT current_database() AS database, current_user AS username',
      )
    ).rows,
    [{ database: 'arkebraid_test', username: 'agent' }],
  );
  await db.runMigrations(pool, {
    migrationsDirectory,
    appliedBy: 'p76-saved-views-assertions',
  });
  await db.bootstrapOwner(pool, {
    workspaceName: 'Saved views workspace',
    ownerDisplayName: 'Saved views owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  agentA = await agent('First saved-view agent');
  agentB = await agent('Second saved-view agent');
  appA = buildApp({ logger: false, auth: { pool, config } });
  appB = buildApp({ logger: false, auth: { pool: competing.pool, config } });
  await Promise.all(
    [appA, appB].map((app) => app.listen({ host: '127.0.0.1', port: 0 })),
  );
  owner = await ownerLogin();

  await check(
    'migration creates only scalar filter/presentation columns and preserves prior records',
    async () => {
      const before = (
        await pool.query(
          'SELECT count(*)::int AS projects FROM projects UNION ALL SELECT count(*)::int FROM tasks',
        )
      ).rows;
      await db.checkDatabase(pool, { migrationsDirectory });
      const columns = (
        await pool.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'project_saved_views' ORDER BY ordinal_position",
        )
      ).rows.map((row) => row.column_name);
      assert.deepEqual(columns, [
        'id',
        'workspace_id',
        'principal_id',
        'project_id',
        'name',
        'lifecycle',
        'assignee',
        'trashed',
        'surface',
        'list_mode',
        'board_order',
        'version',
        'created_at',
        'updated_at',
        'label_ids',
        'triage_bucket',
      ]);
      const constraints = (
        await pool.query(
          "SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema = 'public' AND table_name = 'project_saved_views' ORDER BY constraint_name",
        )
      ).rows.map((row) => row.constraint_name);
      assert.ok(constraints.includes('project_saved_views_lifecycle'));
      assert.ok(constraints.includes('project_saved_views_owner'));
      assert.ok(constraints.includes('project_saved_views_project'));
      const after = (
        await pool.query(
          'SELECT count(*)::int AS projects FROM projects UNION ALL SELECT count(*)::int FROM tasks',
        )
      ).rows;
      assert.deepEqual(after, before);
    },
  );

  await check(
    'saved views persist filters/presentation with defaults and are private per principal and project',
    async () => {
      const project = await createProject('Private saved views');
      const other = await createProject('Other saved views');
      await readAccess(project.id, agentA);
      assert.deepEqual(await savedViews(owner, project.id), []);
      assert.deepEqual(await savedViews(agentA, project.id), []);

      const created = await request(owner, 'POST', viewsPath(project.id), {
        body: {
          name: 'My open work',
          filters: { lifecycle: 'open', assignee: 'mine', trashed: false },
          presentation: {
            surface: 'board',
            list_mode: 'flat',
            board_order: 'priority',
          },
        },
        headers: { 'idempotency-key': randomUUID() },
      });
      status(created, 201);
      const view = savedViewResponseSchema.parse(created.json()).view;
      assert.deepEqual(view.filters, {
        lifecycle: 'open',
        assignee: 'mine',
        trashed: false,
        label_ids: [],
        triage_bucket: null,
      });
      assert.deepEqual(view.presentation, {
        surface: 'board',
        list_mode: 'flat',
        board_order: 'priority',
      });
      assert.equal(view.version, 1);
      assert.equal(
        created.headers.location,
        `/api/v1/projects/${project.id}/saved-views/${view.id}`,
      );
      assert.equal(created.headers.etag, '"1"');
      assert.equal(created.headers['idempotency-replayed'], 'false');
      assert.equal(
        (await request(owner, 'GET', viewsPath(project.id))).json().views
          .length,
        1,
      );

      const listed = await savedViews(owner, project.id);
      assert.deepEqual(listed, [view]);
      const fetched = viewBody(
        await request(owner, 'GET', `${viewsPath(project.id)}/${view.id}`),
      );
      assert.deepEqual(fetched, view);
      assert.deepEqual(await savedViews(agentA, project.id), []);
      failure(await request(agentB, 'GET', viewsPath(project.id)), 'not_found');
      failure(
        await request(agentA, 'GET', `${viewsPath(project.id)}/${view.id}`),
        'not_found',
      );
      failure(
        await request(owner, 'GET', `${viewsPath(other.id)}/${view.id}`),
        'not_found',
      );
      failure(
        await request(owner, 'GET', `${viewsPath(project.id)}/${randomUUID()}`),
        'not_found',
      );
      failure(
        await request(null, 'GET', viewsPath(project.id)),
        'unauthenticated',
      );

      const agentView = savedViewResponseSchema.parse(
        (
          await request(agentA, 'POST', viewsPath(project.id), {
            body: { name: 'Agent view' },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      assert.deepEqual(agentView.filters, {
        lifecycle: null,
        assignee: null,
        trashed: false,
        label_ids: [],
        triage_bucket: null,
      });
      assert.deepEqual(agentView.presentation, {
        surface: 'list',
        list_mode: 'tree',
        board_order: 'manual',
      });
      assert.deepEqual(await savedViews(owner, project.id), [view]);
      assert.deepEqual(await savedViews(agentA, project.id), [agentView]);

      await readAccess(other.id, agentA);
      const sameNameOtherProject = await request(
        agentA,
        'POST',
        viewsPath(other.id),
        {
          body: { name: 'Agent view' },
          headers: { 'idempotency-key': randomUUID() },
        },
      );
      status(sameNameOtherProject, 201);
      const otherView = savedViewResponseSchema.parse(
        sameNameOtherProject.json(),
      ).view;
      assert.deepEqual(await savedViews(agentA, other.id), [otherView]);
    },
  );

  await check(
    'idempotent creation replays one stored view and rejects duplicate names case-insensitively',
    async () => {
      const project = await createProject('Idempotent saved views');
      const key = randomUUID();
      const body = { name: 'Same name', filters: { assignee: 'unassigned' } };
      const first = await request(owner, 'POST', viewsPath(project.id), {
        body,
        headers: { 'idempotency-key': key },
      });
      status(first, 201);
      const replay = await request(owner, 'POST', viewsPath(project.id), {
        body,
        headers: { 'idempotency-key': key },
      });
      status(replay, 201);
      assert.deepEqual(replay.json(), first.json());
      assert.equal(replay.headers['idempotency-replayed'], 'true');
      assert.equal((await savedViews(owner, project.id)).length, 1);
      for (const name of ['same name', 'SAME NAME']) {
        failure(
          await request(owner, 'POST', viewsPath(project.id), {
            body: { name },
            headers: { 'idempotency-key': randomUUID() },
          }),
          'validation_failed',
        );
      }
      assert.equal((await savedViews(owner, project.id)).length, 1);
      const invalid = await request(owner, 'POST', viewsPath(project.id), {
        body: { name: '   ', filters: { lifecycle: 'todo' } },
        headers: { 'idempotency-key': randomUUID() },
      });
      failure(invalid, 'validation_failed');
      assert.equal((await savedViews(owner, project.id)).length, 1);
    },
  );

  await check(
    'patch advances a strong version, allows clearing filters, and stale preconditions leave storage unchanged',
    async () => {
      const project = await createProject('Conflict saved views');
      const created = savedViewResponseSchema.parse(
        (
          await request(owner, 'POST', viewsPath(project.id), {
            body: {
              name: 'Before',
              filters: { lifecycle: 'open', trashed: false },
              presentation: { surface: 'list' },
            },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      const patched = viewBody(
        await request(
          owner,
          'PATCH',
          `${viewsPath(project.id)}/${created.id}`,
          {
            body: {
              name: 'After',
              filters: { lifecycle: null },
              presentation: { board_order: 'priority' },
            },
            version: created.version,
          },
        ),
      );
      assert.equal(patched.version, 2);
      assert.equal(patched.name, 'After');
      assert.equal(patched.filters.lifecycle, null);
      assert.equal(patched.filters.trashed, false);
      assert.equal(patched.presentation.surface, 'list');
      assert.equal(patched.presentation.board_order, 'priority');
      const noChange = viewBody(
        await request(
          owner,
          'PATCH',
          `${viewsPath(project.id)}/${created.id}`,
          { body: { name: 'After' }, version: patched.version },
        ),
      );
      assert.equal(noChange.version, 2);
      const stableRows = (await rawViews(ownerId)).rows;
      for (const version of [
        undefined,
        '*',
        'W/"1"',
        '"1", "2"',
        '1',
        '"0"',
        created.version,
      ]) {
        failure(
          await request(
            owner,
            'PATCH',
            `${viewsPath(project.id)}/${created.id}`,
            { body: { name: 'Stale' }, version },
          ),
          'conflict_stale_version',
        );
      }
      for (const body of [
        {},
        { version: 2 },
        { principal_id: agentA.principalId },
        { filters: { lifecycle: 'backlog' } },
        { filters: { assignee: 'everyone' } },
        { presentation: { surface: 'calendar' } },
      ]) {
        failure(
          await request(
            owner,
            'PATCH',
            `${viewsPath(project.id)}/${created.id}`,
            { body, version: patched.version },
          ),
          'validation_failed',
        );
      }
      assert.deepEqual((await rawViews(ownerId)).rows, stableRows);
    },
  );

  await check(
    'concurrent patch attempts produce exactly one winner and one conflict',
    async () => {
      const project = await createProject('Concurrent saved views');
      const created = savedViewResponseSchema.parse(
        (
          await request(owner, 'POST', viewsPath(project.id), {
            body: { name: 'Race' },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      const responses = await Promise.all([
        request(owner, 'PATCH', `${viewsPath(project.id)}/${created.id}`, {
          body: { name: 'Winner' },
          version: created.version,
        }),
        request(owner, 'PATCH', `${viewsPath(project.id)}/${created.id}`, {
          body: { name: 'Loser' },
          version: created.version,
          app: appB,
        }),
      ]);
      assert.deepEqual(
        responses.map((response) => response.statusCode).sort(),
        [200, 409],
      );
      const winner = viewBody(
        responses.find((item) => item.statusCode === 200),
      );
      failure(
        responses.find((item) => item.statusCode === 409),
        'conflict_stale_version',
      );
      assert.equal(winner.version, 2);
      assert.equal(winner.name, 'Winner');
      assert.equal((await savedViews(owner, project.id)).length, 1);
      const events = (
        await pool.query(
          "SELECT metadata FROM activity_log WHERE event = 'saved_view_updated' AND subject_id = $1 ORDER BY id",
          [created.id],
        )
      ).rows;
      assert.equal(events.length, 1);
      assert.deepEqual(events[0].metadata.changed_fields, ['name']);
    },
  );

  await check(
    'deletion removes only the personal view while projects, tasks and later recreation survive',
    async () => {
      const project = await createProject('Delete saved views');
      const task = await createTask(project.id);
      const view = savedViewResponseSchema.parse(
        (
          await request(owner, 'POST', viewsPath(project.id), {
            body: { name: 'Disposable', filters: { lifecycle: 'done' } },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      failure(
        await request(owner, 'DELETE', `${viewsPath(project.id)}/${view.id}`, {
          version: 2,
        }),
        'conflict_stale_version',
      );
      assert.equal((await rawProjectViews(project.id)).rowCount, 1);
      const deleted = await request(
        owner,
        'DELETE',
        `${viewsPath(project.id)}/${view.id}`,
        { version: view.version },
      );
      status(deleted, 204);
      assert.equal(deleted.payload, '');
      assert.equal((await rawProjectViews(project.id)).rowCount, 0);
      failure(
        await request(owner, 'GET', `${viewsPath(project.id)}/${view.id}`),
        'not_found',
      );
      assert.deepEqual(await savedViews(owner, project.id), []);
      assert.equal(
        (
          await pool.query('SELECT id FROM projects WHERE id = $1', [
            project.id,
          ])
        ).rowCount,
        1,
      );
      assert.equal(
        (await pool.query('SELECT id FROM tasks WHERE id = $1', [task.id]))
          .rowCount,
        1,
      );
      const recreated = savedViewResponseSchema.parse(
        (
          await request(owner, 'POST', viewsPath(project.id), {
            body: { name: 'Disposable', filters: { lifecycle: 'done' } },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      assert.notEqual(recreated.id, view.id);
      assert.equal(recreated.version, 1);
      const projectRow = (
        await pool.query('SELECT version FROM projects WHERE id = $1', [
          project.id,
        ])
      ).rows[0];
      assert.equal(projectRow.version, 1);
      const taskRow = (
        await pool.query('SELECT version FROM tasks WHERE id = $1', [task.id])
      ).rows[0];
      assert.equal(taskRow.version, 1);
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM project_saved_views WHERE project_id = $1',
            [project.id],
          )
        ).rows[0].n,
        1,
      );
    },
  );

  await check(
    'foreign workspace principals cannot read or write another workspace saved view',
    async () => {
      const foreignWorkspace = randomUUID();
      const foreignPrincipal = randomUUID();
      const foreignTokenId = randomUUID();
      const foreignToken = credentials.generateAgentToken();
      secrets.add(foreignToken);
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2)', [
        foreignWorkspace,
        'Foreign saved views workspace',
      ]);
      await pool.query(
        "INSERT INTO principals (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent', 'Foreign saved view agent')",
        [foreignPrincipal, foreignWorkspace],
      );
      await pool.query(
        "INSERT INTO memberships (workspace_id, principal_id, role) VALUES ($1, $2, 'member')",
        [foreignWorkspace, foreignPrincipal],
      );
      await pool.query(
        "INSERT INTO auth_accounts (id, workspace_id, principal_id, kind, secret_hash, expires_at) VALUES ($1, $2, $3, 'api_token', $4, clock_timestamp() + interval '1 hour')",
        [
          foreignTokenId,
          foreignWorkspace,
          foreignPrincipal,
          credentials.hashAgentToken(foreignToken),
        ],
      );
      const foreignProject = await createProject('Home saved view target');
      const homeView = savedViewResponseSchema.parse(
        (
          await request(owner, 'POST', viewsPath(foreignProject.id), {
            body: { name: 'Home private' },
            headers: { 'idempotency-key': randomUUID() },
          })
        ).json(),
      ).view;
      const foreign = {
        token: foreignToken,
        actor: actorFor(
          {
            principalId: foreignPrincipal,
            tokenId: foreignTokenId,
            token: foreignToken,
          },
          foreignWorkspace,
        ),
      };
      failure(
        await request(foreign, 'GET', viewsPath(foreignProject.id)),
        'not_found',
      );
      failure(
        await request(
          foreign,
          'GET',
          `${viewsPath(foreignProject.id)}/${homeView.id}`,
        ),
        'not_found',
      );
      failure(
        await request(foreign, 'POST', viewsPath(foreignProject.id), {
          body: { name: 'Foreign attempt' },
          headers: { 'idempotency-key': randomUUID() },
        }),
        'not_found',
      );
      assert.deepEqual(await savedViews(owner, foreignProject.id), [homeView]);
      assert.equal((await rawViews(foreignPrincipal)).rowCount, 0);
    },
  );

  await check(
    'saved-view audit metadata is attributed and no fixture secret appears in storage',
    async () => {
      const rows = (
        await pool.query(
          "SELECT * FROM activity_log WHERE event LIKE 'saved_view_%'",
        )
      ).rows;
      assert.ok(rows.length >= 5);
      for (const row of rows) {
        assert.equal(row.workspace_id, workspace);
        assert.ok(
          [
            'saved_view_created',
            'saved_view_updated',
            'saved_view_deleted',
          ].includes(row.event),
        );
        assert.ok(typeof row.subject_id === 'string');
        assert.ok(!JSON.stringify(row.metadata).includes('token'));
      }
      const serialized = JSON.stringify({
        rows,
        views: (await rawViews(ownerId)).rows,
      });
      for (const secret of secrets) assert.ok(!serialized.includes(secret));
      await assert.rejects(
        () =>
          pool.query(
            "UPDATE activity_log SET event = event WHERE event LIKE 'saved_view_%'",
          ),
        { code: '55000' },
      );
      await db.checkDatabase(pool, { migrationsDirectory });
    },
  );

  console.log(`Saved-view assertions passed (${passed} checks).`);
} catch (caught) {
  const detail =
    typeof caught?.actual === 'number' && typeof caught?.expected === 'number'
      ? ` (expected ${caught.expected}, received ${caught.actual})`
      : typeof caught?.code === 'string' &&
          /^[A-Z0-9_]{1,40}$/.test(caught.code)
        ? ` (${caught.code})`
        : '';
  console.error(`FAIL ${currentCheck}${detail}`);
  console.error(caught?.stack ?? caught);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([appA?.close(), appB?.close()]);
  await Promise.allSettled([database.close(), competing.close()]);
  await postgres.stop();
}
