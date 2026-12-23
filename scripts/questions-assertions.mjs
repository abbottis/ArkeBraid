import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Question assertions require an explicit disposable database guard.',
  );
let databaseUrl, origin;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  origin = new URL(process.env.QUESTIONS_HTTP_ORIGIN ?? '');
} catch {
  throw new Error('Question assertions require private fixture endpoints.');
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
    'Question assertions require the isolated arkebraid_test database and app service.',
  );

const db = await import('../packages/db/dist/index.js');
const domain = await import('../packages/domain/dist/index.js');
const contracts = await import('../packages/contracts/dist/index.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');
const database = db.createDatabase(process.env.DATABASE_URL);
const { pool } = database;
const workspace = db.INITIAL_WORKSPACE_ID;
const ownerId = db.INITIAL_OWNER_ID;
const password = randomBytes(32).toString('base64url');
const login = `questions.${randomBytes(8).toString('hex')}`;
const secrets = new Set([password, process.env.DATABASE_URL]);
const key = () => randomUUID();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const taskPath = (id) => `/tasks/${id}`;
const questionPath = (id) => `/questions/${id}`;
const projectQuestionsPath = (projectId, query = {}) =>
  `/projects/${projectId}/questions${queryString(query)}`;
const taskQuestionsPath = (taskId, query = {}) =>
  `/tasks/${taskId}/questions${queryString(query)}`;
const readyPath = (projectId, query = {}) =>
  `/tasks/ready?${new URLSearchParams({ project_id: projectId, ...query })}`;

let owner, writer, secondWriter, reader, outsider, foreignAgent, foreignProject;
let passed = 0,
  currentCheck = 'question fixture setup';
const projects = {};

