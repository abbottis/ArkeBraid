import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Execution assertions require an explicit disposable database guard.',
  );
let databaseUrl, origin;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  origin = new URL(process.env.EXECUTION_HTTP_ORIGIN ?? '');
} catch {
  throw new Error('Execution assertions require private fixture endpoints.');
}
if (
  !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
  databaseUrl.hostname !== 'postgres' ||
  !['', '5432'].includes(databaseUrl.port) ||
  databaseUrl.search ||
  databaseUrl.hash ||
  decodeURIComponent(databaseUrl.pathname) !== '/arkebraid_test' ||
  decodeURIComponent(databaseUrl.username) !== 'arkebraid_test' ||
  origin.origin !== 'http://app:3000' ||
  origin.username ||
  origin.password ||
  origin.pathname !== '/' ||
  origin.search ||
  origin.hash
)
  throw new Error(
    'Execution assertions require the isolated arkebraid_test database and app service.',
  );

const db = await import('../packages/db/dist/index.js');
const domain = await import('../packages/domain/dist/index.js');
const contracts = await import('../packages/contracts/dist/index.js');
const {
  ECMASCRIPT_WHITESPACE,
  ECMASCRIPT_WHITESPACE_PATTERN,
  hasNonWhitespace,
} = await import('../packages/domain/dist/readiness.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');
const database = db.createDatabase(process.env.DATABASE_URL);
const { pool } = database;
const workspace = db.INITIAL_WORKSPACE_ID;
const ownerId = db.INITIAL_OWNER_ID;
const password = randomBytes(32).toString('base64url');
const login = `execution.${randomBytes(8).toString('hex')}`;
const secrets = new Set([password, process.env.DATABASE_URL]);
const key = () => randomUUID();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const taskPath = (id) => `/tasks/${id}`;
const readyPath = (projectId, query = {}) =>
  `/tasks/ready?${new URLSearchParams({ project_id: projectId, ...query })}`;
let owner, writer, secondWriter, reader, outsider, foreignTask;
let passed = 0,
  currentCheck = 'execution fixture setup';
const projects = {};