function queryString(params) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params))
    if (value !== undefined && value !== null && value !== '')
      search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
}
function secretFree(value) {
  const text = JSON.stringify(value) ?? '';
  assert.ok(
    [...secrets].every((secret) => !secret || !text.includes(secret)),
    'Public responses must exclude credentials and connection details',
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
    signal: AbortSignal.timeout(25_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let value;
  try {
    value =
      response.status === 204 || method === 'HEAD'
        ? undefined
        : await response.json();
  } catch {
    throw new Error(`Question API returned non-JSON HTTP ${response.status}`);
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
  const parsed = parseSchema('errorEnvelopeSchema', response.value);
  if (code) assert.equal(parsed.error.code, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}
function parseSchema(name, value) {
  const schema = contracts[name];
  assert.ok(schema, `Missing shared contract export ${name}`);
  const parsed = schema.safeParse(value);
  assert.ok(
    parsed.success,
    `${name} mismatch: ${JSON.stringify(parsed.error?.issues?.slice(0, 4))}`,
  );
  return parsed.data;
}
function assertQuestionConsistency(question) {
  assert.equal(question.requester.id, question.requester_id);
  assert.equal(question.addressee.id, question.addressee_id);
  assert.ok(Array.isArray(question.choices));
  assert.ok(question.choices.every((choice) => typeof choice === 'string'));
  assert.equal(typeof question.blocking, 'boolean');
  assert.ok(['open', 'answered', 'withdrawn'].includes(question.state));
  assert.ok(Number.isInteger(question.version) && question.version > 0);
  assert.ok(
    Number.isInteger(question.answer_revision) && question.answer_revision >= 0,
  );
  if (question.current_answer === null)
    assert.equal(question.answer_revision, 0);
  else {
    assert.equal(question.current_answer.revision, question.answer_revision);
    assert.equal(question.current_answer.question_id, question.id);
  }
}
function questionValue(response, expected = 200) {
  status(response, expected);
  const question = parseSchema('questionSchema', response.value);
  assertQuestionConsistency(question);
  assert.equal(response.headers.get('etag'), `"${question.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return question;
}
function questionEnvelope(response, expected = 200) {
  status(response, expected);
  const envelope = parseSchema('questionWriteResponseSchema', response.value);
  assertQuestionConsistency(envelope.question);
  assert.equal(response.headers.get('etag'), `"${envelope.question.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return envelope;
}
function taskValue(response, expected = 200) {
  status(response, expected);
  const task = parseSchema('taskSchema', response.value);
  assert.ok(Object.hasOwn(response.value, 'active_claim'));
  assert.ok(Object.hasOwn(response.value, 'completion'));
  assert.ok(Object.hasOwn(response.value, 'blocking_question_count'));
  assert.equal(response.headers.get('etag'), `"${task.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return task;
}
function progressEnvelope(response, expected = 200) {
  status(response, expected);
  const value = parseSchema('taskProgressResponseSchema', response.value);
  assert.equal(response.headers.get('etag'), `"${value.task.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(
    ['true', 'false'].includes(response.headers.get('idempotency-replayed')),
  );
  return value;
}
function handoffEnvelope(response, expected = 200) {
  status(response, expected);
  const value = parseSchema('taskHandoffResponseSchema', response.value);
  assert.equal(response.headers.get('etag'), `"${value.task.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(
    ['true', 'false'].includes(response.headers.get('idempotency-replayed')),
  );
  return value;
}
function listValue(response, key, itemSchema) {
  status(response, 200);
  const schema = {
    questions: 'questionListResponseSchema',
    answers: 'answerListResponseSchema',
    history: 'questionHistoryResponseSchema',
    progress: 'taskProgressListResponseSchema',
  }[key];
  assert.ok(schema, `Unsupported list kind ${key}`);
  const value = parseSchema(schema, response.value);
  assert.ok(
    Array.isArray(value[key]) &&
      Number.isInteger(value.returned) &&
      value.returned === value[key].length &&
      (value.next_cursor === null || typeof value.next_cursor === 'string'),
    `Bounded list envelope for ${key} is required`,
  );
  assert.equal(response.headers.get('cache-control'), 'no-store');
  value[key].forEach((item) => parseSchema(itemSchema, item));
  return value;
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
  return browser(
    await request(browser(csrf), 'POST', '/auth/login', {
      body: { login, password },
    }),
  );
}
async function agent(label) {
  const value = await credentials.createAgentCredentials(pool, {
    name: `${label} ${randomUUID()}`,
    label: 'Question fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return {
    token: value.token,
    tokenId: value.tokenId,
    principalId: value.principalId,
    principal: value.principal,
  };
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
    body: { name: `Questions ${name} ${randomUUID()}` },
    idem: key(),
  });
  status(response, 201);
  assert.ok(contracts.projectSchema.safeParse(response.value).success);
  const project = response.value;
  if (withAccess) {
    await access(project.id, writer, true);
    await access(project.id, secondWriter, false);
    await access(project.id, reader, false, 'read');
  }
  return project;
}
const createTask = async (projectId, input = {}, who = owner) =>
  taskValue(
    await request(who, 'POST', '/tasks', {
      body: {
        project_id: projectId,
        title: `Question task ${randomUUID()}`,
        ...input,
      },
      idem: key(),
    }),
    201,
  );
const getTask = async (item, who = owner) =>
  taskValue(await request(who, 'GET', taskPath(item.id)));
const invoke = (who, item, action, body, options = {}) =>
  request(who, 'POST', `${taskPath(item.id)}/${action}`, {
    version: item.version,
    idem: key(),
    body,
    ...options,
  });
const claim = async (who, item, options = {}) =>
  taskValue(await invoke(who, item, 'claim', {}, options));
const release = async (who, item, options = {}) =>
  taskValue(
    await invoke(
      who,
      item,
      'release',
      { generation: item.active_claim.generation },
      options,
    ),
  );
const complete = async (who, item, result = '', options = {}) =>
  taskValue(
    await invoke(
      who,
      item,
      'complete',
      { mode: 'claimed', generation: item.active_claim.generation, result },
      options,
    ),
  );
const recover = async (item, action, generation, reason, extra = {}) =>
  taskValue(
    await invoke(owner, item, 'recover', {
      action,
      generation,
      reason,
      ...extra,
    }),
  );
const createProjectQuestion = (who, projectId, body, options = {}) =>
  request(who, 'POST', `/projects/${projectId}/questions`, {
    body,
    idem: key(),
    ...options,
  });
const createTaskQuestion = (who, task, body, options = {}) =>
  request(who, 'POST', `/tasks/${task.id}/questions`, {
    body,
    version: task.version,
    idem: key(),
    ...options,
  });
const answerQuestion = (who, question, body, options = {}) =>
  request(who, 'POST', `${questionPath(question.id)}/answers`, {
    body,
    version: question.version,
    idem: key(),
    ...options,
  });
const questionAction = (who, question, action, body, options = {}) =>
  request(who, 'POST', `${questionPath(question.id)}/${action}`, {
    body,
    version: question.version,
    idem: key(),
    ...options,
  });
const count = async (sql, values = []) =>
  Number((await pool.query(sql, values)).rows[0].count);
const rows = async (sql, values = []) => (await pool.query(sql, values)).rows;
const questionsOf = async (taskId) =>
  rows(
    'SELECT * FROM public.questions WHERE task_id=$1 ORDER BY created_at,id',
    [taskId],
  );
const answersOf = async (questionId) =>
  rows(
    'SELECT * FROM public.answer_revisions WHERE question_id=$1 ORDER BY revision',
    [questionId],
  );
const historyOf = async (questionId) =>
  rows(
    'SELECT * FROM public.question_events WHERE question_id=$1 ORDER BY question_version,id',
    [questionId],
  );
const progressOf = async (taskId) =>
  rows(
    'SELECT * FROM public.task_progress WHERE task_id=$1 ORDER BY created_at,id',
    [taskId],
  );
const notificationsOf = async (questionId) =>
  rows(
    `SELECT n.id,n.event,n.question_version,n.locale,n.read_at,n.recipient_id,
            p.kind AS recipient_kind
       FROM public.notifications n
       JOIN public.principals p ON p.id=n.recipient_id
      WHERE n.question_id=$1
      ORDER BY n.created_at,n.id`,
    [questionId],
  );
const deliveriesOf = async (notificationIds) =>
  notificationIds.length === 0
    ? []
    : rows(
        `SELECT * FROM public.notification_deliveries
          WHERE notification_id = ANY($1::uuid[])
          ORDER BY notification_id,channel`,
        [notificationIds],
      );
const tableCounts = async () => {
  const tables = [
    'questions',
    'answer_revisions',
    'question_events',
    'task_progress',
    'notifications',
    'notification_deliveries',
  ];
  const result = {};
  for (const table of tables)
    result[table] = await count(`SELECT count(*) FROM public.${table}`);
  return result;
};
async function questionState(questionId) {
  const notifications = await notificationsOf(questionId);
  return JSON.stringify({
    question: (
      await pool.query('SELECT * FROM public.questions WHERE id=$1', [
        questionId,
      ])
    ).rows,
    answers: await answersOf(questionId),
    history: await historyOf(questionId),
    notifications,
    deliveries: await deliveriesOf(notifications.map((row) => row.id)),
  });
}
async function waitUntil(description, predicate) {
  const deadline = Date.now() + 3000;
  do {
    if (await predicate()) return;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description}`);
}
const waitForServerLock = (holderPid, queryPattern, lockType) =>
  waitUntil(
    'the production question request to reach its actual lock wait',
    async () => {
      const waiting = await rows(
        `SELECT a.query,l.locktype FROM pg_stat_activity a
       JOIN pg_locks l ON l.pid=a.pid
       WHERE NOT l.granted AND a.wait_event_type='Lock'
         AND $1::integer=ANY(pg_blocking_pids(a.pid))`,
        [holderPid],
      );
      return waiting.some(
        (row) =>
          queryPattern.test(row.query) &&
          (!lockType || row.locktype === lockType),
      );
    },
  );
const questionAuditState = async (id) =>
  JSON.stringify(
    await rows(
      'SELECT * FROM public.activity_log WHERE subject_id=$1 ORDER BY id',
      [id],
    ),
  );
const settleRequest = (promise) =>
  promise.then(
    (response) => ({ response }),
    (failure) => ({ failure }),
  );
async function settledResponse(promise) {
  const result = await promise;
  if (result.failure) throw result.failure;
  return result.response;
}
async function injectInsertFailure(table, name) {
  await pool.query(
    `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'private ${table} failure'; END; $$`,
  );
  await pool.query(`DROP TRIGGER IF EXISTS ${name}_trigger ON public.${table}`);
  await pool.query(
    `CREATE TRIGGER ${name}_trigger BEFORE INSERT ON public.${table}
       FOR EACH ROW EXECUTE FUNCTION ${name}()`,
  );
}
async function removeInsertFailure(table, name) {
  await pool.query(`DROP TRIGGER IF EXISTS ${name}_trigger ON public.${table}`);
  await pool.query(`DROP FUNCTION IF EXISTS ${name}()`);
}
async function check(name, operation) {
  currentCheck = name;
  await pool.query('TRUNCATE public.auth_rate_limits');
  await operation();
  passed += 1;
  console.log(`PASS ${name}`);
}
// Fixture status/lifecycle changes stand in for future lifecycle APIs. They use
// the same project advisory lock and make no claim about unimplemented routes.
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
const setProjectStatus = (projectId, status) =>
  fixtureProject(projectId, (client) =>
    client.query('UPDATE public.projects SET status=$2 WHERE id=$1', [
      projectId,
      status,
    ]),
  );
// Root-owned selectors deliberately hide ineligible/foreign addressees.
const assertIneligibleAddressee = (response) =>
  error(response, 404, 'not_found');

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
    workspaceName: 'Question fixtures',
    ownerDisplayName: 'Question owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  owner = await ownerLogin();
  [writer, secondWriter, reader, outsider] = await Promise.all(
    ['Writer', 'Second writer', 'Reader', 'Outsider'].map(agent),
  );
  for (const name of [
    'shared',
    'ready',
    'paused',
    'archived',
    'terminal',
    'rollback',
    'race',
  ])
    projects[name] = await makeProject(name);

  const foreignWorkspace = randomUUID();
  const foreignOwner = randomUUID();
  const foreignPrincipal = randomUUID();
  foreignProject = randomUUID();
  const foreignTokenId = randomUUID();
  const foreignToken = credentials.generateAgentToken();
  secrets.add(foreignToken);
  await pool.query('INSERT INTO public.workspaces(id,name) VALUES($1,$2)', [
    foreignWorkspace,
    'Foreign question workspace',
  ]);
  await pool.query(
    "INSERT INTO public.principals(id,workspace_id,kind,display_name) VALUES($1,$3,'human','Foreign owner'),($2,$3,'agent','Foreign agent')",
    [foreignOwner, foreignPrincipal, foreignWorkspace],
  );
  await pool.query(
    "INSERT INTO public.memberships(workspace_id,principal_id,role) VALUES($1,$2,'owner'),($1,$3,'member')",
    [foreignWorkspace, foreignOwner, foreignPrincipal],
  );
  await pool.query(
    'INSERT INTO public.projects(id,workspace_id,name) VALUES($1,$2,$3)',
    [foreignProject, foreignWorkspace, 'Foreign question project'],
  );
  await pool.query(
    "INSERT INTO public.project_access(workspace_id,project_id,principal_id,level,role,pull_enabled) VALUES($1,$2,$3,'write','contributor',true)",
    [foreignWorkspace, foreignProject, foreignPrincipal],
  );
  await pool.query(
    "INSERT INTO public.auth_accounts(id,workspace_id,principal_id,kind,secret_hash,expires_at,issued_by_id) VALUES($1,$2,$3,'api_token',$4,clock_timestamp()+interval '1 hour',$5)",
    [
      foreignTokenId,
      foreignWorkspace,
      foreignPrincipal,
      credentials.hashAgentToken(foreignToken),
      foreignOwner,
    ],
  );
  foreignAgent = { token: foreignToken, principalId: foreignPrincipal };

  const notificationPrefs = '/notification-preferences';
  const emailAddress = 'inbox-fixture@example.test';
  const telegramChat = '618203745901';
  secrets.add(emailAddress);
  secrets.add(telegramChat);
  const opt = async (channel, enabled, version) => {
    const response = await request(
      owner,
      'PATCH',
      notificationPrefs + '/' + channel,
      {
        body: { enabled },
        version,
      },
    );
    status(response, 200);
    const result = parseSchema(
      'notificationPreferenceResponseSchema',
      response.value,
    );
    assert.equal(
      response.headers.get('etag'),
      `"${result.preference.version}"`,
    );
    assert.equal(result.channel, channel);
    assert.equal(result.preference.enabled, enabled);
    return result.preference;
  };
  const loadChannels = async (who = owner) => {
    const result = await request(who, 'GET', notificationPrefs);
    status(result, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    return parseSchema('notificationPreferencesResponseSchema', result.value)
      .channels;
  };
  const attest = (command, channel, input, workspaceId = workspace) => {
    const result = spawnSync(
      process.execPath,
      ['apps/server/dist/notifications/admin-cli.js', command, channel],
      {
        env: { ...process.env, WORKSPACE_ID: workspaceId },
        input,
        encoding: 'utf8',
        timeout: 10000,
      },
    );
    secretFree({ stdout: result.stdout, stderr: result.stderr });
    return {
      status: result.status,
      output: result.stdout && JSON.parse(result.stdout),
    };
  };
  const readInbox = async (query = '') => {
    const result = await request(owner, 'GET', '/notifications' + query);
    status(result, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    return parseSchema('notificationListResponseSchema', result.value);
  };

  await check(
    'human notification preferences need CSRF and verified independent bindings',
    async () => {
      const defaults = { enabled: false, verified: false, version: 0 };
      assert.deepEqual(await loadChannels(), {
        email: defaults,
        telegram: defaults,
      });
      error(await request(writer, 'GET', notificationPrefs), 403, 'forbidden');
      error(
        await request(null, 'GET', notificationPrefs),
        401,
        'unauthenticated',
      );
      error(
        await request(
          owner,
          'GET',
          notificationPrefs + '?recipient_id=' + ownerId,
        ),
        400,
        'validation_failed',
      );
      error(
        await request(owner, 'PATCH', notificationPrefs + '/email', {
          body: { enabled: true },
          version: 0,
          csrf: false,
        }),
        403,
      );
      error(
        await request(owner, 'PATCH', notificationPrefs + '/email', {
          body: { enabled: true, verified: true },
          version: 0,
        }),
        400,
        'validation_failed',
      );
      error(
        await request(owner, 'PATCH', notificationPrefs + '/email', {
          body: { enabled: true },
          version: 'W/"0"',
        }),
        409,
        'conflict_stale_version',
      );
      const updates = await Promise.all(
        [true, true].map((enabled) =>
          request(owner, 'PATCH', notificationPrefs + '/email', {
            body: { enabled },
            version: 0,
          }),
        ),
      );
      assert.deepEqual(
        updates.map((response) => response.status).sort(),
        [200, 409],
      );
      error(
        await request(owner, 'PATCH', notificationPrefs + '/email', {
          body: { enabled: false },
          version: 2_147_483_647,
        }),
        409,
        'conflict_stale_version',
      );
      assert.deepEqual(await loadChannels(), {
        email: { enabled: true, verified: false, version: 1 },
        telegram: defaults,
      });

      const unbound = questionEnvelope(
        await createProjectQuestion(writer, projects.race.id, {
          addressee_id: ownerId,
          text: 'Unverified channel still keeps the inbox item',
        }),
        201,
      ).question;
      const unboundNotice = (await notificationsOf(unbound.id))[0];
      assert.ok(unboundNotice);
      assert.deepEqual(await deliveriesOf([unboundNotice.id]), []);

      assert.equal(attest('bind-verified', 'email', 'bad-address').status, 1);
      assert.equal(attest('bind-verified', 'telegram', '-123456789').status, 1);
      assert.deepEqual(attest('bind-verified', 'email', emailAddress), {
        status: 0,
        output: { ok: true, changed: true },
      });
      assert.deepEqual(attest('bind-verified', 'email', emailAddress), {
        status: 0,
        output: { ok: true, changed: false },
      });
      assert.equal(attest('bind-verified', 'telegram', telegramChat).status, 0);
      assert.deepEqual(await loadChannels(), {
        email: { enabled: true, verified: true, version: 2 },
        telegram: { enabled: false, verified: true, version: 1 },
      });
      error(
        await request(owner, 'PATCH', notificationPrefs + '/email', {
          body: { enabled: false },
          version: 1,
        }),
        409,
        'conflict_stale_version',
      );
    },
  );

  await check(
    'direct assignment creates a single inbox item and snapshots the eligible binding',
    async () => {
      const project = projects.race;
      const payload = {
        title: 'Private assignment fixture',
        project_id: project.id,
        assignee_id: ownerId,
      };
      const attempt = { body: payload, idem: key() };
      const [first, second] = await Promise.all([
        request(writer, 'POST', '/tasks', attempt),
        request(writer, 'POST', '/tasks', attempt),
      ]);
      const task = taskValue(first, 201);
      assert.equal(taskValue(second, 201).id, task.id);
      const [notice] = await rows(
        'SELECT * FROM public.notifications WHERE task_id=$1',
        [task.id],
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.notifications WHERE task_id=$1',
          [task.id],
        ),
        1,
      );
      assert.equal(notice.event, 'task_assigned');
      assert.equal(notice.task_version, task.version);
      assert.equal(notice.question_id, null);
      assert.equal(notice.recipient_id, ownerId);
      const deliveries = await deliveriesOf([notice.id]);
      assert.deepEqual(
        deliveries.map((delivery) => delivery.channel),
        ['email'],
      );
      const current = (
        await rows(
          "SELECT binding_id FROM public.notification_channels WHERE workspace_id=$1 AND channel='email'",
          [workspace],
        )
      )[0].binding_id;
      assert.equal(deliveries[0].binding_id, current);

      const unchanged = taskValue(
        await request(writer, 'PATCH', taskPath(task.id), {
          body: { assignee_id: ownerId },
          version: task.version,
        }),
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.notifications WHERE task_id=$1',
          [task.id],
        ),
        1,
      );
      const cleared = taskValue(
        await request(writer, 'PATCH', taskPath(task.id), {
          body: { assignee_id: null },
          version: unchanged.version,
        }),
      );
      const email = await opt('email', false, 2);
      await opt('telegram', true, 1);
      const reassigned = taskValue(
        await request(writer, 'PATCH', taskPath(task.id), {
          body: { assignee_id: ownerId },
          version: cleared.version,
        }),
      );
      const [newNotice] = await rows(
        'SELECT * FROM public.notifications WHERE task_id=$1 AND task_version=$2',
        [task.id, reassigned.version],
      );
      assert.deepEqual(
        (await deliveriesOf([newNotice.id])).map(
          (delivery) => delivery.channel,
        ),
        ['telegram'],
      );
      assert.equal(attest('unbind', 'email').status, 0);
      assert.equal(
        attest('bind-verified', 'email', 'new-inbox-fixture@example.test')
          .status,
        0,
      );
      assert.notEqual(
        (
          await rows(
            "SELECT binding_id FROM public.notification_channels WHERE workspace_id=$1 AND channel='email'",
            [workspace],
          )
        )[0].binding_id,
        current,
      );
      assert.equal((await deliveriesOf([notice.id]))[0].binding_id, current);
      const reconfigured = (await loadChannels()).email;
      assert.equal(reconfigured.version, email.version + 2);
      await opt('email', true, reconfigured.version);

      const self = taskValue(
        await request(owner, 'POST', '/tasks', {
          body: { ...payload, title: 'Self-assignment' },
          idem: key(),
        }),
        201,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.notifications WHERE task_id=$1',
          [self.id],
        ),
        0,
      );
      const toAgent = taskValue(
        await request(writer, 'POST', '/tasks', {
          body: {
            ...payload,
            title: 'Agent assignment',
            assignee_id: secondWriter.principalId,
          },
          idem: key(),
        }),
        201,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.notifications WHERE task_id=$1',
          [toAgent.id],
        ),
        0,
      );

      const assigned = (await readInbox()).notifications.find(
        (item) => item.id === notice.id,
      );
      assert.equal(assigned.task_id, task.id);
      assert.equal(assigned.project_id, project.id);
      assert.equal(assigned.project_name, project.name);
      assert.equal(assigned.read_at, null);
      assert.ok(!JSON.stringify(assigned).includes(payload.title));
    },
  );

  await check(
    'inbox pagination and explicit read markers are private and do not alter questions or deliveries',
    async () => {
      const project = projects.rollback;
      const q = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Private question hidden from the inbox payload',
        }),
        201,
      ).question;
      const oldNotice = (await notificationsOf(q.id))[0];
      const foreignQuestion = questionEnvelope(
        await createProjectQuestion(foreignAgent, foreignProject, {
          addressee_id: foreignOwner,
          text: 'Foreign notice',
        }),
        201,
      ).question;
      const foreignNotice = (await notificationsOf(foreignQuestion.id))[0];
      assert.ok(foreignNotice);
      const before = await questionState(q.id);
      const path = '/notifications/' + oldNotice.id + '/read';
      const first = await readInbox('?state=unread&limit=1');
      assert.equal(first.returned, 1);
      assert.equal(first.notifications[0].id, oldNotice.id);
      assert.ok(first.next_cursor);
      assert.deepEqual(await readInbox('?state=unread&limit=1'), first);
      const suffix = '&cursor=' + encodeURIComponent(first.next_cursor);
      const next = await readInbox('?state=unread&limit=1' + suffix);
      assert.notEqual(next.notifications[0].id, oldNotice.id);
      error(
        await request(owner, 'GET', '/notifications?limit=1' + suffix),
        400,
        'validation_failed',
      );
      assert.ok(
        (await readInbox()).notifications.every(
          (item) => item.id !== foreignNotice.id,
        ),
      );
      assert.equal(await questionState(q.id), before);
      assert.equal(
        (await request(owner, 'HEAD', '/notifications')).status,
        200,
      );
      assert.equal(await questionState(q.id), before);
      error(
        await request(null, 'GET', '/notifications'),
        401,
        'unauthenticated',
      );
      error(await request(writer, 'GET', '/notifications'), 403, 'forbidden');
      error(await request(writer, 'PUT', path), 403, 'forbidden');
      error(await request(owner, 'PUT', path, { csrf: false }), 403);
      error(
        await request(owner, 'PUT', path, { body: {} }),
        400,
        'validation_failed',
      );
      error(
        await request(
          owner,
          'PUT',
          '/notifications/' + foreignNotice.id + '/read',
        ),
        404,
        'not_found',
      );

      const marks = await Promise.all([
        request(owner, 'PUT', path),
        request(owner, 'PUT', path),
      ]);
      for (const result of marks) {
        status(result, 200);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        assert.ok(
          parseSchema('notificationReadResponseSchema', result.value)
            .notification.read_at,
        );
      }
      assert.deepEqual(marks[0].value, marks[1].value);
      assert.deepEqual(
        (await request(owner, 'PUT', path)).value,
        marks[0].value,
      );
      assert.ok(
        (await readInbox('?state=unread')).notifications.every(
          (item) => item.id !== oldNotice.id,
        ),
      );
      assert.deepEqual(
        (await readInbox()).notifications.find(
          (item) => item.id === oldNotice.id,
        ),
        marks[0].value.notification,
      );
      const after = JSON.parse(await questionState(q.id));
      const snapshotBefore = JSON.parse(before);
      assert.ok(after.notifications[0].read_at);
      after.notifications[0].read_at = null;
      assert.deepEqual(after, snapshotBefore);
    },
  );

  await check(
    'PostgreSQL backend termination before commit rolls back the question and both notification tables',
    async () => {
      const project = projects.rollback;
      const baseline = await tableCounts();
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const opts = {
        body: {
          addressee_id: ownerId,
          text: 'Killed transaction fixture',
          blocking: true,
        },
        version: task.version,
        idem: key(),
      };
      await pool.query(`CREATE FUNCTION p51_suspend_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(10241, 8841); RETURN NEW; END; $$`);
      await pool.query(`CREATE TRIGGER p51_suspend_delivery_trigger BEFORE INSERT ON public.notification_deliveries
      FOR EACH ROW EXECUTE FUNCTION p51_suspend_delivery()`);
      const gate = await pool.connect();
      try {
        await gate.query('BEGIN');
        await gate.query('SELECT pg_advisory_xact_lock(10241, 8841)');
        const {
          rows: [holder],
        } = await gate.query('SELECT pg_backend_pid() AS pid');
        const pending = settleRequest(
          request(writer, 'POST', taskQuestionsPath(task.id), opts),
        );
        let backend;
        await waitUntil('the delivery insert before commit', async () => {
          const waits = await rows(
            "SELECT pid FROM pg_stat_activity WHERE $1::integer=ANY(pg_blocking_pids(pid)) AND query LIKE '%INSERT INTO public.notification_deliveries%'",
            [holder.pid],
          );
          backend = waits[0]?.pid;
          return backend !== undefined;
        });
        const result = (
          await rows('SELECT pg_terminate_backend($1) AS terminated', [backend])
        )[0];
        assert.equal(result.terminated, true);
        error(await settledResponse(pending), 503, 'service_unavailable');
        assert.deepEqual(await tableCounts(), baseline);
        assert.equal((await getTask(task)).version, task.version);
        assert.deepEqual(await questionsOf(task.id), []);
        assert.equal(
          await count(
            'SELECT count(*) FROM public.idempotency_records WHERE principal_id=$1 AND key_hash=$2',
            [writer.principalId, hash(opts.idem)],
          ),
          0,
        );
      } finally {
        await gate.query('ROLLBACK');
        gate.release();
        await removeInsertFailure(
          'notification_deliveries',
          'p51_suspend_delivery',
        );
      }
      const retry = await request(
        writer,
        'POST',
        taskQuestionsPath(task.id),
        opts,
      );
      const q = questionEnvelope(retry, 201).question;
      assert.equal(retry.headers.get('idempotency-replayed'), 'false');
      const notices = await notificationsOf(q.id);
      assert.equal(notices.length, 1);
      assert.deepEqual(
        (await deliveriesOf([notices[0].id])).map((item) => item.channel),
        ['email', 'telegram'],
      );
    },
  );

  await check(
    'project questions are durable, scoped, validated and preserve authored content',
    async () => {
      const project = projects.shared;
      const text = '  Keep\texact\nline end \u2713 caf\u00e9  ';
      const raw = await createProjectQuestion(writer, project.id, {
        addressee_id: ownerId,
        text,
      });
      const created = questionEnvelope(raw, 201);
      const question = created.question;
      assert.equal(created.task, null);
      assert.equal(question.task_id, null);
      assert.equal(question.project_id, project.id);
      assert.equal(question.workspace_id, workspace);
      assert.equal(question.blocking, false);
      assert.deepEqual(question.choices, []);
      assert.equal(question.state, 'open');
      assert.equal(question.requester.id, writer.principalId);
      assert.equal(question.addressee.id, ownerId);
      const location = raw.headers.get('location') ?? '';
      assert.ok(
        location.endsWith(`/questions/${question.id}`),
        `Question Location must identify the new question, got ${location}`,
      );
      const fetched = questionValue(
        await request(reader, 'GET', questionPath(question.id)),
      );
      assert.equal(fetched.text, text);
      assert.equal(fetched.id, question.id);
      assert.equal(
        await count('SELECT count(*) FROM public.questions WHERE id=$1', [
          question.id,
        ]),
        1,
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Forbidden blocking project question',
          blocking: true,
        }),
        400,
        'validation_failed',
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Forbidden task linkage',
          task_id: randomUUID(),
        }),
        400,
        'validation_failed',
      );
      for (const badText of ['', '   ', 'bad\0text', 'Unpaired\uD800surrogate'])
        error(
          await createProjectQuestion(writer, project.id, {
            addressee_id: ownerId,
            text: badText,
          }),
          400,
          'validation_failed',
        );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Too many choices',
          choices: Array.from({ length: 21 }, (_, index) => `choice ${index}`),
        }),
        400,
        'validation_failed',
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Duplicate choice',
          choices: ['same', 'same'],
        }),
        400,
        'validation_failed',
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Blank choice',
          choices: ['ok', '   '],
        }),
        400,
        'validation_failed',
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Long choice',
          choices: ['x'.repeat(201)],
        }),
        400,
        'validation_failed',
      );
      const beforeCount = await count('SELECT count(*) FROM public.questions');
      for (const addresseeId of [
        reader.principalId,
        outsider.principalId,
        foreignPrincipal,
      ])
        assertIneligibleAddressee(
          await createProjectQuestion(writer, project.id, {
            addressee_id: addresseeId,
            text: 'Ineligible addressee',
          }),
        );
      assert.equal(
        await count('SELECT count(*) FROM public.questions'),
        beforeCount,
        'Rejected addressing attempts must not create partial questions',
      );
      error(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'x'.repeat(20_001),
        }),
        400,
        'validation_failed',
      );
    },
  );

  await check(
    'project and task question lists scope, filter, order and paginate current records',
    async () => {
      const project = projects.shared;
      let task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const ids = [];
      for (let index = 0; index < 5; index += 1) {
        const response = await createProjectQuestion(owner, project.id, {
          addressee_id: index % 2 === 0 ? ownerId : writer.principalId,
          text: `Ordered project question ${index}`,
        });
        status(response, 201);
        ids.push(response.value.question.id);
        await delay(8);
      }
      for (let index = 0; index < 3; index += 1) {
        const response = await createTaskQuestion(writer, task, {
          addressee_id: ownerId,
          text: `Ordered task question ${index}`,
        });
        status(response, 201);
        task = response.value.task;
        ids.push(response.value.question.id);
        await delay(8);
      }
      const projectPage = listValue(
        await request(
          owner,
          'GET',
          projectQuestionsPath(project.id, { limit: 100 }),
        ),
        'questions',
        'questionSchema',
      );
      const visible = projectPage.questions.filter((item) =>
        ids.includes(item.id),
      );
      assert.deepEqual(
        visible.map((item) => item.id),
        [...ids].reverse(),
        'Project list must include task and project questions newest-first',
      );
      const taskPage = listValue(
        await request(owner, 'GET', taskQuestionsPath(task.id, { limit: 100 })),
        'questions',
        'questionSchema',
      );
      assert.deepEqual(
        taskPage.questions.map((item) => item.id),
        ids.slice(5).reverse(),
        'Task list must restrict reads to the actual task',
      );
      const ownerAddressed = listValue(
        await request(
          owner,
          'GET',
          projectQuestionsPath(project.id, { addressee_id: 'me', limit: 100 }),
        ),
        'questions',
        'questionSchema',
      );
      assert.ok(ownerAddressed.questions.length > 0);
      assert.ok(
        ownerAddressed.questions.every((item) => item.addressee_id === ownerId),
      );
      const writerRequested = listValue(
        await request(
          writer,
          'GET',
          projectQuestionsPath(project.id, { requester_id: 'me', limit: 100 }),
        ),
        'questions',
        'questionSchema',
      );
      assert.ok(
        writerRequested.questions.every(
          (item) => item.requester_id === writer.principalId,
        ),
      );
      error(
        await request(
          owner,
          'GET',
          projectQuestionsPath(project.id, { limit: 0 }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          owner,
          'GET',
          projectQuestionsPath(project.id, { limit: 101 }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          owner,
          'GET',
          projectQuestionsPath(project.id, { state: 'blocked' }),
        ),
        400,
        'validation_failed',
      );
      const filteredProject = await makeProject('filtered question pagination');
      const opened = [];
      for (let index = 0; index < 3; index += 1) {
        const response = await createProjectQuestion(
          owner,
          filteredProject.id,
          {
            addressee_id: writer.principalId,
            text: `Filtered open ${index}`,
          },
        );
        status(response, 201);
        opened.push(response.value.question.id);
        const excluded = questionEnvelope(
          await createProjectQuestion(owner, filteredProject.id, {
            addressee_id: writer.principalId,
            text: `Excluded answered ${index}`,
          }),
          201,
        );
        questionEnvelope(
          await answerQuestion(writer, excluded.question, {
            answer: 'Answered before filtered pagination',
          }),
        );
        await delay(8);
      }
      let cursor = null;
      const collected = [];
      do {
        const page = listValue(
          await request(
            owner,
            'GET',
            projectQuestionsPath(filteredProject.id, {
              state: 'open',
              limit: 2,
              ...(cursor ? { cursor } : {}),
            }),
          ),
          'questions',
          'questionSchema',
        );
        collected.push(...page.questions.map((item) => item.id));
        cursor = page.next_cursor;
        assert.ok(
          collected.length <= 25,
          'Cursor pagination must stay bounded',
        );
      } while (cursor);
      assert.deepEqual(
        collected,
        [...opened].reverse(),
        'Filtering happens before ordering and limit',
      );
      status(
        await request(reader, 'GET', projectQuestionsPath(project.id)),
        200,
      );
      error(
        await request(outsider, 'GET', projectQuestionsPath(project.id)),
        404,
        'not_found',
      );
      error(
        await request(foreignAgent, 'GET', projectQuestionsPath(project.id)),
        404,
        'not_found',
      );
      error(
        await request(outsider, 'GET', taskQuestionsPath(task.id)),
        404,
        'not_found',
      );
    },
  );

  await check(
    'explicit choices create monotonic durable answer revisions with append-only history',
    async () => {
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const created = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Target audience?',
          choices: ['Developers', 'Founders'],
        }),
        201,
      );
      const question = created.question;
      const taskBefore = (await getTask(task)).version;
      assert.equal(question.answer_revision, 0);
      assert.equal(question.current_answer, null);
      const answered = questionEnvelope(
        await answerQuestion(writer, question, { choice: 1 }),
      );
      assert.equal(answered.question.state, 'answered');
      assert.ok(answered.question.answer_revision >= 1);
      assert.equal(answered.question.version, question.version + 1);
      assert.equal(answered.question.current_answer.choice, 1);
      assert.equal(answered.question.current_answer.choice_text, 'Founders');
      assert.equal(answered.question.current_answer.answer, '');
      assert.ok(
        answered.question.current_answer.question_version <=
          answered.question.version,
      );
      assert.equal(
        (await getTask(task)).version,
        taskBefore + 1,
        'A task-linked answer must bump the task version exactly once',
      );
      error(
        await answerQuestion(
          writer,
          question,
          { answer: 'Stale revision' },
          { version: question.version },
        ),
        409,
        'conflict_stale_version',
      );
      const secondBody = { answer: '  Founders first \u2713\n  ' };
      const revised = questionEnvelope(
        await answerQuestion(writer, answered.question, secondBody),
      );
      assert.ok(
        revised.question.answer_revision > answered.question.answer_revision,
      );
      assert.equal(revised.question.state, 'answered');
      assert.equal(revised.question.current_answer.answer, secondBody.answer);
      assert.equal(revised.question.current_answer.choice, null);
      assert.equal(
        (await getTask(task)).version,
        taskBefore + 2,
        'Each task-linked answer revision bumps the task version once',
      );
      const answers = listValue(
        await request(
          writer,
          'GET',
          `${questionPath(question.id)}/answers?limit=100`,
        ),
        'answers',
        'answerRevisionSchema',
      ).answers;
      assert.deepEqual(
        answers.map((item) => item.revision),
        [...answers.map((item) => item.revision)].sort((a, b) => a - b),
      );
      assert.equal(answers.length, 2);
      const history = listValue(
        await request(
          owner,
          'GET',
          `${questionPath(question.id)}/history?limit=100`,
        ),
        'history',
        'questionHistorySchema',
      ).history;
      assert.deepEqual(
        history.map((item) => item.event),
        ['created', 'answered', 'revised'],
      );
      assert.ok(history.every((item) => item.reason === ''));
      assert.ok(history.every((item) => item.question_version >= 1));
      error(
        await answerQuestion(writer, revised.question, { choice: 2 }),
        400,
        'validation_failed',
      );
      error(
        await answerQuestion(writer, revised.question, { choice: -1 }),
        400,
        'validation_failed',
      );
      error(
        await answerQuestion(writer, revised.question, { choice: 1.5 }),
        400,
        'validation_failed',
      );
      error(
        await answerQuestion(writer, revised.question, {}),
        400,
        'validation_failed',
      );
      error(
        await answerQuestion(writer, revised.question, {
          answer: 'x'.repeat(20_001),
        }),
        400,
        'validation_failed',
      );
      assert.equal((await answersOf(question.id)).length, 2);
    },
  );

  await check(
    'withdraw, reopen and reassign enforce roles, reasons, live tasks and latest-answer durability',
    async () => {
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const question = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Blocking clarification',
          blocking: true,
        }),
        201,
      ).question;
      const versionBefore = question.version;
      const taskBefore = (await getTask(task)).version;
      error(
        await questionAction(secondWriter, question, 'withdraw', {
          reason: 'Not my question',
        }),
        403,
        'forbidden',
      );
      error(
        await questionAction(owner, question, 'withdraw', {}),
        400,
        'validation_failed',
      );
      error(
        await questionAction(owner, question, 'withdraw', { reason: '   ' }),
        400,
        'validation_failed',
      );
      const withdrawn = questionEnvelope(
        await questionAction(owner, question, 'withdraw', {
          reason: 'Answered offline',
        }),
      );
      assert.equal(withdrawn.question.state, 'withdrawn');
      assert.equal(withdrawn.question.version, versionBefore + 1);
      assert.equal(
        (await getTask(task)).version,
        taskBefore + 1,
        'Withdrawing a task-linked question bumps the task version',
      );
      error(
        await answerQuestion(writer, withdrawn.question, {
          answer: 'Withdrawn questions reject answers',
        }),
        409,
        'invalid_transition',
      );
      error(
        await questionAction(owner, withdrawn.question, 'reopen', {}),
        400,
        'validation_failed',
      );
      const reopened = questionEnvelope(
        await questionAction(owner, withdrawn.question, 'reopen', {
          reason: 'Still needed',
        }),
      );
      assert.equal(reopened.question.state, 'open');
      const firstAnswer = questionEnvelope(
        await answerQuestion(writer, reopened.question, {
          answer: 'Latest durable answer',
        }),
      );
      assert.equal(firstAnswer.question.state, 'answered');
      const reanswered = questionEnvelope(
        await answerQuestion(writer, firstAnswer.question, {
          answer: 'Replacement answer',
        }),
      );
      const reopenedFromAnswer = questionEnvelope(
        await questionAction(owner, reanswered.question, 'reopen', {
          reason: 'Restore latest answer',
        }),
      );
      assert.equal(reopenedFromAnswer.question.state, 'open');
      assert.equal(
        reopenedFromAnswer.question.current_answer.answer,
        'Replacement answer',
        'Reopening from answered keeps the latest answer visible',
      );
      assert.equal(
        reopenedFromAnswer.question.answer_revision,
        reanswered.question.answer_revision,
      );
      const withdrawnAgain = questionEnvelope(
        await questionAction(owner, reopenedFromAnswer.question, 'withdraw', {
          reason: 'Wrong thread',
        }),
      );
      assert.equal(withdrawnAgain.question.state, 'withdrawn');
      const reopenedAgain = questionEnvelope(
        await questionAction(owner, withdrawnAgain.question, 'reopen', {
          reason: 'Restored',
        }),
      );
      assert.equal(reopenedAgain.question.state, 'open');
      assert.equal(
        reopenedAgain.question.current_answer.answer,
        'Replacement answer',
        'Reopening keeps the latest answer visible',
      );
      assert.equal(
        reopenedAgain.question.answer_revision,
        reanswered.question.answer_revision,
      );
      error(
        await questionAction(writer, reopenedAgain.question, 'reassign', {
          addressee_id: secondWriter.principalId,
        }),
        400,
        'validation_failed',
      );
      error(
        await questionAction(writer, reopenedAgain.question, 'reassign', {
          addressee_id: secondWriter.principalId,
          reason: 'Not my question',
        }),
        403,
        'forbidden',
      );
      error(
        await questionAction(owner, reopenedAgain.question, 'reassign', {
          addressee_id: secondWriter.principalId,
        }),
        400,
        'validation_failed',
      );
      error(
        await questionAction(owner, reopenedAgain.question, 'reassign', {
          addressee_id: writer.principalId,
          reason: 'Same target',
        }),
        409,
        'invalid_transition',
      );
      error(
        await questionAction(owner, reopenedAgain.question, 'reassign', {
          addressee_id: reader.principalId,
          reason: 'Ineligible target',
        }),
        404,
        'not_found',
      );
      const reassigned = questionEnvelope(
        await questionAction(owner, reopenedAgain.question, 'reassign', {
          addressee_id: secondWriter.principalId,
          reason: 'Better owner',
        }),
      );
      assert.equal(reassigned.question.addressee_id, secondWriter.principalId);
      assert.equal(reassigned.question.state, 'open');
      assert.equal(
        reassigned.question.current_answer.answer,
        'Replacement answer',
        'Reassignment leaves answers untouched',
      );
      error(
        await answerQuestion(writer, reassigned.question, {
          answer: 'Old addressee loses authority',
        }),
        403,
        'forbidden',
      );
      const byNewAddressee = questionEnvelope(
        await answerQuestion(secondWriter, reassigned.question, {
          answer: 'New addressee can answer',
        }),
      );
      assert.equal(byNewAddressee.question.state, 'answered');
    },
  );

  await check(
    'current question authority is rechecked before idempotency replay after reassignment',
    async () => {
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const question = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Authority replay probe',
        }),
        201,
      ).question;
      const idem = key();
      const body = { answer: 'First writer answer' };
      const first = questionEnvelope(
        await answerQuestion(writer, question, body, { idem }),
      );
      assert.equal(first.question.current_answer.answer, body.answer);
      const reassigned = questionEnvelope(
        await questionAction(owner, first.question, 'reassign', {
          addressee_id: secondWriter.principalId,
          reason: 'Move authority',
        }),
      );
      const before = await questionState(question.id);
      error(
        await answerQuestion(writer, question, body, {
          idem,
          version: question.version,
        }),
        403,
        'forbidden',
      );
      assert.equal(
        await questionState(question.id),
        before,
        'A stale-authority replay must not mutate revisions or history',
      );
      const second = questionEnvelope(
        await answerQuestion(secondWriter, reassigned.question, {
          answer: 'New authority answer',
        }),
      );
      assert.equal(
        second.question.answer_revision,
        first.question.answer_revision + 1,
      );
    },
  );

  await check(
    'two independent blockers gate ready, claim, completion and recovery until both are resolved',
    async () => {
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const first = questionEnvelope(
        await createTaskQuestion(writer, task, {
          addressee_id: ownerId,
          text: 'First blocker',
          blocking: true,
        }),
        201,
      ).question;
      const second = questionEnvelope(
        await createTaskQuestion(writer, await getTask(task), {
          addressee_id: ownerId,
          text: 'Second blocker',
          blocking: true,
        }),
        201,
      ).question;
      const ready = parseSchema(
        'readyTaskResponseSchema',
        (await request(writer, 'GET', readyPath(project.id))).value,
      );
      assert.equal(
        ready.tasks.some((item) => item.id === task.id),
        false,
        'A blocked task is not ready',
      );
      const bothBlocked = await getTask(task);
      assert.equal(bothBlocked.blocking_question_count, 2);
      error(
        await invoke(writer, bothBlocked, 'claim', {}),
        409,
        'blocked_question',
      );
      const quickTask = await createTask(project.id);
      const quickBlocked = questionEnvelope(
        await createTaskQuestion(writer, quickTask, {
          addressee_id: ownerId,
          text: 'Human quick completion blocker',
          blocking: true,
        }),
        201,
      ).task;
      error(
        await invoke(owner, quickBlocked, 'complete', { mode: 'quick' }),
        409,
        'blocked_question',
      );
      error(
        await invoke(owner, bothBlocked, 'recover', {
          action: 'start',
          generation: null,
          reason: 'Owner cannot bypass blockers',
        }),
        409,
        'blocked_question',
      );
      error(
        await invoke(owner, bothBlocked, 'recover', {
          action: 'complete',
          generation: null,
          reason: 'Owner cannot bypass blockers',
          result: 'Denied',
        }),
        409,
        'blocked_question',
      );
      const afterFirst = questionEnvelope(
        await answerQuestion(owner, first, { answer: 'First resolved' }),
      );
      assert.equal(afterFirst.question.state, 'answered');
      assert.equal((await getTask(task)).blocking_question_count, 1);
      error(
        await invoke(writer, afterFirst.task, 'claim', {}),
        409,
        'blocked_question',
        'Resolving one blocker leaves the other effective',
      );
      const afterSecond = questionEnvelope(
        await answerQuestion(owner, second, { answer: 'Second resolved' }),
      );
      assert.equal(afterSecond.question.state, 'answered');
      assert.equal((await getTask(task)).blocking_question_count, 0);
      const readyAfter = parseSchema(
        'readyTaskResponseSchema',
        (await request(writer, 'GET', readyPath(project.id))).value,
      );
      assert.equal(
        readyAfter.tasks.some((item) => item.id === task.id),
        true,
        'The task becomes ready only after both blockers resolve',
      );
      const claimed = await claim(writer, afterSecond.task);
      const done = await complete(writer, claimed, 'Both resolved');
      assert.equal(done.lifecycle, 'done');
      assert.equal(done.completion.result, 'Both resolved');
    },
  );

  await check(
    'ready eligibility filters blockers before ordering and limit across pages',
    async () => {
      const project = projects.ready;
      const eligible = [];
      const blocked = [];
      for (let index = 0; index < 8; index += 1) {
        const blockedTask = await createTask(project.id, {
          assignee_id: null,
          pull_enabled: true,
        });
        blocked.push(blockedTask.id);
        await createTaskQuestion(writer, blockedTask, {
          addressee_id: ownerId,
          text: `Blocked ${index}`,
          blocking: true,
        });
        const freeTask = await createTask(project.id, {
          assignee_id: null,
          pull_enabled: true,
        });
        eligible.push(freeTask.id);
      }
      const seen = [];
      let cursor = null;
      do {
        const response = await request(
          writer,
          'GET',
          readyPath(project.id, { limit: 3, ...(cursor ? { cursor } : {}) }),
        );
        const page = parseSchema('readyTaskResponseSchema', response.value);
        assert.equal(page.scope, 'eligible_flat_leaf');
        assert.ok(page.tasks.length <= 3);
        assert.ok(
          page.tasks.every((item) => eligible.includes(item.id)),
          'Blocked tasks must never appear, even across pages',
        );
        seen.push(...page.tasks.map((item) => item.id));
        cursor = page.next_cursor;
        assert.ok(seen.length <= 8);
      } while (cursor);
      assert.equal(seen.length, 8);
      assert.deepEqual([...seen].sort(), [...eligible].sort());
      assert.equal(blocked.length, 8);
    },
  );

  await check(
    'paused projects keep question, answer, result, handoff and release workflows while starts and completions fail',
    async () => {
      const project = projects.paused;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const claimed = await claim(writer, task);
      const question = questionEnvelope(
        await createTaskQuestion(writer, claimed, {
          addressee_id: ownerId,
          text: 'Paused clarification',
          blocking: false,
        }),
        201,
      ).question;
      await setProjectStatus(project.id, 'paused');
      const answered = questionEnvelope(
        await answerQuestion(owner, question, {
          answer: 'Paused answer allowed',
        }),
      );
      assert.equal(answered.question.state, 'answered');
      const result = progressEnvelope(
        await request(writer, 'POST', `${taskPath(claimed.id)}/results`, {
          body: {
            generation: claimed.active_claim.generation,
            result: 'Paused progress',
          },
          version: answered.task.version,
          idem: key(),
        }),
      );
      assert.equal(result.progress.kind, 'result');
      assert.equal(result.progress.note, 'Paused progress');
      assert.equal(result.task.version, answered.task.version + 1);
      const handed = handoffEnvelope(
        await request(writer, 'POST', `${taskPath(claimed.id)}/handoff`, {
          body: {
            generation: claimed.active_claim.generation,
            note: 'Paused handoff',
            release: false,
          },
          version: result.task.version,
          idem: key(),
        }),
      );
      assert.equal(handed.progress.released, false);
      assert.equal(
        handed.task.active_claim.generation,
        claimed.active_claim.generation,
      );
      assert.equal(handed.task.version, result.task.version + 1);
      const fresh = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      error(await invoke(writer, fresh, 'claim', {}), 409, 'project_paused');
      error(
        await invoke(owner, fresh, 'complete', { mode: 'quick' }),
        409,
        'project_paused',
      );
      error(
        await invoke(owner, handed.task, 'recover', {
          action: 'complete',
          generation: handed.task.active_claim.generation,
          reason: 'Paused completion denied',
          result: 'Denied',
        }),
        409,
        'project_paused',
      );
      const released = await recover(
        handed.task,
        'release',
        handed.task.active_claim.generation,
        'Paused release allowed',
      );
      assert.equal(released.active_claim, null);
      await setProjectStatus(project.id, 'active');
    },
  );

  await check(
    'archived projects reject new writes while same-intent historical replays stay mutation-free',
    async () => {
      const project = projects.archived;
      const task = await createTask(project.id);
      const idem = key();
      const body = {
        addressee_id: writer.principalId,
        text: 'Archived replay probe',
      };
      const first = questionEnvelope(
        await request(owner, 'POST', `/projects/${project.id}/questions`, {
          body,
          idem,
        }),
        201,
      );
      const before = await questionState(first.question.id);
      await setProjectStatus(project.id, 'archived');
      error(
        await createProjectQuestion(owner, project.id, {
          addressee_id: writer.principalId,
          text: 'New archived write',
        }),
        409,
        'project_archived',
      );
      error(
        await answerQuestion(owner, first.question, {
          answer: 'Archived answer denied',
        }),
        409,
        'project_archived',
      );
      error(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Archived task question',
        }),
        409,
        'project_archived',
      );
      const replay = await request(
        owner,
        'POST',
        `/projects/${project.id}/questions`,
        { body, idem },
      );
      status(replay, 201);
      assert.equal(replay.headers.get('idempotency-replayed'), 'true');
      assert.deepEqual(replay.value, first);
      assert.equal(await questionState(first.question.id), before);
      assert.equal(
        (await request(owner, 'GET', questionPath(first.question.id))).status,
        200,
      );
      await setProjectStatus(project.id, 'active');
    },
  );

  await check(
    'terminal and trashed tasks reject new blockers while preserving question reads and answers',
    async () => {
      const project = projects.terminal;
      const done = await createTask(project.id);
      const completed = await taskValue(
        await request(owner, 'POST', `${taskPath(done.id)}/complete`, {
          body: { mode: 'quick', result: 'Terminal evidence' },
          version: done.version,
          idem: key(),
        }),
      );
      error(
        await createTaskQuestion(owner, completed, {
          addressee_id: writer.principalId,
          text: 'Terminal blocker',
          blocking: true,
        }),
        409,
        'invalid_transition',
      );
      const informational = questionEnvelope(
        await createTaskQuestion(owner, completed, {
          addressee_id: writer.principalId,
          text: 'Terminal information',
          blocking: false,
        }),
        201,
      );
      assert.equal(informational.question.task_id, completed.id);
      const cancelled = await createTask(project.id);
      await fixtureProject(project.id, (client) =>
        client.query("UPDATE tasks SET lifecycle='cancelled' WHERE id=$1", [
          cancelled.id,
        ]),
      );
      error(
        await createTaskQuestion(owner, cancelled, {
          addressee_id: writer.principalId,
          text: 'Cancelled blocker',
          blocking: true,
        }),
        409,
        'invalid_transition',
      );
      const live = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const blocking = questionEnvelope(
        await createTaskQuestion(owner, live, {
          addressee_id: writer.principalId,
          text: 'Trash probe blocker',
          blocking: true,
        }),
        201,
      ).question;
      const beforeTrash = await getTask(live);
      const trashed = taskValue(
        await request(owner, 'DELETE', taskPath(live.id), {
          version: beforeTrash.version,
          idem: key(),
        }),
      );
      assert.ok(trashed.trashed_at);
      status(await request(owner, 'GET', questionPath(blocking.id)), 200);
      const answered = questionEnvelope(
        await answerQuestion(writer, blocking, {
          answer: 'Answer survives trash',
        }),
      );
      assert.equal(answered.question.state, 'answered');
      error(
        await createTaskQuestion(owner, answered.task, {
          addressee_id: writer.principalId,
          text: 'Trashed task question',
        }),
        409,
        'task_trashed',
      );
      error(
        await questionAction(owner, answered.question, 'reopen', {
          reason: 'Must reject trash',
        }),
        409,
        'task_trashed',
      );
    },
  );

  await check(
    'malformed same-scope time cursors are rejected without mutating records',
    async () => {
      const project = projects.shared;
      for (let index = 0; index < 3; index += 1) {
        const response = await createProjectQuestion(owner, project.id, {
          addressee_id: writer.principalId,
          text: `Cursor probe ${index}`,
        });
        status(response, 201);
        await delay(8);
      }
      const query = { limit: 2, state: 'open' };
      const firstPage = listValue(
        await request(owner, 'GET', projectQuestionsPath(project.id, query)),
        'questions',
        'questionSchema',
      );
      assert.ok(firstPage.next_cursor);
      const decoded = JSON.parse(
        Buffer.from(firstPage.next_cursor, 'base64url').toString('utf8'),
      );
      assert.equal(typeof decoded.f, 'string');
      assert.equal(typeof decoded.id, 'string');
      const countsBefore = await tableCounts();
      const questionsBefore = JSON.stringify(
        await rows('SELECT * FROM public.questions ORDER BY id'),
      );
      for (const at of [
        '2026-02-30T00:00:00.000000Z',
        '0000-01-01T00:00:00.000000Z',
      ]) {
        const cursor = Buffer.from(
          JSON.stringify({ f: decoded.f, at, id: decoded.id }),
        ).toString('base64url');
        error(
          await request(
            owner,
            'GET',
            projectQuestionsPath(project.id, { ...query, cursor }),
          ),
          400,
          'validation_failed',
        );
      }
      assert.deepEqual(await tableCounts(), countsBefore);
      assert.equal(
        JSON.stringify(
          await rows('SELECT * FROM public.questions ORDER BY id'),
        ),
        questionsBefore,
      );
      const progressTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const progressClaim = await claim(writer, progressTask);
      for (let index = 0; index < 2; index += 1) {
        progressEnvelope(
          await request(
            writer,
            'POST',
            `${taskPath(progressTask.id)}/results`,
            {
              body: {
                generation: progressClaim.active_claim.generation,
                result: `Cursor progress ${index}`,
              },
              version: progressClaim.version + index,
              idem: key(),
            },
          ),
        );
      }
      const progressPage = listValue(
        await request(
          writer,
          'GET',
          `${taskPath(progressTask.id)}/progress?limit=1`,
        ),
        'progress',
        'taskProgressSchema',
      );
      assert.ok(progressPage.next_cursor);
      const progressCursor = JSON.parse(
        Buffer.from(progressPage.next_cursor, 'base64url').toString('utf8'),
      );
      const badProgressCursor = Buffer.from(
        JSON.stringify({
          f: progressCursor.f,
          at: '2026-02-30T00:00:00.000000Z',
          id: progressCursor.id,
        }),
      ).toString('base64url');
      error(
        await request(
          writer,
          'GET',
          `${taskPath(progressTask.id)}/progress?limit=1&cursor=${badProgressCursor}`,
        ),
        400,
        'validation_failed',
      );
    },
  );

  await check(
    'task results require the current claim generation and task version while blockers do not',
    async () => {
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const claimed = await claim(writer, task);
      const generation = claimed.active_claim.generation;
      error(
        await invoke(writer, claimed, 'results', {
          generation: randomUUID(),
          result: 'Stale generation',
        }),
        409,
        'claim_invalid_generation',
      );
      error(
        await invoke(secondWriter, claimed, 'results', {
          generation,
          result: 'Foreign generation',
        }),
        409,
        'claim_invalid_generation',
      );
      error(
        await invoke(
          writer,
          claimed,
          'results',
          { generation, result: 'Stale version' },
          { version: claimed.version - 1 },
        ),
        409,
        'conflict_stale_version',
      );
      error(
        await invoke(writer, claimed, 'results', {
          generation,
          result: '   ',
        }),
        400,
        'validation_failed',
      );
      const first = progressEnvelope(
        await invoke(writer, claimed, 'results', {
          generation,
          result: 'First progress',
        }),
      );
      assert.equal(first.progress.kind, 'result');
      assert.equal(first.progress.note, 'First progress');
      assert.equal(first.progress.question_id, null);
      assert.equal(first.progress.released, false);
      assert.equal(first.task.version, claimed.version + 1);
      assert.equal(
        first.task.active_claim.generation,
        generation,
        'Results must not invalidate the retained claim',
      );
      const second = progressEnvelope(
        await invoke(writer, first.task, 'results', {
          generation,
          result: 'Second progress',
        }),
      );
      assert.equal(second.task.version, claimed.version + 2);
      const blocked = questionEnvelope(
        await createTaskQuestion(writer, second.task, {
          addressee_id: ownerId,
          text: 'Results while blocked',
          blocking: true,
        }),
        201,
      );
      assert.equal(blocked.task.blocking_question_count, 1);
      const whileBlocked = progressEnvelope(
        await invoke(writer, blocked.task, 'results', {
          generation,
          result: 'Allowed while blocked',
        }),
      );
      assert.equal(whileBlocked.progress.note, 'Allowed while blocked');
      error(
        await invoke(writer, whileBlocked.task, 'complete', {
          mode: 'claimed',
          generation,
          result: 'Blocked completion',
        }),
        409,
        'blocked_question',
      );
      const released = await release(writer, whileBlocked.task);
      assert.equal(released.active_claim, null);
      error(
        await invoke(writer, released, 'results', {
          generation,
          result: 'After release',
        }),
        409,
        'claim_invalid_generation',
      );
      const done = await createTask(project.id);
      const completed = await taskValue(
        await invoke(owner, done, 'complete', {
          mode: 'quick',
          result: 'Terminal',
        }),
      );
      error(
        await invoke(writer, completed, 'results', {
          generation: randomUUID(),
          result: 'After completion',
        }),
        409,
        'claim_invalid_generation',
      );
    },
  );

  await check(
    'handoffs validate generation, version, intent and release semantics atomically',
    async () => {
      const project = projects.shared;
      const unclaimed = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      error(
        await invoke(writer, unclaimed, 'handoff', {
          generation: randomUUID(),
          note: 'Unclaimed handoff',
        }),
        409,
        'claim_invalid_generation',
      );
      const claimed = await claim(writer, unclaimed);
      const generation = claimed.active_claim.generation;
      error(
        await invoke(writer, claimed, 'handoff', {}),
        400,
        'validation_failed',
      );
      error(
        await invoke(
          writer,
          claimed,
          'handoff',
          { generation, note: 'Stale version' },
          { version: claimed.version - 1 },
        ),
        409,
        'conflict_stale_version',
      );
      error(
        await invoke(writer, claimed, 'handoff', {
          generation: randomUUID(),
          note: 'Stale generation',
        }),
        409,
        'claim_invalid_generation',
      );
      error(
        await invoke(secondWriter, claimed, 'handoff', {
          generation,
          note: 'Foreign generation',
        }),
        409,
        'claim_invalid_generation',
      );
      const released = handoffEnvelope(
        await invoke(writer, claimed, 'handoff', {
          generation,
          note: 'Release evidence',
        }),
      );
      assert.equal(released.task.version, claimed.version + 1);
      assert.equal(released.task.active_claim, null);
      assert.equal(released.task.lifecycle, 'in_progress');
      assert.equal(released.task.assignee_id, writer.principalId);
      assert.equal(released.progress.kind, 'handoff');
      assert.equal(released.progress.released, true);
      assert.equal(released.progress.question_id, null);
      assert.equal(released.progress.generation, generation);
      const questionTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const questionClaim = await claim(writer, questionTask);
      const withQuestion = handoffEnvelope(
        await invoke(writer, questionClaim, 'handoff', {
          generation: questionClaim.active_claim.generation,
          note: 'Question handoff',
          release: false,
          question: {
            addressee_id: ownerId,
            text: 'Owner input required',
            blocking: true,
          },
        }),
      );
      assert.equal(withQuestion.task.version, questionClaim.version + 1);
      assert.equal(
        withQuestion.task.active_claim.generation,
        questionClaim.active_claim.generation,
      );
      assert.equal(withQuestion.task.blocking_question_count, 1);
      assert.equal(withQuestion.progress.released, false);
      assert.ok(withQuestion.progress.question_id);
      assert.equal(withQuestion.question.version, 1);
      assert.equal(withQuestion.question.addressee_id, ownerId);
      assert.equal(withQuestion.question.blocking, true);
    },
  );

  await check(
    'atomic handoff question loop preserves assignment and releases only the requested generation',
    async () => {
      const project = projects.shared;
      const firstTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const firstClaim = await claim(writer, firstTask);
      const generation = firstClaim.active_claim.generation;
      const handed = handoffEnvelope(
        await invoke(writer, firstClaim, 'handoff', {
          generation,
          note: 'Blocking handoff question',
          release: false,
          question: {
            addressee_id: ownerId,
            text: 'Answer to unblock',
            blocking: true,
          },
        }),
      );
      assert.equal(handed.task.version, firstClaim.version + 1);
      assert.equal(handed.task.active_claim.generation, generation);
      assert.equal(handed.task.blocking_question_count, 1);
      const answered = questionEnvelope(
        await answerQuestion(owner, handed.question, {
          answer: 'Resolved',
        }),
      );
      assert.equal(answered.question.state, 'answered');
      assert.equal(
        answered.task.blocking_question_count,
        0,
        'Answering clears only the attached blocker',
      );
      error(
        await invoke(
          writer,
          answered.task,
          'complete',
          {
            mode: 'claimed',
            generation,
            result: 'Stale version completion',
          },
          { version: handed.task.version },
        ),
        409,
        'conflict_stale_version',
        'A stale expected version fails before any fresh reload',
      );
      const completed = taskValue(
        await invoke(writer, answered.task, 'complete', {
          mode: 'claimed',
          generation,
          result: 'Retained generation completion',
        }),
      );
      assert.equal(
        completed.lifecycle,
        'done',
        'Answering a question must not invalidate the retained claim generation',
      );
      const secondTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const secondClaim = await claim(writer, secondTask);
      const secondGeneration = secondClaim.active_claim.generation;
      error(
        await invoke(
          writer,
          secondClaim,
          'handoff',
          { generation: secondGeneration, note: 'Stale release' },
          { version: secondClaim.version - 1 },
        ),
        409,
        'conflict_stale_version',
      );
      const released = handoffEnvelope(
        await invoke(writer, secondClaim, 'handoff', {
          generation: secondGeneration,
          note: 'Requested release',
        }),
      );
      assert.equal(released.task.active_claim, null);
      assert.equal(released.progress.released, true);
      error(
        await invoke(writer, released.task, 'results', {
          generation: secondGeneration,
          result: 'Old generation after release',
        }),
        409,
        'claim_invalid_generation',
      );
      const thirdTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const thirdClaim = await claim(writer, thirdTask);
      const thirdGeneration = thirdClaim.active_claim.generation;
      const recovered = await recover(
        thirdClaim,
        'release',
        thirdGeneration,
        'Owner recovery releases the claim',
      );
      assert.equal(recovered.active_claim, null);
      error(
        await invoke(writer, recovered, 'results', {
          generation: thirdGeneration,
          result: 'Old generation after recovery',
        }),
        409,
        'claim_invalid_generation',
      );
    },
  );

  await check(
    'question writes replay exact intents, reject changed intent and honour the 24-hour ledger window',
    async () => {
      const project = projects.shared;
      const idem = key();
      const body = {
        addressee_id: writer.principalId,
        text: 'Idempotent project question',
      };
      const first = questionEnvelope(
        await createProjectQuestion(owner, project.id, body, { idem }),
        201,
      );
      const before = await questionState(first.question.id);
      const replay = await request(
        owner,
        'POST',
        projectQuestionsPath(project.id),
        { body, idem },
      );
      status(replay, 201);
      assert.equal(replay.headers.get('idempotency-replayed'), 'true');
      assert.deepEqual(replay.value, first);
      assert.equal(await questionState(first.question.id), before);
      const replayCount = await count(
        'SELECT count(*) FROM public.questions WHERE project_id=$1 AND text=$2',
        [project.id, body.text],
      );
      assert.equal(replayCount, 1);
      error(
        await request(owner, 'POST', projectQuestionsPath(project.id), {
          body: { ...body, text: 'Changed intent' },
          idem,
        }),
        409,
        'idempotency_conflict',
      );
      const record = (
        await pool.query(
          `SELECT expires_at FROM public.idempotency_records
            WHERE principal_id=$1 AND operation='question.create_project' AND key_hash=$2`,
          [ownerId, hash(idem)],
        )
      ).rows[0];
      assert.ok(record);
      const ttl = (record.expires_at.getTime() - Date.now()) / 1000;
      assert.ok(ttl > 86_398 && ttl <= 86_402);
      await pool.query(
        `UPDATE public.idempotency_records SET expires_at=clock_timestamp()-interval '1 second'
          WHERE principal_id=$1 AND operation='question.create_project' AND key_hash=$2`,
        [ownerId, hash(idem)],
      );
      const afterExpiry = questionEnvelope(
        await request(owner, 'POST', projectQuestionsPath(project.id), {
          body,
          idem,
        }),
        201,
      );
      assert.notEqual(afterExpiry.question.id, first.question.id);
      const historicalBody = {
        addressee_id: ownerId,
        text: 'Historical replay probe',
      };
      const historicalIdem = key();
      const historical = questionEnvelope(
        await request(writer, 'POST', projectQuestionsPath(project.id), {
          body: historicalBody,
          idem: historicalIdem,
        }),
        201,
      );
      const changed = questionEnvelope(
        await answerQuestion(owner, historical.question, {
          answer: 'Changed state',
        }),
      );
      assert.equal(changed.question.state, 'answered');
      const historicalBefore = await questionState(historical.question.id);
      const historicalReplay = await request(
        writer,
        'POST',
        projectQuestionsPath(project.id),
        { body: historicalBody, idem: historicalIdem },
      );
      status(historicalReplay, 201);
      assert.equal(
        historicalReplay.headers.get('idempotency-replayed'),
        'true',
      );
      assert.deepEqual(historicalReplay.value, historical);
      assert.equal(
        await questionState(historical.question.id),
        historicalBefore,
        'Historical replay must not mutate answered state',
      );
      const answerIdem = key();
      const answerTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const answerQuestionRow = questionEnvelope(
        await createTaskQuestion(owner, answerTask, {
          addressee_id: writer.principalId,
          text: 'Answer idempotency probe',
        }),
        201,
      ).question;
      const answerBody = { answer: 'Durable answer' };
      const answerFirst = questionEnvelope(
        await request(
          writer,
          'POST',
          `${questionPath(answerQuestionRow.id)}/answers`,
          {
            body: answerBody,
            version: answerQuestionRow.version,
            idem: answerIdem,
          },
        ),
      );
      const answerReplay = await request(
        writer,
        'POST',
        `${questionPath(answerQuestionRow.id)}/answers`,
        {
          body: answerBody,
          version: answerQuestionRow.version,
          idem: answerIdem,
        },
      );
      status(answerReplay, 200);
      assert.equal(answerReplay.headers.get('idempotency-replayed'), 'true');
      assert.deepEqual(answerReplay.value, answerFirst);
      assert.equal((await answersOf(answerQuestionRow.id)).length, 1);
    },
  );

  await check(
    'credential expiry, disabled principals, roles and workspace boundaries gate every question path',
    async () => {
      const project = projects.shared;
      error(
        await createProjectQuestion(reader, project.id, {
          addressee_id: ownerId,
          text: 'Reader write probe',
        }),
        403,
        'forbidden',
      );
      error(
        await createProjectQuestion(outsider, project.id, {
          addressee_id: ownerId,
          text: 'Outsider write probe',
        }),
        404,
        'not_found',
      );
      error(
        await request(foreignAgent, 'GET', projectQuestionsPath(project.id)),
        404,
        'not_found',
      );
      error(
        await request(foreignAgent, 'POST', projectQuestionsPath(project.id), {
          body: { addressee_id: ownerId, text: 'Foreign write probe' },
        }),
        404,
        'not_found',
      );
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const question = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Authority probe',
        }),
        201,
      ).question;
      error(
        await answerQuestion(reader, question, { answer: 'Reader answer' }),
        403,
        'forbidden',
      );
      error(
        await answerQuestion(secondWriter, question, {
          answer: 'Second writer answer',
        }),
        403,
        'forbidden',
      );
      error(
        await questionAction(secondWriter, question, 'withdraw', {
          reason: 'Second writer withdraw',
        }),
        403,
        'forbidden',
      );
      error(
        await questionAction(reader, question, 'reopen', {
          reason: 'Reader reopen',
        }),
        403,
        'forbidden',
      );
      error(
        await request(foreignAgent, 'GET', questionPath(question.id)),
        404,
        'not_found',
      );
      error(
        await request(
          foreignAgent,
          'POST',
          `${questionPath(question.id)}/answers`,
          { body: { answer: 'Foreign answer' }, version: question.version },
        ),
        404,
        'not_found',
      );
      await pool.query(
        "UPDATE auth_accounts SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [secondWriter.tokenId],
      );
      error(
        await request(secondWriter, 'GET', questionPath(question.id)),
        401,
        'unauthenticated',
      );
      await pool.query(
        "UPDATE auth_accounts SET expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1",
        [secondWriter.tokenId],
      );
      await pool.query("UPDATE principals SET status='disabled' WHERE id=$1", [
        reader.principalId,
      ]);
      error(
        await request(reader, 'GET', questionPath(question.id)),
        401,
        'unauthenticated',
      );
      await pool.query("UPDATE principals SET status='active' WHERE id=$1", [
        reader.principalId,
      ]);
      const revokeQuestion = questionEnvelope(
        await createTaskQuestion(owner, await getTask(task), {
          addressee_id: secondWriter.principalId,
          text: 'Revocation probe',
        }),
        201,
      ).question;
      const revokeIdem = key();
      const revokeBody = { answer: 'Revocable answer' };
      questionEnvelope(
        await request(
          secondWriter,
          'POST',
          `${questionPath(revokeQuestion.id)}/answers`,
          {
            body: revokeBody,
            version: revokeQuestion.version,
            idem: revokeIdem,
          },
        ),
      );
      const revokeBefore = await questionState(revokeQuestion.id);
      await db.revokeAgentToken(pool, secondWriter.tokenId);
      error(
        await request(
          secondWriter,
          'POST',
          `${questionPath(revokeQuestion.id)}/answers`,
          {
            body: revokeBody,
            version: revokeQuestion.version,
            idem: revokeIdem,
          },
        ),
        401,
        'unauthenticated',
      );
      assert.equal(await questionState(revokeQuestion.id), revokeBefore);
    },
  );

  await check(
    'failed question, answer and handoff writes roll back without partial records or ledger entries',
    async () => {
      const project = projects.rollback;
      const counts = await tableCounts();
      const idem = key();
      const body = { addressee_id: ownerId, text: 'Rollback create probe' };
      await injectInsertFailure(
        'notification_deliveries',
        'rollback_delivery_gate',
      );
      error(
        await request(writer, 'POST', projectQuestionsPath(project.id), {
          body,
          idem,
        }),
        503,
        'service_unavailable',
      );
      await removeInsertFailure(
        'notification_deliveries',
        'rollback_delivery_gate',
      );
      assert.deepEqual(await tableCounts(), counts);
      assert.equal(
        await count(
          'SELECT count(*) FROM public.idempotency_records WHERE principal_id=$1 AND key_hash=$2',
          [writer.principalId, hash(idem)],
        ),
        0,
      );
      const replayed = questionEnvelope(
        await request(writer, 'POST', projectQuestionsPath(project.id), {
          body,
          idem,
        }),
        201,
      );
      assert.equal(replayed.question.text, body.text);
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const answerProbe = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Answer rollback probe',
        }),
        201,
      ).question;
      const answerBefore = await questionState(answerProbe.id);
      const taskBefore = await getTask(task);
      await injectInsertFailure('activity_log', 'rollback_activity_gate');
      error(
        await answerQuestion(writer, answerProbe, { answer: 'Rolled back' }),
        503,
        'service_unavailable',
      );
      await removeInsertFailure('activity_log', 'rollback_activity_gate');
      assert.equal(await questionState(answerProbe.id), answerBefore);
      assert.equal((await getTask(task)).version, taskBefore.version);
      const retriedAnswer = questionEnvelope(
        await answerQuestion(writer, answerProbe, { answer: 'Retried answer' }),
      );
      assert.equal(retriedAnswer.question.answer_revision, 1);
      const handoffTask = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const handoffClaim = await claim(writer, handoffTask);
      const handoffBefore = await getTask(handoffTask);
      const progressBefore = await progressOf(handoffTask.id);
      const questionsBefore = await questionsOf(handoffTask.id);
      await injectInsertFailure(
        'notification_deliveries',
        'rollback_handoff_gate',
      );
      error(
        await invoke(writer, handoffClaim, 'handoff', {
          generation: handoffClaim.active_claim.generation,
          note: 'Rollback handoff',
          question: {
            addressee_id: ownerId,
            text: 'Rollback handoff question',
            blocking: true,
          },
        }),
        503,
        'service_unavailable',
      );
      await removeInsertFailure(
        'notification_deliveries',
        'rollback_handoff_gate',
      );
      assert.equal((await getTask(handoffTask)).version, handoffBefore.version);
      assert.equal(
        (await getTask(handoffTask)).active_claim.generation,
        handoffClaim.active_claim.generation,
      );
      assert.deepEqual(await progressOf(handoffTask.id), progressBefore);
      assert.deepEqual(await questionsOf(handoffTask.id), questionsBefore);
      const retriedHandoff = handoffEnvelope(
        await invoke(writer, handoffClaim, 'handoff', {
          generation: handoffClaim.active_claim.generation,
          note: 'Retried handoff',
          question: {
            addressee_id: ownerId,
            text: 'Retried handoff question',
            blocking: true,
          },
        }),
      );
      assert.equal(retriedHandoff.progress.kind, 'handoff');
    },
  );

  await check(
    'concurrent identical and conflicting question writes converge to one durable state',
    async () => {
      const project = projects.race;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const question = questionEnvelope(
        await createTaskQuestion(owner, task, {
          addressee_id: writer.principalId,
          text: 'Race answer probe',
        }),
        201,
      ).question;
      const taskVersion = (await getTask(task)).version;
      const idem = key();
      const body = { answer: 'Concurrent answer' };
      const [first, second] = await Promise.all([
        request(writer, 'POST', `${questionPath(question.id)}/answers`, {
          body,
          version: question.version,
          idem,
        }),
        request(writer, 'POST', `${questionPath(question.id)}/answers`, {
          body,
          version: question.version,
          idem,
        }),
      ]);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.equal(
        [first, second].filter(
          (response) => response.headers.get('idempotency-replayed') === 'true',
        ).length,
        1,
      );
      assert.equal((await answersOf(question.id)).length, 1);
      assert.equal(
        (await historyOf(question.id)).filter((row) => row.event === 'answered')
          .length,
        1,
      );
      assert.equal((await getTask(task)).version, taskVersion + 1);
      assert.equal((await notificationsOf(question.id)).length, 1);
      const conflicting = questionEnvelope(
        await createTaskQuestion(owner, await getTask(task), {
          addressee_id: writer.principalId,
          text: 'Race conflict probe',
        }),
        201,
      ).question;
      const [left, right] = await Promise.all([
        request(writer, 'POST', `${questionPath(conflicting.id)}/answers`, {
          body: { answer: 'First conflicting answer' },
          version: conflicting.version,
          idem: key(),
        }),
        request(writer, 'POST', `${questionPath(conflicting.id)}/answers`, {
          body: { answer: 'Second conflicting answer' },
          version: conflicting.version,
          idem: key(),
        }),
      ]);
      assert.deepEqual([left.status, right.status].sort(), [200, 409]);
      error(
        [left, right].find((response) => response.status === 409),
        409,
        'conflict_stale_version',
      );
      assert.equal((await answersOf(conflicting.id)).length, 1);
      const raceTask = await createTask(project.id);
      const [completion, blocker] = await Promise.all([
        invoke(owner, raceTask, 'complete', {
          mode: 'quick',
          result: 'Race completion',
        }),
        createTaskQuestion(writer, raceTask, {
          addressee_id: ownerId,
          text: 'Race blocker',
          blocking: true,
        }),
      ]);
      assert.equal(
        [completion.status, blocker.status].filter(
          (value) => value === 200 || value === 201,
        ).length,
        1,
        'Exactly one of completion and blocker creation may win',
      );
      const afterRace = await getTask(raceTask);
      if (blocker.status === 201) {
        assert.equal(completion.status, 409);
        assert.equal(afterRace.lifecycle, 'open');
        assert.equal(afterRace.blocking_question_count, 1);
        assert.equal((await questionsOf(raceTask.id)).length, 1);
        error(completion, 409, 'conflict_stale_version');
        error(
          await invoke(owner, afterRace, 'complete', { mode: 'quick' }),
          409,
          'blocked_question',
        );
      } else {
        assert.equal(completion.status, 200);
        assert.equal(afterRace.lifecycle, 'done');
        assert.equal(afterRace.blocking_question_count, 0);
        assert.equal((await questionsOf(raceTask.id)).length, 0);
        error(blocker, 409, 'conflict_stale_version');
        error(
          await createTaskQuestion(writer, afterRace, {
            addressee_id: ownerId,
            text: 'Terminal race blocker retry',
            blocking: true,
          }),
          409,
          'invalid_transition',
        );
      }
    },
  );

  await check(
    'question notifications create exactly two pending channel obligations for human recipients only',
    async () => {
      const project = projects.shared;
      const self = questionEnvelope(
        await createProjectQuestion(owner, project.id, {
          addressee_id: ownerId,
          text: 'Self notification probe',
        }),
        201,
      ).question;
      assert.equal((await notificationsOf(self.id)).length, 0);
      const agent = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: secondWriter.principalId,
          text: 'Agent notification probe',
        }),
        201,
      ).question;
      assert.equal((await notificationsOf(agent.id)).length, 0);
      const human = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Human notification probe',
        }),
        201,
      ).question;
      const created = await notificationsOf(human.id);
      assert.equal(created.length, 1);
      assert.equal(created[0].event, 'question_created');
      assert.equal(created[0].question_version, 1);
      assert.equal(created[0].locale, 'en');
      assert.equal(created[0].recipient_id, ownerId);
      assert.equal(created[0].recipient_kind, 'human');
      const createdDeliveries = await rows(
        'SELECT * FROM public.notification_deliveries WHERE notification_id=$1 ORDER BY channel',
        [created[0].id],
      );
      assert.deepEqual(
        createdDeliveries.map((row) => row.channel),
        ['email', 'telegram'],
      );
      assert.ok(
        createdDeliveries.every(
          (row) =>
            row.state === 'pending' &&
            row.template_version === 1 &&
            row.locale === 'en' &&
            row.workspace_id === workspace &&
            row.project_id === project.id,
        ),
      );
      const answeredProbe = questionEnvelope(
        await createProjectQuestion(owner, project.id, {
          addressee_id: writer.principalId,
          text: 'Answer notification probe',
        }),
        201,
      ).question;
      await answerQuestion(writer, answeredProbe, {
        answer: 'Answer notification',
      });
      const answered = await notificationsOf(answeredProbe.id);
      assert.equal(answered.length, 1);
      assert.equal(answered[0].event, 'question_answered');
      assert.equal(answered[0].question_version, 2);
      assert.equal(answered[0].recipient_id, ownerId);
      assert.equal(answered[0].recipient_kind, 'human');
      assert.equal(
        (
          await rows(
            'SELECT * FROM public.notification_deliveries WHERE notification_id=$1',
            [answered[0].id],
          )
        ).length,
        2,
      );
      const withdrawnProbe = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Withdraw notification probe',
        }),
        201,
      ).question;
      const withdrawn = questionEnvelope(
        await questionAction(writer, withdrawnProbe, 'withdraw', {
          reason: 'No notification expected',
        }),
      );
      assert.equal((await notificationsOf(withdrawn.question.id)).length, 1);
      const reopened = questionEnvelope(
        await questionAction(writer, withdrawn.question, 'reopen', {
          reason: 'Reopen notification probe',
        }),
      );
      const reopenedNotifications = await notificationsOf(reopened.question.id);
      assert.equal(reopenedNotifications.length, 2);
      assert.equal(reopenedNotifications[1].event, 'question_reopened');
      assert.equal(reopenedNotifications[1].question_version, 3);
      assert.equal(reopenedNotifications[1].recipient_id, ownerId);
      const reassignedProbe = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: writer.principalId,
          text: 'Reassign notification probe',
        }),
        201,
      ).question;
      const reassigned = questionEnvelope(
        await questionAction(writer, reassignedProbe, 'reassign', {
          addressee_id: ownerId,
          reason: 'Reassign notification probe',
        }),
      );
      const reassignedNotifications = await notificationsOf(
        reassigned.question.id,
      );
      assert.equal(reassignedNotifications.length, 1);
      assert.equal(reassignedNotifications[0].event, 'question_reassigned');
      assert.equal(reassignedNotifications[0].recipient_id, ownerId);
      await pool.query(
        "UPDATE public.preferences SET locale='de' WHERE workspace_id=$1 AND principal_id=$2",
        [workspace, ownerId],
      );
      const localeProbe = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Locale notification probe',
        }),
        201,
      ).question;
      const localeNotifications = await notificationsOf(localeProbe.id);
      assert.equal(localeNotifications[0].locale, 'de');
      const localeDeliveries = await rows(
        'SELECT * FROM public.notification_deliveries WHERE notification_id=$1',
        [localeNotifications[0].id],
      );
      assert.ok(localeDeliveries.every((row) => row.locale === 'de'));
      assert.equal(
        await count(
          `SELECT count(*) FROM public.notifications n
             JOIN public.principals p ON p.id=n.recipient_id
            WHERE p.kind='agent'`,
        ),
        0,
        'Agent principals never receive inbox obligations',
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM (SELECT notification_id,channel FROM public.notification_deliveries GROUP BY notification_id,channel HAVING count(*)>1) duplicates',
        ),
        0,
      );
    },
  );

  await check(
    'append-only collaboration history and scoped foreign keys reject invalid mutations',
    async () => {
      const sqlFailure = async (operation, code) => {
        try {
          await operation();
        } catch (failure) {
          assert.equal(failure.code, code);
          return failure;
        }
        assert.fail(`Expected SQLSTATE ${code}`);
      };
      const project = projects.shared;
      const task = await createTask(project.id, {
        assignee_id: writer.principalId,
      });
      const claimedTask = await claim(writer, task);
      const question = questionEnvelope(
        await createTaskQuestion(owner, claimedTask, {
          addressee_id: writer.principalId,
          text: 'Integrity probe',
        }),
        201,
      ).question;
      const answered = questionEnvelope(
        await answerQuestion(writer, question, { answer: 'Integrity answer' }),
      );
      progressEnvelope(
        await invoke(writer, answered.task, 'results', {
          generation: claimedTask.active_claim.generation,
          result: 'Integrity progress',
        }),
      );
      const revision = (await answersOf(question.id))[0];
      const event = (await historyOf(question.id))[0];
      const progress = (await progressOf(task.id))[0];
      for (const [table, id] of [
        ['answer_revisions', revision.id],
        ['question_events', event.id],
        ['task_progress', progress.id],
      ]) {
        await sqlFailure(
          () =>
            pool.query(`UPDATE public.${table} SET id=id WHERE id=$1`, [id]),
          '55000',
        );
        await sqlFailure(
          () => pool.query(`DELETE FROM public.${table} WHERE id=$1`, [id]),
          '55000',
        );
        if (table === 'task_progress') {
          await sqlFailure(
            () => pool.query(`TRUNCATE public.${table}`),
            '0A000',
          );
          await sqlFailure(
            () => pool.query(`TRUNCATE public.${table} CASCADE`),
            '55000',
          );
        } else if (table === 'answer_revisions') {
          await sqlFailure(
            () => pool.query(`TRUNCATE public.${table}`),
            '0A000',
          );
          await sqlFailure(
            () =>
              pool.query(
                'TRUNCATE public.answer_revisions, public.decision_revisions, public.decision_revision_links',
              ),
            '55000',
          );
        } else {
          await sqlFailure(
            () => pool.query(`TRUNCATE public.${table}`),
            '55000',
          );
        }
      }
      assert.equal((await answersOf(question.id)).length, 1);
      assert.equal((await historyOf(question.id)).length, 2);
      assert.equal((await progressOf(task.id)).length, 1);
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.answer_revisions(workspace_id,project_id,question_id,revision,question_version,author_id,answer)
             VALUES($1,$2,$3,900,901,$4,'x')`,
            [foreignWorkspace, foreignProject, question.id, foreignPrincipal],
          ),
        '23503',
      );
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.question_events(workspace_id,project_id,question_id,question_version,event,author_id,reason,state,addressee_id)
             VALUES($1,$2,$3,900,'reopened',$4,'Foreign scope probe','open',$4)`,
            [foreignWorkspace, foreignProject, question.id, foreignPrincipal],
          ),
        '23503',
      );
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.task_progress(workspace_id,project_id,task_id,generation,author_id,kind,note,question_id,released)
             VALUES($1,$2,$3,$4,$5,'result','x',NULL,false)`,
            [workspace, project.id, task.id, randomUUID(), writer.principalId],
          ),
        '23503',
      );
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.notifications(workspace_id,project_id,question_id,task_id,recipient_id,actor_id,event,question_version,locale)
             VALUES($1,$2,$3,NULL,$4,$5,'question_created',1,'en')`,
            [
              workspace,
              project.id,
              question.id,
              foreignPrincipal,
              writer.principalId,
            ],
          ),
        '23503',
      );
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.notification_deliveries(workspace_id,project_id,notification_id,channel,state,locale,template_version)
             VALUES($1,$2,$3,'email','pending','en',1)`,
            [workspace, project.id, randomUUID()],
          ),
        '23503',
      );
      await sqlFailure(
        () =>
          pool.query(
            `INSERT INTO public.questions(workspace_id,project_id,requester_id,addressee_id,text)
             VALUES($1,$2,$3,$3,'x')`,
            [foreignWorkspace, project.id, foreignPrincipal],
          ),
        '23503',
      );
      assert.equal((await answersOf(question.id)).length, 1);
      assert.equal((await historyOf(question.id)).length, 2);
      assert.equal((await progressOf(task.id)).length, 1);
      assert.equal(
        await count('SELECT count(*) FROM public.questions WHERE id=$1', [
          question.id,
        ]),
        1,
      );
    },
  );

  await check(
    'question writes recheck token revocation and write access after an observed project lock wait',
    async () => {
      const project = await makeProject('in-flight question authority');
      for (const condition of ['token_revoked', 'acl_read_only']) {
        const who = await agent(`Question lock ${condition}`);
        await access(project.id, who);
        const question = questionEnvelope(
          await createProjectQuestion(owner, project.id, {
            addressee_id: who.principalId,
            text: `Lock-fenced private question ${condition}`,
          }),
          201,
        ).question;
        const before = await questionState(question.id);
        const auditBefore = await questionAuditState(question.id);
        const idem = key();
        const holder = await pool.connect();
        let pending;
        try {
          await holder.query('BEGIN');
          await holder.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            [domain.projectLockKey(project.id)],
          );
          pending = settleRequest(
            answerQuestion(
              who,
              question,
              { answer: 'Must not be saved after authority changes' },
              { idem },
            ),
          );
          await waitForServerLock(
            holder.processID,
            /pg_advisory_xact_lock/i,
            'advisory',
          );
          if (condition === 'token_revoked')
            await holder.query(
              'UPDATE public.auth_accounts SET revoked_at=clock_timestamp() WHERE id=$1',
              [who.tokenId],
            );
          else
            await holder.query(
              "UPDATE public.project_access SET level='read',role='viewer',pull_enabled=false WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3",
              [workspace, project.id, who.principalId],
            );
          await holder.query('COMMIT');
          const response = await settledResponse(pending);
          error(
            response,
            condition === 'token_revoked' ? 401 : 403,
            condition === 'token_revoked' ? 'unauthenticated' : 'forbidden',
          );
          assert.ok(!JSON.stringify(response.value).includes(question.text));
          assert.equal(await questionState(question.id), before);
          assert.equal(await questionAuditState(question.id), auditBefore);
          assert.equal(
            await count(
              'SELECT count(*) FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND key_hash=$3',
              [workspace, who.principalId, hash(idem)],
            ),
            0,
          );
        } finally {
          try {
            await holder.query('ROLLBACK');
          } finally {
            holder.release();
            if (pending) await pending;
          }
        }
      }
    },
  );

  await check(
    'historical question-envelope replay rechecks wall-clock expiry after its observed ledger row wait',
    async () => {
      const project = await makeProject('question replay expiry');
      const who = await agent('Question replay expiry');
      await access(project.id, who);
      const idem = key();
      const body = {
        addressee_id: ownerId,
        text: 'Private question retained before replay expiry',
      };
      const first = questionEnvelope(
        await createProjectQuestion(who, project.id, body, { idem }),
        201,
      );
      const before = await questionState(first.question.id);
      const auditBefore = await questionAuditState(first.question.id);
      const ledger = () =>
        rows(
          "SELECT * FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation='question.create_project' AND key_hash=$3",
          [workspace, who.principalId, hash(idem)],
        );
      const ledgerBefore = await ledger();
      assert.equal(ledgerBefore.length, 1);
      const holder = await pool.connect();
      let pending;
      try {
        await holder.query('BEGIN');
        const locked = await holder.query(
          "SELECT key_hash FROM public.idempotency_records WHERE workspace_id=$1 AND principal_id=$2 AND operation='question.create_project' AND key_hash=$3 FOR UPDATE",
          [workspace, who.principalId, hash(idem)],
        );
        assert.equal(locked.rowCount, 1);
        await pool.query(
          "UPDATE public.auth_accounts SET expires_at=clock_timestamp()+interval '1800 milliseconds' WHERE id=$1",
          [who.tokenId],
        );
        pending = settleRequest(
          createProjectQuestion(who, project.id, body, { idem }),
        );
        await waitForServerLock(
          holder.processID,
          /SELECT\s+request_hash[\s\S]*idempotency_records[\s\S]*FOR UPDATE/i,
        );
        assert.equal(
          (
            await pool.query(
              'SELECT expires_at>clock_timestamp() AS live FROM public.auth_accounts WHERE id=$1',
              [who.tokenId],
            )
          ).rows[0].live,
          true,
          'The token must still be live after the actual cached-result SELECT starts waiting',
        );
        await waitUntil(
          'the previously live replay token to expire by the database clock',
          async () =>
            (
              await pool.query(
                'SELECT expires_at<=clock_timestamp() AS expired FROM public.auth_accounts WHERE id=$1',
                [who.tokenId],
              )
            ).rows[0].expired,
        );
        await holder.query('COMMIT');
        const response = await settledResponse(pending);
        error(response, 401, 'unauthenticated');
        assert.equal(response.headers.get('idempotency-replayed'), null);
        assert.ok(
          !JSON.stringify(response.value).includes(first.question.text),
        );
        assert.equal(await questionState(first.question.id), before);
        assert.equal(await questionAuditState(first.question.id), auditBefore);
        assert.deepEqual(await ledger(), ledgerBefore);
      } finally {
        try {
          await holder.query('ROLLBACK');
        } finally {
          holder.release();
          if (pending) await pending;
        }
      }
    },
  );

  await check(
    'question recipient pages use current write authority and exclude ineligible participants',
    async () => {
      const project = await makeProject('recipient preview');
      const path = `/projects/${project.id}/question-recipients`;
      const recipientPage = async (actor, suffix = '') => {
        const response = await request(actor, 'GET', path + suffix);
        status(response, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return parseSchema(
          'questionRecipientListResponseSchema',
          response.value,
        );
      };
      const first = await recipientPage(owner, '?limit=1');
      assert.equal(first.returned, 1);
      assert.ok(first.next_cursor);
      const rest = await recipientPage(
        owner,
        `?cursor=${encodeURIComponent(first.next_cursor)}`,
      );
      const all = [...first.recipients, ...rest.recipients];
      assert.deepEqual(
        all.map(({ id }) => id).sort(),
        [ownerId, writer.principalId, secondWriter.principalId].sort(),
      );
      assert.equal(rest.next_cursor, null);
      assert.equal(all.find(({ id }) => id === ownerId).kind, 'human');
      await access(project.id, secondWriter, false, 'read');
      const changed = await recipientPage(writer);
      assert.deepEqual(
        changed.recipients.map(({ id }) => id).sort(),
        [ownerId, writer.principalId].sort(),
      );
      error(await request(reader, 'GET', path), 403, 'forbidden');
      error(await request(outsider, 'GET', path), 404, 'not_found');
      error(await request(null, 'GET', path), 401, 'unauthenticated');
    },
  );

  await check(
    'inbox preview lists only scoped durable human events and leaves notification state untouched',
    async () => {
      const project = await makeProject('inbox preview');
      const task = await createTask(project.id);
      const taskQuestion = questionEnvelope(
        await createTaskQuestion(writer, task, {
          addressee_id: ownerId,
          text: 'Private task question preview body',
          blocking: true,
        }),
        201,
      ).question;
      const projectQuestion = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Private project question preview body',
        }),
        201,
      ).question;
      await createProjectQuestion(owner, project.id, {
        addressee_id: ownerId,
        text: 'Self-addressed question has no inbox event',
      });
      await createProjectQuestion(writer, projects.ready.id, {
        addressee_id: ownerId,
        text: 'Other project inbox event',
      });
      const path = `/projects/${project.id}/inbox-preview`;
      const before = await notificationsOf(taskQuestion.id);
      assert.equal(before.length, 1);
      const beforeDeliveries = await rows(
        'SELECT * FROM public.notification_deliveries WHERE notification_id=$1 ORDER BY channel',
        [before[0].id],
      );
      const page = async (suffix) => {
        const response = await request(owner, 'GET', path + suffix);
        status(response, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.ok(!JSON.stringify(response.value).includes('Private'));
        return parseSchema('inboxPreviewResponseSchema', response.value);
      };
      const first = await page('?limit=1');
      assert.equal(first.returned, 1);
      assert.ok(first.next_cursor);
      const cursor = encodeURIComponent(first.next_cursor);
      const second = await page(`?limit=1&cursor=${cursor}`);
      assert.equal(second.returned, 1);
      assert.equal(second.next_cursor, null);
      const byQuestion = new Map(
        [...first.notifications, ...second.notifications].map((item) => [
          item.question_id,
          item,
        ]),
      );
      assert.equal(byQuestion.get(taskQuestion.id).task_id, task.id);
      assert.equal(byQuestion.get(taskQuestion.id).event, 'question_created');
      assert.equal(byQuestion.get(projectQuestion.id).task_id, null);
      assert.deepEqual(await page('?limit=1'), first);
      assert.deepEqual(await notificationsOf(taskQuestion.id), before);
      assert.deepEqual(
        await rows(
          'SELECT * FROM public.notification_deliveries WHERE notification_id=$1 ORDER BY channel',
          [before[0].id],
        ),
        beforeDeliveries,
      );
      status(
        await request(
          owner,
          'GET',
          `/projects/${projects.ready.id}/inbox-preview?cursor=${cursor}`,
        ),
        400,
      );
      error(await request(reader, 'GET', path), 403, 'forbidden');
      error(await request(writer, 'GET', path), 403, 'forbidden');
      error(await request(outsider, 'GET', path), 404, 'not_found');
      error(await request(null, 'GET', path), 401, 'unauthenticated');
    },
  );

  await check(
    'owner logout invalidates live authority without mutating question state',
    async () => {
      const project = projects.shared;
      const question = questionEnvelope(
        await createProjectQuestion(writer, project.id, {
          addressee_id: ownerId,
          text: 'Logout probe',
        }),
        201,
      ).question;
      const before = await questionState(question.id);
      const logout = await request(owner, 'POST', '/auth/logout');
      status(logout, 204);
      error(
        await request(owner, 'GET', questionPath(question.id)),
        401,
        'unauthenticated',
      );
      error(
        await request(owner, 'POST', `${questionPath(question.id)}/answers`, {
          body: { answer: 'After logout' },
          version: question.version,
        }),
        401,
        'unauthenticated',
      );
      assert.equal(await questionState(question.id), before);
    },
  );

  await database.close();
  console.log(`Question assertions passed: ${passed}`);
} catch (failure) {
  console.error(`Question assertions failed during: ${currentCheck}`);
  console.error(failure);
  await database.close().catch(() => {});
  process.exitCode = 1;
}