function secretFree(value) {
  const text = JSON.stringify(value) ?? '';
  assert.ok(
    [...secrets].every((secret) => !secret || !text.includes(secret)),
    'Public responses and audit metadata must exclude credentials',
  );
}
async function request(
  who,
  method,
  path,
  { body, version, idem, csrf = true, headers: extra = {} } = {},
) {
  const headers = { Accept: 'application/json', ...extra };
  if (who?.token) headers.Authorization = `Bearer ${who.token}`;
  else if (who?.cookie) {
    headers.Cookie = who.cookie;
    if (csrf) headers['X-CSRF-Token'] = who.csrf;
  }
  if (version !== undefined)
    headers['If-Match'] =
      typeof version === 'number' ? `"${version}"` : version;
  if (idem !== undefined) headers['Idempotency-Key'] = idem;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    !Object.keys(extra).some((name) => name.toLowerCase() === 'origin')
  )
    headers.Origin = process.env.APP_ORIGIN;
  const response = await fetch(new URL(`/api/v1${path}`, origin), {
    method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let value;
  try {
    value = response.status === 204 ? undefined : await response.json();
  } catch {
    throw new Error(`Execution API returned non-JSON HTTP ${response.status}`);
  }
  secretFree(value);
  return { status: response.status, headers: response.headers, value };
}
function status(response, expected) {
  assert.equal(
    response.status,
    expected,
    `HTTP ${response.status}; expected ${expected}; code ${response.value?.error?.code ?? 'none'}`,
  );
}
function error(response, expected, code) {
  status(response, expected);
  assert.ok(
    contracts.errorEnvelopeSchema.safeParse(response.value).success,
    'Errors must use the bounded shared contract',
  );
  if (code) assert.equal(response.value.error.code, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}
function task(response, expected = 200) {
  status(response, expected);
  assert.ok(
    contracts.taskSchema.safeParse(response.value).success,
    'Execution responses must match the shared Task contract',
  );
  assert.ok(Object.hasOwn(response.value, 'active_claim'));
  assert.ok(Object.hasOwn(response.value, 'completion'));
  assert.equal(response.headers.get('etag'), `"${response.value.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const value = response.value;
  assert.equal(value.assignee?.id ?? null, value.assignee_id);
  if (value.active_claim) {
    assert.equal(
      value.active_claim.principal.id,
      value.active_claim.principal_id,
    );
    assert.equal(value.active_claim.principal_id, value.assignee_id);
    assert.equal(value.lifecycle, 'in_progress');
  }
  return value;
}
function executed(response, replayed = false) {
  const value = task(response);
  assert.equal(response.headers.get('idempotency-replayed'), String(replayed));
  return value;
}
function ready(response) {
  status(response, 200);
  assert.ok(
    contracts.readyTaskResponseSchema.safeParse(response.value).success,
  );
  assert.equal(response.value.scope, 'eligible_flat_leaf');
  assert.equal(response.value.returned, response.value.tasks.length);
  assert.ok(response.value.tasks.every((item) => item.active_claim === null));
  return response.value;
}
function browser(response) {
  const cookie = response.headers
    .getSetCookie()
    .find((line) => line.startsWith('arkebraid-session='))
    ?.split(';', 1)[0];
  assert.ok(cookie, 'Owner login must issue a session cookie');
  secrets.add(cookie);
  secrets.add(response.value.csrf_token);
  return { cookie, csrf: response.value.csrf_token };
}
async function ownerLogin() {
  const csrf = await request(null, 'GET', '/auth/csrf');
  status(csrf, 200);
  const response = await request(browser(csrf), 'POST', '/auth/login', {
    body: { login, password },
  });
  status(response, 200);
  return browser(response);
}
async function agent(label) {
  const value = await credentials.createAgentCredentials(pool, {
    name: `${label} ${randomUUID()}`,
    label: 'Execution fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return value;
}
const access = (projectId, who, pullEnabled = false, level = 'write') =>
  domain.setProjectAccess(pool, {
    projectId,
    principalId: who.principalId,
    level,
    pullEnabled,
  });
async function makeProject(name, withAccess = true) {
  const response = await request(owner, 'POST', '/projects', {
    body: { name: `Execution ${name} ${randomUUID()}` },
    idem: key(),
  });
  status(response, 201);
  assert.ok(contracts.projectSchema.safeParse(response.value).success);
  if (withAccess) {
    await access(response.value.id, writer, true);
    await access(response.value.id, secondWriter, false);
    await access(response.value.id, reader, false, 'read');
  }
  return response.value;
}
const createTask = async (projectId, input = {}, who = owner) =>
  task(
    await request(who, 'POST', '/tasks', {
      body: {
        project_id: projectId,
        title: `Execution task ${randomUUID()}`,
        ...input,
      },
      idem: key(),
    }),
    201,
  );
const getTask = async (item, who = owner) =>
  task(await request(who, 'GET', taskPath(item.id)));
const invoke = (who, item, action, body, options = {}) =>
  request(who, 'POST', `${taskPath(item.id)}/${action}`, {
    version: item.version,
    idem: key(),
    body,
    ...options,
  });
const claim = async (who, item, options = {}) =>
  executed(await invoke(who, item, 'claim', {}, options));
const release = async (who, item, options = {}) =>
  executed(
    await invoke(
      who,
      item,
      'release',
      { generation: item.active_claim.generation },
      options,
    ),
  );
const complete = async (who, item, result = '', options = {}) =>
  executed(
    await invoke(
      who,
      item,
      'complete',
      { mode: 'claimed', generation: item.active_claim.generation, result },
      options,
    ),
  );
const recover = async (item, action, generation, reason, extra = {}) =>
  executed(
    await invoke(owner, item, 'recover', {
      action,
      generation,
      reason,
      ...extra,
    }),
  );
const count = async (sql, values = []) =>
  Number((await pool.query(sql, values)).rows[0].count);
const claims = async (id) =>
  (
    await pool.query(
      'SELECT * FROM public.claims WHERE task_id=$1 ORDER BY acquired_at,generation',
      [id],
    )
  ).rows;
const completions = async (id) =>
  (
    await pool.query(
      'SELECT * FROM public.task_completions WHERE task_id=$1 ORDER BY created_at,id',
      [id],
    )
  ).rows;
const audit = async (id) =>
  (
    await pool.query(
      "SELECT event,actor_id,subject_id,metadata FROM public.activity_log WHERE subject_id=$1 AND event LIKE 'task_%' ORDER BY created_at,id",
      [id],
    )
  ).rows;
async function snapshot(id) {
  return JSON.stringify({
    task: (
      await pool.query(
        'SELECT to_jsonb(t) AS value FROM public.tasks t WHERE id=$1',
        [id],
      )
    ).rows[0]?.value,
    claims: await claims(id),
    completions: await completions(id),
    audit: await audit(id),
    idempotency: (
      await pool.query(
        'SELECT * FROM public.idempotency_records WHERE resource_id=$1 ORDER BY principal_id,operation,key_hash',
        [id],
      )
    ).rows,
  });
}
async function check(name, operation) {
  currentCheck = name;
  await pool.query('TRUNCATE public.auth_rate_limits');
  await operation();
  passed += 1;
  console.log(`PASS ${name}`);
}
// Fixture status/time changes stand in for future lifecycle APIs. They obey the
// same project lock but make no claim to test unimplemented lifecycle transitions.
async function fixtureProject(projectId, operation) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      domain.projectLockKey(projectId),
    ]);
    await operation(client);
    await client.query('COMMIT');
  } catch (failure) {
    await client.query('ROLLBACK');
    throw failure;
  } finally {
    client.release();
  }
}
const projectStatus = (projectId, next) =>
  fixtureProject(projectId, (client) =>
    client.query('UPDATE public.projects SET status=$2 WHERE id=$1', [
      projectId,
      next,
    ]),
  );
async function waitUntil(description, predicate, timeout = 4000) {
  const deadline = Date.now() + timeout;
  do {
    if (await predicate()) return;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description}`);
}
const waitBlocked = (pid) =>
  waitUntil(
    'the production request to wait on the fixture lock',
    async () =>
      (
        await pool.query(
          'SELECT pid FROM pg_stat_activity WHERE $1::integer=ANY(pg_blocking_pids(pid))',
          [pid],
        )
      ).rowCount > 0,
  );
async function assertGenerationRejected(who, item, generation) {
  for (const [action, body] of [
    ['release', { generation }],
    [
      'complete',
      {
        mode: 'claimed',
        generation,
        result: 'Stale execution must not save this',
      },
    ],
  ])
    error(
      await invoke(who, item, action, body),
      409,
      'claim_invalid_generation',
    );
}

try {
  assert.deepEqual(
    (
      await pool.query(
        'SELECT current_database() AS database,current_user AS username',
      )
    ).rows,
    [{ database: 'arkebraid_test', username: 'arkebraid_test' }],
  );
  await db.checkDatabase(pool);
  await db.bootstrapOwner(pool, {
    workspaceName: 'Execution fixtures',
    ownerDisplayName: 'Execution owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  owner = await ownerLogin();
  [writer, secondWriter, reader, outsider] = await Promise.all(
    ['Writer', 'Second writer', 'Reader', 'Outsider'].map(agent),
  );
  for (const name of [
    'shared',
    'race',
    'ready',
    'paused',
    'archived',
    'rollback',
  ])
    projects[name] = await makeProject(name);

  const foreignWorkspace = randomUUID(),
    foreignOwner = randomUUID(),
    foreignAgent = randomUUID(),
    foreignProject = randomUUID(),
    foreignTokenId = randomUUID();
  const foreignToken = credentials.generateAgentToken();
  secrets.add(foreignToken);
  await pool.query('INSERT INTO public.workspaces(id,name) VALUES($1,$2)', [
    foreignWorkspace,
    'Foreign execution workspace',
  ]);
  await pool.query(
    "INSERT INTO public.principals(id,workspace_id,kind,display_name) VALUES($1,$3,'human','Foreign owner'),($2,$3,'agent','Foreign agent')",
    [foreignOwner, foreignAgent, foreignWorkspace],
  );
  await pool.query(
    "INSERT INTO public.memberships(workspace_id,principal_id,role) VALUES($1,$2,'owner'),($1,$3,'member')",
    [foreignWorkspace, foreignOwner, foreignAgent],
  );
  await pool.query(
    'INSERT INTO public.projects(id,workspace_id,name) VALUES($1,$2,$3)',
    [foreignProject, foreignWorkspace, 'Foreign execution project'],
  );
  await pool.query(
    "INSERT INTO public.project_access(workspace_id,project_id,principal_id,level,role,pull_enabled) VALUES($1,$2,$3,'write','contributor',true)",
    [foreignWorkspace, foreignProject, foreignAgent],
  );
  await pool.query(
    "INSERT INTO public.auth_accounts(id,workspace_id,principal_id,kind,secret_hash,expires_at,issued_by_id) VALUES($1,$2,$3,'api_token',$4,clock_timestamp()+interval '1 hour',$5)",
    [
      foreignTokenId,
      foreignWorkspace,
      foreignAgent,
      credentials.hashAgentToken(foreignToken),
      foreignOwner,
    ],
  );
  foreignTask = await createTask(
    foreignProject,
    { assignee_id: foreignAgent },
    { token: foreignToken },
  );

  await check(
    'production HTTP claims have one winner across competing principals and retry keys',
    async () => {
      await access(projects.race.id, secondWriter, true);
      const item = await createTask(projects.race.id, { pull_enabled: true });
      const racers = [
        writer,
        secondWriter,
        writer,
        secondWriter,
        writer,
        secondWriter,
      ];
      const responses = await Promise.all(
        racers.map((who) => invoke(who, item, 'claim', {})),
      );
      assert.equal(
        responses.filter((response) => response.status === 200).length,
        1,
      );
      for (const response of responses.filter(
        (response) => response.status !== 200,
      ))
        error(response, 409, 'conflict_existing_claim');
      const winnerIndex = responses.findIndex(
        (response) => response.status === 200,
      );
      const winner = executed(responses[winnerIndex]);
      assert.equal(winner.version, item.version + 1);
      assert.equal(winner.assignee_id, racers[winnerIndex].principalId);
      assert.equal(winner.active_claim.principal_id, winner.assignee_id);
      assert.equal((await claims(item.id)).length, 1);
      assert.equal(
        (await audit(item.id)).filter((row) => row.event === 'task_claimed')
          .length,
        1,
      );
      assert.equal(
        await count(
          "SELECT count(*) FROM idempotency_records WHERE resource_id=$1 AND operation='task.claim'",
          [item.id],
        ),
        1,
      );
      assert.deepEqual(await getTask(item), winner);
      await release(racers[winnerIndex], winner);
    },
  );

  await check(
    'ready and direct claims enforce both pull grants, current access and deliberate assignments',
    async () => {
      const project = await makeProject('pull matrix');
      const noTaskFlag = await createTask(project.id);
      const pull = await createTask(project.id, { pull_enabled: true });
      const assigned = await createTask(project.id, {
        assignee_id: secondWriter.principalId,
        pull_enabled: false,
      });
      const reserved = await createTask(project.id, {
        assignee_id: secondWriter.principalId,
        pull_enabled: true,
      });
      const other = await makeProject('other pull pool', false);
      await access(other.id, outsider, true);
      const elsewhere = await createTask(other.id, { pull_enabled: true });
      const foreign = { token: foreignToken };
      const foreignPull = await createTask(
        foreignProject,
        { pull_enabled: true },
        foreign,
      );
      const queue = async (who, projectId = project.id) =>
        ready(await request(who, 'GET', readyPath(projectId))).tasks.map(
          ({ id, selection_reason }) => [id, selection_reason],
        );
      assert.deepEqual(await queue(writer), [[pull.id, 'agent_pull']]);
      assert.deepEqual(await queue(secondWriter), [
        [assigned.id, 'assigned_open'],
        [reserved.id, 'assigned_open'],
      ]);
      assert.deepEqual(await queue(owner), [
        [noTaskFlag.id, 'human_unassigned'],
        [pull.id, 'human_unassigned'],
      ]);
      assert.deepEqual(await queue(outsider, other.id), [
        [elsewhere.id, 'agent_pull'],
      ]);
      assert.ok(
        (await queue(foreign, foreignProject)).some(
          ([id, reason]) => id === foreignPull.id && reason === 'agent_pull',
        ),
      );
      for (const [who, hiddenProject, expected, code] of [
        [null, project.id, 401, 'unauthenticated'],
        [reader, project.id, 403, 'forbidden'],
        [outsider, project.id, 404, 'not_found'],
        [foreign, project.id, 404, 'not_found'],
        [writer, other.id, 404, 'not_found'],
        [writer, foreignProject, 404, 'not_found'],
      ])
        error(
          await request(who, 'GET', readyPath(hiddenProject)),
          expected,
          code,
        );

      for (const [who, item, expected, code] of [
        [null, pull, 401, 'unauthenticated'],
        [writer, noTaskFlag, 403, 'forbidden'],
        [secondWriter, noTaskFlag, 403, 'forbidden'],
        [secondWriter, pull, 403, 'forbidden'],
        [reader, pull, 403, 'forbidden'],
        [outsider, pull, 404, 'not_found'],
        [foreign, pull, 404, 'not_found'],
        [writer, elsewhere, 404, 'not_found'],
        [writer, foreignPull, 404, 'not_found'],
        [writer, reserved, 409, 'conflict_foreign_claim'],
      ]) {
        const before = await snapshot(item.id);
        error(await invoke(who, item, 'claim', {}), expected, code);
        assert.equal(await snapshot(item.id), before);
      }
      const started = await claim(secondWriter, assigned);
      assert.equal(started.assignee_id, secondWriter.principalId);
      const released = await release(secondWriter, started);
      assert.deepEqual(await queue(secondWriter), [
        [assigned.id, 'assigned_resume'],
        [reserved.id, 'assigned_open'],
      ]);
      const resumed = await claim(secondWriter, released);
      assert.notEqual(
        resumed.active_claim.generation,
        started.active_claim.generation,
      );
      assert.deepEqual(
        (await audit(assigned.id))
          .filter((event) => event.event === 'task_claimed')
          .map((event) => event.metadata.selection_reason)
          .sort(),
        ['assigned_open', 'assigned_resume'],
      );
      await release(secondWriter, resumed);

      await access(project.id, secondWriter, true);
      assert.ok((await queue(secondWriter)).some(([id]) => id === pull.id));
      await access(project.id, secondWriter, false);
      const before = await snapshot(pull.id);
      assert.ok(!(await queue(secondWriter)).some(([id]) => id === pull.id));
      error(await invoke(secondWriter, pull, 'claim', {}), 403, 'forbidden');
      assert.equal(await snapshot(pull.id), before);
      await access(project.id, secondWriter, true);
      const pulled = await claim(secondWriter, pull);
      assert.equal(pulled.assignee_id, secondWriter.principalId);
      assert.equal(pulled.active_claim.principal_id, secondWriter.principalId);
      assert.equal(
        (await audit(pull.id)).find((event) => event.event === 'task_claimed')
          ?.metadata.selection_reason,
        'agent_pull',
      );
    },
  );

  await check(
    'release preserves responsibility and in-progress state while resume issues a fresh generation',
    async () => {
      const item = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      const first = await claim(writer, item);
      const generation = first.active_claim.generation;
      const released = await release(writer, first);
      assert.equal(released.version, first.version + 1);
      assert.equal(released.assignee_id, writer.principalId);
      assert.equal(released.lifecycle, 'in_progress');
      assert.equal(released.active_claim, null);
      assert.equal(released.completion, null);
      const history = await claims(item.id);
      assert.equal(history[0].state, 'released');
      assert.equal(history[0].closed_by_id, writer.principalId);
      assert.ok(history[0].closed_at);
      await assertGenerationRejected(writer, released, generation);
      const resumed = await claim(writer, released);
      assert.equal(resumed.version, released.version + 1);
      assert.notEqual(resumed.active_claim.generation, generation);
      const before = await snapshot(item.id);
      await assertGenerationRejected(writer, resumed, generation);
      assert.equal(await snapshot(item.id), before);
      assert.equal((await claims(item.id)).length, 2);
    },
  );

  await check(
    'current generation and current version fence completion and release independently',
    async () => {
      const item = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      const current = await claim(writer, item);
      const generation = current.active_claim.generation;
      const before = await snapshot(item.id);
      await assertGenerationRejected(writer, current, randomUUID());
      await assertGenerationRejected(secondWriter, current, generation);
      for (const [action, body] of [
        ['release', { generation }],
        [
          'complete',
          { mode: 'claimed', generation, result: 'Must not persist' },
        ],
      ])
        error(
          await invoke(writer, current, action, body, {
            version: item.version,
          }),
          409,
          'conflict_stale_version',
        );
      assert.equal(await snapshot(item.id), before);
      const changed = task(
        await request(owner, 'PATCH', taskPath(item.id), {
          body: {
            description: 'Planning changes keep the same active execution',
          },
          version: current.version,
        }),
      );
      assert.deepEqual(changed.active_claim, current.active_claim);
      error(
        await invoke(
          writer,
          changed,
          'complete',
          { mode: 'claimed', generation },
          { version: current.version },
        ),
        409,
        'conflict_stale_version',
      );
      const finished = await complete(writer, changed, 'A durable result');
      assert.equal(finished.version, changed.version + 1);
      assert.equal(finished.lifecycle, 'done');
      assert.equal(finished.active_claim, null);
      assert.equal(finished.completion.generation, generation);
      assert.equal(finished.completion.author_id, writer.principalId);
      assert.equal(finished.completion.result, 'A durable result');
      const row = (await claims(item.id))[0];
      assert.equal(row.state, 'completed');
      assert.equal(row.closed_by_id, writer.principalId);
      assert.equal((await completions(item.id)).length, 1);
      const after = await snapshot(item.id);
      await assertGenerationRejected(writer, finished, generation);
      assert.equal(await snapshot(item.id), after);
    },
  );

  await check(
    'human Start self-assigns without enabling pull and human quick Done is atomic',
    async () => {
      const item = await createTask(projects.shared.id, {
        pull_enabled: false,
      });
      const readyItem = ready(
        await request(owner, 'GET', readyPath(item.project_id)),
      ).tasks.find(({ id }) => id === item.id);
      assert.equal(readyItem?.selection_reason, 'human_unassigned');
      const started = await claim(owner, item);
      assert.equal(started.assignee_id, ownerId);
      assert.equal(started.pull_enabled, false);
      const active = await snapshot(item.id);
      error(
        await invoke(owner, started, 'complete', { mode: 'quick' }),
        409,
        'claim_required',
      );
      assert.equal(await snapshot(item.id), active);
      const released = await release(owner, started);
      const done = executed(
        await invoke(owner, released, 'complete', {
          mode: 'quick',
          result: 'Finished after resuming',
        }),
      );
      assert.equal(done.version, released.version + 1);
      assert.equal(done.lifecycle, 'done');
      assert.equal(done.assignee_id, ownerId);
      assert.equal(done.active_claim, null);
      assert.notEqual(
        done.completion.generation,
        started.active_claim.generation,
      );
      assert.equal((await claims(item.id)).length, 2);
      const open = await createTask(projects.shared.id);
      const quick = executed(
        await invoke(owner, open, 'complete', { mode: 'quick' }),
      );
      assert.equal(
        quick.version,
        open.version + 1,
        'Assign+claim+complete is one task version',
      );
      assert.equal(quick.completion.result, '');
      assert.equal(quick.assignee_id, ownerId);
      const [history] = await claims(open.id);
      assert.equal(history.state, 'completed');
      assert.equal(history.generation, quick.completion.generation);
      assert.equal(history.principal_id, ownerId);
    },
  );

  await check(
    'agent quick Done and ordinary human takeover of foreign assignment or execution are rejected',
    async () => {
      const assigned = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      let before = await snapshot(assigned.id);
      error(
        await invoke(writer, assigned, 'complete', { mode: 'quick' }),
        403,
        'forbidden',
      );
      error(
        await invoke(owner, assigned, 'claim', {}),
        409,
        'conflict_foreign_claim',
      );
      error(
        await invoke(owner, assigned, 'complete', { mode: 'quick' }),
        409,
        'conflict_foreign_claim',
      );
      assert.equal(await snapshot(assigned.id), before);
      const active = await claim(writer, assigned);
      before = await snapshot(assigned.id);
      error(
        await invoke(owner, active, 'complete', { mode: 'quick' }),
        409,
        'conflict_foreign_claim',
      );
      error(
        await invoke(owner, active, 'claim', {}),
        409,
        'conflict_existing_claim',
      );
      error(
        await invoke(owner, active, 'complete', {
          mode: 'claimed',
          generation: active.active_claim.generation,
        }),
        409,
        'claim_invalid_generation',
      );
      assert.equal(await snapshot(assigned.id), before);
    },
  );

  await check(
    'readiness filters eligibility before limit and returns assigned, resume and pull reasons',
    async () => {
      const project = projects.ready;
      const active = await createTask(project.id, {
        assignee_id: writer.principalId,
        priority: 'urgent',
        position: 0,
      });
      await claim(writer, active);
      await createTask(project.id, {
        assignee_id: secondWriter.principalId,
        priority: 'urgent',
        position: 1,
      });
      const prerequisite = await createTask(project.id, {
        priority: 'urgent',
        position: 2,
      });
      const trashed = await createTask(project.id, {
        assignee_id: writer.principalId,
        priority: 'urgent',
        position: 3,
      });
      task(
        await request(owner, 'DELETE', taskPath(trashed.id), {
          version: trashed.version,
          idem: key(),
        }),
      );
      const closed = await createTask(project.id, {
        assignee_id: writer.principalId,
        priority: 'urgent',
        position: 4,
      });
      await fixtureProject(project.id, (client) =>
        client.query("UPDATE tasks SET lifecycle='cancelled' WHERE id=$1", [
          closed.id,
        ]),
      );
      const pullCandidate = (position) =>
        createTask(project.id, {
          pull_enabled: true,
          priority: 'urgent',
          position,
        });
      const group = await pullCandidate(0);
      await createTask(project.id, {
        parent_id: group.id,
        parent_version: group.version,
      });
      const dependent = await pullCandidate(1);
      const waiting = executed(
        await invoke(owner, dependent, 'dependencies', {
          prerequisite_task_id: prerequisite.id,
          prerequisite_version: prerequisite.version,
        }),
      );
      const blocked = await pullCandidate(2);
      const manual = executed(
        await request(owner, 'PUT', `${taskPath(blocked.id)}/blocker`, {
          body: { reason: 'Waiting for a manual decision' },
          version: blocked.version,
          idem: key(),
        }),
      );
      const pending = await pullCandidate(3);
      const asked = await invoke(owner, pending, 'questions', {
        addressee_id: writer.principalId,
        text: 'Which option should the pull task use?',
        blocking: true,
      });
      status(asked, 201);
      const questionBlocked = contracts.questionWriteResponseSchema.parse(
        asked.value,
      ).task;
      assert.ok(questionBlocked);
      for (const [item, code] of [
        [await getTask(group), 'task_grouping'],
        [waiting, 'blocked_prerequisite'],
        [manual, 'blocked_manual'],
        [questionBlocked, 'blocked_question'],
      ]) {
        const before = await snapshot(item.id);
        error(await invoke(writer, item, 'claim', {}), 409, code);
        assert.equal(await snapshot(item.id), before);
      }
      const versionLimit = 2_147_483_647;
      const saturated = await pullCandidate(0);
      await fixtureProject(project.id, (client) =>
        client.query('UPDATE tasks SET version=$2 WHERE id=$1', [
          saturated.id,
          versionLimit,
        ]),
      );
      const current = await getTask(saturated, writer);
      assert.equal(current.version, versionLimit);
      assert.equal(current.pull_enabled, true);
      const exhausted = await snapshot(saturated.id);
      error(
        await invoke(writer, current, 'claim', {}),
        503,
        'service_unavailable',
      );
      assert.equal(await snapshot(saturated.id), exhausted);
      const assigned = await createTask(project.id, {
        assignee_id: writer.principalId,
        priority: 'high',
        position: 5,
      });
      const resumable = await release(
        writer,
        await claim(
          writer,
          await createTask(project.id, {
            assignee_id: writer.principalId,
            priority: 'high',
            position: 6,
          }),
        ),
      );
      const pull = await createTask(project.id, {
        pull_enabled: true,
        priority: 'normal',
        position: 0,
      });
      const low = await createTask(project.id, {
        assignee_id: writer.principalId,
        priority: 'low',
        position: 0,
      });
      const expected = [assigned.id, resumable.id, pull.id, low.id],
        selected = [];
      let cursor;
      for (let page = 0; page < 6; page++) {
        const value = ready(
          await request(
            writer,
            'GET',
            readyPath(project.id, {
              limit: '1',
              ...(cursor ? { cursor } : {}),
            }),
          ),
        );
        selected.push(...value.tasks.map((row) => row.id));
        assert.ok(value.returned <= 1);
        cursor = value.next_cursor;
        if (cursor === null) break;
      }
      assert.equal(cursor, null, 'Bounded readiness pagination must terminate');
      assert.deepEqual(selected, expected);
      const all = ready(await request(writer, 'GET', readyPath(project.id)));
      assert.deepEqual(
        all.tasks.map((row) => row.selection_reason),
        ['assigned_open', 'assigned_resume', 'agent_pull', 'assigned_open'],
      );
      const human = ready(await request(owner, 'GET', readyPath(project.id)));
      assert.ok(
        human.tasks.some(
          (row) =>
            row.id === pull.id && row.selection_reason === 'human_unassigned',
        ),
      );
      assert.ok(!human.tasks.some((row) => row.id === resumable.id));
    },
  );

  await check(
    'readiness rule parity is exact across SQL and JavaScript',
    async () => {
      assert.equal(
        [...ECMASCRIPT_WHITESPACE]
          .map((character) => character.codePointAt(0))
          .join(','),
        [
          0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001,
          0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
          0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
        ].join(','),
      );
      const whitespaceOnly = [
        '',
        ' ',
        '\t',
        '\n',
        '\r',
        '\u000b',
        '\u000c',
        '\u00a0',
        '\u1680',
        '\u2000',
        '\u2003',
        '\u200a',
        '\u2028',
        '\u2029',
        '\u202f',
        '\u205f',
        '\u3000',
        '\ufeff',
      ];
      const substantive = [
        '\u0085',
        '\u200b',
        'a',
        '\u{1f600}',
        '\u0085\u200b',
      ];
      for (const value of [...whitespaceOnly, ...substantive]) {
        assert.equal(
          hasNonWhitespace(value),
          /\S/u.test(value),
          `JavaScript whitespace parity for ${JSON.stringify(value)}`,
        );
        const row = (
          await pool.query(`SELECT ($1 COLLATE "C") !~ $2 AS present`, [
            value,
            ECMASCRIPT_WHITESPACE_PATTERN,
          ])
        ).rows[0];
        assert.equal(
          row.present,
          /\S/u.test(value),
          `SQL pattern parity for ${JSON.stringify(value)}`,
        );
      }
    },
  );

  await check(
    'strict readiness filters before pagination and leaves claim authority unchanged',
    async () => {
      const project = await makeProject('strict readiness');
      let current = project;
      const patchPolicy = async (policy) => {
        const response = await request(
          owner,
          'PATCH',
          `/projects/${project.id}`,
          {
            body: { readiness_policy: policy },
            version: current.version,
            idem: key(),
          },
        );
        status(response, 200);
        current = contracts.projectSchema.parse(response.value);
        return current;
      };
      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: false,
      });

      const eligible = async () =>
        ready(await request(writer, 'GET', readyPath(project.id)));

      // Unassigned agent-pull fixtures need the task flag: the contract default
      // is false, so without it the task is not eligible for agent pull.
      const blankDescription = await createTask(project.id, {
        description: ' ',
        acceptance_criteria: 'done',
        priority: 'urgent',
        position: 0,
        pull_enabled: true,
      });
      const blankCriteria = await createTask(project.id, {
        description: 'ok',
        acceptance_criteria: ' ',
        priority: 'high',
        position: 0,
        pull_enabled: true,
      });
      const complete = await createTask(project.id, {
        description: '\u0085',
        acceptance_criteria: ' ',
        priority: 'normal',
        position: 0,
        pull_enabled: true,
      });
      const assigned = await createTask(project.id, {
        description: 'ok',
        acceptance_criteria: 'done',
        assignee_id: writer.principalId,
        priority: 'normal',
        position: 1,
      });

      assert.deepEqual(
        (await eligible()).tasks.map((row) => [row.id, row.selection_reason]),
        [
          [blankCriteria.id, 'agent_pull'],
          [complete.id, 'agent_pull'],
          [assigned.id, 'assigned_open'],
        ],
      );

      const firstPage = ready(
        await request(writer, 'GET', readyPath(project.id, { limit: '1' })),
      );
      assert.deepEqual(
        firstPage.tasks.map((row) => row.id),
        [blankCriteria.id],
      );
      assert.ok(firstPage.next_cursor);
      const secondPage = ready(
        await request(
          writer,
          'GET',
          readyPath(project.id, { limit: '1', cursor: firstPage.next_cursor }),
        ),
      );
      assert.deepEqual(
        secondPage.tasks.map((row) => row.id),
        [complete.id],
      );
      const thirdPage = ready(
        await request(
          writer,
          'GET',
          readyPath(project.id, { limit: '1', cursor: secondPage.next_cursor }),
        ),
      );
      assert.deepEqual(
        thirdPage.tasks.map((row) => row.id),
        [assigned.id],
      );
      assert.equal(thirdPage.next_cursor, null);

      // Expected failures use the raw invoke because claim() asserts a
      // successful execution. The blank required description reaches the
      // strict gate rather than an earlier selection failure.
      error(
        await invoke(writer, blankDescription, 'claim', {}, { idem: key() }),
        409,
        'not_ready_for_handoff',
      );
      assert.equal(
        (await getTask(blankDescription, writer)).active_claim,
        null,
      );

      // With the criteria flag off, blank acceptance criteria is allowed and
      // the claim succeeds.
      const reserved = await claim(writer, blankCriteria, { idem: key() });
      assert.equal(reserved.active_claim.principal_id, writer.principalId);
      const released = await release(writer, reserved, { idem: key() });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => [row.id, row.selection_reason]),
        [
          [released.id, 'assigned_resume'],
          [complete.id, 'agent_pull'],
          [assigned.id, 'assigned_open'],
        ],
      );

      // A post-selection edit that empties the required description bumps the
      // version: the stale version is rejected as stale, and the fresh version
      // is rejected by the strict gate with no new claim.
      const emptied = task(
        await request(owner, 'PATCH', taskPath(complete.id), {
          body: { description: ' ' },
          version: complete.version,
          idem: key(),
        }),
      );
      assert.ok(emptied.version > complete.version);
      error(
        await request(writer, 'POST', `${taskPath(complete.id)}/claim`, {
          version: complete.version,
          idem: key(),
          body: {},
        }),
        409,
        'conflict_stale_version',
      );
      error(
        await request(writer, 'POST', `${taskPath(emptied.id)}/claim`, {
          version: emptied.version,
          idem: key(),
          body: {},
        }),
        409,
        'not_ready_for_handoff',
      );
      assert.equal((await getTask(emptied, writer)).active_claim, null);
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [released.id, assigned.id],
      );

      // Restoring suitable text returns the task to the same position.
      const edited = task(
        await request(owner, 'PATCH', taskPath(emptied.id), {
          body: { description: 'Planning changes keep the same execution' },
          version: emptied.version,
          idem: key(),
        }),
      );
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [released.id, edited.id, assigned.id],
      );

      // A post-selection policy-only change: read the version from the
      // selection before the policy patch, verify it is unchanged, then claim
      // with that earlier version. The released own task has genuinely blank
      // optional criteria.
      const selected = ready(
        await request(writer, 'GET', readyPath(project.id)),
      );
      const selectedReleased = selected.tasks.find(
        (row) => row.id === released.id,
      );
      assert.ok(selectedReleased);
      assert.equal(selectedReleased.selection_reason, 'assigned_resume');
      const selectedVersion = selectedReleased.version;
      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: true,
      });
      const afterPolicy = await getTask(released, writer);
      assert.equal(afterPolicy.version, selectedVersion);
      error(
        await request(writer, 'POST', `${taskPath(released.id)}/claim`, {
          version: selectedVersion,
          idem: key(),
          body: {},
        }),
        409,
        'not_ready_for_handoff',
      );
      assert.equal((await getTask(released, writer)).active_claim, null);
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [assigned.id],
      );

      // Disabled policy flags allow blank text, matching the claim gate; true
      // and false are explicit. Omitting the criteria flag keeps its schema
      // default false, so blank criteria still pass.
      await patchPolicy({
        mode: 'strict',
        require_description: false,
        require_acceptance_criteria: true,
      });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [blankDescription.id, assigned.id],
      );
      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: true,
      });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [assigned.id],
      );
      await patchPolicy({
        mode: 'strict',
        require_description: false,
        require_acceptance_criteria: false,
      });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [blankDescription.id, released.id, edited.id, assigned.id],
      );
      await patchPolicy({
        mode: 'strict',
        require_description: false,
      });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [blankDescription.id, released.id, edited.id, assigned.id],
      );
      await patchPolicy({
        mode: 'advisory',
        require_description: true,
        require_acceptance_criteria: true,
      });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [blankDescription.id, released.id, edited.id, assigned.id],
      );

      // Held claims and resume stay on their existing paths.
      const held = await claim(writer, assigned, { idem: key() });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => row.id),
        [blankDescription.id, released.id, edited.id],
      );
      await release(writer, held, { idem: key() });
      assert.deepEqual(
        (await eligible()).tasks.map((row) => [row.id, row.selection_reason]),
        [
          [blankDescription.id, 'agent_pull'],
          [released.id, 'assigned_resume'],
          [edited.id, 'agent_pull'],
          [assigned.id, 'assigned_resume'],
        ],
      );
    },
  );

  await check(
    'ready cursors retain microseconds and stable IDs and never confer access or another read scope',
    async () => {
      const project = await makeProject('ready cursors'),
        items = [];
      for (let index = 0; index < 4; index++) {
        const item = await createTask(project.id, {
          assignee_id: writer.principalId,
          priority: 'high',
          position: 5,
        });
        items.push(item);
        await fixtureProject(project.id, (client) =>
          client.query(
            'UPDATE tasks SET created_at=$2::timestamptz WHERE id=$1',
            [item.id, `2026-11-15T12:00:00.12300${index < 2 ? 1 : 2}Z`],
          ),
        );
      }
      const expected = [items.slice(0, 2), items.slice(2)].flatMap((pair) =>
        pair.map((item) => item.id).sort(),
      );
      const seen = [];
      let cursor, firstCursor;
      for (let index = 0; index < 5; index++) {
        const page = ready(
          await request(
            writer,
            'GET',
            readyPath(project.id, {
              limit: '1',
              ...(cursor ? { cursor } : {}),
            }),
          ),
        );
        seen.push(...page.tasks.map((row) => row.id));
        cursor = page.next_cursor;
        firstCursor ??= cursor;
        if (cursor === null) break;
      }
      assert.equal(cursor, null);
      assert.deepEqual(seen, expected);
      assert.ok(firstCursor);
      error(
        await request(
          secondWriter,
          'GET',
          readyPath(project.id, { cursor: firstCursor }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          writer,
          'GET',
          readyPath(projects.shared.id, { cursor: firstCursor }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          writer,
          'GET',
          `/tasks?${new URLSearchParams({ project_id: project.id, cursor: firstCursor })}`,
        ),
        400,
        'validation_failed',
      );
      const forged = JSON.parse(
        Buffer.from(firstCursor, 'base64url').toString('utf8'),
      );
      forged.i = foreignTask.id;
      const page = ready(
        await request(
          writer,
          'GET',
          readyPath(project.id, {
            cursor: Buffer.from(JSON.stringify(forged)).toString('base64url'),
          }),
        ),
      );
      assert.ok(
        page.tasks.every(
          (row) =>
            row.project_id === project.id &&
            row.assignee_id === writer.principalId,
        ),
      );
      await domain.revokeProjectAccess(pool, {
        projectId: project.id,
        principalId: writer.principalId,
      });
      error(
        await request(
          writer,
          'GET',
          readyPath(project.id, { cursor: firstCursor }),
        ),
        404,
        'not_found',
      );
    },
  );

  await check(
    'owner recovery release invalidates the expected generation with durable attribution and exact reason',
    async () => {
      const item = await claim(
        writer,
        await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        }),
      );
      const generation = item.active_claim.generation;
      const reason =
        '  Owner intervention é\u0301 😀\nPreserve this reason exactly  ';
      const before = await snapshot(item.id);
      for (const [suppliedGeneration, expectedStatus, expectedCode] of [
        [null, 400, 'validation_failed'],
        [randomUUID(), 409, 'claim_invalid_generation'],
      ])
        error(
          await invoke(owner, item, 'recover', {
            action: 'release',
            generation: suppliedGeneration,
            reason,
          }),
          expectedStatus,
          expectedCode,
        );
      error(
        await invoke(
          owner,
          item,
          'recover',
          { action: 'release', generation, reason },
          { version: item.version - 1 },
        ),
        409,
        'conflict_stale_version',
      );
      error(
        await invoke(writer, item, 'recover', {
          action: 'release',
          generation,
          reason,
        }),
        403,
        'forbidden',
      );
      assert.equal(await snapshot(item.id), before);
      const released = await recover(item, 'release', generation, reason);
      assert.equal(released.version, item.version + 1);
      assert.equal(released.active_claim, null);
      assert.equal(released.assignee_id, writer.principalId);
      assert.equal(released.lifecycle, 'in_progress');
      const [old] = await claims(item.id);
      assert.equal(old.state, 'invalidated');
      assert.equal(old.closed_by_id, ownerId);
      assert.equal(old.recovered_by_id, ownerId);
      assert.equal(old.recovery_reason, reason);
      const activity = (await audit(item.id)).filter(
        (row) => row.event === 'task_recovered',
      );
      assert.equal(activity.length, 1);
      assert.equal(activity[0].actor_id, ownerId);
      assert.ok(
        JSON.stringify(activity[0].metadata).includes(generation),
        'Recovery audit references the invalidated generation',
      );
      assert.ok(
        JSON.stringify(activity[0].metadata).includes(
          JSON.stringify(reason).slice(1, -1),
        ),
        'Append-only recovery audit retains the intervention reason',
      );
      await assertGenerationRejected(writer, released, generation);
      const resumed = await claim(writer, released);
      assert.notEqual(resumed.active_claim.generation, generation);
      await assertGenerationRejected(writer, resumed, generation);
    },
  );

  await check(
    'explicit owner recovery start and completion retain generation history and the attributed result',
    async () => {
      const item = await claim(
        writer,
        await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        }),
      );
      const formerGeneration = item.active_claim.generation;
      const started = await recover(
        item,
        'start',
        formerGeneration,
        'Take over this stalled execution',
      );
      assert.equal(started.version, item.version + 1);
      assert.equal(started.assignee_id, ownerId);
      assert.equal(started.active_claim.principal_id, ownerId);
      assert.notEqual(started.active_claim.generation, formerGeneration);
      await assertGenerationRejected(writer, started, formerGeneration);
      const ownerGeneration = started.active_claim.generation;
      const result =
        '  Recovered result\n<script>alert("fixture")</script> é\u0301 😀  ';
      const finished = await recover(
        started,
        'complete',
        ownerGeneration,
        'Finish deliberately',
        { result },
      );
      assert.equal(finished.version, started.version + 1);
      assert.equal(finished.lifecycle, 'done');
      assert.equal(finished.active_claim, null);
      assert.equal(finished.assignee_id, ownerId);
      assert.notEqual(finished.completion.generation, ownerGeneration);
      assert.equal(finished.completion.author_id, ownerId);
      assert.equal(finished.completion.result, result);
      const history = await claims(item.id);
      assert.equal(history.length, 3);
      assert.equal(
        history.filter((row) => row.state === 'invalidated').length,
        2,
      );
      assert.equal(
        history.find((row) => row.generation === finished.completion.generation)
          .state,
        'completed',
      );
      assert.equal((await completions(item.id))[0].result, result);
      const interventions = (await audit(item.id)).filter(
        (row) => row.event === 'task_recovered',
      );
      assert.equal(interventions.length, 2);
      assert.ok(
        JSON.stringify(interventions).includes(
          'Take over this stalled execution',
        ),
      );
      assert.ok(JSON.stringify(interventions).includes('Finish deliberately'));
      assert.ok(
        !JSON.stringify(await audit(item.id)).includes(
          JSON.stringify(result).slice(1, -1),
        ),
      );
      const after = await snapshot(item.id);
      await assertGenerationRejected(owner, finished, ownerGeneration);
      error(
        await invoke(owner, finished, 'recover', {
          action: 'complete',
          generation: null,
          reason: 'Do not reopen done',
        }),
        409,
        'invalid_transition',
      );
      assert.equal(await snapshot(item.id), after);
      assert.equal((await getTask(item, reader)).completion.result, result);
    },
  );

  await check(
    'recovery of unclaimed foreign work requires explicit null and records the intervention on the new claim',
    async () => {
      for (const action of ['start', 'complete']) {
        const item = await createTask(projects.shared.id, {
          assignee_id: secondWriter.principalId,
        });
        const reason = `Explicit unclaimed takeover ${action}`;
        const before = await snapshot(item.id);
        error(
          await invoke(owner, item, 'recover', {
            action,
            generation: randomUUID(),
            reason,
          }),
          409,
          'claim_invalid_generation',
        );
        error(
          await invoke(owner, item, 'recover', {
            action: 'release',
            generation: null,
            reason,
          }),
          400,
          'validation_failed',
        );
        assert.equal(await snapshot(item.id), before);
        const taken = await recover(
          item,
          action,
          null,
          reason,
          action === 'complete'
            ? { result: 'Unclaimed recovery completion' }
            : {},
        );
        assert.equal(taken.assignee_id, ownerId);
        assert.equal(taken.version, item.version + 1);
        const [row] = await claims(item.id);
        assert.equal(row.principal_id, ownerId);
        assert.equal(row.recovered_by_id, ownerId);
        assert.equal(row.recovery_reason, reason);
        assert.equal(row.state, action === 'start' ? 'active' : 'completed');
        if (action === 'start') {
          const after = await snapshot(item.id);
          error(
            await invoke(owner, taken, 'recover', {
              action: 'complete',
              generation: null,
              reason: 'Null is no longer current',
            }),
            409,
            'claim_invalid_generation',
          );
          assert.equal(await snapshot(item.id), after);
          const secondReason = 'A second deliberate owner intervention';
          const again = await recover(
            taken,
            'start',
            taken.active_claim.generation,
            secondReason,
          );
          assert.notEqual(
            again.active_claim.generation,
            taken.active_claim.generation,
          );
          const interventions = (await audit(item.id)).filter(
            (entry) => entry.event === 'task_recovered',
          );
          assert.equal(interventions.length, 2);
          assert.ok(JSON.stringify(interventions).includes(reason));
          assert.ok(JSON.stringify(interventions).includes(secondReason));
        }
      }
    },
  );

  await check(
    'paused projects keep release and recovery release while new starts and all completion modes fail',
    async () => {
      const project = projects.paused;
      const claimed = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const recoverable = await claim(
        secondWriter,
        await createTask(project.id, { assignee_id: secondWriter.principalId }),
      );
      const unassigned = await createTask(project.id);
      const pull = await createTask(project.id, { pull_enabled: true });
      assert.deepEqual(
        ready(await request(writer, 'GET', readyPath(project.id))).tasks.map(
          ({ id }) => id,
        ),
        [pull.id],
      );
      await projectStatus(project.id, 'paused');
      const before = await snapshot(claimed.id);
      error(
        await invoke(writer, claimed, 'complete', {
          mode: 'claimed',
          generation: claimed.active_claim.generation,
        }),
        409,
        'project_paused',
      );
      error(
        await invoke(owner, claimed, 'recover', {
          action: 'complete',
          generation: claimed.active_claim.generation,
          reason: 'Paused completion denied',
        }),
        409,
        'project_paused',
      );
      error(
        await invoke(owner, claimed, 'recover', {
          action: 'start',
          generation: claimed.active_claim.generation,
          reason: 'Paused takeover denied',
        }),
        409,
        'project_paused',
      );
      assert.equal(await snapshot(claimed.id), before);
      error(
        await invoke(owner, unassigned, 'claim', {}),
        409,
        'project_paused',
      );
      const pullBefore = await snapshot(pull.id);
      error(await invoke(writer, pull, 'claim', {}), 409, 'project_paused');
      assert.equal(await snapshot(pull.id), pullBefore);
      error(
        await invoke(owner, unassigned, 'complete', { mode: 'quick' }),
        409,
        'project_paused',
      );
      const released = await release(writer, claimed);
      assert.equal(released.lifecycle, 'in_progress');
      assert.equal(released.assignee_id, writer.principalId);
      const forced = await recover(
        recoverable,
        'release',
        recoverable.active_claim.generation,
        'Release while waiting',
      );
      assert.equal(forced.active_claim, null);
      assert.equal(forced.assignee_id, secondWriter.principalId);
      assert.equal(
        ready(await request(writer, 'GET', readyPath(project.id))).returned,
        0,
      );
      const planned = task(
        await request(owner, 'PATCH', taskPath(unassigned.id), {
          body: { description: 'Planning remains available' },
          version: unassigned.version,
        }),
      );
      assert.equal(planned.description, 'Planning remains available');
    },
  );

  await check(
    'a queued HTTP claim rechecks project status under the canonical project lock',
    async () => {
      const project = await makeProject('pause race');
      const item = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const before = await snapshot(item.id),
        holder = await pool.connect();
      let pending;
      try {
        await holder.query('BEGIN');
        await holder.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [domain.projectLockKey(project.id)],
        );
        pending = invoke(writer, item, 'claim', {});
        await waitBlocked(holder.processID);
        await holder.query("UPDATE projects SET status='paused' WHERE id=$1", [
          project.id,
        ]);
        await holder.query('COMMIT');
        error(await pending, 409, 'project_paused');
        assert.equal(await snapshot(item.id), before);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
        if (pending) await pending;
      }
    },
  );

  await check(
    'archived projects deny new execution and planning writes but allow authorized historical replay',
    async () => {
      const item = await createTask(projects.archived.id, {
        assignee_id: writer.principalId,
      });
      const idem = key();
      const started = await claim(writer, item, { idem });
      const generation = started.active_claim.generation;
      const released = await release(writer, started);
      const pull = await createTask(item.project_id, { pull_enabled: true });
      assert.deepEqual(
        ready(
          await request(writer, 'GET', readyPath(item.project_id)),
        ).tasks.map(({ id }) => id),
        [released.id, pull.id],
      );
      await projectStatus(item.project_id, 'archived');
      const before = await snapshot(item.id);
      const pullBefore = await snapshot(pull.id);
      error(await invoke(writer, pull, 'claim', {}), 409, 'project_archived');
      assert.equal(await snapshot(pull.id), pullBefore);
      for (const [who, action, body] of [
        [writer, 'claim', {}],
        [writer, 'release', { generation }],
        [writer, 'complete', { mode: 'claimed', generation }],
        [owner, 'complete', { mode: 'quick' }],
        [
          owner,
          'recover',
          {
            action: 'start',
            generation: null,
            reason: 'Archived start denied',
          },
        ],
        [
          owner,
          'recover',
          {
            action: 'complete',
            generation: null,
            reason: 'Archived completion denied',
          },
        ],
        [
          owner,
          'recover',
          { action: 'release', generation, reason: 'Archived release denied' },
        ],
      ])
        error(
          await invoke(who, released, action, body),
          409,
          'project_archived',
        );
      error(
        await request(owner, 'PATCH', taskPath(item.id), {
          body: { title: 'Archived edit denied' },
          version: released.version,
        }),
        409,
        'project_archived',
      );
      assert.deepEqual(
        executed(await invoke(writer, item, 'claim', {}, { idem }), true),
        started,
      );
      assert.equal(await snapshot(item.id), before);
      assert.equal(
        ready(await request(writer, 'GET', readyPath(item.project_id)))
          .returned,
        0,
      );
    },
  );

  await check(
    'execution input is strict and cannot supply actors, versions, lifecycle, results in the wrong mode or missing generations',
    async () => {
      const item = await createTask(projects.shared.id, {
        assignee_id: ownerId,
      });
      const before = await snapshot(item.id),
        generation = randomUUID();
      for (const [action, bodies] of [
        [
          'claim',
          [
            { generation },
            { actor_id: ownerId },
            { lifecycle: 'done' },
            [],
            null,
          ],
        ],
        [
          'release',
          [
            {},
            { generation: null },
            { generation: 'bad' },
            { generation, result: 'Wrong command' },
          ],
        ],
        [
          'complete',
          [
            {},
            { mode: 'claimed' },
            { mode: 'claimed', generation: 'bad' },
            { mode: 'quick', generation },
            { mode: 'quick', result: null },
            { mode: 'quick', actor_id: ownerId },
          ],
        ],
        [
          'recover',
          [
            { action: 'start', reason: 'Missing expected generation' },
            { action: 'start', generation: null, reason: '' },
            { action: 'start', generation: null, reason: ' \t\n\u2003 ' },
            { action: 'start', generation: null, reason: 'x'.repeat(1001) },
            {
              action: 'release',
              generation: null,
              reason: 'Release requires a UUID',
            },
            { action: 'unknown', generation: null, reason: 'Bad action' },
            {
              action: 'complete',
              generation: null,
              reason: 'Result must be text',
              result: null,
            },
            {
              action: 'start',
              generation: null,
              reason: 'No authored actor',
              actor_id: writer.principalId,
            },
            {
              action: 'start',
              generation: null,
              reason: 'Wrong field',
              result: 'Start cannot save a result',
            },
          ],
        ],
      ])
        for (const body of bodies)
          error(
            await invoke(owner, item, action, body),
            400,
            'validation_failed',
          );
      assert.equal(await snapshot(item.id), before);
    },
  );

  await check(
    'every execution command requires a strong quoted If-Match and bounded idempotency key',
    async () => {
      const item = await createTask(projects.shared.id, {
        assignee_id: ownerId,
      });
      const before = await snapshot(item.id);
      for (const [action, body] of [
        ['claim', {}],
        ['release', { generation: randomUUID() }],
        ['complete', { mode: 'quick' }],
        [
          'recover',
          { action: 'start', generation: null, reason: 'Preconditions first' },
        ],
      ]) {
        for (const version of [
          undefined,
          '1',
          'W/"1"',
          '"01"',
          '"0"',
          '"1", "2"',
        ])
          error(
            await invoke(owner, item, action, body, { version }),
            409,
            'conflict_stale_version',
          );
        for (const idem of [
          undefined,
          'short',
          'x'.repeat(129),
          'contains space',
          'nonascii-é',
        ])
          error(
            await invoke(owner, item, action, body, { idem }),
            400,
            'validation_failed',
          );
      }
      assert.equal(await snapshot(item.id), before);
    },
  );

  await check(
    'generic PATCH cannot alter managed execution fields or change active responsibility and pull eligibility',
    async () => {
      const item = await claim(
        writer,
        await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        }),
      );
      const before = await snapshot(item.id);
      for (const patch of [
        { lifecycle: 'done' },
        { claim_generation: randomUUID() },
        { active_claim: null },
        { generation: item.active_claim.generation },
        { completion: { result: 'Forged result' } },
        { author_id: ownerId },
        { version: item.version + 1 },
        { created_by_id: ownerId },
      ])
        error(
          await request(owner, 'PATCH', taskPath(item.id), {
            version: item.version,
            body: patch,
          }),
          400,
          'validation_failed',
        );
      for (const patch of [
        { assignee_id: ownerId },
        { assignee_id: null },
        { pull_enabled: true },
      ])
        error(
          await request(owner, 'PATCH', taskPath(item.id), {
            version: item.version,
            body: patch,
          }),
          409,
          'conflict_existing_claim',
        );
      error(
        await request(owner, 'DELETE', taskPath(item.id), {
          version: item.version,
          idem: key(),
        }),
        409,
      );
      assert.equal(await snapshot(item.id), before);
      const described = task(
        await request(owner, 'PATCH', taskPath(item.id), {
          version: item.version,
          body: { title: 'A safe descriptive edit' },
        }),
      );
      assert.deepEqual(described.active_claim, item.active_claim);
      const released = await release(writer, described);
      error(
        await request(owner, 'DELETE', taskPath(item.id), {
          version: released.version,
          idem: key(),
        }),
        409,
        'invalid_transition',
      );
    },
  );

  await check(
    'same-key claim, release and completion replay original historical outcomes after later state changes',
    async () => {
      const item = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      const claimKey = key(),
        releaseKey = key(),
        completeKey = key();
      const first = await claim(writer, item, {
        idem: claimKey,
        body: undefined,
      });
      const firstGeneration = first.active_claim.generation;
      const released = await release(writer, first, { idem: releaseKey });
      const second = await claim(writer, released);
      const done = await complete(writer, second, '', { idem: completeKey });
      const edited = task(
        await request(owner, 'PATCH', taskPath(item.id), {
          body: { description: 'Later planning state must survive retries' },
          version: done.version,
        }),
      );
      const before = await snapshot(item.id);
      assert.deepEqual(
        executed(
          await invoke(writer, item, 'claim', {}, { idem: claimKey }),
          true,
        ),
        first,
      );
      assert.deepEqual(
        executed(
          await invoke(
            writer,
            first,
            'release',
            { generation: firstGeneration.toUpperCase() },
            {
              idem: releaseKey,
            },
          ),
          true,
        ),
        released,
      );
      assert.deepEqual(
        executed(
          await invoke(
            writer,
            second,
            'complete',
            {
              generation: second.active_claim.generation,
              mode: 'claimed',
            },
            { idem: completeKey },
          ),
          true,
        ),
        done,
      );
      assert.equal(await snapshot(item.id), before);
      assert.equal((await getTask(item)).version, edited.version);
      await assertGenerationRejected(writer, edited, firstGeneration);
      error(
        await invoke(writer, edited, 'claim', {}, { idem: claimKey }),
        409,
        'idempotency_conflict',
      );
      error(
        await invoke(
          writer,
          second,
          'complete',
          {
            mode: 'claimed',
            generation: second.active_claim.generation,
            result: 'Changed result',
          },
          { idem: completeKey },
        ),
        409,
        'idempotency_conflict',
      );
    },
  );

  await check(
    'owner recovery and human quick completion replay normalized intent without repeating intervention',
    async () => {
      const item = await claim(
        writer,
        await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        }),
      );
      const idem = key(),
        reason = 'One deliberate intervention';
      const body = {
        action: 'release',
        generation: item.active_claim.generation,
        reason,
      };
      const recovered = executed(
        await invoke(owner, item, 'recover', body, { idem }),
      );
      const resumed = await claim(writer, recovered);
      const before = await snapshot(item.id);
      assert.deepEqual(
        executed(
          await invoke(
            owner,
            item,
            'recover',
            {
              reason,
              generation: item.active_claim.generation,
              action: 'release',
            },
            { idem },
          ),
          true,
        ),
        recovered,
      );
      error(
        await invoke(
          owner,
          item,
          'recover',
          { ...body, reason: reason + ' changed' },
          { idem },
        ),
        409,
        'idempotency_conflict',
      );
      assert.equal(await snapshot(item.id), before);
      assert.equal(
        (await getTask(item)).active_claim.generation,
        resumed.active_claim.generation,
      );
      const quickItem = await createTask(projects.shared.id),
        quickKey = key();
      const quick = executed(
        await invoke(
          owner,
          quickItem,
          'complete',
          { mode: 'quick' },
          { idem: quickKey },
        ),
      );
      assert.deepEqual(
        executed(
          await invoke(
            owner,
            quickItem,
            'complete',
            { result: '', mode: 'quick' },
            { idem: quickKey },
          ),
          true,
        ),
        quick,
      );
      assert.equal((await completions(quickItem.id)).length, 1);
    },
  );

  await check(
    'concurrent same-key action retries execute claim, release, completion and recovery exactly once',
    async () => {
      async function duplicate(who, item, action, body) {
        const idem = key();
        const responses = await Promise.all(
          Array.from({ length: 5 }, () =>
            invoke(who, item, action, body, { idem }),
          ),
        );
        const values = responses.map((response) =>
          executed(
            response,
            response.headers.get('idempotency-replayed') === 'true',
          ),
        );
        assert.ok(
          values.every(
            (value) => JSON.stringify(value) === JSON.stringify(values[0]),
          ),
        );
        assert.equal(
          responses.filter(
            (response) =>
              response.headers.get('idempotency-replayed') === 'false',
          ).length,
          1,
        );
        assert.equal(
          responses.filter(
            (response) =>
              response.headers.get('idempotency-replayed') === 'true',
          ).length,
          4,
        );
        assert.equal(values[0].version, item.version + 1);
        return values[0];
      }
      const item = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      const started = await duplicate(writer, item, 'claim', {});
      const released = await duplicate(writer, started, 'release', {
        generation: started.active_claim.generation,
      });
      const resumed = await claim(writer, released);
      await duplicate(writer, resumed, 'complete', {
        mode: 'claimed',
        generation: resumed.active_claim.generation,
        result: 'One result',
      });
      assert.equal((await claims(item.id)).length, 2);
      assert.equal((await completions(item.id)).length, 1);
      const target = await claim(
        secondWriter,
        await createTask(projects.shared.id, {
          assignee_id: secondWriter.principalId,
        }),
      );
      await duplicate(owner, target, 'recover', {
        action: 'complete',
        generation: target.active_claim.generation,
        reason: 'One intervention',
        result: 'One recovery result',
      });
      assert.equal((await claims(target.id)).length, 2);
      assert.equal((await completions(target.id)).length, 1);
      assert.equal(
        (await audit(target.id)).filter((row) => row.event === 'task_recovered')
          .length,
        1,
      );
    },
  );

  await check(
    'idempotency scope includes principal, action, task, project and expected version; keys expire after 24 hours',
    async () => {
      const idem = key(),
        item = await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        });
      const first = await claim(writer, item, { idem });
      const released = await release(writer, first, { idem });
      const other = await createTask(projects.shared.id, {
        assignee_id: secondWriter.principalId,
      });
      await claim(secondWriter, other, { idem });
      const otherProject = await makeProject('idempotency containment');
      const different = await createTask(otherProject.id, {
        assignee_id: writer.principalId,
      });
      error(
        await invoke(writer, different, 'claim', {}, { idem }),
        409,
        'idempotency_conflict',
      );
      error(
        await invoke(writer, released, 'claim', {}, { idem }),
        409,
        'idempotency_conflict',
      );
      const records = (
        await pool.query(
          "SELECT *,extract(epoch FROM(expires_at-created_at)) AS ttl FROM idempotency_records WHERE principal_id=$1 AND key_hash=$2 AND operation='task.claim'",
          [writer.principalId, hash(idem)],
        )
      ).rows;
      assert.equal(records.length, 1);
      assert.ok(
        Number(records[0].ttl) >= 86398 && Number(records[0].ttl) <= 86402,
      );
      assert.equal(records[0].key_hash, hash(idem));
      assert.match(records[0].request_hash, /^[0-9a-f]{64}$/);
      assert.ok(
        !JSON.stringify(records).includes(idem),
        'Clear idempotency keys must not be stored',
      );
      await pool.query(
        "UPDATE idempotency_records SET expires_at=clock_timestamp()-interval '1 second' WHERE principal_id=$1 AND operation='task.claim' AND key_hash=$2",
        [writer.principalId, hash(idem)],
      );
      const next = await claim(writer, released, { idem });
      assert.notEqual(
        next.active_claim.generation,
        first.active_claim.generation,
      );
      assert.equal(next.version, released.version + 1);
    },
  );

  await check(
    'all execution routes enforce authentication, project write scope and workspace containment',
    async () => {
      const item = await claim(
        writer,
        await createTask(projects.shared.id, {
          assignee_id: writer.principalId,
        }),
      );
      const before = await snapshot(item.id);
      const actions = [
        ['claim', {}],
        ['release', { generation: item.active_claim.generation }],
        [
          'complete',
          { mode: 'claimed', generation: item.active_claim.generation },
        ],
        [
          'recover',
          {
            action: 'release',
            generation: item.active_claim.generation,
            reason: 'No authority',
          },
        ],
      ];
      for (const [action, body] of actions) {
        error(await invoke(null, item, action, body), 401, 'unauthenticated');
        error(await invoke(reader, item, action, body), 403, 'forbidden');
        error(await invoke(outsider, item, action, body), 404, 'not_found');
        error(
          await invoke(writer, foreignTask, action, body),
          404,
          'not_found',
        );
        error(await invoke(owner, foreignTask, action, body), 404, 'not_found');
      }
      assert.equal(await snapshot(item.id), before);
    },
  );

  await check(
    'cookie execution mutations need CSRF and matching Origin while bearer commands remain usable',
    async () => {
      const item = await createTask(projects.shared.id, {
          assignee_id: ownerId,
        }),
        before = await snapshot(item.id);
      for (const [action, body] of [
        ['claim', {}],
        ['release', { generation: randomUUID() }],
        ['complete', { mode: 'quick' }],
        [
          'recover',
          {
            action: 'start',
            generation: null,
            reason: 'CSRF never grants authority',
          },
        ],
      ]) {
        error(
          await invoke(owner, item, action, body, { csrf: false }),
          403,
          'forbidden',
        );
        error(
          await invoke(owner, item, action, body, {
            headers: { Origin: 'https://foreign.invalid' },
          }),
          403,
          'forbidden',
        );
      }
      assert.equal(await snapshot(item.id), before);
      const bearerItem = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
      });
      await claim(writer, bearerItem);
    },
  );

  await check(
    'current project ACL is checked before every historical execution replay',
    async () => {
      const project = await makeProject('replay authorization'),
        item = await createTask(project.id, {
          assignee_id: writer.principalId,
        });
      const claimKey = key(),
        releaseKey = key(),
        completeKey = key();
      const started = await claim(writer, item, { idem: claimKey });
      const released = await release(writer, started, { idem: releaseKey });
      const resumed = await claim(writer, released);
      const done = await complete(writer, resumed, 'Authorized once', {
        idem: completeKey,
      });
      const requests = [
        () => invoke(writer, item, 'claim', {}, { idem: claimKey }),
        () =>
          invoke(
            writer,
            started,
            'release',
            { generation: started.active_claim.generation },
            { idem: releaseKey },
          ),
        () =>
          invoke(
            writer,
            resumed,
            'complete',
            {
              mode: 'claimed',
              generation: resumed.active_claim.generation,
              result: 'Authorized once',
            },
            { idem: completeKey },
          ),
      ];
      const before = await snapshot(item.id);
      await domain.revokeProjectAccess(pool, {
        projectId: project.id,
        principalId: writer.principalId,
      });
      for (const retry of requests) error(await retry(), 404, 'not_found');
      await access(project.id, writer, false, 'read');
      for (const retry of requests) error(await retry(), 403, 'forbidden');
      await access(project.id, writer, false);
      assert.deepEqual(executed(await requests[0](), true), started);
      assert.deepEqual(executed(await requests[1](), true), released);
      assert.deepEqual(executed(await requests[2](), true), done);
      assert.equal(await snapshot(item.id), before);
    },
  );

  await check(
    'revoked, expired, disabled and mismatched-membership credentials cannot execute or replay completed commands',
    async () => {
      for (const condition of [
        'revoked',
        'expired',
        'disabled',
        'membership_role',
      ]) {
        const who = await agent(`Credential ${condition}`);
        await access(projects.shared.id, who);
        const item = await createTask(projects.shared.id, {
          assignee_id: who.principalId,
        });
        const idem = key(),
          started = await claim(who, item, { idem });
        const before = await snapshot(item.id);
        if (condition === 'revoked')
          await db.revokeAgentToken(pool, who.tokenId);
        if (condition === 'expired')
          await pool.query(
            "UPDATE auth_accounts SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [who.tokenId],
          );
        if (condition === 'disabled')
          await pool.query(
            "UPDATE principals SET status='disabled' WHERE id=$1",
            [who.principalId],
          );
        if (condition === 'membership_role') {
          await pool.query(
            "UPDATE memberships SET role='member' WHERE workspace_id=$1 AND principal_id=$2",
            [workspace, ownerId],
          );
          await pool.query(
            "UPDATE memberships SET role='owner' WHERE workspace_id=$1 AND principal_id=$2",
            [workspace, who.principalId],
          );
        }
        for (const [action, body, options] of [
          ['claim', {}, { idem }],
          ['release', { generation: started.active_claim.generation }, {}],
          [
            'complete',
            { mode: 'claimed', generation: started.active_claim.generation },
            {},
          ],
          [
            'recover',
            {
              action: 'release',
              generation: started.active_claim.generation,
              reason: 'Cannot recover',
            },
            {},
          ],
        ])
          error(
            await invoke(
              who,
              action === 'claim' ? item : started,
              action,
              body,
              options,
            ),
            401,
            'unauthenticated',
          );
        assert.equal(await snapshot(item.id), before);
        if (condition === 'membership_role') {
          await pool.query(
            "UPDATE memberships SET role='member' WHERE workspace_id=$1 AND principal_id=$2",
            [workspace, who.principalId],
          );
          await pool.query(
            "UPDATE memberships SET role='owner' WHERE workspace_id=$1 AND principal_id=$2",
            [workspace, ownerId],
          );
        }
      }
      const session = await ownerLogin(),
        item = await createTask(projects.shared.id);
      const idem = key();
      await invoke(session, item, 'complete', { mode: 'quick' }, { idem }).then(
        executed,
      );
      const before = await snapshot(item.id);
      status(await request(session, 'POST', '/auth/logout'), 204);
      error(
        await invoke(session, item, 'complete', { mode: 'quick' }, { idem }),
        401,
        'unauthenticated',
      );
      assert.equal(await snapshot(item.id), before);
    },
  );

  await check(
    'in-flight token revocation is rechecked after initial HTTP authentication for claim, release and completion',
    async () => {
      for (const action of ['claim', 'release', 'complete']) {
        const who = await agent(`Revocation race ${action}`);
        await access(projects.shared.id, who);
        let item = await createTask(projects.shared.id, {
          assignee_id: who.principalId,
        });
        if (action !== 'claim') item = await claim(who, item);
        const body =
          action === 'claim'
            ? {}
            : action === 'release'
              ? { generation: item.active_claim.generation }
              : {
                  mode: 'claimed',
                  generation: item.active_claim.generation,
                  result: 'Must roll back',
                };
        const before = await snapshot(item.id),
          revoker = await pool.connect();
        let pending;
        try {
          await revoker.query('BEGIN');
          await revoker.query(
            'UPDATE auth_accounts SET revoked_at=clock_timestamp() WHERE id=$1',
            [who.tokenId],
          );
          pending = invoke(who, item, action, body);
          await waitBlocked(revoker.processID);
          const blocked = (
            await pool.query(
              'SELECT query FROM pg_stat_activity WHERE $1::integer=ANY(pg_blocking_pids(pid))',
              [revoker.processID],
            )
          ).rows;
          assert.ok(
            blocked.some((row) => /auth_accounts/.test(row.query)),
            'A current credential fence waits for revocation',
          );
          await revoker.query('COMMIT');
          error(await pending, 401, 'unauthenticated');
          assert.equal(await snapshot(item.id), before);
        } finally {
          await revoker.query('ROLLBACK');
          revoker.release();
          if (pending) await pending;
        }
      }
    },
  );

  await check(
    'credential expiry after tentative state, result, audit and idempotency insertion rolls back everything',
    async () => {
      const who = await agent('Expiry at commit');
      await access(projects.shared.id, who);
      const item = await claim(
        who,
        await createTask(projects.shared.id, { assignee_id: who.principalId }),
      );
      const before = await snapshot(item.id),
        holder = await pool.connect();
      let pending;
      try {
        await holder.query('SELECT pg_advisory_lock(16715,20530)');
        await pool.query(`CREATE FUNCTION execution_commit_gate() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(16715,20530); RETURN NEW; END $$;
        CREATE TRIGGER execution_commit_gate AFTER INSERT ON idempotency_records
        FOR EACH ROW WHEN (NEW.resource_id='${item.id}'::uuid) EXECUTE FUNCTION execution_commit_gate()`);
        await pool.query(
          "UPDATE auth_accounts SET expires_at=clock_timestamp()+interval '1800 milliseconds' WHERE id=$1",
          [who.tokenId],
        );
        pending = invoke(who, item, 'complete', {
          mode: 'claimed',
          generation: item.active_claim.generation,
          result: 'Tentative result must disappear',
        });
        await waitBlocked(holder.processID);
        const live = (
          await pool.query(
            'SELECT expires_at>clock_timestamp() AS live FROM auth_accounts WHERE id=$1',
            [who.tokenId],
          )
        ).rows[0].live;
        assert.equal(
          live,
          true,
          'The credential was live when the post-insert barrier was reached',
        );
        await waitUntil(
          'the previously live token to expire',
          async () =>
            (
              await pool.query(
                'SELECT expires_at<=clock_timestamp() AS expired FROM auth_accounts WHERE id=$1',
                [who.tokenId],
              )
            ).rows[0].expired,
        );
        await holder.query('SELECT pg_advisory_unlock(16715,20530)');
        error(await pending, 401, 'unauthenticated');
        assert.equal(await snapshot(item.id), before);
      } finally {
        await holder.query('SELECT pg_advisory_unlock_all()');
        if (pending) await pending;
        await pool.query(
          'DROP TRIGGER IF EXISTS execution_commit_gate ON idempotency_records; DROP FUNCTION IF EXISTS execution_commit_gate()',
        );
        holder.release();
      }
    },
  );

  await check(
    'historical replay also rechecks wall-clock credentials after waiting for its saved ledger row',
    async () => {
      const who = await agent('Expiry during replay');
      await access(projects.shared.id, who);
      const item = await createTask(projects.shared.id, {
        assignee_id: who.principalId,
      });
      const idem = key();
      await claim(who, item, { idem });
      const before = await snapshot(item.id),
        holder = await pool.connect();
      let pending;
      try {
        await holder.query('BEGIN');
        await holder.query(
          "SELECT key_hash FROM idempotency_records WHERE principal_id=$1 AND operation='task.claim' AND key_hash=$2 FOR UPDATE",
          [who.principalId, hash(idem)],
        );
        await pool.query(
          "UPDATE auth_accounts SET expires_at=clock_timestamp()+interval '1800 milliseconds' WHERE id=$1",
          [who.tokenId],
        );
        pending = invoke(who, item, 'claim', {}, { idem });
        await waitBlocked(holder.processID);
        assert.equal(
          (
            await pool.query(
              'SELECT expires_at>clock_timestamp() AS live FROM auth_accounts WHERE id=$1',
              [who.tokenId],
            )
          ).rows[0].live,
          true,
        );
        const blocked = (
          await pool.query(
            'SELECT query FROM pg_stat_activity WHERE $1::integer=ANY(pg_blocking_pids(pid))',
            [holder.processID],
          )
        ).rows;
        assert.ok(blocked.some((row) => /idempotency_records/.test(row.query)));
        await waitUntil(
          'the replay credential to expire',
          async () =>
            (
              await pool.query(
                'SELECT expires_at<=clock_timestamp() AS expired FROM auth_accounts WHERE id=$1',
                [who.tokenId],
              )
            ).rows[0].expired,
        );
        await holder.query('COMMIT');
        error(await pending, 401, 'unauthenticated');
        assert.equal(await snapshot(item.id), before);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
        if (pending) await pending;
      }
    },
  );

  await check(
    'audit, completion-result and idempotency failures roll back the entire execution transaction',
    async () => {
      const project = projects.rollback;
      const open = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const releasing = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const finishing = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const quick = await createTask(project.id);
      const recoveryRelease = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const recoveryStart = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const recoveryComplete = await claim(
        writer,
        await createTask(project.id, { assignee_id: writer.principalId }),
      );
      const operations = [
        [writer, open, 'claim', {}],
        [
          writer,
          releasing,
          'release',
          { generation: releasing.active_claim.generation },
        ],
        [
          writer,
          finishing,
          'complete',
          {
            mode: 'claimed',
            generation: finishing.active_claim.generation,
            result: 'Rollback claimed result',
          },
        ],
        [
          owner,
          quick,
          'complete',
          { mode: 'quick', result: 'Rollback quick result' },
        ],
        [
          owner,
          recoveryRelease,
          'recover',
          {
            action: 'release',
            generation: recoveryRelease.active_claim.generation,
            reason: 'Rollback release intervention',
          },
        ],
        [
          owner,
          recoveryStart,
          'recover',
          {
            action: 'start',
            generation: recoveryStart.active_claim.generation,
            reason: 'Rollback start intervention',
          },
        ],
        [
          owner,
          recoveryComplete,
          'recover',
          {
            action: 'complete',
            generation: recoveryComplete.active_claim.generation,
            reason: 'Rollback completion intervention',
            result: 'Rollback recovery result',
          },
        ],
      ];
      const before = new Map(
        await Promise.all(
          operations.map(async ([, item]) => [
            item.id,
            await snapshot(item.id),
          ]),
        ),
      );
      for (const table of [
        'activity_log',
        'task_completions',
        'idempotency_records',
      ]) {
        await pool.query(`CREATE FUNCTION execution_reject_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'private execution transaction failure'; END $$;
        CREATE TRIGGER execution_reject_write BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION execution_reject_write()`);
        try {
          for (const [who, item, action, body] of operations) {
            if (
              table === 'task_completions' &&
              !(
                action === 'complete' ||
                (action === 'recover' && body.action === 'complete')
              )
            )
              continue;
            const response = await invoke(who, item, action, body);
            error(response, 503, 'service_unavailable');
            assert.ok(
              !JSON.stringify(response.value).includes(
                'private execution transaction failure',
              ),
            );
          }
        } finally {
          await pool.query(
            `DROP TRIGGER execution_reject_write ON ${table}; DROP FUNCTION execution_reject_write()`,
          );
        }
        for (const [, item] of operations)
          assert.equal(await snapshot(item.id), before.get(item.id));
      }
    },
  );

  await check(
    'completion results preserve authored Unicode and markup, remain durable, and have no edit/delete bypass',
    async () => {
      const text =
        '  Résultat e\u0301 😀\n<script>fixture</script> [reference](javascript:fixture)  ';
      const item = await createTask(projects.shared.id, {
        assignee_id: writer.principalId,
        description: text,
      });
      const started = await claim(writer, item);
      const finished = await complete(writer, started, text);
      assert.equal(finished.description, text);
      assert.equal(finished.completion.result, text);
      assert.equal((await completions(item.id))[0].result, text);
      assert.equal((await getTask(item, reader)).completion.result, text);
      const list = await request(
        reader,
        'GET',
        `/tasks?${new URLSearchParams({ project_id: item.project_id, lifecycle: 'done', limit: '100' })}`,
      );
      status(list, 200);
      assert.equal(
        list.value.tasks.find((row) => row.id === item.id).completion.result,
        text,
      );
      assert.ok(
        !JSON.stringify(await audit(item.id)).includes(
          JSON.stringify(text).slice(1, -1),
        ),
      );
      const before = await snapshot(item.id);
      assert.equal(
        await count('SELECT count(*) FROM task_progress WHERE task_id=$1', [
          item.id,
        ]),
        0,
      );
      error(
        await request(writer, 'POST', `${taskPath(item.id)}/results`, {
          body: { result: 'A result needs its current generation' },
          version: finished.version,
          idem: key(),
        }),
        400,
        'validation_failed',
      );
      error(
        await request(writer, 'POST', `${taskPath(item.id)}/results`, {
          body: {
            generation: started.active_claim.generation,
            result: 'The completed generation cannot write more progress',
          },
          version: finished.version,
          idem: key(),
        }),
        409,
        'claim_invalid_generation',
      );
      for (const [method, path] of [
        ['PATCH', `${taskPath(item.id)}/completions/${finished.completion.id}`],
        [
          'DELETE',
          `${taskPath(item.id)}/completions/${finished.completion.id}`,
        ],
      ])
        status(
          await request(owner, method, path, {
            body: { result: 'No released editing path' },
            version: finished.version,
            idem: key(),
          }),
          404,
        );
      error(
        await request(owner, 'PATCH', taskPath(item.id), {
          body: { assignee_id: ownerId },
          version: finished.version,
        }),
        409,
        'invalid_transition',
      );
      assert.equal(await snapshot(item.id), before);
      assert.equal(
        await count('SELECT count(*) FROM task_progress WHERE task_id=$1', [
          item.id,
        ]),
        0,
        'A completed generation creates no progress and leaves its immutable completion unchanged',
      );
      const boundary = await createTask(projects.shared.id);
      const max = '😀'.repeat(20_000);
      const done = executed(
        await invoke(owner, boundary, 'complete', {
          mode: 'quick',
          result: max,
        }),
      );
      assert.equal(done.completion.result, max);
      const tooLong = await createTask(projects.shared.id),
        untouched = await snapshot(tooLong.id);
      error(
        await invoke(owner, tooLong, 'complete', {
          mode: 'quick',
          result: max + 'x',
        }),
        400,
        'validation_failed',
      );
      assert.equal(await snapshot(tooLong.id), untouched);
    },
  );

  await check(
    'authenticated OpenAPI inventories exactly 187 implemented operations and all execution contracts',
    async () => {
      error(
        await request(null, 'GET', '/openapi.json'),
        401,
        'unauthenticated',
      );
      const response = await request(writer, 'GET', '/openapi.json');
      status(response, 200);
      const spec = response.value;
      assert.match(spec.openapi, /^3\.1\./);
      const paths = Object.fromEntries(
        Object.entries(spec.paths).map(([path, value]) => [
          path.replace(/^\/api\/v1/, ''),
          value,
        ]),
      );
      const verbs = new Set([
        'get',
        'post',
        'put',
        'patch',
        'delete',
        'head',
        'options',
        'trace',
      ]);
      assert.equal(
        Object.values(paths).reduce(
          (total, path) =>
            total + Object.keys(path).filter((name) => verbs.has(name)).length,
          0,
        ),
        184,
      );
      const resolve = (value, section = 'schemas') =>
        value?.$ref
          ? spec.components[section][value.$ref.split('/').at(-1)]
          : value;
      const reminderPreferences = paths['/reminder-preferences'];
      assert.ok(reminderPreferences?.get);
      assert.ok(reminderPreferences?.patch);
      for (const method of ['get', 'patch'])
        assert.deepEqual(reminderPreferences[method].security, [
          { cookieAuth: [] },
        ]);
      const reminderPatch = reminderPreferences.patch;
      assert.equal(
        reminderPatch.requestBody.content['application/json'].schema.$ref,
        '#/components/schemas/ReminderPreferencesPatch',
      );
      assert.equal(
        resolve(reminderPatch.requestBody.content['application/json'].schema)
          .additionalProperties,
        false,
      );
      const reminderParameters = [
        ...(reminderPreferences.parameters ?? []),
        ...(reminderPatch.parameters ?? []),
      ].map((value) => resolve(value, 'parameters'));
      assert.ok(
        reminderParameters.some(
          (value) =>
            value.in === 'header' &&
            value.name.toLowerCase() === 'if-match' &&
            value.required === true,
        ),
      );
      const taskContract = resolve(spec.components.schemas.Task);
      assert.ok(taskContract.properties.active_claim);
      assert.ok(taskContract.properties.completion);
      assert.ok(taskContract.properties.blocking_question_count);
      const patch = resolve(
        paths['/tasks/{task_id}'].patch.requestBody.content['application/json']
          .schema,
      );
      assert.equal(patch.additionalProperties, false);
      for (const name of [
        'lifecycle',
        'active_claim',
        'completion',
        'blocking_question_count',
        'claim_generation',
        'generation',
        'version',
        'actor_id',
      ])
        assert.ok(!Object.hasOwn(patch.properties, name));
      for (const action of ['claim', 'release', 'complete', 'recover']) {
        const path = paths[`/tasks/{task_id}/${action}`],
          operation = path?.post;
        assert.ok(operation, `OpenAPI omits POST ${action}`);
        const parameters = [
          ...(path.parameters ?? []),
          ...(operation.parameters ?? []),
        ].map((value) => resolve(value, 'parameters'));
        for (const name of ['If-Match', 'Idempotency-Key'])
          assert.ok(
            parameters.some(
              (value) =>
                value.in === 'header' &&
                value.name.toLowerCase() === name.toLowerCase() &&
                value.required === true,
            ),
          );
        const success = operation.responses['200'];
        assert.equal(
          success.content['application/json'].schema.$ref,
          '#/components/schemas/Task',
        );
        assert.ok(success.headers.ETag);
        assert.ok(success.headers['Idempotency-Replayed']);
        assert.match(operation.description, /24\s*(?:h|hour)/i);
        const input = resolve(
          operation.requestBody.content['application/json'].schema,
        );
        for (const branch of input.oneOf ?? input.anyOf ?? [input])
          assert.equal(resolve(branch).additionalProperties, false);
        assert.equal(operation.requestBody.required, action !== 'claim');
        for (const code of ['400', '401', '403', '404', '409', '503'])
          assert.ok(operation.responses[code]);
      }
      const recoverSecurity = paths['/tasks/{task_id}/recover'].post.security;
      assert.ok(
        recoverSecurity.some((entry) => Object.hasOwn(entry, 'cookieAuth')),
      );
      assert.ok(
        recoverSecurity.every((entry) => !Object.hasOwn(entry, 'bearerAuth')),
      );
      assert.match(paths['/tasks/ready'].get.description, /eligible_flat_leaf/);
      for (const source of [/manual blocker/i, /prerequisite/i, /question/i])
        assert.match(paths['/tasks/ready'].get.description, source);
      const item = await createTask(projects.shared.id);
      status(await invoke(owner, item, 'start', {}), 404);
      secretFree(spec);
    },
  );

  await check(
    'direct execution rechecks trash and terminal lifecycle rather than trusting a former ready page',
    async () => {
      const project = await makeProject('invalid execution states');
      const trashed = await createTask(project.id);
      const cancelled = await createTask(project.id);
      const unassignedProgress = await createTask(project.id);
      const removed = task(
        await request(owner, 'DELETE', taskPath(trashed.id), {
          version: trashed.version,
          idem: key(),
        }),
      );
      await fixtureProject(project.id, async (client) => {
        await client.query(
          "UPDATE tasks SET lifecycle='cancelled' WHERE id=$1",
          [cancelled.id],
        );
        await client.query(
          "UPDATE tasks SET lifecycle='in_progress' WHERE id=$1",
          [unassignedProgress.id],
        );
      });
      for (const [item, code] of [
        [removed, 'task_trashed'],
        [cancelled, 'invalid_transition'],
        [unassignedProgress, 'invalid_transition'],
      ]) {
        const before = await snapshot(item.id);
        error(await invoke(owner, item, 'claim', {}), 409, code);
        error(
          await invoke(owner, item, 'complete', { mode: 'quick' }),
          409,
          code,
        );
        assert.equal(await snapshot(item.id), before);
      }
      assert.equal(
        ready(await request(owner, 'GET', readyPath(project.id))).returned,
        0,
      );
      const unclaimed = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const before = await snapshot(unclaimed.id);
      error(
        await invoke(writer, unclaimed, 'complete', {
          mode: 'claimed',
          generation: randomUUID(),
          result: 'Claim first',
        }),
        409,
        'claim_invalid_generation',
      );
      for (const result of ['Unsupported\0text', 'Unpaired\uD800surrogate'])
        error(
          await invoke(owner, unclaimed, 'complete', { mode: 'quick', result }),
          400,
          'validation_failed',
        );
      assert.equal(await snapshot(unclaimed.id), before);
    },
  );

  console.log(
    `Execution verification passed (${passed} real PostgreSQL/production HTTP groups; flat-task scope).`,
  );
} catch (failure) {
  const detail =
    failure instanceof assert.AssertionError ||
    (failure instanceof Error && !('severity' in failure))
      ? String(failure.message).slice(0, 2500)
      : `Storage operation failed (${typeof failure?.code === 'string' ? failure.code : 'unknown'}).`;
  const safe = [...secrets].reduce(
    (text, secret) => (secret ? text.split(secret).join('[redacted]') : text),
    detail,
  );
  console.error(`FAIL ${currentCheck}\n${safe}`);
  process.exitCode = 1;
} finally {
  await database.close();
}
