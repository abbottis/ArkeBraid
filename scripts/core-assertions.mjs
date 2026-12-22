import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Core assertions require an explicit disposable database guard.',
  );
let databaseUrl, origin;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  origin = new URL(process.env.CORE_HTTP_ORIGIN ?? '');
} catch {
  throw new Error('Core assertions require private fixture endpoints.');
}
if (
  !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
  databaseUrl.hostname !== 'postgres' ||
  decodeURIComponent(databaseUrl.pathname) !== '/arkebraid_test' ||
  decodeURIComponent(databaseUrl.username) !== 'arkebraid_test' ||
  origin.origin !== 'http://app:3000' ||
  origin.pathname !== '/' ||
  origin.search ||
  origin.hash
)
  throw new Error(
    'Core assertions require the isolated arkebraid_test database and app service.',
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
const login = `core.${randomBytes(8).toString('hex')}`;
const secrets = new Set([password, process.env.DATABASE_URL]);
const projects = {};
let owner, writer, secondWriter, reader, outsider, disabled;
let foreignTask, foreignProject, foreignPrincipal;
let passed = 0,
  currentCheck = 'core fixture setup';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const key = () => randomUUID();
const taskPath = (id) => `/tasks/${id}`;
const listPath = (projectId, query = {}) =>
  `/tasks?${new URLSearchParams({ project_id: projectId, ...query })}`;
const readyPath = (projectId, query = {}) =>
  `/tasks/ready?${new URLSearchParams({ project_id: projectId, ...query })}`;
const dependencyPath = (id) => `${taskPath(id)}/dependencies`;
const blockerPath = (id) => `${taskPath(id)}/blocker`;
const ideasPath = (projectId) => `/projects/${projectId}/ideas`;
const ideaPath = (id) => `/ideas/${id}`;
const commentsPath = (kind, id) => `/${kind}s/${id}/comments`;
const activityPath = (projectId) => `/projects/${projectId}/activity`;

async function check(name, operation) {
  currentCheck = name;
  await pool.query('TRUNCATE public.auth_rate_limits');
  await operation();
  passed += 1;
  console.log(`PASS ${name}`);
}
function status(response, expected) {
  assert.ok(
    response.status === expected,
    `HTTP status ${response.status}; expected ${expected}; code ${response.value?.error?.code ?? 'none'}`,
  );
}
function error(response, expected, code) {
  status(response, expected);
  assert.ok(
    contracts.errorEnvelopeSchema.safeParse(response.value).success,
    'A bounded structured error is required',
  );
  if (code) assert.equal(response.value.error.code, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}
function secretFree(value) {
  const text = JSON.stringify(value);
  assert.ok(
    [...secrets].every((secret) => !secret || !text.includes(secret)),
    'Public responses and audit metadata must not contain fixture secrets',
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
    value = await response.json();
  } catch {
    throw new Error(`Core API returned non-JSON HTTP ${response.status}`);
  }
  secretFree(value);
  return { status: response.status, headers: response.headers, value };
}
function browser(
  response,
  label = 'Owner login must issue its rotated session cookie',
) {
  const cookie = response.headers
    .getSetCookie()
    .find((line) => line.startsWith('arkebraid-session='))
    ?.split(';', 1)[0];
  assert.ok(cookie, label);
  secrets.add(cookie);
  secrets.add(response.value.csrf_token);
  return { cookie, csrf: response.value.csrf_token };
}
async function ownerLogin() {
  const csrf = await request(null, 'GET', '/auth/csrf');
  status(csrf, 200);
  const initial = browser(csrf);
  const response = await request(initial, 'POST', '/auth/login', {
    body: { login, password },
  });
  status(response, 200);
  return browser(response);
}
function task(response, expected = 200) {
  status(response, expected);
  assert.ok(
    contracts.taskSchema.safeParse(response.value).success,
    'Task DTO must match the exact shared contract',
  );
  assert.equal(response.headers.get('etag'), `"${response.value.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  if (response.value.assignee_id === null)
    assert.equal(response.value.assignee, null);
  else assert.equal(response.value.assignee?.id, response.value.assignee_id);
  return response.value;
}
function project(response, expected = 201) {
  status(response, expected);
  assert.ok(
    contracts.projectSchema.safeParse(response.value).success,
    'Project DTO must exclude private/managed storage fields',
  );
  assert.equal(response.headers.get('etag'), `"${response.value.version}"`);
  return response.value;
}
const projectPath = (id) => `/projects/${id}`;
const getProject = async (who, id) =>
  project(await request(who, 'GET', projectPath(id)), 200);
const changeProject = (who, current, action, options = {}) =>
  request(who, 'POST', `${projectPath(current.id)}/${action}`, {
    version: current.version,
    ...options,
  });
const repoFields = ({ repo_url, repo_default_branch, repo_monorepo_dir }) => ({
  repo_url,
  repo_default_branch,
  repo_monorepo_dir,
});
function created(response, kind, replayed = false) {
  const value =
    kind === 'tasks'
      ? task(response, 201)
      : kind === 'ideas'
        ? idea(response, 201)
        : project(response);
  assert.equal(response.headers.get('location'), `/api/v1/${kind}/${value.id}`);
  assert.equal(response.headers.get('idempotency-replayed'), String(replayed));
  return value;
}
function idea(response, expected = 200) {
  status(response, expected);
  assert.ok(
    contracts.ideaSchema.safeParse(response.value).success,
    'Idea response must match its shared contract',
  );
  assert.equal(response.headers.get('etag'), `"${response.value.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.value;
}
function list(response, ready = false) {
  status(response, 200);
  assert.ok(
    (ready
      ? contracts.readyTaskResponseSchema
      : contracts.taskListResponseSchema
    ).safeParse(response.value).success,
    'Task list must match its bounded shared contract',
  );
  assert.equal(response.value.returned, response.value.tasks.length);
  if (ready) assert.equal(response.value.scope, 'eligible_flat_leaf');
  return response.value;
}
const createTask = async (who, projectId, extra = {}, idem = key()) =>
  created(
    await request(who, 'POST', '/tasks', {
      body: { project_id: projectId, title: `Task ${randomUUID()}`, ...extra },
      idem,
    }),
    'tasks',
  );
const createIdea = async (
  who,
  projectId,
  body = { title: 'A possible idea' },
) =>
  created(
    await request(who, 'POST', ideasPath(projectId), { body, idem: key() }),
    'ideas',
  );
const getIdea = async (who, id) =>
  idea(await request(who, 'GET', ideaPath(id)));
const convertIdea = (who, source, options = {}) =>
  request(who, 'POST', `${ideaPath(source.id)}/convert`, {
    version: source.version,
    idem: key(),
    ...options,
  });
const restoreIdea = (who, source, options = {}) =>
  request(who, 'POST', `${ideaPath(source.id)}/restore`, {
    version: source.version,
    idem: key(),
    ...options,
  });
async function ideaPage(who, projectId, query = {}) {
  const response = await request(
    who,
    'GET',
    `${ideasPath(projectId)}?${new URLSearchParams(query)}`,
  );
  status(response, 200);
  assert.ok(contracts.ideaListResponseSchema.safeParse(response.value).success);
  assert.equal(response.value.returned, response.value.ideas.length);
  return response.value;
}
const getTask = async (who, id) =>
  task(await request(who, 'GET', taskPath(id)));
const update = (who, item, patch, options = {}) =>
  request(who, 'PATCH', taskPath(item.id), {
    body: patch,
    version: item.version,
    ...options,
  });
const trash = (who, item, idem = key(), options = {}) =>
  request(who, 'DELETE', taskPath(item.id), {
    version: item.version,
    idem,
    ...options,
  });
const restore = (who, item, idem = key(), options = {}) =>
  request(who, 'POST', `${taskPath(item.id)}/restore`, {
    version: item.version,
    idem,
    ...options,
  });
const invoke = (who, item, action, body, options = {}) =>
  request(who, 'POST', `${taskPath(item.id)}/${action}`, {
    body,
    version: item.version,
    idem: key(),
    ...options,
  });
const dependencyWrite = (who, method, item, prerequisite, options = {}) =>
  request(who, method, dependencyPath(item.id), {
    body: {
      prerequisite_task_id: prerequisite.id,
      prerequisite_version: prerequisite.version,
    },
    version: item.version,
    idem: key(),
    ...options,
  });
const blockerWrite = (who, method, item, body, options = {}) =>
  request(who, method, blockerPath(item.id), {
    body,
    version: item.version,
    idem: key(),
    ...options,
  });
async function dependencyPage(who, item, query = {}) {
  const response = await request(
    who,
    'GET',
    `${dependencyPath(item.id)}?${new URLSearchParams(query)}`,
  );
  status(response, 200);
  assert.ok(
    contracts.taskDependencyListResponseSchema.safeParse(response.value)
      .success,
  );
  assert.equal(response.value.returned, response.value.items.length);
  return response.value;
}
const readyIds = async (who, project, query) =>
  list(await request(who, 'GET', readyPath(project.id, query)), true).tasks.map(
    ({ id }) => id,
  );
const claimCompletion = (generation) => ({ mode: 'claimed', generation });
const parentRef = (parent) => ({
  parent_id: parent.id,
  parent_version: parent.version,
});
const createChild = (who, parent, fields = {}) =>
  createTask(who, parent.project_id, { ...parentRef(parent), ...fields });
function commandResult(response, replayed = false) {
  const value = task(response);
  assert.equal(response.headers.get('idempotency-replayed'), String(replayed));
  return value;
}
const writeComment = (who, path, text, options = {}) =>
  request(who, 'POST', path, { body: { text }, idem: key(), ...options });
function commentResult(response, replayed = false) {
  status(response, 201);
  assert.ok(contracts.commentSchema.safeParse(response.value).success);
  assert.equal(response.headers.get('idempotency-replayed'), String(replayed));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.value;
}
async function readPage(who, path, schema, section, query = {}) {
  const response = await request(
    who,
    'GET',
    `${path}?${new URLSearchParams(query)}`,
  );
  status(response, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(schema.safeParse(response.value).success);
  assert.equal(response.value.returned, response.value[section].length);
  return response.value;
}
const commentPage = (who, path, query) =>
  readPage(who, path, contracts.commentListResponseSchema, 'comments', query);
const count = async (query, values = []) =>
  Number((await pool.query(query, values)).rows[0].count);
const taskAudit = async (id) =>
  (
    await pool.query(
      "SELECT event,actor_id,subject_id,metadata FROM public.activity_log WHERE subject_id=$1 AND event LIKE 'task_%' ORDER BY created_at,id",
      [id],
    )
  ).rows;
const taskRow = async (id) =>
  (
    await pool.query(
      'SELECT to_jsonb(t) AS value FROM public.tasks t WHERE id=$1',
      [id],
    )
  ).rows[0]?.value;
const claimRows = async (taskId) =>
  (
    await pool.query(
      'SELECT generation,principal_id,state FROM public.claims WHERE task_id=$1 ORDER BY acquired_at,generation',
      [taskId],
    )
  ).rows;
const projectStatusAudit = async (projectId) =>
  (
    await pool.query(
      `SELECT event,actor_id,metadata FROM public.activity_log
       WHERE subject_id=$1 AND event IN ('project_paused','project_resumed','project_archived','project_unarchived')
       ORDER BY created_at,id`,
      [projectId],
    )
  ).rows;
const snapshotTask = async (id) =>
  JSON.stringify({
    task: await taskRow(id),
    audit: await taskAudit(id),
    idem: (
      await pool.query(
        'SELECT * FROM public.idempotency_records WHERE resource_id=$1 ORDER BY operation,key_hash',
        [id],
      )
    ).rows,
  });
const actorFor = (agent) => ({
  principalId: agent.principalId,
  workspaceId: workspace,
  proof: {
    kind: 'api_token',
    tokenId: agent.tokenId,
    tokenHash: credentials.hashAgentToken(agent.token),
  },
});
async function agent(label) {
  const value = await credentials.createAgentCredentials(pool, {
    name: `${label} ${randomUUID()}`,
    label: 'Core fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return { ...value, actor: actorFor(value) };
}
async function makeProject(name) {
  return created(
    await request(owner, 'POST', '/projects', { body: { name }, idem: key() }),
    'projects',
  );
}

async function readinessProject(name) {
  const project = await makeProject(name);
  await domain.setProjectAccess(pool, {
    projectId: project.id,
    principalId: writer.principalId,
    level: 'write',
    pullEnabled: false,
  });
  return project;
}

const setPullGrant = (project, who, pullEnabled) =>
  domain.setProjectAccess(pool, {
    projectId: project.id,
    principalId: who.principalId,
    level: 'write',
    pullEnabled,
  });

async function ideaConversionFootprint(source) {
  return (
    await pool.query(
      `SELECT p.next_task_number,
          (SELECT count(*)::integer FROM public.tasks t
           WHERE t.workspace_id=p.workspace_id AND t.project_id=p.id) AS task_count,
          (SELECT count(*)::integer FROM public.tasks t
           WHERE t.origin_idea_id=$2) AS origin_count,
          (SELECT count(*)::integer FROM public.activity_log a
           WHERE a.subject_id=$2 AND a.event='idea_converted') AS conversion_count,
          (SELECT count(*)::integer FROM public.idempotency_records r
           WHERE r.project_id=p.id AND r.operation='idea.convert') AS ledger_count
       FROM public.projects p WHERE p.id=$1`,
      [source.project_id, source.id],
    )
  ).rows[0];
}

async function assertSingleIdeaConversion(
  source,
  result,
  converter,
  ledgerCount = 1,
) {
  assert.equal(result.origin_idea_id, source.id);
  assert.equal(result.project_id, source.project_id);
  assert.equal(result.number, 1);
  assert.equal(result.title, source.title);
  assert.equal(result.description, source.description);
  assert.equal(result.created_by_id, converter);
  assert.equal(result.version, 1);
  assert.equal(result.lifecycle, 'open');
  assert.equal(result.assignee_id, null);
  assert.equal(result.pull_enabled, false);
  assert.equal(result.active_claim, null);
  assert.deepEqual(await ideaConversionFootprint(source), {
    next_task_number: 2,
    task_count: 1,
    origin_count: 1,
    conversion_count: 1,
    ledger_count: ledgerCount,
  });
  const committed = await getIdea(owner, source.id);
  assert.equal(committed.created_by_id, source.created_by_id);
  assert.equal(committed.title, source.title);
  assert.equal(committed.description, source.description);
  assert.equal(committed.converted_task_id, result.id);
  assert.equal(committed.converted_by_id, converter);
  assert.ok(Date.parse(committed.converted_at) > 0);
  assert.equal(committed.version, source.version + 1);
  const entries = (await taskAudit(result.id)).filter(
    ({ event }) => event === 'task_created',
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].actor_id, converter);
  const event = (
    await pool.query(
      "SELECT actor_id FROM public.activity_log WHERE subject_id=$1 AND event='idea_converted'",
      [source.id],
    )
  ).rows[0];
  assert.equal(event.actor_id, converter);
}

async function waitForRaceLock(holder, kind, relation) {
  const deadline = Date.now() + 4000;
  do {
    const result = await pool.query(
      `SELECT waiting.pid FROM pg_catalog.pg_locks AS waiting
       WHERE waiting.locktype=$2 AND NOT waiting.granted
         AND ($3::regclass IS NULL OR waiting.relation=$3::regclass)
         AND $1::integer=ANY(pg_blocking_pids(waiting.pid))`,
      [holder, kind, relation ?? null],
    );
    if (result.rows.length === 1) return result.rows[0].pid;
    assert.equal(result.rows.length, 0, 'Only one contender may wait here');
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail(`Timed out observing the ${kind} lock wait`);
}

// A SHARE lock allows the HTTP resource prechecks to read and lock rows. It
// pauses the first actual INSERT/UPDATE after acquisition of the project lock.
async function raceInOrder(relation, startFirst, startSecond) {
  const locks = {
    projects: 'LOCK TABLE public.projects IN SHARE MODE',
    project_access: 'LOCK TABLE public.project_access IN SHARE MODE',
    claims: 'LOCK TABLE public.claims IN SHARE MODE',
    tasks: 'LOCK TABLE public.tasks IN SHARE MODE',
    task_dependencies: 'LOCK TABLE public.task_dependencies IN SHARE MODE',
    manual_blockers: 'LOCK TABLE public.manual_blockers IN SHARE MODE',
    comments: 'LOCK TABLE public.comments IN SHARE MODE',
  };
  assert.ok(Object.hasOwn(locks, relation));
  const fixture = await pool.connect();
  const pending = [];
  const start = (operation) => {
    const promise = operation();
    pending.push(promise);
    void promise.catch(() => {});
  };
  try {
    await fixture.query('BEGIN');
    await fixture.query(locks[relation]);
    start(startFirst);
    const first = await waitForRaceLock(
      fixture.processID,
      'relation',
      `public.${relation}`,
    );
    start(startSecond);
    await waitForRaceLock(first, 'advisory');
    await fixture.query('COMMIT');
    return await Promise.all(pending);
  } finally {
    await fixture.query('ROLLBACK');
    fixture.release();
    await Promise.allSettled(pending);
  }
}

try {
  assert.ok(
    JSON.stringify(
      (
        await pool.query(
          'SELECT current_database() AS database,current_user AS username',
        )
      ).rows,
    ) ===
      JSON.stringify([
        { database: 'arkebraid_test', username: 'arkebraid_test' },
      ]),
    'Disposable database identity must match',
  );
  await db.checkDatabase(pool);
  await db.bootstrapOwner(pool, {
    workspaceName: 'Core API workspace',
    ownerDisplayName: 'Core owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  owner = await ownerLogin();
  [writer, secondWriter, reader, outsider, disabled] = await Promise.all(
    ['Writer', 'Second writer', 'Reader', 'Outsider', 'Disabled target'].map(
      agent,
    ),
  );
  await pool.query(
    "UPDATE public.principals SET status='disabled' WHERE id=$1",
    [disabled.principalId],
  );
  for (const name of [
    'shared',
    'second',
    'hidden',
    'paused',
    'archived',
    'audit',
    'race',
    'pagination',
    'ready',
    'idemA',
    'idemB',
  ])
    projects[name] = await makeProject(`Core ${name}`);
  for (const name of [
    'shared',
    'second',
    'paused',
    'ready',
    'idemA',
    'idemB',
  ]) {
    await domain.setProjectAccess(pool, {
      projectId: projects[name].id,
      principalId: writer.principalId,
      level: 'write',
      pullEnabled: true,
    });
    await domain.setProjectAccess(pool, {
      projectId: projects[name].id,
      principalId: secondWriter.principalId,
      level: 'write',
      pullEnabled: false,
    });
    await domain.setProjectAccess(pool, {
      projectId: projects[name].id,
      principalId: reader.principalId,
      level: 'read',
      pullEnabled: false,
    });
  }
  const foreignWorkspace = randomUUID();
  foreignPrincipal = randomUUID();
  foreignProject = randomUUID();
  const foreignAgentId = randomUUID(),
    foreignTokenId = randomUUID();
  const foreignToken = credentials.generateAgentToken();
  secrets.add(foreignToken);
  await pool.query('INSERT INTO public.workspaces(id,name) VALUES($1,$2)', [
    foreignWorkspace,
    'Foreign core workspace',
  ]);
  await pool.query(
    "INSERT INTO public.principals(id,workspace_id,kind,display_name,status) VALUES($1,$3,'human','Foreign owner','active'),($2,$3,'agent','Foreign writer','active')",
    [foreignPrincipal, foreignAgentId, foreignWorkspace],
  );
  await pool.query(
    "INSERT INTO public.memberships(workspace_id,principal_id,role) VALUES($1,$2,'owner'),($1,$3,'member')",
    [foreignWorkspace, foreignPrincipal, foreignAgentId],
  );
  await pool.query(
    'INSERT INTO public.projects(id,workspace_id,name) VALUES($1,$2,$3)',
    [foreignProject, foreignWorkspace, 'Foreign project'],
  );
  await pool.query(
    "INSERT INTO public.project_access(workspace_id,project_id,principal_id,level,role) VALUES($1,$2,$3,'write','contributor')",
    [foreignWorkspace, foreignProject, foreignAgentId],
  );
  await pool.query(
    "INSERT INTO public.auth_accounts(id,workspace_id,principal_id,kind,secret_hash,expires_at,issued_by_id) VALUES($1,$2,$3,'api_token',$4,clock_timestamp()+interval '1 hour',$5)",
    [
      foreignTokenId,
      foreignWorkspace,
      foreignAgentId,
      credentials.hashAgentToken(foreignToken),
      foreignPrincipal,
    ],
  );
  foreignTask = await createTask({ token: foreignToken }, foreignProject, {
    title: 'Foreign hidden task',
  });

  await check(
    'unauthenticated core routes fail closed, including OpenAPI',
    async () => {
      const target = await createTask(owner, projects.shared.id);
      for (const [method, path, body] of [
        ['GET', listPath(projects.shared.id)],
        ['GET', readyPath(projects.shared.id)],
        ['GET', taskPath(target.id)],
        ['GET', '/openapi.json'],
        ['POST', '/projects', { name: 'Not anonymous' }],
        [
          'POST',
          '/tasks',
          { project_id: projects.shared.id, title: 'Not anonymous' },
        ],
        ['PATCH', taskPath(target.id), { title: 'Not anonymous' }],
        ['DELETE', taskPath(target.id)],
        ['POST', `${taskPath(target.id)}/restore`],
      ])
        error(
          await request(null, method, path, {
            body,
            idem: key(),
            version: target.version,
          }),
          401,
          'unauthenticated',
        );
    },
  );
  await check(
    'owner project creation is attributed, versioned and idempotent',
    async () => {
      const idem = key(),
        body = {
          name: ' Project é\u0301 😀 ',
          description: ' Authored\ntext ',
          objective: 'Outcome',
          working_rules: 'Rules',
        };
      const first = await request(owner, 'POST', '/projects', { body, idem });
      const value = created(first, 'projects');
      assert.equal(value.name, body.name);
      assert.equal(value.description, body.description);
      assert.equal(value.workspace_id, workspace);
      assert.equal(value.status, 'active');
      assert.equal(value.version, 1);
      assert.deepEqual(
        created(
          await request(owner, 'POST', '/projects', {
            body: {
              working_rules: 'Rules',
              objective: 'Outcome',
              description: body.description,
              name: body.name,
            },
            idem,
          }),
          'projects',
          true,
        ),
        value,
      );
      assert.equal(
        await count(
          "SELECT count(*) FROM activity_log WHERE subject_id=$1 AND event='project_created' AND actor_id=$2",
          [value.id, ownerId],
        ),
        1,
      );
    },
  );
  await check(
    'agents cannot create projects, administer access or grant themselves access',
    async () => {
      const before = await count('SELECT count(*) FROM projects');
      for (const who of [writer, reader, outsider])
        error(
          await request(who, 'POST', '/projects', {
            body: { name: 'Forbidden project' },
            idem: key(),
          }),
          403,
          'forbidden',
        );
      assert.equal(await count('SELECT count(*) FROM projects'), before);
      for (const path of [
        '/projects/' + projects.shared.id + '/access',
        '/access',
        '/auth/tokens',
      ])
        status(
          await request(writer, 'POST', path, {
            body: { principal_id: writer.principalId, level: 'write' },
          }),
          404,
        );
      assert.equal(
        await count(
          'SELECT count(*) FROM project_access WHERE project_id=$1 AND principal_id=$2',
          [projects.hidden.id, writer.principalId],
        ),
        0,
      );
    },
  );
  await check(
    'project creation rejects managed fields and requires an idempotency key',
    async () => {
      const before = await count('SELECT count(*) FROM projects');
      for (const [field, value] of [
        ['status', 'archived'],
        ['workspace_id', foreignWorkspace],
        ['id', randomUUID()],
        ['version', 99],
        ['repo_url', 'https://user:fake-secret@example.test/repo'],
        ['next_task_number', 500],
        ['created_by_id', writer.principalId],
        ['project_access', [{ principal_id: writer.principalId }]],
      ])
        error(
          await request(owner, 'POST', '/projects', {
            body: { name: 'Closed fields', [field]: value },
            idem: key(),
          }),
          400,
          'validation_failed',
        );
      error(
        await request(owner, 'POST', '/projects', {
          body: { name: 'Missing key' },
        }),
        400,
        'validation_failed',
      );
      assert.equal(await count('SELECT count(*) FROM projects'), before);
    },
  );
  await check(
    'repository metadata is optional, fenced by project versions and compatible with legacy creation replay',
    async () => {
      const empty = {
        repo_url: null,
        repo_default_branch: null,
        repo_monorepo_dir: null,
      };
      const legacy = { name: 'Project without a repository' };
      const legacyKey = key();
      const create = (body, idem) =>
        request(owner, 'POST', '/projects', { body, idem });
      const original = created(await create(legacy, legacyKey), 'projects');
      assert.deepEqual(repoFields(original), empty);
      assert.equal(
        (
          await pool.query(
            `UPDATE public.idempotency_records SET response=response-$2::text[]
             WHERE resource_id=$1 AND operation='project.create'`,
            [original.id, Object.keys(empty)],
          )
        ).rowCount,
        1,
      );
      assert.deepEqual(
        created(await create(legacy, legacyKey), 'projects', true),
        original,
      );
      const metadata = {
        repo_url: 'https://repo.example.invalid/team/application.git',
        repo_default_branch: 'release/main',
        repo_monorepo_dir: 'apps/web',
      };
      const repoKey = key();
      const body = { name: 'Project with a repository', ...metadata };
      const configured = created(await create(body, repoKey), 'projects');
      assert.deepEqual(repoFields(configured), metadata);
      error(
        await create({ ...body, repo_default_branch: 'main' }, repoKey),
        409,
        'idempotency_conflict',
      );
      const patch = (who, target, body) =>
        request(who, 'PATCH', projectPath(target.id), {
          body,
          version: target.version,
        });
      await domain.setProjectAccess(pool, {
        projectId: configured.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: false,
      });
      for (const invalid of [
        { status: 'paused' },
        { repo_url: 'file:///private/repo' },
        { repo_url: 'https://example.invalid/repo?token=fake-secret' },
        { repo_default_branch: 'refs/heads/../main' },
        { repo_monorepo_dir: '../outside' },
        { repo_monorepo_dir: '/absolute' },
      ])
        error(
          await patch(writer, configured, invalid),
          400,
          'validation_failed',
        );
      const changed = project(
        await patch(writer, configured, {
          repo_default_branch: 'main',
          repo_monorepo_dir: null,
        }),
        200,
      );
      assert.equal(changed.version, configured.version + 1);
      assert.deepEqual(repoFields(changed), {
        ...metadata,
        repo_default_branch: 'main',
        repo_monorepo_dir: null,
      });
      error(
        await patch(writer, configured, empty),
        409,
        'conflict_stale_version',
      );
      assert.deepEqual(await getProject(writer, configured.id), changed);
      assert.deepEqual(
        repoFields(project(await patch(writer, changed, empty), 200)),
        empty,
      );
      assert.deepEqual(
        repoFields(await getProject(writer, configured.id)),
        empty,
      );
      assert.deepEqual(
        created(await create(body, repoKey), 'projects', true),
        configured,
      );
    },
  );
  await check(
    'task title-only creation has explicit safe defaults and exact public fields',
    async () => {
      const value = await createTask(writer, projects.shared.id, {
        title: 'A minimal task',
      });
      assert.equal(value.workspace_id, workspace);
      assert.equal(value.project_id, projects.shared.id);
      assert.equal(value.created_by_id, writer.principalId);
      assert.equal(value.lifecycle, 'open');
      assert.equal(value.assignee_id, null);
      assert.equal(value.assignee, null);
      assert.equal(value.description, '');
      assert.equal(value.acceptance_criteria, '');
      assert.equal(value.pull_enabled, false);
      assert.equal(value.priority, 'normal');
      assert.equal(value.due_date, null);
      assert.equal(value.version, 1);
      assert.equal(value.trashed_at, null);
      assert.equal(value.trashed_by_id, null);
      const audit = await taskAudit(value.id);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actor_id, writer.principalId);
      secretFree(audit);
    },
  );
  await check(
    'authored task text, Unicode and a calendar-only due date survive unchanged',
    async () => {
      const authored = {
        title: '  e\u0301 😀 <em>literal</em>  ',
        description: " Robert'); DROP TABLE tasks;--\nCafé ",
        acceptance_criteria: 'Keep\n  this spacing.',
        due_date: '2028-02-29',
      };
      const item = await createTask(owner, projects.shared.id, authored);
      const read = await getTask(writer, item.id);
      for (const field of Object.keys(authored))
        assert.equal(read[field], authored[field]);
      for (const due_date of ['0001-01-01', '9999-12-31']) {
        const boundary = await createTask(owner, projects.shared.id, {
          due_date,
        });
        assert.equal(boundary.due_date, due_date);
        assert.equal((await getTask(writer, boundary.id)).due_date, due_date);
        const changed = task(
          await update(owner, boundary, {
            due_date: due_date === '0001-01-01' ? '9999-12-31' : '0001-01-01',
          }),
        );
        assert.equal(
          changed.due_date,
          due_date === '0001-01-01' ? '9999-12-31' : '0001-01-01',
        );
        assert.equal(
          (await getTask(writer, changed.id)).due_date,
          changed.due_date,
        );
      }
      assert.ok((await count('SELECT count(*) FROM tasks')) > 0);
    },
  );
  await check(
    'task create rejects malformed values and all lifecycle/claim/actor fields',
    async () => {
      const base = { project_id: projects.shared.id, title: 'Strict task' };
      const bad = [
        { title: '' },
        { title: '   ' },
        { title: 'x'.repeat(201) },
        { title: '\ud800' },
        { description: null },
        { description: 'bad\0text' },
        { acceptance_criteria: 'x'.repeat(20_001) },
        { due_date: '2026-02-30' },
        { due_date: '0000-01-01' },
        { due_date: '2026-01-01T00:00:00Z' },
        { priority: 'highest' },
        { position: -1 },
        { position: 1.2 },
        { pull_enabled: 'true' },
      ];
      for (const patch of bad)
        error(
          await request(owner, 'POST', '/tasks', {
            body: { ...base, ...patch },
            idem: key(),
          }),
          400,
          'validation_failed',
        );
      for (const [field, value] of [
        ['lifecycle', 'done'],
        ['status', 'done'],
        ['id', randomUUID()],
        ['workspace_id', workspace],
        ['number', 999],
        ['version', 99],
        ['created_by_id', writer.principalId],
        ['trashed_at', new Date().toISOString()],
        ['trashed_by_id', writer.principalId],
        ['parent_id', randomUUID()],
        ['claim_generation', randomUUID()],
        ['claim_id', randomUUID()],
        ['blocked', false],
        ['dependencies', []],
      ])
        error(
          await request(owner, 'POST', '/tasks', {
            body: { ...base, [field]: value },
            idem: key(),
          }),
          400,
          'validation_failed',
        );
    },
  );
  await check(
    'task read/write matrices distinguish read-only from absent access without leaking foreign IDs',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      assert.equal((await getTask(reader, item.id)).id, item.id);
      for (const who of [reader, outsider]) {
        const expected = who === reader ? 403 : 404;
        error(
          await request(who, 'POST', '/tasks', {
            body: { project_id: projects.shared.id, title: 'Denied' },
            idem: key(),
          }),
          expected,
        );
        error(await update(who, item, { title: 'Denied' }), expected);
        error(await trash(who, item), expected);
        error(await restore(who, item), expected);
      }
      for (const path of [
        taskPath(foreignTask.id),
        taskPath(randomUUID()),
        listPath(foreignProject),
        readyPath(foreignProject),
        listPath(projects.hidden.id),
      ])
        error(await request(writer, 'GET', path), 404, 'not_found');
      error(
        await request(owner, 'GET', taskPath(foreignTask.id)),
        404,
        'not_found',
      );
      error(
        await request(outsider, 'GET', taskPath(item.id)),
        404,
        'not_found',
      );
      error(
        await request(reader, 'GET', readyPath(projects.shared.id)),
        403,
        'forbidden',
      );
    },
  );
  await check(
    'cookie writes require CSRF while valid bearer writes do not need a browser token',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      const before = await snapshotTask(item.id);
      for (const [method, path, body] of [
        ['POST', '/projects', { name: 'CSRF blocked' }],
        [
          'POST',
          '/tasks',
          { project_id: projects.shared.id, title: 'CSRF blocked' },
        ],
        ['PATCH', taskPath(item.id), { title: 'CSRF blocked' }],
        ['DELETE', taskPath(item.id)],
        ['POST', `${taskPath(item.id)}/restore`],
      ])
        error(
          await request(owner, method, path, {
            body,
            idem: key(),
            version: item.version,
            csrf: false,
          }),
          403,
          'forbidden',
        );
      assert.equal(await snapshotTask(item.id), before);
      const written = task(
        await update(writer, item, { description: 'Bearer planning edit' }),
      );
      assert.equal(written.description, 'Bearer planning edit');
      error(
        await request(owner, 'POST', '/tasks', {
          body: { project_id: projects.shared.id, title: 'Wrong origin' },
          idem: key(),
          headers: { Origin: 'http://other-origin.test' },
        }),
        403,
        'forbidden',
      );
    },
  );
  await check(
    'agents may assign human-owner work without granting project or membership rights',
    async () => {
      const item = await createTask(writer, projects.shared.id, {
        assignee_id: ownerId,
      });
      assert.equal(item.assignee_id, ownerId);
      assert.deepEqual(item.assignee, {
        id: ownerId,
        kind: 'human',
        display_name: 'Core owner',
      });
      const changed = task(
        await update(writer, item, { assignee_id: secondWriter.principalId }),
      );
      assert.equal(changed.assignee?.id, secondWriter.principalId);
      assert.equal(changed.assignee?.kind, 'agent');
      assert.equal(
        (await taskAudit(item.id)).at(-1).actor_id,
        writer.principalId,
      );
    },
  );
  await check(
    'assignees must be active workspace participants with applicable write access',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      for (const assignee of [
        foreignPrincipal,
        disabled.principalId,
        reader.principalId,
        outsider.principalId,
        randomUUID(),
      ]) {
        error(
          await request(owner, 'POST', '/tasks', {
            body: {
              project_id: projects.shared.id,
              title: 'Invalid assignment',
              assignee_id: assignee,
            },
            idem: key(),
          }),
          400,
          'validation_failed',
        );
        const before = await snapshotTask(item.id);
        error(
          await update(owner, item, { assignee_id: assignee }),
          400,
          'validation_failed',
        );
        assert.equal(await snapshotTask(item.id), before);
      }
    },
  );
  await check(
    'metadata PATCH preserves attribution and forbids task moves/lifecycle/claim administration',
    async () => {
      const item = await createTask(writer, projects.shared.id);
      const before = await snapshotTask(item.id);
      for (const patch of [
        {},
        { due_date: '0000-01-01' },
        { project_id: projects.second.id },
        { workspace_id: workspace },
        { lifecycle: 'done' },
        { status: 'cancelled' },
        { parent_id: randomUUID() },
        { claim_generation: randomUUID() },
        { version: item.version },
        { created_by_id: ownerId },
        { number: 99 },
        { trashed_at: new Date().toISOString() },
        { assignee: { id: ownerId } },
        { force: true },
      ])
        error(await update(owner, item, patch), 400, 'validation_failed');
      assert.equal(await snapshotTask(item.id), before);
      const value = task(
        await update(owner, item, {
          title: 'Edited title',
          description: 'New description',
          acceptance_criteria: 'Acceptance',
          priority: 'urgent',
          position: 3,
          due_date: '2027-01-05',
        }),
      );
      assert.equal(value.version, item.version + 1);
      assert.equal(value.created_by_id, writer.principalId);
      assert.equal(value.project_id, item.project_id);
      assert.equal(value.number, item.number);
      assert.equal(value.due_date, '2027-01-05');
      const audit = (await taskAudit(item.id)).at(-1);
      assert.equal(audit.actor_id, ownerId);
      assert.equal(audit.event, 'task_updated');
      secretFree(audit.metadata);
    },
  );
  await check(
    'PATCH, trash and restore require strong bounded If-Match versions',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      for (const version of [
        undefined,
        '1',
        '*',
        'W/"1"',
        '"2147483648"',
        '"1", "2"',
      ]) {
        error(
          await update(owner, item, { title: 'Not applied' }, { version }),
          409,
          'conflict_stale_version',
        );
        error(
          await trash(owner, item, key(), { version }),
          409,
          'conflict_stale_version',
        );
        error(
          await restore(owner, item, key(), { version }),
          409,
          'conflict_stale_version',
        );
      }
      assert.equal((await getTask(owner, item.id)).version, item.version);
    },
  );
  await check(
    'stale and concurrent PATCH requests produce one version and one audit winner',
    async () => {
      const item = await createTask(owner, projects.race.id);
      const beforeAudit = (await taskAudit(item.id)).length;
      const results = await Promise.all([
        update(owner, item, { title: 'First racer' }),
        update(owner, item, { title: 'Second racer' }),
      ]);
      assert.deepEqual(results.map((value) => value.status).sort(), [200, 409]);
      const value = await getTask(owner, item.id);
      assert.equal(value.version, item.version + 1);
      assert.equal((await taskAudit(item.id)).length, beforeAudit + 1);
      error(
        await update(owner, item, { title: 'Stale writer' }),
        409,
        'conflict_stale_version',
      );
    },
  );
  await check(
    'concurrent creates allocate stable unique non-reused task numbers',
    async () => {
      const target = await makeProject('Number allocation');
      const values = await Promise.all(
        Array.from({ length: 8 }, () => createTask(owner, target.id)),
      );
      assert.deepEqual(
        values.map((value) => value.number).sort((a, b) => a - b),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      const removed = task(await trash(owner, values[0]));
      assert.equal(removed.number, values[0].number);
      const next = await createTask(owner, target.id);
      assert.equal(next.number, 9);
      const restored = task(await restore(owner, removed));
      assert.equal(restored.id, values[0].id);
      assert.equal(restored.number, values[0].number);
    },
  );
  await check(
    'flat ready work includes permitted pull and resumable assignments before pagination',
    async () => {
      const target = projects.ready.id;
      const own = await createTask(owner, target, {
        assignee_id: writer.principalId,
        priority: 'urgent',
        position: 1,
      });
      const urgentLater = await createTask(owner, target, {
        assignee_id: writer.principalId,
        priority: 'urgent',
        position: 4,
      });
      const high = await createTask(owner, target, {
        assignee_id: writer.principalId,
        priority: 'high',
        position: 0,
      });
      const low = await createTask(owner, target, {
        assignee_id: writer.principalId,
        priority: 'low',
        position: 0,
      });
      await createTask(owner, target, {
        assignee_id: ownerId,
        priority: 'urgent',
        position: 0,
      });
      await createTask(owner, target, {
        assignee_id: secondWriter.principalId,
      });
      const pull = await createTask(owner, target, {
        pull_enabled: true,
        priority: 'urgent',
        position: 0,
      });
      const trashed = await createTask(owner, target, {
        assignee_id: writer.principalId,
      });
      task(await trash(owner, trashed));
      let resumable;
      for (const lifecycle of ['in_progress', 'done', 'cancelled']) {
        const value = await createTask(owner, target, {
          assignee_id: writer.principalId,
        });
        await pool.query('UPDATE tasks SET lifecycle=$2 WHERE id=$1', [
          value.id,
          lifecycle,
        ]);
        if (lifecycle === 'in_progress') resumable = value;
      }
      const ready = list(await request(writer, 'GET', readyPath(target)), true);
      assert.deepEqual(
        ready.tasks.map((value) => value.id),
        [pull.id, own.id, urgentLater.id, high.id, resumable.id, low.id],
      );
      const firstPage = list(
        await request(writer, 'GET', readyPath(target, { limit: '1' })),
        true,
      );
      assert.deepEqual(
        firstPage.tasks.map((value) => value.id),
        [pull.id],
      );
      assert.ok(
        ready.tasks.every(
          (value) =>
            (value.assignee_id === writer.principalId ||
              (value.assignee_id === null &&
                value.pull_enabled &&
                value.selection_reason === 'agent_pull')) &&
            ['open', 'in_progress'].includes(value.lifecycle) &&
            value.active_claim === null &&
            value.trashed_at === null,
        ),
      );
      await domain.setProjectAccess(pool, {
        projectId: target,
        principalId: writer.principalId,
        level: 'read',
        pullEnabled: false,
      });
      try {
        error(
          await request(writer, 'GET', readyPath(target)),
          403,
          'forbidden',
        );
      } finally {
        await domain.setProjectAccess(pool, {
          projectId: target,
          principalId: writer.principalId,
          level: 'write',
          pullEnabled: true,
        });
      }
    },
  );
  await check(
    'SQL ready whitespace matches the ECMAScript readiness rule',
    async () => {
      const { ECMASCRIPT_WHITESPACE_PATTERN: pattern } =
        await import('../packages/domain/dist/readiness.js');
      const blank = [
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
      const present = ['\u0085', '\u200b', 'a', '\u{1f600}', ' a '];
      for (const value of [...blank, ...present]) {
        const row = (
          await pool.query(`SELECT ($1 COLLATE "C") !~ $2 AS present`, [
            value,
            pattern,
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
    'strict readiness filters the ready queue before pagination and keeps claim authority',
    async () => {
      const strict = await makeProject('Strict ready queue');
      await domain.setProjectAccess(pool, {
        projectId: strict.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: true,
      });
      let current = strict;
      const patchPolicy = async (readiness_policy) => {
        current = project(
          await request(owner, 'PATCH', projectPath(current.id), {
            body: { readiness_policy },
            version: current.version,
          }),
          200,
        );
        return current;
      };
      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: false,
      });

      const blank = await createTask(owner, strict.id, {
        description: ' ',
        acceptance_criteria: 'done',
        priority: 'urgent',
        position: 0,
        pull_enabled: true,
      });
      const nbsp = await createTask(owner, strict.id, {
        description: '\u00a0',
        acceptance_criteria: 'done',
        priority: 'urgent',
        position: 1,
        pull_enabled: true,
      });
      const high = await createTask(owner, strict.id, {
        description: '\u0085',
        acceptance_criteria: 'done',
        priority: 'high',
        position: 0,
        pull_enabled: true,
      });
      const criteria = await createTask(owner, strict.id, {
        description: 'ok',
        acceptance_criteria: '\u200b',
        priority: 'normal',
        position: 0,
        pull_enabled: true,
      });
      const assigned = await createTask(owner, strict.id, {
        description: 'ok',
        acceptance_criteria: 'done',
        assignee_id: writer.principalId,
        priority: 'normal',
        position: 1,
      });
      const blankCriteria = await createTask(owner, strict.id, {
        description: 'ok',
        acceptance_criteria: '',
        priority: 'low',
        position: 0,
        pull_enabled: true,
      });

      const ready = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        ready.tasks.map((value) => [value.id, value.selection_reason]),
        [
          [high.id, 'agent_pull'],
          [criteria.id, 'agent_pull'],
          [assigned.id, 'assigned_open'],
          [blankCriteria.id, 'agent_pull'],
        ],
      );

      // Ordinary strict listing is unchanged: the excluded task is still
      // visible with its diagnostics and its original text.
      const listed = list(
        await request(writer, 'GET', listPath(strict.id)),
        false,
      );
      const listedBlank = listed.tasks.find((value) => value.id === blank.id);
      assert.ok(
        listedBlank,
        'strict listing must still contain the blank task',
      );
      assert.equal(listedBlank.description, ' ');
      assert.equal(listedBlank.readiness.policy_mode, 'strict');
      assert.ok(
        listedBlank.readiness.missing.includes('description'),
        'strict listing must report the missing description',
      );
      assert.equal(listedBlank.readiness.ready_for_handoff, false);

      const firstPage = list(
        await request(writer, 'GET', readyPath(strict.id, { limit: '2' })),
        true,
      );
      assert.deepEqual(
        firstPage.tasks.map((value) => value.id),
        [high.id, criteria.id],
      );
      assert.ok(firstPage.next_cursor, 'first page must offer continuation');
      const secondPage = list(
        await request(
          writer,
          'GET',
          readyPath(strict.id, { limit: '2', cursor: firstPage.next_cursor }),
        ),
        true,
      );
      assert.deepEqual(
        secondPage.tasks.map((value) => value.id),
        [assigned.id, blankCriteria.id],
      );

      error(
        await request(writer, 'POST', `/tasks/${blank.id}/claim`, {
          body: {},
          version: blank.version,
          idem: key(),
        }),
        409,
        'not_ready_for_handoff',
      );
      assert.equal((await getTask(writer, blank.id)).active_claim, null);

      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: true,
      });
      const withCriteria = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        withCriteria.tasks.map((value) => value.id),
        [high.id, criteria.id, assigned.id],
      );

      await patchPolicy({
        mode: 'strict',
        require_description: false,
        require_acceptance_criteria: false,
      });
      const permissive = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        permissive.tasks.map((value) => value.id),
        [
          blank.id,
          nbsp.id,
          high.id,
          criteria.id,
          assigned.id,
          blankCriteria.id,
        ],
      );

      await patchPolicy({
        mode: 'strict',
        require_description: true,
        require_acceptance_criteria: false,
      });
      const restored = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        restored.tasks.map((value) => value.id),
        [high.id, criteria.id, assigned.id, blankCriteria.id],
      );

      const revived = task(
        await update(owner, blank, { description: 'now substantive' }),
      );
      const afterText = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        afterText.tasks.map((value) => value.id),
        [revived.id, high.id, criteria.id, assigned.id, blankCriteria.id],
      );
      await update(owner, revived, { description: ' ' });
      const afterBlank = list(
        await request(writer, 'GET', readyPath(strict.id)),
        true,
      );
      assert.deepEqual(
        afterBlank.tasks.map((value) => value.id),
        [high.id, criteria.id, assigned.id, blankCriteria.id],
      );

      const advisory = await makeProject('Advisory ready queue');
      await domain.setProjectAccess(pool, {
        projectId: advisory.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: true,
      });
      const advisoryBlank = await createTask(owner, advisory.id, {
        description: ' ',
        acceptance_criteria: '',
        priority: 'normal',
        position: 0,
        pull_enabled: true,
      });
      const advisoryReady = list(
        await request(writer, 'GET', readyPath(advisory.id)),
        true,
      );
      assert.deepEqual(
        advisoryReady.tasks.map((value) => value.id),
        [advisoryBlank.id],
      );

      await domain.setProjectAccess(pool, {
        projectId: strict.id,
        principalId: writer.principalId,
        level: 'read',
        pullEnabled: false,
      });
      try {
        error(
          await request(writer, 'GET', readyPath(strict.id)),
          403,
          'forbidden',
        );
      } finally {
        await domain.setProjectAccess(pool, {
          projectId: strict.id,
          principalId: writer.principalId,
          level: 'write',
          pullEnabled: true,
        });
      }
    },
  );
  await check(
    'both lock orders for two eligible agents pulling one task leave exactly one claim',
    async () => {
      for (const [first, second] of [
        [writer, secondWriter],
        [secondWriter, writer],
      ]) {
        const target = await makeProject('Contested agent pull');
        await setPullGrant(target, first, true);
        await setPullGrant(target, second, true);
        const item = await createTask(owner, target.id, { pull_enabled: true });
        assert.equal(item.assignee_id, null);
        for (const who of [first, second]) {
          const page = list(
            await request(who, 'GET', readyPath(target.id)),
            true,
          );
          assert.deepEqual(
            page.tasks.map(({ id, version, selection_reason }) => [
              id,
              version,
              selection_reason,
            ]),
            [[item.id, item.version, 'agent_pull']],
          );
        }

        const winningKey = key();
        const losingKey = key();
        const [winner, loser] = await raceInOrder(
          'claims',
          () => invoke(first, item, 'claim', {}, { idem: winningKey }),
          () => invoke(second, item, 'claim', {}, { idem: losingKey }),
        );
        const acquired = commandResult(winner);
        error(loser, 409, 'conflict_existing_claim');
        const generation = acquired.active_claim.generation;
        assert.equal(acquired.lifecycle, 'in_progress');
        assert.equal(acquired.version, item.version + 1);
        assert.equal(acquired.assignee_id, first.principalId);
        assert.equal(acquired.active_claim.principal_id, first.principalId);
        assert.deepEqual(await getTask(owner, item.id), acquired);
        assert.deepEqual(await claimRows(item.id), [
          { generation, principal_id: first.principalId, state: 'active' },
        ]);
        assert.deepEqual(
          (await taskAudit(item.id)).filter(
            ({ event }) => event === 'task_claimed',
          ),
          [
            {
              event: 'task_claimed',
              actor_id: first.principalId,
              subject_id: item.id,
              metadata: {
                project_id: target.id,
                previous_version: item.version,
                version: acquired.version,
                generation,
                previous_assignee_id: null,
                assignee_id: first.principalId,
                selection_reason: 'agent_pull',
              },
            },
          ],
        );
        assert.deepEqual(
          (
            await pool.query(
              `SELECT principal_id,key_hash,response_status,response
               FROM public.idempotency_records
               WHERE resource_id=$1 AND operation='task.claim'`,
              [item.id],
            )
          ).rows,
          [
            {
              principal_id: first.principalId,
              key_hash: hash(winningKey),
              response_status: 200,
              response: acquired,
            },
          ],
        );
        assert.deepEqual(
          commandResult(
            await invoke(first, item, 'claim', {}, { idem: winningKey }),
            true,
          ),
          acquired,
        );

        const released = commandResult(
          await invoke(first, acquired, 'release', { generation }),
        );
        assert.equal(released.lifecycle, 'in_progress');
        assert.equal(released.assignee_id, first.principalId);
        assert.equal(released.active_claim, null);
        assert.deepEqual(await claimRows(item.id), [
          { generation, principal_id: first.principalId, state: 'released' },
        ]);
        assert.deepEqual(await readyIds(first, target), [item.id]);
        assert.deepEqual(await readyIds(second, target), []);
        const beforeForeignClaim = await snapshotTask(item.id);
        error(
          await invoke(second, released, 'claim', {}, { idem: losingKey }),
          409,
          'conflict_foreign_claim',
        );
        assert.equal(await snapshotTask(item.id), beforeForeignClaim);

        await setPullGrant(target, second, false);
        const reassigned = task(
          await update(owner, released, {
            assignee_id: second.principalId,
            pull_enabled: false,
          }),
        );
        assert.equal(reassigned.assignee_id, second.principalId);
        assert.equal(reassigned.pull_enabled, false);
        assert.equal(reassigned.active_claim, null);
        assert.deepEqual(
          (await taskAudit(item.id)).filter(
            ({ event }) => event === 'task_updated',
          ),
          [
            {
              event: 'task_updated',
              actor_id: ownerId,
              subject_id: item.id,
              metadata: {
                project_id: target.id,
                changed_fields: ['assignee_id', 'pull_enabled'],
                previous_version: released.version,
                version: reassigned.version,
                previous_assignee_id: first.principalId,
                assignee_id: second.principalId,
                previous_pull_enabled: true,
                pull_enabled: false,
              },
            },
          ],
        );
        assert.deepEqual(await readyIds(first, target), []);
        const afterAssignment = list(
          await request(second, 'GET', readyPath(target.id)),
          true,
        );
        assert.deepEqual(
          afterAssignment.tasks.map(({ id, selection_reason }) => [
            id,
            selection_reason,
          ]),
          [[item.id, 'assigned_resume']],
        );
        const next = commandResult(await invoke(second, reassigned, 'claim'));
        assert.equal(next.active_claim.principal_id, second.principalId);
        assert.notEqual(next.active_claim.generation, generation);
        commandResult(
          await invoke(second, next, 'release', {
            generation: next.active_claim.generation,
          }),
        );
      }
    },
  );
  await check(
    'pull grant changes and claims serialize against the current grant without changing the task version',
    async () => {
      for (const grantFirst of [true, false]) {
        const target = await makeProject('Pull grant versus claim');
        await setPullGrant(target, writer, true);
        const item = await createTask(owner, target.id, { pull_enabled: true });
        assert.deepEqual(await readyIds(writer, target), [item.id]);
        const before = await snapshotTask(item.id);
        const revokePull = () => setPullGrant(target, writer, false);
        const claim = () => invoke(writer, item, 'claim');
        const [grant, response] = grantFirst
          ? await raceInOrder('project_access', revokePull, claim)
          : (await raceInOrder('claims', claim, revokePull)).reverse();
        assert.deepEqual(grant, { changed: true });
        assert.deepEqual(await readyIds(writer, target), []);
        if (grantFirst) {
          error(response, 403, 'forbidden');
          assert.equal(await snapshotTask(item.id), before);
          assert.deepEqual(await claimRows(item.id), []);
        } else {
          const acquired = commandResult(response);
          const generation = acquired.active_claim.generation;
          assert.equal(acquired.version, item.version + 1);
          assert.deepEqual(await getTask(writer, item.id), acquired);
          assert.deepEqual(await claimRows(item.id), [
            { generation, principal_id: writer.principalId, state: 'active' },
          ]);
          const released = commandResult(
            await invoke(writer, acquired, 'release', { generation }),
          );
          assert.equal(released.assignee_id, writer.principalId);
          assert.deepEqual(await readyIds(writer, target), [item.id]);
        }
      }
    },
  );
  await check(
    'paused projects permit planning and archived projects reject content writes without touching other projects',
    async () => {
      const paused = await createTask(owner, projects.paused.id, {
        assignee_id: writer.principalId,
      });
      const archived = await createTask(owner, projects.archived.id);
      const otherProject = await readinessProject('Other active project');
      const otherItem = await createTask(owner, otherProject.id, {
        assignee_id: writer.principalId,
      });
      const otherClaim = commandResult(
        await invoke(writer, otherItem, 'claim'),
      );
      const source = await createIdea(owner, projects.archived.id);
      const asked = await request(
        owner,
        'POST',
        `${projectPath(projects.archived.id)}/questions`,
        {
          body: { addressee_id: ownerId, text: 'A question before archive' },
          idem: key(),
        },
      );
      status(asked, 201);
      const { question } = contracts.questionWriteResponseSchema.parse(
        asked.value,
      );
      project(await changeProject(owner, projects.paused, 'pause'), 200);
      const archivedProject = project(
        await changeProject(owner, projects.archived, 'archive'),
        200,
      );
      assert.equal(archivedProject.status, 'archived');
      const currentPaused = await getTask(writer, paused.id);
      assert.equal(currentPaused.version, paused.version + 1);
      const edit = task(
        await update(writer, currentPaused, {
          description: 'Planning while paused',
        }),
      );
      const deleted = task(await trash(writer, edit));
      task(await restore(writer, deleted));
      await createTask(writer, projects.paused.id);
      assert.equal(
        list(await request(writer, 'GET', readyPath(projects.paused.id)), true)
          .returned,
        0,
      );
      const currentArchived = await getTask(owner, archived.id);
      assert.equal(currentArchived.version, archived.version + 1);
      for (const operation of [
        () =>
          request(owner, 'PATCH', projectPath(archivedProject.id), {
            body: { repo_url: 'https://example.invalid/repo' },
            version: archivedProject.version,
          }),
        () =>
          request(owner, 'POST', '/tasks', {
            body: {
              project_id: projects.archived.id,
              title: 'Not archived write',
            },
            idem: key(),
          }),
        () => update(owner, currentArchived, { title: 'Denied' }),
        () => trash(owner, currentArchived),
        () => restore(owner, currentArchived),
        () => convertIdea(owner, source),
        () =>
          request(owner, 'POST', `/questions/${question.id}/answers`, {
            body: { answer: 'Denied' },
            version: question.version,
            idem: key(),
          }),
      ])
        error(await operation(), 409, 'project_archived');
      assert.deepEqual(await getIdea(owner, source.id), source);
      assert.deepEqual(
        await getProject(owner, archivedProject.id),
        archivedProject,
      );
      assert.deepEqual(
        await getTask(owner, currentArchived.id),
        currentArchived,
      );
      assert.deepEqual(await getProject(writer, otherProject.id), {
        ...otherProject,
        current_role: 'contributor',
      });
      assert.deepEqual(await getTask(writer, otherItem.id), otherClaim);
      assert.equal(
        list(await request(owner, 'GET', readyPath(projects.archived.id)), true)
          .returned,
        0,
      );
    },
  );
  await check(
    'project lifecycle rejects stale, unauthorised and invalid transitions without writes',
    async () => {
      const target = await readinessProject(
        'Lifecycle authority and state matrix',
      );
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const stored = await createTask(owner, target.id, {
        assignee_id: writer.principalId,
      });
      for (const [who, item, expected, code] of [
        [null, target, 401, 'unauthenticated'],
        [reader, target, 403, 'forbidden'],
        [outsider, target, 404, 'not_found'],
        [owner, { ...target, id: foreignProject }, 404, 'not_found'],
      ])
        error(await changeProject(who, item, 'pause'), expected, code);
      for (const version of [
        undefined,
        '*',
        `W/"${target.version}"`,
        target.version + 1,
      ])
        error(
          await changeProject(writer, target, 'pause', { version }),
          409,
          'conflict_stale_version',
        );
      error(await changeProject(owner, target, 'pause', { csrf: false }), 403);
      error(
        await changeProject(writer, target, 'pause', {
          body: { status: 'paused' },
        }),
        400,
        'validation_failed',
      );
      error(
        await changeProject(writer, target, 'resume'),
        409,
        'invalid_transition',
      );
      error(
        await changeProject(writer, target, 'unarchive', {
          body: { status: 'active' },
        }),
        409,
        'invalid_transition',
      );
      assert.deepEqual(await projectStatusAudit(target.id), []);
      assert.deepEqual(await getProject(writer, target.id), {
        ...target,
        current_role: 'contributor',
      });
      assert.deepEqual(await getTask(writer, stored.id), stored);

      const paused = project(
        await changeProject(writer, target, 'pause', { body: {} }),
        200,
      );
      assert.equal(paused.status, 'paused');
      error(
        await changeProject(writer, paused, 'pause'),
        409,
        'invalid_transition',
      );
      const archived = project(
        await changeProject(writer, paused, 'archive'),
        200,
      );
      assert.equal(archived.status, 'archived');
      for (const action of ['pause', 'resume', 'archive'])
        error(
          await changeProject(writer, archived, action),
          409,
          'invalid_transition',
        );
      for (const body of [
        undefined,
        {},
        { status: 'archived' },
        { status: 'active', force: true },
      ])
        error(
          await changeProject(writer, archived, 'unarchive', { body }),
          400,
          'validation_failed',
        );
      const unarchived = project(
        await changeProject(writer, archived, 'unarchive', {
          body: { status: 'paused' },
        }),
        200,
      );
      assert.equal(unarchived.status, 'paused');
      assert.equal(unarchived.version, target.version + 3);
      assert.deepEqual(await readyIds(writer, unarchived), []);
      assert.equal(
        (await getTask(writer, stored.id)).version,
        stored.version + 3,
      );
      assert.deepEqual(await claimRows(stored.id), []);
      assert.deepEqual(
        (await projectStatusAudit(target.id)).map(({ event, actor_id }) => [
          event,
          actor_id,
        ]),
        ['project_paused', 'project_archived', 'project_unarchived'].map(
          (event) => [event, writer.principalId],
        ),
      );
    },
  );

  for (const action of ['pause', 'archive']) {
    for (const claimFirst of [false, true]) {
      await check(
        `${action} and claim serialize with ${claimFirst ? 'claim' : action} holding the project lock first`,
        async () => {
          const target = await readinessProject(`Concurrent project ${action}`);
          const item = await createTask(owner, target.id, {
            assignee_id: writer.principalId,
          });
          const claimKey = key();
          const claim = () =>
            invoke(writer, item, 'claim', {}, { idem: claimKey });
          const change = () => changeProject(owner, target, action);
          assert.deepEqual(await readyIds(writer, target), [item.id]);
          const [claimResponse, changeResponse] = claimFirst
            ? await raceInOrder('claims', claim, change)
            : (await raceInOrder('projects', change, claim)).reverse();

          const transitionCommits = action === 'pause' || !claimFirst;
          const expectedState = transitionCommits
            ? action === 'pause'
              ? 'paused'
              : 'archived'
            : 'active';
          const committedProject = await getProject(writer, target.id);
          assert.equal(committedProject.status, expectedState);
          assert.equal(
            committedProject.version,
            target.version + Number(transitionCommits),
          );
          if (transitionCommits)
            assert.deepEqual(project(changeResponse, 200), {
              ...committedProject,
              current_role: 'owner',
            });
          else error(changeResponse, 409, 'conflict_existing_claim');

          const committedTask = await getTask(writer, item.id);
          assert.equal(
            committedTask.version,
            item.version + Number(transitionCommits) + Number(claimFirst),
          );
          assert.equal(
            committedTask.lifecycle,
            claimFirst ? 'in_progress' : 'open',
          );
          assert.equal(committedTask.assignee_id, writer.principalId);
          assert.equal(committedTask.completion, null);
          if (claimFirst) {
            const acquired = commandResult(claimResponse);
            assert.equal(acquired.version, item.version + 1);
            assert.deepEqual(committedTask.active_claim, acquired.active_claim);
            assert.deepEqual(await claimRows(item.id), [
              {
                generation: acquired.active_claim.generation,
                principal_id: writer.principalId,
                state: 'active',
              },
            ]);
          } else {
            error(
              claimResponse,
              409,
              action === 'pause' ? 'project_paused' : 'project_archived',
            );
            assert.equal(committedTask.active_claim, null);
            assert.deepEqual(await claimRows(item.id), []);
          }
          assert.deepEqual(await readyIds(writer, target), []);
          const audit = await projectStatusAudit(target.id);
          if (transitionCommits) {
            assert.deepEqual(audit, [
              {
                event: `project_${expectedState}`,
                actor_id: ownerId,
                metadata: {
                  previous_status: 'active',
                  status: expectedState,
                  previous_version: target.version,
                  version: committedProject.version,
                  affected_task_count: 1,
                },
              },
            ]);
          } else assert.deepEqual(audit, []);
          assert.equal(
            await count(
              'SELECT count(*) FROM public.idempotency_records WHERE key_hash=$1',
              [hash(claimKey)],
            ),
            Number(claimFirst),
          );

          if (action === 'archive' && claimFirst) {
            const generation = committedTask.active_claim.generation;
            const released = commandResult(
              await invoke(writer, committedTask, 'release', { generation }),
            );
            const archived = project(
              await changeProject(owner, committedProject, 'archive'),
              200,
            );
            assert.equal(archived.status, 'archived');
            assert.equal(
              (await getTask(writer, item.id)).version,
              released.version + 1,
            );
            const restored = project(
              await changeProject(writer, archived, 'unarchive', {
                body: { status: 'active' },
              }),
              200,
            );
            assert.equal(restored.status, 'active');
            const resumable = await getTask(writer, item.id);
            assert.equal(resumable.active_claim, null);
            assert.equal(resumable.assignee_id, writer.principalId);
            assert.deepEqual(await claimRows(item.id), [
              {
                generation,
                principal_id: writer.principalId,
                state: 'released',
              },
            ]);
            const reacquired = commandResult(
              await invoke(writer, resumable, 'claim'),
            );
            assert.notEqual(reacquired.active_claim.generation, generation);
            error(
              await invoke(
                writer,
                reacquired,
                'complete',
                claimCompletion(generation),
              ),
              409,
              'claim_invalid_generation',
            );
          }
        },
      );
    }
  }

  await check(
    'pause preserves collaboration and claims while resume requires a fresh task version',
    async () => {
      const target = await readinessProject('Paused collaboration and resume');
      const item = await createTask(owner, target.id, {
        assignee_id: writer.principalId,
      });
      const claimed = commandResult(await invoke(writer, item, 'claim'));
      const generation = claimed.active_claim.generation;
      const archivedAttempt = await changeProject(owner, target, 'archive');
      error(archivedAttempt, 409, 'conflict_existing_claim');
      const archivedAudit = await projectStatusAudit(target.id);
      assert.deepEqual(archivedAudit, []);
      const paused = project(await changeProject(owner, target, 'pause'), 200);
      const pausedTask = await getTask(writer, item.id);
      assert.equal(pausedTask.version, claimed.version + 1);
      assert.deepEqual(pausedTask.active_claim, claimed.active_claim);
      error(
        await invoke(
          writer,
          pausedTask,
          'complete',
          claimCompletion(generation),
        ),
        409,
        'project_paused',
      );
      error(
        await changeProject(owner, paused, 'archive'),
        409,
        'conflict_existing_claim',
      );
      const planned = task(
        await update(writer, pausedTask, {
          description: 'Planning remains possible',
        }),
      );
      const asked = await invoke(writer, planned, 'questions', {
        addressee_id: ownerId,
        text: 'Confirm scope before resuming?',
        blocking: true,
      });
      status(asked, 201);
      const { question } = contracts.questionWriteResponseSchema.parse(
        asked.value,
      );
      const answered = await request(
        owner,
        'POST',
        `/questions/${question.id}/answers`,
        {
          body: { answer: 'Scope confirmed' },
          version: question.version,
          idem: key(),
        },
      );
      status(answered, 200);
      const { task: answeredTask } =
        contracts.questionWriteResponseSchema.parse(answered.value);
      assert.equal(answeredTask.blocking_question_count, 0);

      const progress = await invoke(writer, answeredTask, 'results', {
        generation,
        result: 'Work done before pause',
      });
      status(progress, 200);
      assert.equal(progress.value.progress.note, 'Work done before pause');
      const handed = await invoke(writer, progress.value.task, 'handoff', {
        generation,
        note: 'Saved while paused',
        release: false,
      });
      status(handed, 200);
      const preResume = handed.value.task;
      assert.equal(preResume.active_claim.generation, generation);

      const resumed = project(
        await changeProject(writer, paused, 'resume'),
        200,
      );
      assert.equal(resumed.status, 'active');
      error(
        await invoke(
          writer,
          preResume,
          'complete',
          claimCompletion(generation),
        ),
        409,
        'conflict_stale_version',
      );
      const current = await getTask(writer, item.id);
      assert.equal(current.version, preResume.version + 1);
      assert.deepEqual(current.active_claim, preResume.active_claim);
      const pauseAgain = project(
        await changeProject(owner, resumed, 'pause'),
        200,
      );
      error(
        await invoke(writer, current, 'release', { generation }),
        409,
        'conflict_stale_version',
      );
      const currentPaused = await getTask(writer, item.id);
      const released = commandResult(
        await invoke(writer, currentPaused, 'release', { generation }),
      );
      assert.equal(released.active_claim, null);
      assert.equal(released.lifecycle, 'in_progress');
      assert.equal(released.assignee_id, writer.principalId);
      assert.deepEqual(await readyIds(writer, pauseAgain), []);
      const activeAgain = project(
        await changeProject(owner, pauseAgain, 'resume'),
        200,
      );
      assert.deepEqual(await readyIds(writer, activeAgain), [item.id]);
    },
  );
  await check(
    'version exhaustion rolls back the project transition and every task version together',
    async () => {
      const target = await makeProject('Exhausted task version');
      const regular = await createTask(owner, target.id);
      const exhausted = await createTask(owner, target.id);
      await pool.query(
        'UPDATE public.tasks SET version=2147483647 WHERE id=$1',
        [exhausted.id],
      );
      const snapshot = await getTask(owner, exhausted.id);
      error(
        await changeProject(owner, target, 'pause'),
        503,
        'service_unavailable',
      );
      assert.deepEqual(await getProject(owner, target.id), target);
      assert.deepEqual(await getTask(owner, regular.id), regular);
      assert.deepEqual(await getTask(owner, exhausted.id), snapshot);
      assert.deepEqual(await projectStatusAudit(target.id), []);
    },
  );
  await check(
    'task lists filter before pagination and bind opaque cursors to their query/project',
    async () => {
      const target = projects.pagination.id;
      const values = [];
      for (let index = 0; index < 7; index++)
        values.push(
          await createTask(owner, target, {
            title: `Page ${index}`,
            assignee_id: index % 2 ? ownerId : null,
            position: index,
          }),
        );
      const selected = [];
      let cursor;
      let pages = 0;
      do {
        assert.ok(
          ++pages <= 10,
          'Cursor pagination must terminate without a repeated page',
        );
        const page = list(
          await request(
            owner,
            'GET',
            listPath(target, { limit: '2', ...(cursor ? { cursor } : {}) }),
          ),
        );
        assert.ok(page.returned <= 2);
        selected.push(...page.tasks.map((value) => value.id));
        cursor = page.next_cursor;
      } while (cursor);
      assert.equal(new Set(selected).size, 7);
      assert.deepEqual(
        [...selected].sort(),
        values.map((value) => value.id).sort(),
      );
      const filtered = list(
        await request(
          owner,
          'GET',
          listPath(target, { assignee_id: ownerId, limit: '2' }),
        ),
      );
      assert.equal(filtered.returned, 2);
      assert.ok(filtered.tasks.every((value) => value.assignee_id === ownerId));
      assert.ok(filtered.next_cursor);
      const yearZeroCursor = JSON.parse(
        Buffer.from(filtered.next_cursor, 'base64url').toString('utf8'),
      );
      yearZeroCursor.c = '0000-01-01T00:00:00.000000Z';
      error(
        await request(
          owner,
          'GET',
          listPath(target, {
            limit: '2',
            assignee_id: ownerId,
            cursor: Buffer.from(JSON.stringify(yearZeroCursor)).toString(
              'base64url',
            ),
          }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          owner,
          'GET',
          listPath(projects.shared.id, {
            cursor: filtered.next_cursor,
            assignee_id: ownerId,
            limit: '2',
          }),
        ),
        400,
        'validation_failed',
      );
      error(
        await request(
          owner,
          'GET',
          listPath(target, {
            cursor: filtered.next_cursor,
            lifecycle: 'done',
            assignee_id: ownerId,
            limit: '2',
          }),
        ),
        400,
        'validation_failed',
      );
      const writerPage = list(
        await request(
          writer,
          'GET',
          listPath(projects.shared.id, { limit: '2' }),
        ),
      );
      assert.ok(
        writerPage.next_cursor,
        'The writer fixture requires a continuation cursor',
      );
      error(
        await request(
          reader,
          'GET',
          listPath(projects.shared.id, {
            limit: '2',
            cursor: writerPage.next_cursor,
          }),
        ),
        400,
        'validation_failed',
      );
    },
  );
  await check(
    'cursor ordering retains PostgreSQL microseconds when DTO timestamps share one millisecond',
    async () => {
      const target = await makeProject('Microsecond keyset boundary');
      const values = [];
      for (let index = 1; index <= 5; index++) {
        const item = await createTask(owner, target.id, {
          position: 5,
          priority: 'high',
        });
        await pool.query(
          'UPDATE tasks SET created_at=$2::timestamptz WHERE id=$1',
          [item.id, `2026-11-15T12:00:00.12300${index}Z`],
        );
        values.push(item.id);
      }
      const seen = [];
      let cursor;
      for (let page = 0; page < 6; page++) {
        const response = list(
          await request(
            owner,
            'GET',
            listPath(target.id, { limit: '1', ...(cursor ? { cursor } : {}) }),
          ),
        );
        seen.push(...response.tasks.map((value) => value.id));
        cursor = response.next_cursor;
        if (cursor === null) break;
      }
      assert.equal(cursor, null, 'Microsecond pagination must terminate');
      assert.deepEqual(seen, values);
    },
  );
  await check(
    'active execution fences planning reassignment and released work remains resumable',
    async () => {
      const open = await createTask(writer, projects.shared.id, {
        assignee_id: writer.principalId,
      });
      const item = task(
        await request(writer, 'POST', `/tasks/${open.id}/claim`, {
          body: {},
          version: open.version,
          idem: key(),
        }),
      );
      const before = await snapshotTask(item.id);
      error(await trash(owner, item), 409, 'conflict_existing_claim');
      error(
        await update(owner, item, { assignee_id: ownerId }),
        409,
        'conflict_existing_claim',
      );
      error(
        await update(owner, item, { pull_enabled: true }),
        409,
        'conflict_existing_claim',
      );
      assert.equal(await snapshotTask(item.id), before);
      const released = task(
        await request(writer, 'POST', `/tasks/${item.id}/release`, {
          body: { generation: item.active_claim.generation },
          version: item.version,
          idem: key(),
        }),
      );
      assert.equal(released.active_claim, null);
      assert.equal(released.lifecycle, 'in_progress');
      assert.equal(released.assignee_id, writer.principalId);
      const reassigned = task(
        await update(owner, released, { assignee_id: ownerId }),
      );
      assert.equal(reassigned.assignee_id, ownerId);
      assert.equal(reassigned.active_claim, null);
      const edited = task(
        await update(owner, reassigned, { pull_enabled: true }),
      );
      assert.equal(edited.pull_enabled, true);
      error(await trash(owner, edited), 409, 'invalid_transition');
    },
  );
  await check(
    'list and ready selectors reject malformed/foreign query inputs and cursor injection',
    async () => {
      for (const query of [
        { limit: '0' },
        { limit: '101' },
        { cursor: 'not.valid' },
        {
          cursor: Buffer.from('{"project_id":"foreign"}').toString('base64url'),
        },
        { workspace_id: workspace },
        { assignee_id: 'not-a-uuid' },
        { trashed: 'yes' },
        { lifecycle: 'blocked' },
      ])
        error(
          await request(owner, 'GET', listPath(projects.pagination.id, query)),
          400,
          'validation_failed',
        );
      error(await request(owner, 'GET', '/tasks'), 400, 'validation_failed');
      error(
        await request(
          owner,
          'GET',
          readyPath(projects.ready.id, { assignee_id: ownerId }),
        ),
        400,
        'validation_failed',
      );
      const foreign = await request(owner, 'GET', listPath(foreignProject));
      const missing = await request(owner, 'GET', listPath(randomUUID()));
      error(foreign, 404, 'not_found');
      error(missing, 404, 'not_found');
      assert.equal(foreign.value.error.message, missing.value.error.message);
    },
  );
  await check(
    'trash and restore retain identity/number, increment versions and attribute the actor',
    async () => {
      const item = await createTask(writer, projects.shared.id);
      const removedResponse = await trash(owner, item);
      const removed = task(removedResponse);
      assert.equal(
        removedResponse.headers.get('idempotency-replayed'),
        'false',
      );
      assert.equal(removed.id, item.id);
      assert.equal(removed.number, item.number);
      assert.equal(removed.version, item.version + 1);
      assert.equal(removed.trashed_by_id, ownerId);
      assert.ok(Number.isFinite(Date.parse(removed.trashed_at)));
      assert.ok(
        !list(
          await request(
            writer,
            'GET',
            listPath(item.project_id, { limit: '100' }),
          ),
        ).tasks.some((value) => value.id === item.id),
      );
      assert.ok(
        list(
          await request(
            writer,
            'GET',
            listPath(item.project_id, { trashed: 'true', limit: '100' }),
          ),
        ).tasks.some((value) => value.id === item.id),
      );
      assert.equal((await getTask(reader, item.id)).trashed_by_id, ownerId);
      error(
        await update(writer, removed, { title: 'Not while trashed' }),
        409,
        'task_trashed',
      );
      const restored = task(await restore(writer, removed));
      assert.equal(restored.id, item.id);
      assert.equal(restored.number, item.number);
      assert.equal(restored.version, removed.version + 1);
      assert.equal(restored.trashed_at, null);
      assert.equal(restored.trashed_by_id, null);
      assert.deepEqual(
        (await taskAudit(item.id)).map((value) => [
          value.event,
          value.actor_id,
        ]),
        [
          ['task_created', writer.principalId],
          ['task_trashed', ownerId],
          ['task_restored', writer.principalId],
        ],
      );
    },
  );
  await check(
    'trash/restore reject bodies, stale versions and fresh-key invalid transitions',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      error(await restore(owner, item), 409, 'invalid_transition');
      error(
        await trash(owner, item, key(), { body: { force: true } }),
        400,
        'validation_failed',
      );
      const removed = task(await trash(owner, item, key(), { body: {} }));
      error(await trash(owner, removed), 409, 'invalid_transition');
      error(await restore(owner, item), 409, 'conflict_stale_version');
      error(
        await restore(owner, removed, key(), { body: { actor_id: ownerId } }),
        400,
        'validation_failed',
      );
      task(await restore(owner, removed, key(), { body: {} }));
    },
  );
  await check(
    'idempotency keys are mandatory, bounded ASCII for all retry-sensitive commands',
    async () => {
      const item = await createTask(owner, projects.shared.id);
      for (const idem of [
        undefined,
        'short',
        'x'.repeat(129),
        'contains space',
        'not-ascii-é',
      ]) {
        error(
          await request(owner, 'POST', '/tasks', {
            body: { project_id: projects.shared.id, title: 'Bad key' },
            idem,
          }),
          400,
          'validation_failed',
        );
        error(
          await request(owner, 'DELETE', taskPath(item.id), {
            version: item.version,
            idem,
          }),
          400,
          'validation_failed',
        );
        error(
          await request(owner, 'POST', `${taskPath(item.id)}/restore`, {
            version: item.version,
            idem,
          }),
          400,
          'validation_failed',
        );
      }
    },
  );
  await check(
    'create replay canonicalizes field order/defaults and returns the original committed DTO',
    async () => {
      const idem = key(),
        body = { project_id: projects.idemA.id, title: 'Canonical replay' };
      const first = created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      const edited = task(
        await update(writer, first, { title: 'A later version' }),
      );
      assert.equal(edited.version, 2);
      const replay = await request(writer, 'POST', '/tasks', {
        body: {
          due_date: null,
          priority: 'normal',
          pull_enabled: false,
          assignee_id: null,
          acceptance_criteria: '',
          description: '',
          title: body.title,
          project_id: body.project_id,
        },
        idem,
      });
      assert.deepEqual(created(replay, 'tasks', true), first);
      assert.equal((await getTask(owner, first.id)).title, 'A later version');
      assert.equal((await taskAudit(first.id)).length, 2);
      error(
        await request(writer, 'POST', '/tasks', {
          body: { ...body, title: 'Different intent' },
          idem,
        }),
        409,
        'idempotency_conflict',
      );
    },
  );
  await check(
    'concurrent duplicate creates allocate one task, one number and one audit record',
    async () => {
      const target = await makeProject('Concurrent idempotency');
      const idem = key(),
        body = { project_id: target.id, title: 'One committed create' };
      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          request(owner, 'POST', '/tasks', { body, idem }),
        ),
      );
      const values = responses.map((response) => task(response, 201));
      assert.equal(new Set(values.map((value) => value.id)).size, 1);
      assert.equal(
        responses.filter(
          (response) =>
            response.headers.get('idempotency-replayed') === 'false',
        ).length,
        1,
      );
      assert.equal(
        responses.filter(
          (response) => response.headers.get('idempotency-replayed') === 'true',
        ).length,
        7,
      );
      assert.equal(
        await count('SELECT count(*) FROM tasks WHERE project_id=$1', [
          target.id,
        ]),
        1,
      );
      assert.equal((await taskAudit(values[0].id)).length, 1);
      assert.equal(
        Number(
          (
            await pool.query(
              'SELECT next_task_number FROM projects WHERE id=$1',
              [target.id],
            )
          ).rows[0].next_task_number,
        ),
        2,
      );
    },
  );
  await check(
    'idempotency is scoped by principal, operation, resource and expected version',
    async () => {
      const idem = key(),
        body = { project_id: projects.idemA.id, title: 'Principal scoped' };
      const first = created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      const other = created(
        await request(secondWriter, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      assert.notEqual(first.id, other.id);
      const removed = task(await trash(writer, first, idem));
      const restored = task(await restore(writer, removed, idem));
      assert.equal(restored.id, first.id);
      error(await trash(writer, other, idem), 409, 'idempotency_conflict');
      error(await trash(writer, removed, idem), 409, 'idempotency_conflict');
      assert.equal((await getTask(owner, other.id)).trashed_at, null);
    },
  );
  await check(
    'trash/restore replays survive later state/version changes without duplicate audits',
    async () => {
      const item = await createTask(writer, projects.idemA.id);
      const deleteKey = key(),
        restoreKey = key();
      const removed = task(await trash(writer, item, deleteKey));
      const restored = task(await restore(writer, removed, restoreKey));
      const edited = task(
        await update(writer, restored, { description: 'After restore' }),
      );
      assert.equal(edited.version, 4);
      const beforeAudit = (await taskAudit(item.id)).length;
      const replayTrash = await trash(writer, item, deleteKey);
      assert.deepEqual(task(replayTrash), removed);
      assert.equal(replayTrash.headers.get('idempotency-replayed'), 'true');
      const replayRestore = await restore(writer, removed, restoreKey);
      assert.deepEqual(task(replayRestore), restored);
      assert.equal(replayRestore.headers.get('idempotency-replayed'), 'true');
      assert.equal((await taskAudit(item.id)).length, beforeAudit);
      assert.equal((await getTask(owner, item.id)).version, edited.version);
    },
  );
  await check(
    'idempotency records hash the key/intent, expire after24h and allow deliberate expired-key reuse',
    async () => {
      const idem = key(),
        body = { project_id: projects.idemA.id, title: 'Expiry fixture' };
      const first = created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      const row = (
        await pool.query(
          'SELECT *,extract(epoch FROM(expires_at-created_at)) AS ttl FROM idempotency_records WHERE resource_id=$1 AND principal_id=$2',
          [first.id, writer.principalId],
        )
      ).rows[0];
      assert.equal(row.key_hash, hash(idem));
      assert.match(row.request_hash, /^[0-9a-f]{64}$/);
      assert.ok(
        Math.abs(Number(row.ttl) - 86_400) < 2,
        'Idempotency retention must be24h',
      );
      assert.equal(row.response_status, 201);
      assert.equal(row.workspace_id, workspace);
      assert.ok(
        !JSON.stringify(row).includes(idem),
        'Clear idempotency keys are not stored',
      );
      await pool.query(
        "UPDATE idempotency_records SET expires_at=clock_timestamp()-interval '1 second' WHERE resource_id=$1",
        [first.id],
      );
      const second = created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      assert.notEqual(second.id, first.id);
      assert.ok(second.number > first.number);
    },
  );
  await check(
    'project create replays remain original after metadata changes and concurrent duplicates',
    async () => {
      const idem = key(),
        body = { name: 'Original project replay' };
      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          request(owner, 'POST', '/projects', { body, idem }),
        ),
      );
      const first = responses[0].value;
      for (const response of responses) project(response);
      assert.equal(
        new Set(responses.map((response) => response.value.id)).size,
        1,
      );
      project(
        await request(owner, 'PATCH', `/projects/${first.id}`, {
          body: { name: 'Later project name' },
          version: first.version,
        }),
        200,
      );
      assert.deepEqual(
        created(
          await request(owner, 'POST', '/projects', { body, idem }),
          'projects',
          true,
        ),
        first,
      );
      error(
        await request(owner, 'POST', '/projects', {
          body: { name: 'Changed create' },
          idem,
        }),
        409,
        'idempotency_conflict',
      );
      assert.equal(
        await count(
          "SELECT count(*) FROM activity_log WHERE subject_id=$1 AND event='project_created'",
          [first.id],
        ),
        1,
      );
    },
  );
  await check(
    'cached results recheck current project access before replay',
    async () => {
      const target = projects.idemB.id,
        idem = key(),
        body = { project_id: target, title: 'Cache access fence' };
      const item = created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      await domain.revokeProjectAccess(pool, {
        projectId: target,
        principalId: writer.principalId,
      });
      try {
        error(
          await request(writer, 'POST', '/tasks', { body, idem }),
          404,
          'not_found',
        );
        error(
          await request(writer, 'GET', taskPath(item.id)),
          404,
          'not_found',
        );
      } finally {
        await domain.setProjectAccess(pool, {
          projectId: target,
          principalId: writer.principalId,
          level: 'write',
          pullEnabled: true,
        });
      }
      created(
        await request(writer, 'POST', '/tasks', { body, idem }),
        'tasks',
        true,
      );
    },
  );
  await check(
    'revoked, expired and disabled credentials cannot read/write or replay cached tasks',
    async () => {
      const value = await agent('Revocation fixture');
      await domain.setProjectAccess(pool, {
        projectId: projects.shared.id,
        principalId: value.principalId,
        level: 'write',
        pullEnabled: false,
      });
      const idem = key(),
        body = { project_id: projects.shared.id, title: 'Revoked cache' };
      const item = created(
        await request(value, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      for (const change of ['revoked', 'expired', 'disabled']) {
        await pool.query(
          "UPDATE auth_accounts SET revoked_at=NULL,expires_at=clock_timestamp()+interval'1 hour' WHERE id=$1",
          [value.tokenId],
        );
        await pool.query("UPDATE principals SET status='active' WHERE id=$1", [
          value.principalId,
        ]);
        if (change === 'revoked')
          await db.revokeAgentToken(pool, value.tokenId);
        if (change === 'expired')
          await pool.query(
            "UPDATE auth_accounts SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [value.tokenId],
          );
        if (change === 'disabled')
          await pool.query(
            "UPDATE principals SET status='disabled' WHERE id=$1",
            [value.principalId],
          );
        error(
          await request(value, 'GET', taskPath(item.id)),
          401,
          'unauthenticated',
        );
        error(
          await request(value, 'POST', '/tasks', { body, idem }),
          401,
          'unauthenticated',
        );
        error(
          await request(value, 'GET', '/openapi.json'),
          401,
          'unauthenticated',
        );
      }
      error(
        await request(owner, 'GET', taskPath(item.id), {
          headers: { Authorization: 'Bearer malformed' },
        }),
        401,
        'unauthenticated',
      );
    },
  );
  await check(
    'direct domain calls reject forged current-proof data and managed-field bypasses',
    async () => {
      const item = await createTask(writer, projects.shared.id);
      const before = await snapshotTask(item.id);
      for (const forged of [
        { ...writer.actor, workspaceId: foreignWorkspace },
        { ...writer.actor, principalId: secondWriter.principalId },
        {
          ...writer.actor,
          proof: { ...writer.actor.proof, tokenHash: '0'.repeat(64) },
        },
        {
          ...writer.actor,
          proof: { ...writer.actor.proof, tokenId: secondWriter.tokenId },
        },
      ]) {
        await assert.rejects(() => domain.getTask(pool, forged, item.id), {
          code: 'unauthenticated',
        });
        await assert.rejects(
          () =>
            domain.updateTask(pool, forged, item.id, item.version, {
              title: 'Forged mutation',
            }),
          { code: 'unauthenticated' },
        );
      }
      await assert.rejects(
        () =>
          domain.updateTask(pool, writer.actor, item.id, item.version, {
            lifecycle: 'done',
          }),
        { code: 'validation_failed' },
      );
      assert.equal(await snapshotTask(item.id), before);
    },
  );
  await check(
    'audit failure rolls back create/number/idempotency and all task mutation state',
    async () => {
      const item = await createTask(owner, projects.audit.id);
      const restorable = task(
        await trash(owner, await createTask(owner, projects.audit.id)),
      );
      const before = await snapshotTask(item.id),
        beforeRestore = await snapshotTask(restorable.id);
      const beforeCounter = (
        await pool.query('SELECT next_task_number FROM projects WHERE id=$1', [
          projects.audit.id,
        ])
      ).rows[0].next_task_number;
      const beforeRecords = await count(
        'SELECT count(*) FROM idempotency_records',
      );
      const beforeProjects = await count('SELECT count(*) FROM projects');
      const beforeTasks = await count('SELECT count(*) FROM tasks');
      await pool.query(
        "CREATE FUNCTION core_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private audit failure'; END $$; CREATE TRIGGER core_reject_audit BEFORE INSERT ON activity_log FOR EACH ROW WHEN (NEW.event LIKE 'task_%' OR NEW.event='project_created') EXECUTE FUNCTION core_reject_audit();",
      );
      try {
        error(
          await request(owner, 'POST', '/tasks', {
            body: {
              project_id: projects.audit.id,
              title: 'Rolled back create',
            },
            idem: key(),
          }),
          503,
          'service_unavailable',
        );
        error(
          await request(owner, 'POST', '/projects', {
            body: { name: 'Rolled back project' },
            idem: key(),
          }),
          503,
          'service_unavailable',
        );
        error(
          await update(owner, item, { title: 'Rolled back edit' }),
          503,
          'service_unavailable',
        );
        error(await trash(owner, item), 503, 'service_unavailable');
        error(await restore(owner, restorable), 503, 'service_unavailable');
      } finally {
        await pool.query(
          'DROP TRIGGER core_reject_audit ON activity_log; DROP FUNCTION core_reject_audit();',
        );
      }
      assert.equal(await snapshotTask(item.id), before);
      assert.equal(await snapshotTask(restorable.id), beforeRestore);
      assert.equal(
        (
          await pool.query(
            'SELECT next_task_number FROM projects WHERE id=$1',
            [projects.audit.id],
          )
        ).rows[0].next_task_number,
        beforeCounter,
      );
      assert.equal(
        await count('SELECT count(*) FROM idempotency_records'),
        beforeRecords,
      );
      assert.equal(
        await count('SELECT count(*) FROM projects'),
        beforeProjects,
      );
      assert.equal(await count('SELECT count(*) FROM tasks'), beforeTasks);
    },
  );
  await check(
    'subtask creation uses a current parent version and pages roots and direct children independently',
    async () => {
      const project = await makeProject('Tree navigation');
      const root = await createTask(owner, project.id);
      assert.equal(root.parent_id, null);
      assert.equal(root.child_count, 0);
      assert.equal(root.open_child_count, 0);
      const body = {
        project_id: project.id,
        title: 'First child',
        ...parentRef(root),
      };
      for (const [parent_id, parent_version] of [
        [root.id, undefined],
        [undefined, root.version],
        [null, root.version],
      ])
        error(
          await request(owner, 'POST', '/tasks', {
            body: { ...body, parent_id, parent_version },
            idem: key(),
          }),
          400,
          'validation_failed',
        );
      const idem = key();
      const first = created(
        await request(owner, 'POST', '/tasks', { body, idem }),
        'tasks',
      );
      assert.equal(first.parent_id, root.id);
      assert.equal(first.created_by_id, ownerId);
      assert.equal(first.child_count, 0);
      const afterFirst = await getTask(owner, root.id);
      assert.equal(afterFirst.version, root.version + 1);
      assert.equal(afterFirst.child_count, 1);
      assert.equal(afterFirst.open_child_count, 1);
      assert.deepEqual(
        created(
          await request(owner, 'POST', '/tasks', { body, idem }),
          'tasks',
          true,
        ),
        first,
      );
      error(
        await request(owner, 'POST', '/tasks', {
          body: { ...body, title: 'Changed intent' },
          idem,
        }),
        409,
        'idempotency_conflict',
      );
      error(
        await request(owner, 'POST', '/tasks', { body, idem: key() }),
        409,
        'conflict_stale_version',
      );
      assert.deepEqual(await getTask(owner, root.id), afterFirst);
      const second = await createChild(owner, afterFirst);
      await createChild(owner, first);
      const roots = list(
        await request(
          owner,
          'GET',
          listPath(project.id, { parent_id: 'root' }),
        ),
      ).tasks;
      assert.deepEqual(
        roots.map(({ id }) => id),
        [root.id],
      );
      assert.equal(roots[0].child_count, 2);
      assert.equal(roots[0].open_child_count, 2);
      const query = { parent_id: root.id, limit: '1' };
      const firstPage = list(
        await request(owner, 'GET', listPath(project.id, query)),
      );
      assert.deepEqual(
        firstPage.tasks.map(({ id }) => id),
        [first.id],
      );
      assert.equal(firstPage.tasks[0].child_count, 1);
      assert.ok(firstPage.next_cursor);
      const next = list(
        await request(
          owner,
          'GET',
          listPath(project.id, {
            ...query,
            cursor: firstPage.next_cursor,
          }),
        ),
      );
      assert.deepEqual(
        next.tasks.map(({ id }) => id),
        [second.id],
      );
      assert.equal(next.next_cursor, null);
      error(
        await request(
          owner,
          'GET',
          listPath(project.id, {
            parent_id: 'root',
            cursor: firstPage.next_cursor,
          }),
        ),
        400,
        'validation_failed',
      );
    },
  );

  await check(
    'explicit moves fence source and destination versions, reject cycles and preserve identity',
    async () => {
      const project = await makeProject('Tree moves');
      const left = await createTask(owner, project.id);
      const right = await createTask(owner, project.id);
      const item = await createChild(owner, left, { position: 7 });
      const descendant = await createChild(owner, item);
      const source = await getTask(owner, item.id);
      const leftBefore = await getTask(owner, left.id);
      error(
        await update(owner, source, { parent_id: right.id }),
        400,
        'validation_failed',
      );
      for (const destination of [source, descendant])
        error(
          await invoke(owner, source, 'move', parentRef(destination)),
          409,
          'conflict_hierarchy',
        );
      error(
        await invoke(owner, source, 'move', { parent_id: right.id }),
        400,
        'validation_failed',
      );
      error(
        await invoke(owner, source, 'move', {
          parent_id: null,
          parent_version: leftBefore.version,
        }),
        400,
        'validation_failed',
      );
      error(
        await invoke(owner, item, 'move', parentRef(right)),
        409,
        'conflict_stale_version',
      );
      const rightBefore = task(
        await update(owner, right, { description: 'New destination version' }),
      );
      error(
        await invoke(owner, source, 'move', parentRef(right)),
        409,
        'conflict_stale_version',
      );
      assert.deepEqual(await getTask(owner, source.id), source);
      assert.deepEqual(await getTask(owner, left.id), leftBefore);
      assert.deepEqual(await getTask(owner, right.id), rightBefore);
      const idem = key();
      const body = { ...parentRef(rightBefore), position: 12 };
      const moved = commandResult(
        await invoke(owner, source, 'move', body, { idem }),
      );
      assert.equal(moved.id, source.id);
      assert.equal(moved.number, source.number);
      assert.equal(moved.parent_id, right.id);
      assert.equal(moved.position, 12);
      assert.equal(moved.version, source.version + 1);
      assert.equal(moved.child_count, 1);
      assert.deepEqual(await getTask(owner, descendant.id), descendant);
      const leftAfter = await getTask(owner, left.id);
      const rightAfter = await getTask(owner, right.id);
      assert.equal(leftAfter.version, leftBefore.version + 1);
      assert.equal(leftAfter.child_count, 0);
      assert.equal(rightAfter.version, rightBefore.version + 1);
      assert.equal(rightAfter.child_count, 1);
      assert.deepEqual(
        commandResult(
          await invoke(owner, source, 'move', body, { idem }),
          true,
        ),
        moved,
      );
      assert.deepEqual(
        commandResult(
          await invoke(owner, moved, 'move', parentRef(rightAfter)),
        ),
        moved,
      );
      assert.deepEqual(await getTask(owner, right.id), rightAfter);
      const outdented = commandResult(
        await invoke(owner, moved, 'move', { parent_id: null }),
      );
      assert.equal(outdented.parent_id, null);
      assert.equal(outdented.position, moved.position);
      assert.equal(outdented.version, moved.version + 1);
      assert.equal((await getTask(owner, right.id)).child_count, 0);
      assert.equal(
        (await getTask(owner, right.id)).version,
        rightAfter.version + 1,
      );
      const audit = (await taskAudit(moved.id)).filter(
        ({ event }) => event === 'task_moved',
      );
      assert.deepEqual(
        audit.map(({ actor_id }) => actor_id),
        [ownerId, ownerId],
      );
      assert.deepEqual(
        audit.map(({ metadata }) => [
          metadata.previous_parent_id,
          metadata.parent_id,
        ]),
        [
          [left.id, right.id],
          [right.id, null],
        ],
      );
    },
  );

  await check(
    'manual order lists and relative moves share canonical sibling order across pages',
    async () => {
      const project = await makeProject('Manual order');
      const first = await createTask(owner, project.id, {
        position: 0,
        priority: 'low',
      });
      const anchor = await createTask(owner, project.id, { position: 0 });
      const moving = await createTask(owner, project.id, {
        position: 0,
        priority: 'urgent',
      });
      const last = await createTask(owner, project.id, {
        position: 12,
        priority: 'high',
      });
      const page = async (query = {}) =>
        list(await request(owner, 'GET', listPath(project.id, query)));
      const ids = (result) => result.tasks.map(({ id }) => id);
      const firstManual = await page({ sort: 'manual', limit: 1 });
      const firstPriority = await page({ limit: 1 });
      assert.deepEqual(ids(firstManual), [first.id]);
      assert.deepEqual(ids(firstPriority), [moving.id]);
      assert.ok(firstManual.next_cursor && firstPriority.next_cursor);
      assert.deepEqual(
        ids(
          await page({ sort: 'priority', cursor: firstPriority.next_cursor }),
        ),
        [last.id, anchor.id, first.id],
      );
      for (const query of [
        { cursor: firstManual.next_cursor },
        { sort: 'manual', cursor: firstPriority.next_cursor },
        { sort: 'invalid' },
      ])
        error(
          await request(owner, 'GET', listPath(project.id, query)),
          400,
          'validation_failed',
        );
      error(
        await request(owner, 'GET', readyPath(project.id, { sort: 'manual' })),
        400,
        'validation_failed',
      );

      const idem = key();
      const body = {
        parent_id: null,
        relative: {
          task_id: anchor.id,
          version: anchor.version,
          side: 'before',
        },
      };
      const moved = commandResult(
        await invoke(owner, moving, 'move', body, { idem }),
      );
      const shifted = await getTask(owner, anchor.id);
      assert.equal(moved.id, moving.id);
      assert.equal(moved.number, moving.number);
      assert.equal(moved.version, moving.version + 1);
      assert.equal(shifted.position, 1);
      assert.equal(shifted.version, anchor.version + 1);
      assert.deepEqual(await getTask(owner, first.id), first);
      assert.deepEqual(await getTask(owner, last.id), last);
      assert.deepEqual(
        ids(await page({ sort: 'manual', cursor: firstManual.next_cursor })),
        [moved.id, shifted.id, last.id],
      );
      const shiftedAudit = (await taskAudit(shifted.id)).find(
        ({ event }) => event === 'task_moved',
      );
      assert.equal(shiftedAudit?.metadata.reordered_for_task_id, moved.id);
      assert.equal(
        (await taskAudit(moving.id)).find(({ event }) => event === 'task_moved')
          ?.metadata.shifted_sibling_count,
        1,
      );
      assert.deepEqual(
        commandResult(
          await invoke(owner, moving, 'move', body, { idem }),
          true,
        ),
        moved,
      );
      error(
        await invoke(owner, moved, 'move', body),
        409,
        'conflict_stale_version',
      );
      assert.deepEqual(
        commandResult(
          await invoke(owner, moved, 'move', {
            ...body,
            relative: { ...body.relative, version: shifted.version },
          }),
        ),
        moved,
      );
      assert.equal(
        (await taskAudit(moving.id)).filter(
          ({ event }) => event === 'task_moved',
        ).length,
        1,
      );
    },
  );

  await check(
    'relative moves fence claims and scopes and handle saturated position ties',
    async () => {
      const project = await makeProject('Relative move constraints');
      const position = 2_147_483_647;
      const earlier = await createTask(owner, project.id, { position });
      const later = await createTask(owner, project.id, { position });
      const moving = await createTask(owner, project.id, { position });
      const body = (anchor, side = 'before') => ({
        parent_id: null,
        relative: { task_id: anchor.id, version: anchor.version, side },
      });
      error(
        await invoke(owner, moving, 'move', body(foreignTask)),
        404,
        'not_found',
      );
      error(
        await invoke(owner, moving, 'move', body(moving)),
        409,
        'conflict_hierarchy',
      );
      error(
        await invoke(owner, moving, 'move', { ...body(later), position: 0 }),
        400,
        'validation_failed',
      );
      const competing = await Promise.all([
        invoke(owner, moving, 'move', body(later)),
        invoke(owner, moving, 'move', body(earlier)),
      ]);
      assert.deepEqual(
        competing.map(({ status: code }) => code).sort(),
        [200, 409],
      );
      error(
        competing.find(({ status: code }) => code === 409),
        409,
        'conflict_stale_version',
      );
      const ordered = list(
        await request(owner, 'GET', listPath(project.id, { sort: 'manual' })),
      ).tasks;
      assert.equal(ordered.at(-1).id, later.id);
      assert.deepEqual(
        ordered.map(({ id }) => id),
        competing[0].status === 200
          ? [earlier.id, moving.id, later.id]
          : [moving.id, earlier.id, later.id],
      );
      assert.equal(ordered[0].position, position - 1);
      assert.equal(ordered.at(-1).position, position);
      assert.equal(
        ordered.find(({ id }) => id === moving.id).version,
        moving.version + 1,
      );

      const claimTask = async (id) =>
        commandResult(await invoke(owner, await getTask(owner, id), 'claim'));
      const left = await createTask(owner, project.id, { position: 0 });
      const right = await createTask(owner, project.id, { position: 0 });
      const candidate = await createTask(owner, project.id, { position: 1 });
      const leftClaimed = await claimTask(left.id);
      const rightClaimed = await claimTask(right.id);
      const candidateClaimed = await claimTask(candidate.id);
      error(
        await invoke(owner, candidateClaimed, 'move', body(later)),
        409,
        'conflict_hierarchy',
      );
      const released = commandResult(
        await invoke(owner, candidateClaimed, 'release', {
          generation: candidateClaimed.active_claim.generation,
        }),
      );
      error(
        await invoke(owner, released, 'move', body(rightClaimed)),
        409,
        'conflict_existing_claim',
      );
      assert.deepEqual(await getTask(owner, released.id), released);
      assert.deepEqual(await getTask(owner, left.id), leftClaimed);
      assert.deepEqual(await getTask(owner, right.id), rightClaimed);

      const family = await makeProject('Relative outdent');
      const parent = await createTask(owner, family.id, { position: 0 });
      const child = await createChild(owner, parent, { position: 0 });
      const previousParent = await getTask(owner, parent.id);
      const outdented = commandResult(
        await invoke(owner, child, 'move', body(previousParent)),
      );
      assert.equal(outdented.parent_id, null);
      const updatedParent = await getTask(owner, parent.id);
      assert.equal(updatedParent.position, 1);
      assert.equal(updatedParent.version, previousParent.version + 1);
      assert.equal(updatedParent.child_count, 0);
      const roots = list(
        await request(
          owner,
          'GET',
          listPath(family.id, { parent_id: 'root', sort: 'manual' }),
        ),
      ).tasks;
      assert.deepEqual(
        roots.map(({ id }) => id),
        [child.id, parent.id],
      );
    },
  );

  await check(
    'hierarchy write selectors enforce project scope, current write access and session protections',
    async () => {
      const item = await createTask(writer, projects.shared.id);
      const otherProjectParent = await createTask(owner, projects.second.id);
      const before = await snapshotTask(item.id);
      const foreignParent = await snapshotTask(foreignTask.id);
      for (const parent of [otherProjectParent, foreignTask])
        for (const who of [owner, writer]) {
          error(
            await request(who, 'POST', '/tasks', {
              body: {
                project_id: item.project_id,
                title: 'Cross-scope child',
                ...parentRef(parent),
              },
              idem: key(),
            }),
            404,
            'not_found',
          );
          error(
            await invoke(who, item, 'move', parentRef(parent)),
            404,
            'not_found',
          );
        }
      for (const [action, body] of [
        ['move', { parent_id: null }],
        ['cancel', undefined],
        ['reopen', undefined],
      ]) {
        error(await invoke(null, item, action, body), 401, 'unauthenticated');
        error(await invoke(reader, item, action, body), 403, 'forbidden');
        error(await invoke(outsider, item, action, body), 404, 'not_found');
        error(await invoke(owner, item, action, body, { csrf: false }), 403);
        error(
          await invoke(owner, item, action, body, { version: undefined }),
          409,
          'conflict_stale_version',
        );
        error(
          await invoke(owner, item, action, body, { idem: undefined }),
          400,
          'validation_failed',
        );
      }
      assert.equal(await snapshotTask(item.id), before);
      assert.equal(await snapshotTask(foreignTask.id), foreignParent);
    },
  );

  await check(
    'grouping tasks are excluded from ready and execution commands while permitted leaves remain selectable',
    async () => {
      const parent = await createTask(writer, projects.shared.id, {
        pull_enabled: true,
      });
      const child = await createChild(writer, parent, {
        assignee_id: writer.principalId,
        priority: 'urgent',
      });
      const group = await getTask(writer, parent.id);
      for (const who of [owner, writer]) {
        const queue = list(
          await request(
            who,
            'GET',
            readyPath(group.project_id, {
              limit: '100',
            }),
          ),
          true,
        ).tasks;
        assert.ok(!queue.some(({ id }) => id === group.id));
        if (who === writer) {
          const selected = queue.find(({ id }) => id === child.id);
          assert.equal(selected?.selection_reason, 'assigned_open');
          assert.equal(selected?.parent_id, group.id);
        }
        error(await invoke(who, group, 'claim'), 409, 'task_grouping');
      }
      error(
        await invoke(owner, group, 'complete', { mode: 'quick' }),
        409,
        'task_grouping',
      );
      for (const action of ['start', 'complete'])
        error(
          await invoke(owner, group, 'recover', {
            action,
            generation: null,
            reason: 'Grouping is ineligible',
          }),
          409,
          'task_grouping',
        );
      assert.equal(
        await count('SELECT count(*) FROM public.claims WHERE task_id=$1', [
          group.id,
        ]),
        0,
      );
      assert.deepEqual(await getTask(owner, group.id), group);
    },
  );

  await check(
    'groups finish without claims, update parent eligibility and reopen from the top',
    async () => {
      const project = await makeProject('Grouping transitions');
      await domain.setProjectAccess(pool, {
        projectId: project.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: false,
      });
      const root = await createTask(owner, project.id, {
        assignee_id: ownerId,
      });
      const middle = await createChild(writer, root, {
        assignee_id: writer.principalId,
      });
      const leaf = await createChild(writer, middle, {
        assignee_id: writer.principalId,
      });
      const group = await getTask(writer, middle.id);
      const top = await getTask(writer, root.id);
      for (const item of [group, top]) {
        error(
          await invoke(writer, item, 'cancel'),
          409,
          'conflict_open_children',
        );
        error(
          await invoke(writer, item, 'complete', { mode: 'grouping' }),
          409,
          'conflict_open_children',
        );
      }
      const cancelled = commandResult(await invoke(writer, leaf, 'cancel'));
      assert.equal(cancelled.lifecycle, 'cancelled');
      assert.equal(cancelled.assignee_id, writer.principalId);
      assert.equal(cancelled.active_claim, null);
      const beforeFinish = await getTask(writer, middle.id);
      assert.equal(beforeFinish.version, group.version + 1);
      assert.equal(beforeFinish.open_child_count, 0);
      error(
        await invoke(writer, group, 'complete', { mode: 'grouping' }),
        409,
        'conflict_stale_version',
      );
      const finishedMiddle = commandResult(
        await invoke(writer, beforeFinish, 'complete', { mode: 'grouping' }),
      );
      assert.equal(finishedMiddle.lifecycle, 'done');
      assert.equal(finishedMiddle.completion.generation, null);
      assert.equal(finishedMiddle.assignee_id, writer.principalId);
      const readyTop = await getTask(writer, root.id);
      assert.equal(readyTop.version, top.version + 1);
      assert.equal(readyTop.open_child_count, 0);
      const body = { mode: 'grouping', result: 'Reviewed all child tasks.' };
      const idem = key();
      const finished = commandResult(
        await invoke(writer, readyTop, 'complete', body, { idem }),
      );
      assert.equal(finished.lifecycle, 'done');
      assert.equal(finished.assignee_id, ownerId);
      assert.equal(finished.active_claim, null);
      assert.equal(finished.completion.generation, null);
      assert.equal(finished.completion.author_id, writer.principalId);
      assert.equal(finished.completion.result, body.result);
      assert.equal(
        await count(
          'SELECT count(*) FROM public.claims WHERE task_id = ANY($1::uuid[])',
          [[root.id, middle.id]],
        ),
        0,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.task_completions WHERE task_id=$1 AND generation IS NULL',
          [root.id],
        ),
        1,
      );
      assert.equal(
        (await taskAudit(root.id)).find(
          ({ event }) => event === 'task_completed',
        ).actor_id,
        writer.principalId,
      );
      error(
        await invoke(writer, cancelled, 'reopen'),
        409,
        'conflict_hierarchy',
      );
      error(
        await invoke(writer, finishedMiddle, 'reopen'),
        409,
        'conflict_hierarchy',
      );
      error(
        await request(writer, 'POST', '/tasks', {
          body: {
            project_id: project.id,
            title: 'Open child under closed group',
            ...parentRef(finished),
          },
          idem: key(),
        }),
        409,
        'conflict_hierarchy',
      );
      const newRoot = await createTask(writer, project.id);
      error(
        await invoke(writer, newRoot, 'move', parentRef(finished)),
        409,
        'conflict_hierarchy',
      );
      const reopened = commandResult(await invoke(writer, finished, 'reopen'));
      assert.equal(reopened.lifecycle, 'open');
      assert.equal(reopened.assignee_id, ownerId);
      assert.equal(reopened.active_claim, null);
      assert.equal(reopened.completion, null);
      assert.deepEqual(
        commandResult(
          await invoke(writer, readyTop, 'complete', body, { idem }),
          true,
        ),
        finished,
      );
      assert.deepEqual(await getTask(writer, root.id), reopened);
      error(
        await invoke(writer, cancelled, 'reopen'),
        409,
        'conflict_hierarchy',
      );
      const reopenedMiddle = commandResult(
        await invoke(writer, finishedMiddle, 'reopen'),
      );
      assert.equal(reopenedMiddle.active_claim, null);
      const reopenedLeaf = commandResult(
        await invoke(writer, cancelled, 'reopen'),
      );
      assert.equal(reopenedLeaf.lifecycle, 'open');
      assert.equal(reopenedLeaf.active_claim, null);
      const freshRoot = await getTask(writer, root.id);
      const freshMiddle = await getTask(writer, middle.id);
      assert.equal(freshRoot.version, reopened.version + 1);
      assert.equal(freshRoot.open_child_count, 1);
      assert.equal(freshMiddle.version, reopenedMiddle.version + 1);
      assert.equal(freshMiddle.open_child_count, 1);
    },
  );

  await check(
    'group completion checks its own blocker and active project while cancellation can preserve an open question',
    async () => {
      const project = await makeProject('Grouping blockers and project state');
      await domain.setProjectAccess(pool, {
        projectId: project.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: false,
      });
      const root = await createTask(owner, project.id);
      const child = await createChild(owner, root);
      commandResult(await invoke(owner, child, 'cancel'));
      const group = await getTask(owner, root.id);
      const response = await invoke(writer, group, 'questions', {
        addressee_id: ownerId,
        text: 'Confirm the group outcome?',
        blocking: true,
      });
      status(response, 201);
      assert.ok(
        contracts.questionWriteResponseSchema.safeParse(response.value).success,
      );
      const blocked = response.value.task;
      assert.equal(blocked.blocking_question_count, 1);
      error(
        await invoke(owner, blocked, 'complete', { mode: 'grouping' }),
        409,
        'blocked_question',
      );
      // Project lifecycle routes follow in P3.4. These fixtures select the
      // current state only. All grouping mutations still use the HTTP API.
      await pool.query(
        "UPDATE public.projects SET status='paused' WHERE id=$1",
        [project.id],
      );
      error(
        await invoke(owner, blocked, 'complete', { mode: 'grouping' }),
        409,
        'project_paused',
      );
      const cancelled = commandResult(await invoke(owner, blocked, 'cancel'));
      assert.equal(cancelled.lifecycle, 'cancelled');
      assert.equal(cancelled.child_count, 1);
      assert.equal(cancelled.blocking_question_count, 1);
      assert.equal(cancelled.active_claim, null);
      assert.equal((await getTask(owner, child.id)).lifecycle, 'cancelled');
      await pool.query(
        "UPDATE public.projects SET status='archived' WHERE id=$1",
        [project.id],
      );
      error(await invoke(owner, cancelled, 'reopen'), 409, 'project_archived');
      assert.deepEqual(await getTask(owner, cancelled.id), cancelled);
    },
  );

  await check(
    'trash and restore keep hierarchy links and require live compatible unclaimed ancestors',
    async () => {
      const project = await makeProject('Hierarchy trash and restore');
      const parent = await createTask(owner, project.id);
      const openChild = await createChild(owner, parent);
      const group = await getTask(owner, parent.id);
      error(await trash(owner, group), 409, 'conflict_hierarchy');
      assert.deepEqual(await getTask(owner, parent.id), group);
      const trashed = commandResult(await trash(owner, openChild));
      assert.equal(trashed.parent_id, parent.id);
      assert.ok(trashed.trashed_at);
      const emptyParent = await getTask(owner, parent.id);
      assert.equal(emptyParent.version, group.version + 1);
      assert.equal(emptyParent.child_count, 0);
      const trashedParent = commandResult(await trash(owner, emptyParent));
      error(await restore(owner, trashed), 409, 'conflict_hierarchy');
      const restoredParent = commandResult(await restore(owner, trashedParent));
      assert.equal(restoredParent.child_count, 0);
      const claimed = commandResult(
        await invoke(owner, restoredParent, 'claim'),
      );
      error(await restore(owner, trashed), 409, 'conflict_existing_claim');
      const done = commandResult(
        await invoke(owner, claimed, 'complete', {
          mode: 'claimed',
          generation: claimed.active_claim.generation,
        }),
      );
      error(await restore(owner, trashed), 409, 'conflict_hierarchy');
      assert.deepEqual(await getTask(owner, trashed.id), trashed);
      commandResult(await invoke(owner, done, 'reopen'));
      const restored = commandResult(await restore(owner, trashed));
      assert.equal(restored.trashed_at, null);
      assert.equal(restored.parent_id, parent.id);
      assert.equal(restored.number, openChild.number);
      const cancelledChild = commandResult(
        await invoke(owner, restored, 'cancel'),
      );
      const groupWithTerminalChild = await getTask(owner, parent.id);
      error(
        await trash(owner, groupWithTerminalChild),
        409,
        'conflict_hierarchy',
      );
      const closedTrashed = commandResult(await trash(owner, cancelledChild));
      const loneParent = await getTask(owner, parent.id);
      const closedParent = commandResult(
        await invoke(owner, loneParent, 'complete', { mode: 'quick' }),
      );
      const restoredTerminal = commandResult(
        await restore(owner, closedTrashed),
      );
      assert.equal(restoredTerminal.lifecycle, 'cancelled');
      const closedGroup = await getTask(owner, parent.id);
      assert.equal(closedGroup.lifecycle, 'done');
      assert.equal(closedGroup.child_count, 1);
      assert.equal(closedGroup.open_child_count, 0);
      assert.equal(closedGroup.version, closedParent.version + 1);
    },
  );

  await check(
    'concurrent first-child creation and claim acquisition serialize with exactly one winner in either order',
    async () => {
      const project = await makeProject('First child and claim race');
      await domain.setProjectAccess(pool, {
        projectId: project.id,
        principalId: writer.principalId,
        level: 'write',
        pullEnabled: false,
      });
      for (const first of ['claim', 'child']) {
        const parent = await createTask(owner, project.id, {
          assignee_id: writer.principalId,
        });
        const claimKey = key();
        const childKey = key();
        const claim = () =>
          invoke(writer, parent, 'claim', undefined, { idem: claimKey });
        const child = () =>
          request(owner, 'POST', '/tasks', {
            body: {
              project_id: project.id,
              title: 'First child competing with claim',
              ...parentRef(parent),
            },
            idem: childKey,
          });
        const claimFirst = first === 'claim';
        const [winner, loser] = claimFirst
          ? await raceInOrder('claims', claim, child)
          : await raceInOrder('tasks', child, claim);
        const current = await getTask(owner, parent.id);
        if (claimFirst) {
          const started = commandResult(winner);
          assert.equal(started.lifecycle, 'in_progress');
          assert.equal(started.active_claim?.principal_id, writer.principalId);
          assert.ok(started.active_claim?.generation);
          assert.deepEqual(current, started);
          assert.equal(current.child_count, 0);
          error(loser, 409, 'conflict_existing_claim');
        } else {
          assert.equal(created(winner, 'tasks').parent_id, parent.id);
          assert.equal(current.lifecycle, 'open');
          assert.equal(current.active_claim, null);
          assert.equal(current.child_count, 1);
          error(loser, 409, 'task_grouping');
        }
        assert.equal(current.version, parent.version + 1);
        assert.equal(
          await count('SELECT count(*) FROM public.claims WHERE task_id=$1', [
            parent.id,
          ]),
          claimFirst ? 1 : 0,
        );
        assert.equal(
          await count(
            'SELECT count(*) FROM public.tasks WHERE project_id=$1 AND parent_id=$2',
            [project.id, parent.id],
          ),
          claimFirst ? 0 : 1,
        );
        assert.equal(
          await count(
            'SELECT count(*) FROM public.idempotency_records WHERE key_hash=$1',
            [hash(claimFirst ? childKey : claimKey)],
          ),
          0,
        );
      }
    },
  );

  await check(
    'dependency writes fence both endpoints and expose scoped paginated edges with historical replay',
    async () => {
      const project = projects.shared;
      const dependent = await createTask(writer, project.id);
      const first = await createTask(writer, project.id, {
        title: 'First input',
      });
      const second = await createTask(writer, project.id, {
        title: 'Second input',
      });
      assert.equal(dependent.blocking_prerequisite_count, 0);
      assert.equal(dependent.manual_blocker, null);
      const crossDependent = await createTask(writer, project.id);
      const crossProject = await createTask(owner, projects.second.id);
      const linkedCrossProject = commandResult(
        await dependencyWrite(writer, 'POST', crossDependent, crossProject),
      );
      assert.equal(linkedCrossProject.blocking_prerequisite_count, 1);
      const unlinkedCrossProject = commandResult(
        await dependencyWrite(
          writer,
          'DELETE',
          linkedCrossProject,
          await getTask(writer, crossProject.id),
        ),
      );
      assert.equal(unlinkedCrossProject.blocking_prerequisite_count, 0);
      const hidden = await createTask(owner, projects.hidden.id);
      error(
        await dependencyWrite(writer, 'POST', unlinkedCrossProject, hidden),
        404,
        'not_found',
      );
      const readOnly = await makeProject('Read-only upstream');
      await domain.setProjectAccess(pool, {
        projectId: readOnly.id,
        principalId: writer.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const readOnlyUpstream = await createTask(owner, readOnly.id);
      const linkedReadOnlyUpstream = commandResult(
        await dependencyWrite(
          writer,
          'POST',
          unlinkedCrossProject,
          readOnlyUpstream,
        ),
      );
      assert.equal(linkedReadOnlyUpstream.blocking_prerequisite_count, 1);
      const unlinkedReadOnlyUpstream = commandResult(
        await dependencyWrite(
          writer,
          'DELETE',
          linkedReadOnlyUpstream,
          await getTask(writer, readOnlyUpstream.id),
        ),
      );
      assert.equal(unlinkedReadOnlyUpstream.blocking_prerequisite_count, 0);
      for (const who of [owner, writer])
        error(
          await dependencyWrite(
            who,
            'POST',
            unlinkedReadOnlyUpstream,
            foreignTask,
          ),
          404,
          'not_found',
        );
      assert.deepEqual(await getTask(writer, dependent.id), dependent);
      error(
        await request(null, 'GET', dependencyPath(dependent.id)),
        401,
        'unauthenticated',
      );
      error(
        await request(outsider, 'GET', dependencyPath(dependent.id)),
        404,
        'not_found',
      );
      error(
        await dependencyWrite(reader, 'POST', dependent, first),
        403,
        'forbidden',
      );
      error(
        await dependencyWrite(owner, 'POST', dependent, first, { csrf: false }),
        403,
      );
      error(
        await dependencyWrite(writer, 'POST', dependent, first, {
          version: undefined,
        }),
        409,
        'conflict_stale_version',
      );
      error(
        await dependencyWrite(writer, 'POST', dependent, first, {
          idem: undefined,
        }),
        400,
        'validation_failed',
      );
      error(
        await dependencyWrite(writer, 'POST', dependent, first, {
          body: { prerequisite_task_id: first.id },
        }),
        400,
        'validation_failed',
      );
      const firstCurrent = task(
        await update(writer, first, { description: 'Versioned input' }),
      );
      const before = await snapshotTask(dependent.id);
      error(
        await dependencyWrite(writer, 'POST', dependent, first),
        409,
        'conflict_stale_version',
      );
      assert.equal(await snapshotTask(dependent.id), before);
      const addKey = key();
      const linkedFirst = commandResult(
        await dependencyWrite(writer, 'POST', dependent, firstCurrent, {
          idem: addKey,
        }),
      );
      const firstLinked = await getTask(writer, first.id);
      assert.equal(linkedFirst.version, dependent.version + 1);
      assert.equal(firstLinked.version, firstCurrent.version + 1);
      assert.equal(linkedFirst.blocking_prerequisite_count, 1);
      error(
        await dependencyWrite(writer, 'POST', linkedFirst, firstLinked),
        409,
        'conflict_dependency_exists',
      );
      error(
        await dependencyWrite(writer, 'POST', dependent, second),
        409,
        'conflict_stale_version',
      );
      const linkedBoth = commandResult(
        await dependencyWrite(writer, 'POST', linkedFirst, second),
      );
      assert.equal(linkedBoth.blocking_prerequisite_count, 2);
      assert.deepEqual(
        commandResult(
          await dependencyWrite(writer, 'POST', dependent, firstCurrent, {
            idem: addKey,
          }),
          true,
        ),
        linkedFirst,
      );
      error(
        await dependencyWrite(writer, 'POST', dependent, second, {
          idem: addKey,
        }),
        409,
        'idempotency_conflict',
      );
      const query = { limit: 1 };
      const head = await dependencyPage(reader, linkedBoth, query);
      assert.ok(head.next_cursor);
      const tail = await dependencyPage(reader, linkedBoth, {
        ...query,
        cursor: head.next_cursor,
      });
      assert.equal(tail.next_cursor, null);
      const items = [...head.items, ...tail.items];
      assert.deepEqual(
        items.map(({ task: item }) => item.id).sort(),
        [first.id, second.id].sort(),
      );
      assert.ok(
        items.every(
          (edge) =>
            edge.dependent_task_id === dependent.id &&
            edge.prerequisite_task_id === edge.task.id &&
            !edge.satisfied &&
            !edge.task.trashed &&
            edge.task.lifecycle === 'open',
        ),
      );
      assert.equal(
        items.find(({ task: item }) => item.id === first.id).task.version,
        firstLinked.version,
      );
      const reverse = await dependencyPage(reader, first, {
        direction: 'dependents',
      });
      assert.deepEqual(reverse.items, [
        {
          prerequisite_task_id: first.id,
          dependent_task_id: dependent.id,
          cross_project: false,
          task: {
            id: dependent.id,
            title: linkedBoth.title,
            number: linkedBoth.number,
            lifecycle: linkedBoth.lifecycle,
            version: linkedBoth.version,
            trashed: false,
          },
          satisfied: false,
        },
      ]);
      error(
        await request(
          reader,
          'GET',
          `${dependencyPath(dependent.id)}?${new URLSearchParams({
            direction: 'dependents',
            cursor: head.next_cursor,
          })}`,
        ),
        400,
        'validation_failed',
      );
      const removeKey = key();
      const removed = commandResult(
        await dependencyWrite(writer, 'DELETE', linkedBoth, firstLinked, {
          idem: removeKey,
        }),
      );
      assert.equal(removed.version, linkedBoth.version + 1);
      assert.equal(removed.blocking_prerequisite_count, 1);
      assert.equal(
        (await getTask(writer, first.id)).version,
        firstLinked.version + 1,
      );
      assert.deepEqual(
        commandResult(
          await dependencyWrite(writer, 'DELETE', linkedBoth, firstLinked, {
            idem: removeKey,
          }),
          true,
        ),
        removed,
      );
      assert.deepEqual(
        (await dependencyPage(reader, first, { direction: 'dependents' }))
          .items,
        [],
      );
      error(
        await dependencyWrite(
          writer,
          'DELETE',
          removed,
          await getTask(writer, first.id),
        ),
        404,
        'not_found',
      );
    },
  );

  await check(
    'only a live done prerequisite satisfies its dependents and each satisfaction change fences their versions',
    async () => {
      const project = await readinessProject('Prerequisite lifecycle');
      let prerequisite = await createTask(owner, project.id);
      const item = await createTask(owner, project.id, {
        assignee_id: writer.principalId,
      });
      let dependent = commandResult(
        await dependencyWrite(writer, 'POST', item, prerequisite),
      );
      prerequisite = await getTask(owner, prerequisite.id);
      error(
        await invoke(writer, dependent, 'claim'),
        409,
        'blocked_prerequisite',
      );
      assert.deepEqual(await readyIds(writer, project), []);
      prerequisite = commandResult(await invoke(owner, prerequisite, 'cancel'));
      assert.equal(
        (await getTask(writer, item.id)).blocking_prerequisite_count,
        1,
      );
      prerequisite = commandResult(await trash(owner, prerequisite));
      const [cancelledEdge] = (await dependencyPage(writer, dependent)).items;
      assert.equal(cancelledEdge.satisfied, false);
      assert.equal(cancelledEdge.task.trashed, true);
      assert.equal(cancelledEdge.task.lifecycle, 'cancelled');
      dependent = await getTask(writer, dependent.id);
      error(
        await invoke(writer, dependent, 'claim'),
        409,
        'blocked_prerequisite',
      );
      const spare = await createTask(owner, project.id);
      error(
        await dependencyWrite(owner, 'POST', spare, prerequisite),
        409,
        'task_trashed',
      );
      const detached = commandResult(
        await dependencyWrite(writer, 'DELETE', dependent, prerequisite),
      );
      assert.equal(detached.blocking_prerequisite_count, 0);
      assert.deepEqual((await dependencyPage(writer, detached)).items, []);
      prerequisite = await getTask(owner, prerequisite.id);
      prerequisite = commandResult(await restore(owner, prerequisite));
      prerequisite = commandResult(await invoke(owner, prerequisite, 'reopen'));
      dependent = commandResult(
        await dependencyWrite(writer, 'POST', detached, prerequisite),
      );
      prerequisite = await getTask(owner, prerequisite.id);
      const finished = commandResult(
        await invoke(owner, prerequisite, 'complete', { mode: 'quick' }),
      );
      let fresh = await getTask(writer, dependent.id);
      assert.equal(fresh.version, dependent.version + 1);
      assert.equal(fresh.blocking_prerequisite_count, 0);
      assert.deepEqual(await readyIds(writer, project), [dependent.id]);
      const completedPrerequisite = (await dependencyPage(writer, fresh))
        .items[0];
      assert.equal(completedPrerequisite.satisfied, true);
      assert.equal(completedPrerequisite.task.version, finished.version);

      const removed = commandResult(await trash(owner, finished));
      let current = await getTask(writer, dependent.id);
      assert.equal(current.version, fresh.version + 1);
      assert.equal(current.blocking_prerequisite_count, 1);
      assert.deepEqual(await readyIds(writer, project), []);
      const restored = commandResult(await restore(owner, removed));
      fresh = await getTask(writer, dependent.id);
      assert.equal(fresh.version, current.version + 1);
      assert.equal(fresh.blocking_prerequisite_count, 0);
      const started = commandResult(await invoke(writer, fresh, 'claim'));
      const reopened = commandResult(await invoke(owner, restored, 'reopen'));
      assert.equal(reopened.lifecycle, 'open');
      current = await getTask(writer, dependent.id);
      assert.equal(current.version, started.version + 1);
      assert.deepEqual(current.active_claim, started.active_claim);
      assert.equal(current.blocking_prerequisite_count, 1);
      error(
        await invoke(
          writer,
          current,
          'complete',
          claimCompletion(started.active_claim.generation),
        ),
        409,
        'blocked_prerequisite',
      );
    },
  );

  await check(
    'manual blockers retain replacement and clear history with attribution, versions and idempotent replay',
    async () => {
      const project = projects.shared;
      const item = await createTask(writer, project.id, {
        assignee_id: writer.principalId,
      });
      const reason = '  Awaiting the signed approval ✓  ';
      for (const invalid of [
        {},
        { reason: '   ' },
        { reason: 'x'.repeat(1001) },
        { reason, set_by_id: ownerId },
      ]) {
        error(
          await blockerWrite(writer, 'PUT', item, invalid),
          400,
          'validation_failed',
        );
      }
      error(
        await blockerWrite(reader, 'PUT', item, { reason }),
        403,
        'forbidden',
      );
      error(await blockerWrite(outsider, 'DELETE', item), 404, 'not_found');
      error(
        await blockerWrite(owner, 'PUT', item, { reason }, { csrf: false }),
        403,
      );
      error(
        await blockerWrite(writer, 'DELETE', item),
        409,
        'invalid_transition',
      );
      error(
        await blockerWrite(writer, 'DELETE', item, { reason }),
        400,
        'validation_failed',
      );
      const input = { reason };
      const setKey = key();
      const set = commandResult(
        await blockerWrite(writer, 'PUT', item, input, { idem: setKey }),
      );
      assert.equal(set.version, item.version + 1);
      assert.equal(set.manual_blocker.reason, reason);
      assert.equal(set.manual_blocker.set_by_id, writer.principalId);
      assert.equal(set.lifecycle, 'open');
      assert.ok(Date.parse(set.manual_blocker.set_at) > 0);
      assert.deepEqual(
        (await getTask(reader, item.id)).manual_blocker,
        set.manual_blocker,
      );
      error(
        await blockerWrite(writer, 'PUT', item, input),
        409,
        'conflict_stale_version',
      );
      error(await invoke(writer, set, 'claim'), 409, 'blocked_manual');
      error(
        await invoke(owner, set, 'recover', {
          action: 'complete',
          generation: null,
          reason: 'Try explicit owner completion',
        }),
        409,
        'blocked_manual',
      );

      const replacement = commandResult(
        await blockerWrite(owner, 'PUT', set, { reason: 'Revised approval' }),
      );
      assert.equal(replacement.version, set.version + 1);
      assert.notEqual(replacement.manual_blocker.id, set.manual_blocker.id);
      assert.equal(replacement.manual_blocker.set_by_id, ownerId);
      assert.deepEqual(
        commandResult(
          await blockerWrite(writer, 'PUT', item, input, { idem: setKey }),
          true,
        ),
        set,
      );
      error(
        await blockerWrite(
          writer,
          'PUT',
          item,
          { reason: 'Changed request' },
          { idem: setKey },
        ),
        409,
        'idempotency_conflict',
      );
      const clearKey = key();
      const cleared = commandResult(
        await blockerWrite(writer, 'DELETE', replacement, undefined, {
          idem: clearKey,
        }),
      );
      assert.equal(cleared.version, replacement.version + 1);
      assert.equal(cleared.manual_blocker, null);
      assert.deepEqual(
        commandResult(
          await blockerWrite(writer, 'DELETE', replacement, undefined, {
            idem: clearKey,
          }),
          true,
        ),
        cleared,
      );
      error(
        await blockerWrite(writer, 'DELETE', cleared),
        409,
        'invalid_transition',
      );
      const { rows: history } = await pool.query(
        'SELECT id, reason, set_by_id, cleared_by_id, cleared_at FROM public.manual_blockers WHERE task_id=$1',
        [item.id],
      );
      assert.equal(history.length, 2);
      const byId = new Map(history.map((entry) => [entry.id, entry]));
      assert.equal(byId.get(set.manual_blocker.id).reason, reason);
      assert.equal(byId.get(set.manual_blocker.id).cleared_by_id, ownerId);
      assert.equal(
        byId.get(replacement.manual_blocker.id).cleared_by_id,
        writer.principalId,
      );
      assert.ok(history.every((entry) => entry.cleared_at instanceof Date));
      const paused = await createTask(owner, projects.paused.id);
      const pausedBlocker = commandResult(
        await blockerWrite(writer, 'PUT', paused, input),
      );
      commandResult(await blockerWrite(writer, 'DELETE', pausedBlocker));
      const terminal = await createTask(owner, project.id);
      const archiveProject = await makeProject('Archived manual blockers');
      const archivedItem = await createTask(owner, archiveProject.id);
      await pool.query(
        "UPDATE public.projects SET status='archived' WHERE id=$1",
        [archiveProject.id],
      );
      error(
        await blockerWrite(owner, 'PUT', archivedItem, input),
        409,
        'project_archived',
      );
      const done = commandResult(
        await invoke(owner, terminal, 'complete', { mode: 'quick' }),
      );
      error(
        await blockerWrite(owner, 'PUT', done, input),
        409,
        'invalid_transition',
      );
    },
  );

  await check(
    'question, manual and prerequisite blocks clear independently while a claim can save progress and release',
    async () => {
      const project = await readinessProject('Independent readiness barriers');
      const prerequisite = await createTask(owner, project.id);
      const item = await createTask(owner, project.id, {
        assignee_id: writer.principalId,
      });
      const started = commandResult(await invoke(writer, item, 'claim'));
      const generation = started.active_claim.generation;
      const linked = commandResult(
        await dependencyWrite(owner, 'POST', started, prerequisite),
      );
      const manual = commandResult(
        await blockerWrite(owner, 'PUT', linked, {
          reason: 'External approval',
        }),
      );
      const asked = await invoke(writer, manual, 'questions', {
        addressee_id: ownerId,
        text: 'Confirm scope?',
        blocking: true,
      });
      status(asked, 201);
      const { task: allBlocked, question } =
        contracts.questionWriteResponseSchema.parse(asked.value);
      assert.equal(allBlocked.active_claim.generation, generation);
      assert.equal(allBlocked.blocking_question_count, 1);
      assert.equal(allBlocked.blocking_prerequisite_count, 1);
      assert.equal(allBlocked.manual_blocker.id, manual.manual_blocker.id);
      error(
        await invoke(
          writer,
          allBlocked,
          'complete',
          claimCompletion(generation),
        ),
        409,
        'blocked_manual',
      );
      const answered = await request(
        owner,
        'POST',
        `/questions/${question.id}/answers`,
        {
          body: { answer: 'Confirmed' },
          version: question.version,
          idem: key(),
        },
      );
      status(answered, 200);
      const { task: questionCleared } =
        contracts.questionWriteResponseSchema.parse(answered.value);
      assert.equal(questionCleared.blocking_question_count, 0);
      assert.equal(questionCleared.blocking_prerequisite_count, 1);
      assert.equal(questionCleared.manual_blocker.id, manual.manual_blocker.id);
      const onlyPrerequisite = commandResult(
        await blockerWrite(writer, 'DELETE', questionCleared),
      );
      assert.equal(onlyPrerequisite.manual_blocker, null);
      assert.equal(onlyPrerequisite.blocking_prerequisite_count, 1);
      assert.equal(onlyPrerequisite.active_claim.generation, generation);
      error(
        await invoke(
          writer,
          onlyPrerequisite,
          'complete',
          claimCompletion(generation),
        ),
        409,
        'blocked_prerequisite',
      );
      const progress = await invoke(writer, onlyPrerequisite, 'results', {
        generation,
        result: 'Draft saved',
      });
      status(progress, 200);
      assert.equal(progress.value.progress.note, 'Draft saved');
      const handed = await invoke(writer, progress.value.task, 'handoff', {
        generation,
        note: 'Continue after input arrives',
        release: false,
      });
      status(handed, 200);
      assert.equal(handed.value.task.active_claim.generation, generation);
      assert.equal(handed.value.progress.released, false);
      const released = commandResult(
        await invoke(writer, handed.value.task, 'release', { generation }),
      );
      assert.equal(released.active_claim, null);
      assert.equal(released.lifecycle, 'in_progress');
      assert.equal(released.assignee_id, writer.principalId);
      assert.equal(released.blocking_prerequisite_count, 1);
      assert.deepEqual(await readyIds(writer, project), []);
      error(
        await invoke(writer, released, 'claim'),
        409,
        'blocked_prerequisite',
      );
      const input = await getTask(owner, prerequisite.id);
      commandResult(await invoke(owner, input, 'complete', { mode: 'quick' }));
      const ready = list(
        await request(writer, 'GET', readyPath(project.id)),
        true,
      );
      assert.deepEqual(
        ready.tasks.map(({ id, selection_reason }) => [id, selection_reason]),
        [[item.id, 'assigned_resume']],
      );
      const resumed = commandResult(
        await invoke(writer, ready.tasks[0], 'claim'),
      );
      assert.notEqual(resumed.active_claim.generation, generation);
      assert.equal(
        commandResult(
          await invoke(
            writer,
            resumed,
            'complete',
            claimCompletion(resumed.active_claim.generation),
          ),
        ).lifecycle,
        'done',
      );
    },
  );

  await check(
    'ready work applies both new exclusions before paginating by priority and position',
    async () => {
      const project = await readinessProject(
        'Ready priority with prerequisites and manual blockers',
      );
      const assigned = (priority, position) =>
        createTask(owner, project.id, {
          priority,
          position,
          assignee_id: writer.principalId,
        });
      const prerequisite = await createTask(owner, project.id);
      const needsInput = await assigned('urgent', 0);
      const needsApproval = await assigned('urgent', 1);
      commandResult(
        await dependencyWrite(writer, 'POST', needsInput, prerequisite),
      );
      commandResult(
        await blockerWrite(writer, 'PUT', needsApproval, {
          reason: 'Approval pending',
        }),
      );
      const later = await assigned('high', 20);
      const earlier = await assigned('high', 10);
      const normal = await assigned('normal', 0);
      const head = list(
        await request(writer, 'GET', readyPath(project.id, { limit: 2 })),
        true,
      );
      assert.deepEqual(
        head.tasks.map(({ id }) => id),
        [earlier.id, later.id],
      );
      assert.ok(head.next_cursor);
      const tail = list(
        await request(
          writer,
          'GET',
          readyPath(project.id, {
            limit: 2,
            cursor: head.next_cursor,
          }),
        ),
        true,
      );
      assert.deepEqual(
        tail.tasks.map(({ id }) => id),
        [normal.id],
      );
      assert.equal(tail.next_cursor, null);
      const blocked = await getTask(owner, needsInput.id);
      error(
        await invoke(owner, blocked, 'recover', {
          action: 'start',
          generation: null,
          reason: 'Try takeover before the input is complete',
        }),
        409,
        'blocked_prerequisite',
      );

      const parent = await createTask(owner, project.id);
      const child = await createChild(owner, parent);
      commandResult(await invoke(owner, child, 'cancel'));
      const currentGroup = await getTask(owner, parent.id);
      const currentPrerequisite = await getTask(owner, prerequisite.id);
      const blockedGroup = commandResult(
        await dependencyWrite(owner, 'POST', currentGroup, currentPrerequisite),
      );
      error(
        await invoke(owner, blockedGroup, 'complete', { mode: 'grouping' }),
        409,
        'blocked_prerequisite',
      );
      const cancelledGroup = commandResult(
        await invoke(owner, blockedGroup, 'cancel'),
      );
      assert.equal(cancelledGroup.lifecycle, 'cancelled');
      assert.equal(cancelledGroup.blocking_prerequisite_count, 1);
    },
  );

  await check(
    'pure dependency and combined parent wait cycles reject edge adds, moves, reopens and restores atomically',
    async () => {
      const project = await makeProject('Dependency and hierarchy wait graph');
      const create = () => createTask(owner, project.id);
      const read = (item) => getTask(owner, item.id);
      const add = async (item, prerequisite) =>
        commandResult(
          await dependencyWrite(
            owner,
            'POST',
            await read(item),
            await read(prerequisite),
          ),
        );
      const expectCycle = (response) =>
        error(response, 409, 'conflict_dependency_cycle');
      const a = await create();
      const b = await create();
      const c = await create();
      expectCycle(await dependencyWrite(owner, 'POST', a, a));
      await add(b, a);
      await add(c, b);
      expectCycle(
        await dependencyWrite(owner, 'POST', await read(a), await read(c)),
      );
      const child = await createChild(owner, await read(a));
      expectCycle(await dependencyWrite(owner, 'POST', child, await read(a)));
      const beforeMove = await read(c);
      const destination = await read(a);
      expectCycle(
        await invoke(owner, beforeMove, 'move', parentRef(destination)),
      );
      assert.deepEqual(await read(c), beforeMove);
      assert.deepEqual(await read(a), destination);

      const parent = await create();
      const eventualChild = await create();
      await add(eventualChild, parent);
      const closedParent = commandResult(
        await invoke(owner, await read(parent), 'complete', { mode: 'quick' }),
      );
      const closedChild = commandResult(
        await invoke(owner, await read(eventualChild), 'complete', {
          mode: 'quick',
        }),
      );
      const movedTerminal = commandResult(
        await invoke(owner, closedChild, 'move', parentRef(closedParent)),
      );
      const reopenedParent = commandResult(
        await invoke(owner, await read(parent), 'reopen'),
      );
      const reopenCandidate = await read(movedTerminal);
      const beforeReopen = await snapshotTask(movedTerminal.id);
      expectCycle(await invoke(owner, reopenCandidate, 'reopen'));
      assert.equal(await snapshotTask(movedTerminal.id), beforeReopen);
      assert.deepEqual(await read(parent), reopenedParent);

      const restoreParent = await create();
      const restoreChild = await createChild(owner, restoreParent);
      const intermediary = await create();
      await add(restoreChild, intermediary);
      const trashed = commandResult(
        await trash(owner, await read(restoreChild)),
      );
      await add(intermediary, restoreParent);
      const beforeRestore = await snapshotTask(trashed.id);
      const beforeRestoreParent = await read(restoreParent);
      expectCycle(await restore(owner, trashed));
      assert.equal(await snapshotTask(trashed.id), beforeRestore);
      assert.deepEqual(await read(restoreParent), beforeRestoreParent);
    },
  );

  await check(
    'opposite dependency writes serialize so exactly one edge commits and the reverse remains a cycle',
    async () => {
      const project = await makeProject('Concurrent opposite dependencies');
      const left = await createTask(owner, project.id);
      const right = await createTask(owner, project.id);
      const winningKey = key();
      const losingKey = key();
      const [winner, loser] = await raceInOrder(
        'task_dependencies',
        () => dependencyWrite(owner, 'POST', left, right, { idem: winningKey }),
        () => dependencyWrite(owner, 'POST', right, left, { idem: losingKey }),
      );
      assert.equal(commandResult(winner).blocking_prerequisite_count, 1);
      error(loser, 409);
      assert.ok(
        ['conflict_stale_version', 'conflict_dependency_cycle'].includes(
          loser.value.error.code,
        ),
      );
      const freshLeft = await getTask(owner, left.id);
      const freshRight = await getTask(owner, right.id);
      assert.equal(freshLeft.version, left.version + 1);
      assert.equal(freshRight.version, right.version + 1);
      assert.equal(freshRight.blocking_prerequisite_count, 0);
      error(
        await dependencyWrite(owner, 'POST', freshRight, freshLeft),
        409,
        'conflict_dependency_cycle',
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.task_dependencies WHERE project_id=$1',
          [project.id],
        ),
        1,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.idempotency_records WHERE key_hash=$1',
          [hash(losingKey)],
        ),
        0,
      );
    },
  );

  await check(
    'manual and prerequisite additions race completion in both lock orderings without dropping the active claim',
    async () => {
      const project = await readinessProject(
        'Concurrent readiness writes and completion',
      );
      for (const relation of ['manual_blockers', 'task_dependencies']) {
        const manual = relation === 'manual_blockers';
        for (const blockerFirst of [true, false]) {
          const prerequisite = await createTask(owner, project.id);
          const item = await createTask(owner, project.id, {
            assignee_id: writer.principalId,
          });
          const claimed = commandResult(await invoke(writer, item, 'claim'));
          const generation = claimed.active_claim.generation;
          const completeKey = key();
          const addKey = key();
          const complete = () =>
            invoke(writer, claimed, 'complete', claimCompletion(generation), {
              idem: completeKey,
            });
          const add = () =>
            manual
              ? blockerWrite(
                  owner,
                  'PUT',
                  claimed,
                  { reason: 'Competing manual blocker' },
                  { idem: addKey },
                )
              : dependencyWrite(owner, 'POST', claimed, prerequisite, {
                  idem: addKey,
                });
          const [winner, loser] = blockerFirst
            ? await raceInOrder(relation, add, complete)
            : await raceInOrder('claims', complete, add);
          const committed = commandResult(winner);
          assert.equal(committed.version, claimed.version + 1);
          assert.deepEqual(await getTask(writer, item.id), committed);
          if (blockerFirst) {
            assert.equal(committed.lifecycle, 'in_progress');
            assert.deepEqual(committed.active_claim, claimed.active_claim);
            assert.equal(committed.completion, null);
            error(
              loser,
              409,
              manual ? 'blocked_manual' : 'blocked_prerequisite',
            );
          } else {
            assert.equal(committed.lifecycle, 'done');
            assert.equal(committed.active_claim, null);
            assert.equal(committed.completion.generation, generation);
            error(loser, 409, 'invalid_transition');
          }
          assert.equal(
            Boolean(committed.manual_blocker),
            manual && blockerFirst,
          );
          assert.equal(
            committed.blocking_prerequisite_count,
            Number(!manual && blockerFirst),
          );
          assert.equal(
            await count(
              'SELECT count(*) FROM public.idempotency_records WHERE key_hash=$1',
              [hash(blockerFirst ? completeKey : addKey)],
            ),
            0,
          );
          assert.equal(
            await count(
              'SELECT count(*) FROM public.task_completions WHERE task_id=$1',
              [item.id],
            ),
            Number(!blockerFirst),
          );
          assert.equal(
            manual
              ? await count(
                  'SELECT count(*) FROM public.manual_blockers WHERE task_id=$1',
                  [item.id],
                )
              : await count(
                  'SELECT count(*) FROM public.task_dependencies WHERE dependent_task_id=$1',
                  [item.id],
                ),
            Number(blockerFirst),
          );
        }
      }
    },
  );

  await check(
    'ordinary task comments replay once across concurrent requests without changing execution',
    async () => {
      const target = await readinessProject('Concurrent task comments');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: secondWriter.principalId,
        level: 'write',
        pullEnabled: false,
      });
      const item = await createTask(owner, target.id, {
        assignee_id: writer.principalId,
      });
      const claimed = commandResult(await invoke(writer, item, 'claim', {}));
      const path = commentsPath('task', item.id);
      const text = '  Café / e\u0301 / 🚀\r\n<em>literal</em>  ';
      const idem = key();
      const submit = () => writeComment(secondWriter, path, text, { idem });
      const [first, second] = await raceInOrder('comments', submit, submit);
      const created = commentResult(first);
      assert.deepEqual(commentResult(second, true), created);
      assert.equal(created.text, text);
      assert.equal(created.project_id, target.id);
      assert.equal(created.task_id, item.id);
      assert.equal(created.question_id, null);
      assert.equal(created.author_id, secondWriter.principalId);
      assert.equal(created.author.id, secondWriter.principalId);
      assert.equal(created.author.kind, 'agent');
      assert.deepEqual((await commentPage(writer, path)).comments, [created]);
      error(
        await writeComment(secondWriter, path, 'A different intent', { idem }),
        409,
        'idempotency_conflict',
      );
      assert.deepEqual(await getTask(writer, item.id), claimed);
      assert.deepEqual(await claimRows(item.id), [
        {
          generation: claimed.active_claim.generation,
          principal_id: writer.principalId,
          state: 'active',
        },
      ]);
      assert.equal(
        await count('SELECT count(*) FROM public.comments WHERE task_id=$1', [
          item.id,
        ]),
        1,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.idempotency_records WHERE key_hash=$1',
          [hash(idem)],
        ),
        1,
      );
      const events = (await taskAudit(item.id)).filter(
        ({ event }) => event === 'task_comment_created',
      );
      assert.equal(events.length, 1);
      assert.equal(events[0].actor_id, secondWriter.principalId);
      assert.equal(events[0].metadata.comment_id, created.id);
      assert.equal(events[0].metadata.project_id, target.id);
      assert.ok(!Object.hasOwn(events[0].metadata, 'text'));
      assert.equal(
        await count(
          'SELECT count(*) FROM public.task_progress WHERE task_id=$1',
          [item.id],
        ),
        0,
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.notifications WHERE project_id=$1',
          [target.id],
        ),
        0,
      );
      const result = {
        generation: claimed.active_claim.generation,
        result: 'Protected progress',
      };
      error(
        await invoke(secondWriter, claimed, 'results', result),
        409,
        'claim_invalid_generation',
      );
      const saved = await invoke(writer, claimed, 'results', result);
      status(saved, 200);
      assert.equal(saved.value.progress.note, result.result);
    },
  );

  await check(
    'question comments are independent of answers, preserve text and follow scoped page and write authority',
    async () => {
      const target = await readinessProject('Scoped question comments');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const item = await createTask(owner, target.id);
      const asked = await invoke(writer, item, 'questions', {
        addressee_id: ownerId,
        text: 'Confirm the requirement?',
        blocking: true,
      });
      status(asked, 201);
      const { question, task: blocked } =
        contracts.questionWriteResponseSchema.parse(asked.value);
      const questionPath = `/questions/${question.id}`;
      const path = commentsPath('question', question.id);
      const taskCommentPath = commentsPath('task', item.id);
      const notificationCount = () =>
        count(
          'SELECT count(*) FROM public.notifications WHERE question_id=$1',
          [question.id],
        );
      const notificationsBefore = await notificationCount();
      const before = await request(reader, 'GET', questionPath);
      status(before, 200);
      for (const [who, expected, code] of [
        [null, 401, 'unauthenticated'],
        [outsider, 404, 'not_found'],
        [{ token: foreignToken }, 404, 'not_found'],
      ]) {
        error(await request(who, 'GET', path), expected, code);
        error(await writeComment(who, path, 'Denied'), expected, code);
      }
      error(await writeComment(reader, path, 'Denied'), 403, 'forbidden');
      error(
        await writeComment(owner, path, 'Missing CSRF', { csrf: false }),
        403,
      );
      error(
        await writeComment(writer, path, 'Missing key', { idem: undefined }),
        400,
        'validation_failed',
      );
      for (const body of [
        { text: ' \r\n\t ' },
        { text: '⚑'.repeat(20_001) },
        { text: 'Unicode\0' },
        { text: 'Attempted spoof', author_id: ownerId },
        { text: 'Attempted rule bypass', generation: key() },
        { text: 'Attempted answer', answer: 'Yes' },
      ])
        error(
          await writeComment(writer, path, 'Invalid', { body }),
          400,
          'validation_failed',
        );

      const authored = commentResult(
        await writeComment(writer, path, '  Añadir una aclaración 😃  '),
      );
      const response = commentResult(
        await writeComment(owner, path, 'A clarification without an answer'),
      );
      assert.equal(authored.question_id, question.id);
      assert.equal(authored.task_id, null);
      assert.equal(authored.author_id, writer.principalId);
      assert.equal(response.author.kind, 'human');
      assert.equal(response.author_id, ownerId);
      assert.equal(authored.text, '  Añadir una aclaración 😃  ');
      const first = await commentPage(reader, path, { limit: 1 });
      assert.deepEqual(first.comments, [response]);
      assert.ok(first.next_cursor);
      const second = await commentPage(reader, path, {
        limit: 1,
        cursor: first.next_cursor,
      });
      assert.deepEqual(second.comments, [authored]);
      assert.equal(second.next_cursor, null);
      for (const [who, targetPath] of [
        [reader, taskCommentPath],
        [owner, path],
      ])
        error(
          await request(
            who,
            'GET',
            `${targetPath}?cursor=${first.next_cursor}`,
          ),
          400,
          'validation_failed',
        );
      assert.deepEqual(
        (await commentPage(reader, taskCommentPath)).comments,
        [],
      );
      const current = await request(reader, 'GET', questionPath);
      status(current, 200);
      assert.deepEqual(current.value, before.value);
      assert.deepEqual(await getTask(reader, item.id), blocked);
      assert.equal(await notificationCount(), notificationsBefore);
      assert.equal(
        await count(
          'SELECT count(*) FROM public.answer_revisions WHERE question_id=$1',
          [question.id],
        ),
        0,
      );

      const revoked = await agent('Revoked comment writer');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: revoked.principalId,
        level: 'write',
        pullEnabled: false,
      });
      const idem = key();
      commentResult(
        await writeComment(revoked, path, 'Signed before revocation', { idem }),
      );
      await db.revokeAgentToken(pool, revoked.tokenId);
      error(await request(revoked, 'GET', path), 401, 'unauthenticated');
      error(
        await writeComment(revoked, path, 'Signed before revocation', { idem }),
        401,
        'unauthenticated',
      );
      assert.equal(
        await count(
          'SELECT count(*) FROM public.comments WHERE question_id=$1',
          [question.id],
        ),
        3,
      );
    },
  );

  await check(
    'pause allows comments while trash and archive retain history and block new comments',
    async () => {
      const target = await readinessProject('Comment lifecycle guards');
      const item = await createTask(owner, target.id);
      const asked = await invoke(writer, item, 'questions', {
        addressee_id: ownerId,
        text: 'A nonblocking question retained with its task',
      });
      status(asked, 201);
      const { question } = contracts.questionWriteResponseSchema.parse(
        asked.value,
      );
      const paused = project(await changeProject(owner, target, 'pause'), 200);
      const persisted = new Map();
      for (const path of [
        commentsPath('task', item.id),
        commentsPath('question', question.id),
      ]) {
        const comment = commentResult(
          await writeComment(writer, path, 'Planning while paused'),
        );
        persisted.set(path, comment);
      }
      const deleted = task(await trash(owner, await getTask(owner, item.id)));
      for (const [path, comment] of persisted) {
        assert.deepEqual((await commentPage(writer, path)).comments, [comment]);
        error(
          await writeComment(writer, path, 'Write while in trash'),
          409,
          'task_trashed',
        );
      }
      const restored = task(await restore(owner, deleted));
      const archived = project(
        await changeProject(owner, paused, 'archive'),
        200,
      );
      for (const [path, comment] of persisted) {
        assert.deepEqual((await commentPage(writer, path)).comments, [comment]);
        error(
          await writeComment(writer, path, 'Write while archived'),
          409,
          'project_archived',
        );
      }
      const resumed = project(
        await changeProject(owner, archived, 'unarchive', {
          body: { status: 'active' },
        }),
        200,
      );
      commentResult(
        await writeComment(
          writer,
          commentsPath('task', item.id),
          'Write after restoration',
        ),
      );
      assert.equal(
        (await getTask(writer, item.id)).version,
        restored.version + 2,
      );
      assert.equal(resumed.status, 'active');
    },
  );

  await check(
    'project activity scopes historical rows before paging and excludes private audit data',
    async () => {
      const target = await readinessProject('Scoped activity history');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const path = activityPath(target.id);
      const item = await createTask(writer, target.id);
      const comment = commentResult(
        await writeComment(
          writer,
          commentsPath('task', item.id),
          'Ordinary comment contents stay separate',
        ),
      );
      const auditRows = await pool.query(
        `INSERT INTO public.activity_log (workspace_id, actor_id, event, subject_id, metadata, created_at) VALUES
         ($1,NULL,'task_updated',$3,$4,'2001-01-01T00:00:00.000010Z'),
         ($1,$5,'task_trashed',$3,$4,'2001-01-01T00:00:00.000010Z'),
         ($1,$5,'task_restored',$3,$4,'2001-01-01T00:00:00.000011Z'),
         ($1,$5,'task_private_payload',$3,$4,clock_timestamp()),
         ($1,$5,'auth_login_succeeded',$2,$4,clock_timestamp()),
         ($6,NULL,'task_updated',$3,$4,clock_timestamp()) RETURNING id, event, workspace_id`,
        [
          workspace,
          target.id,
          item.id,
          JSON.stringify({
            project_id: target.id,
            reason: 'Fixture private recovery reason',
          }),
          ownerId,
          foreignWorkspace,
        ],
      );
      for (const [who, expected, code] of [
        [null, 401, 'unauthenticated'],
        [outsider, 404, 'not_found'],
        [{ token: foreignToken }, 404, 'not_found'],
      ])
        error(await request(who, 'GET', path), expected, code);
      for (const query of [
        '?limit=101',
        '?cursor=bad',
        '?include_metadata=true',
      ])
        error(
          await request(reader, 'GET', `${path}${query}`),
          400,
          'validation_failed',
        );

      const all = await readPage(
        reader,
        path,
        contracts.activityListResponseSchema,
        'activity',
      );
      const ids = all.activity.map(({ id }) => id);
      const expectedIds = (
        await pool.query(
          `SELECT id FROM public.activity_log WHERE workspace_id=$1
           AND ((event='project_created' AND subject_id=$2) OR
                (event IN ('task_created','task_comment_created','task_updated','task_trashed','task_restored') AND subject_id=$3))
           ORDER BY created_at DESC,id DESC`,
          [workspace, target.id, item.id],
        )
      ).rows.map(({ id }) => id);
      assert.deepEqual(ids, expectedIds);
      assert.equal(ids.length, 6);
      const commentEvent = all.activity.find(
        ({ event }) => event === 'task_comment_created',
      );
      assert.equal(commentEvent.subject_id, item.id);
      assert.equal(commentEvent.subject_kind, 'task');
      assert.deepEqual(commentEvent.actor, comment.author);
      const imported = all.activity.find(
        ({ event }) => event === 'task_updated',
      );
      assert.equal(imported.actor, null);
      for (const value of all.activity) {
        assert.equal(value.project_id, target.id);
        assert.deepEqual(Object.keys(value).sort(), [
          'actor',
          'created_at',
          'event',
          'id',
          'project_id',
          'subject_id',
          'subject_kind',
        ]);
      }
      const hiddenIds = auditRows.rows
        .filter(
          ({ event, workspace_id }) =>
            event === 'task_private_payload' ||
            event === 'auth_login_succeeded' ||
            workspace_id === foreignWorkspace,
        )
        .map(({ id }) => id);
      assert.ok(hiddenIds.every((id) => !ids.includes(id)));
      assert.ok(
        !JSON.stringify(all).includes('Fixture private recovery reason'),
      );
      assert.ok(!JSON.stringify(all).includes(comment.text));

      let cursor;
      const paged = [];
      for (let index = 0; index < ids.length; index++) {
        const current = await readPage(
          reader,
          path,
          contracts.activityListResponseSchema,
          'activity',
          { limit: 1, ...(cursor === undefined ? {} : { cursor }) },
        );
        assert.equal(current.returned, 1);
        paged.push(current.activity[0].id);
        cursor = current.next_cursor;
        if (index === 0) {
          assert.ok(cursor);
          for (const [who, otherPath] of [
            [reader, activityPath(projects.second.id)],
            [owner, path],
          ])
            error(
              await request(who, 'GET', `${otherPath}?cursor=${cursor}`),
              400,
              'validation_failed',
            );
          await createTask(writer, target.id);
        }
        assert.equal(cursor === null, index === ids.length - 1);
      }
      assert.deepEqual(paged, ids);
      const archived = project(
        await changeProject(owner, target, 'archive'),
        200,
      );
      assert.equal(archived.status, 'archived');
      const archivedActivity = await readPage(
        reader,
        path,
        contracts.activityListResponseSchema,
        'activity',
      );
      assert.equal(archivedActivity.activity[0].event, 'project_archived');
      for (const method of ['POST', 'PATCH', 'DELETE'])
        status(await request(owner, method, path, { body: {} }), 404);
    },
  );

  await check(
    'idea restoration is versioned, scoped and replayable without reviving converted ideas',
    async () => {
      const target = await readinessProject('Recoverable idea inbox');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const source = await createIdea(writer, target.id, {
        title: '  Réutiliser le travail 💡  ',
        description: '  Exact recovery content / e\u0301\r\n',
      });
      const trashed = idea(
        await request(owner, 'DELETE', ideaPath(source.id), {
          version: source.version,
          idem: key(),
        }),
      );
      assert.deepEqual(
        (await ideaPage(reader, target.id, { state: 'trashed' })).ideas,
        [trashed],
      );
      for (const [who, expected, code] of [
        [null, 401, 'unauthenticated'],
        [reader, 403, 'forbidden'],
        [outsider, 404, 'not_found'],
        [{ token: foreignToken }, 404, 'not_found'],
      ])
        error(await restoreIdea(who, trashed), expected, code);
      error(await restoreIdea(owner, trashed, { csrf: false }), 403);
      error(
        await restoreIdea(owner, trashed, { idem: undefined }),
        400,
        'validation_failed',
      );
      error(
        await restoreIdea(owner, trashed, { version: undefined }),
        409,
        'conflict_stale_version',
      );
      error(
        await restoreIdea(writer, trashed, { version: source.version }),
        409,
        'conflict_stale_version',
      );
      error(
        await restoreIdea(writer, trashed, {
          body: { version: trashed.version },
        }),
        400,
        'validation_failed',
      );
      assert.deepEqual(await getIdea(reader, source.id), trashed);

      const idem = key();
      const command = await restoreIdea(owner, trashed, { idem, body: {} });
      const restored = idea(command);
      assert.equal(command.headers.get('idempotency-replayed'), 'false');
      assert.equal(restored.version, trashed.version + 1);
      assert.equal(restored.trashed_by_id, null);
      assert.equal(restored.trashed_at, null);
      assert.equal(restored.converted_task_id, null);
      for (const field of [
        'id',
        'project_id',
        'title',
        'description',
        'created_by_id',
        'created_at',
      ])
        assert.equal(restored[field], source[field]);
      assert.deepEqual((await ideaPage(reader, target.id)).ideas, [restored]);
      assert.deepEqual(
        (await ideaPage(reader, target.id, { state: 'trashed' })).ideas,
        [],
      );
      error(await restoreIdea(writer, restored), 409, 'invalid_transition');
      error(
        await restoreIdea(owner, restored, { idem }),
        409,
        'idempotency_conflict',
      );
      const converted = created(await convertIdea(writer, restored), 'tasks');
      assert.equal(converted.origin_idea_id, source.id);
      const current = await getIdea(writer, source.id);
      error(await restoreIdea(writer, current), 409, 'conflict_idea_converted');

      const pending = await createIdea(writer, target.id);
      const pendingTrash = idea(
        await request(writer, 'DELETE', ideaPath(pending.id), {
          version: pending.version,
          idem: key(),
        }),
      );
      project(await changeProject(owner, target, 'archive'), 200);
      error(await restoreIdea(writer, pendingTrash), 409, 'project_archived');
      const replay = await restoreIdea(owner, trashed, { idem });
      assert.deepEqual(idea(replay), restored);
      assert.equal(replay.headers.get('idempotency-replayed'), 'true');
      assert.deepEqual(await getIdea(reader, source.id), current);
      const { rows } = await pool.query(
        "SELECT actor_id,metadata FROM public.activity_log WHERE subject_id=$1 AND event='idea_restored'",
        [source.id],
      );
      assert.deepEqual(rows, [
        {
          actor_id: ownerId,
          metadata: {
            project_id: target.id,
            previous_version: trashed.version,
            version: restored.version,
          },
        },
      ]);
    },
  );

  await check(
    'idea inbox uses scoped reads and versioned creation, editing and soft trash',
    async () => {
      const target = await readinessProject('Idea inbox CRUD');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const path = ideasPath(target.id);
      const sourceText = {
        title: '  Réparer Cafe\u0301 💡  ',
        description: ' <em>Literal</em>\nélément ',
      };
      const idem = key();
      const initial = created(
        await request(writer, 'POST', path, { body: sourceText, idem }),
        'ideas',
      );
      assert.equal(initial.created_by_id, writer.principalId);
      assert.equal(initial.project_id, target.id);
      assert.equal(initial.version, 1);
      assert.equal(initial.title, sourceText.title);
      assert.equal(initial.description, sourceText.description);
      assert.equal(initial.converted_task_id, null);
      assert.equal(initial.trashed_at, null);
      const other = await createIdea(owner, target.id, {
        title: 'Second idea',
      });
      assert.deepEqual(
        list(await request(owner, 'GET', listPath(target.id))).tasks,
        [],
      );
      assert.deepEqual(await readyIds(owner, target), []);
      assert.equal(other.description, '');
      assert.deepEqual(await getIdea(reader, initial.id), initial);
      const first = await ideaPage(reader, target.id, { limit: 1 });
      assert.equal(first.ideas.length, 1);
      assert.ok(first.next_cursor);
      const second = await ideaPage(reader, target.id, {
        limit: 1,
        cursor: first.next_cursor,
      });
      assert.equal(second.next_cursor, null);
      assert.deepEqual(
        new Set([...first.ideas, ...second.ideas].map(({ id }) => id)),
        new Set([initial.id, other.id]),
      );
      for (const scopedPath of [
        `${path}?state=trashed&cursor=${first.next_cursor}`,
        `${ideasPath(projects.second.id)}?cursor=${first.next_cursor}`,
      ])
        error(
          await request(reader, 'GET', scopedPath),
          400,
          'validation_failed',
        );

      const itemPath = ideaPath(initial.id);
      const updated = idea(
        await request(owner, 'PATCH', itemPath, {
          body: { description: 'Changed by another editor' },
          version: initial.version,
        }),
      );
      assert.equal(updated.version, initial.version + 1);
      assert.equal(updated.title, initial.title);
      assert.equal(updated.created_by_id, initial.created_by_id);
      assert.deepEqual(
        created(
          await request(writer, 'POST', path, { body: sourceText, idem }),
          'ideas',
          true,
        ),
        initial,
      );
      error(
        await request(writer, 'POST', path, {
          body: { ...sourceText, title: 'Changed replay' },
          idem,
        }),
        409,
        'idempotency_conflict',
      );
      error(
        await request(owner, 'PATCH', itemPath, {
          body: { title: 'Stale edit' },
          version: initial.version,
        }),
        409,
        'conflict_stale_version',
      );
      const trashKey = key();
      const remove = () =>
        request(owner, 'DELETE', itemPath, {
          version: updated.version,
          idem: trashKey,
        });
      const removed = await remove();
      const trashed = idea(removed);
      assert.equal(removed.headers.get('idempotency-replayed'), 'false');
      assert.equal(trashed.version, updated.version + 1);
      assert.equal(trashed.trashed_by_id, ownerId);
      assert.ok(Date.parse(trashed.trashed_at) > 0);
      const replay = await remove();
      assert.deepEqual(idea(replay), trashed);
      assert.equal(replay.headers.get('idempotency-replayed'), 'true');
      assert.deepEqual((await ideaPage(reader, target.id)).ideas, [other]);
      assert.deepEqual(
        (await ideaPage(reader, target.id, { state: 'trashed' })).ideas,
        [trashed],
      );
      error(await convertIdea(writer, trashed), 409, 'idea_trashed');
      assert.equal((await ideaConversionFootprint(initial)).task_count, 0);
    },
  );
  await check(
    'idea scopes protect conversion and replay and task writes cannot inject origins',
    async () => {
      const target = await readinessProject('Idea conversion access');
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const source = await createIdea(owner, target.id);
      const foreign = await createIdea({ token: foreignToken }, foreignProject);
      const path = ideasPath(target.id);
      error(await request(null, 'GET', path), 401, 'unauthenticated');
      error(
        await request(reader, 'GET', ideaPath(foreign.id)),
        404,
        'not_found',
      );
      error(
        await request(outsider, 'GET', ideaPath(source.id)),
        404,
        'not_found',
      );
      error(
        await request(reader, 'POST', path, {
          body: { title: 'Read-only writer' },
          idem: key(),
        }),
        403,
        'forbidden',
      );
      error(await convertIdea(reader, source), 403, 'forbidden');
      error(await convertIdea(owner, foreign), 404, 'not_found');
      error(
        await convertIdea({ token: foreignToken }, source),
        404,
        'not_found',
      );
      error(await convertIdea(owner, source, { csrf: false }), 403);
      error(
        await convertIdea(writer, source, { version: undefined }),
        409,
        'conflict_stale_version',
      );
      error(await convertIdea(writer, source, { idem: undefined }), 400);
      error(
        await convertIdea(writer, source, { version: source.version + 1 }),
        409,
        'conflict_stale_version',
      );
      for (const body of [
        { due_date: '2026-02-30' },
        { priority: 'unrecognised' },
        { title: 'Injected source text' },
        { origin_idea_id: foreign.id },
      ])
        error(
          await convertIdea(writer, source, { body }),
          400,
          'validation_failed',
        );
      error(
        await request(writer, 'POST', '/tasks', {
          body: {
            project_id: target.id,
            title: 'Injected origin',
            origin_idea_id: source.id,
          },
          idem: key(),
        }),
        400,
        'validation_failed',
      );
      assert.deepEqual(await getIdea(writer, source.id), source);
      assert.equal((await ideaConversionFootprint(source)).task_count, 0);
      const idem = key();
      const converted = created(
        await convertIdea(writer, source, { idem }),
        'tasks',
      );
      error(
        await update(writer, converted, { origin_idea_id: foreign.id }),
        400,
        'validation_failed',
      );
      await domain.setProjectAccess(pool, {
        projectId: target.id,
        principalId: writer.principalId,
        level: 'read',
        pullEnabled: false,
      });
      error(await convertIdea(writer, source, { idem }), 403, 'forbidden');
      await domain.revokeProjectAccess(pool, {
        projectId: target.id,
        principalId: writer.principalId,
      });
      error(await convertIdea(writer, source, { idem }), 404, 'not_found');
      await assertSingleIdeaConversion(source, converted, writer.principalId);
    },
  );
  await check(
    'same-key conversion replays the original task after edits, trash and archive while preserving its source',
    async () => {
      const target = await readinessProject(
        'Idea conversion historical replay',
      );
      const source = await createIdea(writer, target.id, {
        title: '  Étudier Café\u0301 💡  ',
        description: ' Préserver le texte <script> et les espaces.\n ',
      });
      const stillOpen = await createIdea(owner, target.id, {
        title: 'Convert after archive',
      });
      const idem = key();
      const body = { priority: 'high', due_date: '2028-02-29' };
      const converted = created(
        await convertIdea(owner, source, { idem, body }),
        'tasks',
      );
      assert.equal(converted.priority, body.priority);
      assert.equal(converted.due_date, body.due_date);
      await assertSingleIdeaConversion(source, converted, ownerId);
      const edited = task(
        await update(owner, converted, {
          title: 'Changed task title',
          description: 'Changed task description',
        }),
      );
      assert.equal(edited.origin_idea_id, source.id);
      const deleted = task(await trash(owner, edited));
      assert.equal(deleted.origin_idea_id, source.id);
      assert.ok(deleted.trashed_at);
      assert.deepEqual(
        created(
          await convertIdea(owner, source, {
            idem,
            body: { due_date: body.due_date, priority: body.priority },
          }),
          'tasks',
          true,
        ),
        converted,
      );
      error(
        await convertIdea(owner, source, {
          idem,
          body: { ...body, priority: 'urgent' },
        }),
        409,
        'idempotency_conflict',
      );
      error(
        await convertIdea(owner, source, { body }),
        409,
        'conflict_idea_converted',
      );
      const committed = await getIdea(writer, source.id);
      error(
        await request(writer, 'PATCH', ideaPath(source.id), {
          body: { title: 'Attempt to change the original' },
          version: committed.version,
        }),
        409,
        'conflict_idea_converted',
      );
      error(
        await request(writer, 'DELETE', ideaPath(source.id), {
          version: committed.version,
          idem: key(),
        }),
        409,
        'conflict_idea_converted',
      );
      assert.deepEqual((await ideaPage(owner, target.id)).ideas, [stillOpen]);
      assert.deepEqual(
        (await ideaPage(owner, target.id, { state: 'converted' })).ideas,
        [committed],
      );
      await pool.query(
        "UPDATE public.projects SET status='archived' WHERE id=$1",
        [target.id],
      );
      assert.deepEqual(
        created(
          await convertIdea(owner, source, { idem, body }),
          'tasks',
          true,
        ),
        converted,
      );
      error(await convertIdea(owner, stillOpen), 409, 'project_archived');
      assert.deepEqual(await getTask(owner, converted.id), deleted);
      await assertSingleIdeaConversion(source, converted, ownerId);
    },
  );
  await check(
    'overlapping and repeated normalized same-key conversions allocate exactly one task',
    async () => {
      const target = await makeProject('Concurrent same-key idea conversion');
      const source = await createIdea(owner, target.id);
      const idem = key();
      const send = (body) => convertIdea(owner, source, { idem, body });
      const [first, waiting] = await raceInOrder(
        'tasks',
        () => send(undefined),
        () => send({ priority: 'normal', due_date: null }),
      );
      const converted = created(first, 'tasks');
      assert.deepEqual(created(waiting, 'tasks', true), converted);
      for (const replay of await Promise.all(
        Array.from({ length: 6 }, () => send({})),
      ))
        assert.deepEqual(created(replay, 'tasks', true), converted);
      assert.equal(converted.priority, 'normal');
      assert.equal(converted.due_date, null);
      await assertSingleIdeaConversion(source, converted, ownerId);
    },
  );
  await check(
    'different keys and actors cannot convert again after a concurrent conversion or ledger expiry',
    async () => {
      const target = await readinessProject(
        'Concurrent independent idea conversions',
      );
      const source = await createIdea(owner, target.id);
      const winningKey = key();
      const losingKey = key();
      const [first, waiting] = await raceInOrder(
        'tasks',
        () => convertIdea(writer, source, { idem: winningKey }),
        () => convertIdea(owner, source, { idem: losingKey }),
      );
      const converted = created(first, 'tasks');
      error(waiting, 409, 'conflict_idea_converted');
      error(
        await convertIdea(owner, source, { idem: winningKey }),
        409,
        'conflict_idea_converted',
      );
      await assertSingleIdeaConversion(source, converted, writer.principalId);
      const expired = await pool.query(
        `UPDATE public.idempotency_records SET expires_at=clock_timestamp()-interval '1 second'
        WHERE principal_id=$1 AND operation='idea.convert' AND key_hash=$2`,
        [writer.principalId, hash(winningKey)],
      );
      assert.equal(expired.rowCount, 1);
      error(
        await convertIdea(writer, source, { idem: winningKey }),
        409,
        'conflict_idea_converted',
      );
      await assertSingleIdeaConversion(
        source,
        converted,
        writer.principalId,
        0,
      );
    },
  );
  await check(
    'failed conversion rolls back task, origin marker, number, audit and ledger before retry',
    async () => {
      const target = await makeProject(
        'Idea conversion rollback and storage fences',
      );
      const source = await createIdea(owner, target.id);
      const idem = key();
      const before = await ideaConversionFootprint(source);
      const projectAuditCount = await count(
        "SELECT count(*) FROM public.activity_log WHERE metadata->>'project_id'=$1",
        [target.id],
      );
      await pool.query(`
        CREATE FUNCTION core_reject_idea_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'private idea ledger failure'; END $$;
        CREATE TRIGGER core_reject_idea_ledger BEFORE INSERT ON public.idempotency_records
        FOR EACH ROW WHEN (NEW.operation='idea.convert') EXECUTE FUNCTION core_reject_idea_ledger();
      `);
      try {
        error(
          await convertIdea(owner, source, { idem }),
          503,
          'service_unavailable',
        );
      } finally {
        await pool.query(`
          DROP TRIGGER core_reject_idea_ledger ON public.idempotency_records;
          DROP FUNCTION core_reject_idea_ledger();
        `);
      }
      assert.deepEqual(await getIdea(owner, source.id), source);
      assert.deepEqual(await ideaConversionFootprint(source), before);
      assert.equal(
        await count(
          "SELECT count(*) FROM public.activity_log WHERE metadata->>'project_id'=$1",
          [target.id],
        ),
        projectAuditCount,
      );
      const converted = created(
        await convertIdea(owner, source, { idem }),
        'tasks',
      );
      const insertWithOrigin = (projectId, originId, number) =>
        pool.query(
          `INSERT INTO public.tasks(workspace_id,project_id,title,number,position,created_by_id,origin_idea_id)
           VALUES($1,$2,'Private constraint probe',$3,$3,$4,$5)`,
          [workspace, projectId, number, ownerId, originId],
        );
      await assert.rejects(() => insertWithOrigin(target.id, source.id, 2), {
        code: '23505',
      });
      const foreign = await createIdea(owner, projects.hidden.id);
      await assert.rejects(() => insertWithOrigin(target.id, foreign.id, 2), {
        code: '23503',
      });
      await assertSingleIdeaConversion(source, converted, ownerId);
    },
  );

  await check(
    'workspace search matches literal text and projects only readable live records',
    async () => {
      const marker = `P41-search-${randomUUID()}`;
      const text = `${marker}%_`;
      const visible = created(
        await request(owner, 'POST', '/projects', {
          body: {
            name: 'Readable search project',
            description: `${text} project description`,
          },
          idem: key(),
        }),
        'projects',
      );
      await domain.setProjectAccess(pool, {
        projectId: visible.id,
        principalId: reader.principalId,
        level: 'read',
        pullEnabled: false,
      });
      const visibleTask = await createTask(owner, visible.id, {
        title: 'Readable search task',
        description: `${text} task description`,
      });
      const visibleIdea = await createIdea(owner, visible.id, {
        title: 'Readable search idea',
        description: `${text} idea description`,
      });
      const questionText = `Readable search question ${text}`;
      const question = async (item, body) => {
        const response = await invoke(owner, item, 'questions', {
          addressee_id: ownerId,
          text: body,
        });
        status(response, 201);
        return contracts.questionWriteResponseSchema.parse(response.value);
      };
      const { question: visibleQuestion } = await question(
        visibleTask,
        questionText,
      );

      // All these rows would be candidates without the corresponding filters.
      const hiddenProject = await makeProject(`${text} ungranted project`);
      const foreign = await createTask(
        { token: foreignToken },
        foreignProject,
        { title: `${text} foreign task` },
      );
      await createTask(owner, visible.id, {
        title: `${marker}XY literal decoy`,
      });
      const removed = await createTask(owner, visible.id, {
        title: `${text} trashed task`,
      });
      const { task: withQuestion } = await question(
        removed,
        `${text} question on trashed task`,
      );
      task(await trash(owner, withQuestion));
      const removedIdea = await createIdea(owner, visible.id, {
        title: `${text} trashed idea`,
      });
      idea(
        await request(owner, 'DELETE', ideaPath(removedIdea.id), {
          version: removedIdea.version,
          idem: key(),
        }),
      );

      const q = ` ${text.toUpperCase()} `;
      const search = (who, query = {}) =>
        readPage(who, '/search', contracts.searchResponseSchema, 'items', {
          q,
          ...query,
        });
      const expected = [
        { kind: 'idea', id: visibleIdea.id, title: visibleIdea.title },
        { kind: 'project', id: visible.id, title: visible.name },
        { kind: 'question', id: visibleQuestion.id, title: questionText },
        { kind: 'task', id: visibleTask.id, title: visibleTask.title },
      ].map((hit) => ({
        ...hit,
        project_id: visible.id,
        project_title: visible.name,
      }));
      const all = await search(reader);
      assert.deepEqual(all, {
        items: expected,
        returned: 4,
        next_cursor: null,
      });
      assert.deepEqual(await search(outsider), {
        items: [],
        returned: 0,
        next_cursor: null,
      });
      const ownWorkspace = await search(owner);
      assert.equal(ownWorkspace.items.length, expected.length + 1);
      assert.ok(ownWorkspace.items.some(({ id }) => id === hiddenProject.id));
      assert.deepEqual(
        (await search({ token: foreignToken })).items.map(({ id }) => id),
        [foreign.id],
      );

      const first = await search(reader, { limit: 2 });
      assert.ok(first.next_cursor);
      const next = await search(reader, {
        limit: 2,
        cursor: first.next_cursor,
      });
      assert.deepEqual([...first.items, ...next.items], expected);
      assert.equal(next.next_cursor, null);
      for (const [who, query] of [
        [owner, q],
        [reader, `${text} different`],
        [{ token: foreignToken }, q],
      ]) {
        const url = `/search?${new URLSearchParams({ q: query, cursor: first.next_cursor })}`;
        error(await request(who, 'GET', url), 400, 'validation_failed');
      }
      await domain.revokeProjectAccess(pool, {
        projectId: visible.id,
        principalId: reader.principalId,
      });
      assert.deepEqual(await search(reader, { cursor: first.next_cursor }), {
        items: [],
        returned: 0,
        next_cursor: null,
      });
    },
  );

  await check(
    'workspace search rejects anonymous and invalid requests',
    async () => {
      error(
        await request(null, 'GET', '/search?q=project'),
        401,
        'unauthenticated',
      );
      for (const query of [
        '',
        '?q=%20',
        '?q=%00',
        `?q=${'a'.repeat(129)}`,
        '?q=project&q=task',
        '?q=project&limit=0',
        '?q=project&limit=101',
        '?q=project&cursor=invalid',
        '?q=project&kind=task',
      ])
        error(
          await request(owner, 'GET', `/search${query}`),
          400,
          'validation_failed',
        );
    },
  );

  await check(
    'OpenAPI is authenticated and documents the actual core route/security/input contracts',
    async () => {
      const response = await request(writer, 'GET', '/openapi.json');
      status(response, 200);
      const spec = response.value;
      assert.match(spec.openapi, /^3\.1\./);
      assert.ok(
        spec.paths &&
          spec.components?.schemas &&
          spec.components?.securitySchemes,
      );
      const paths = Object.fromEntries(
        Object.entries(spec.paths).map(([path, value]) => [
          path.replace(/^\/api\/v1/, ''),
          value,
        ]),
      );
      for (const [path, methods] of [
        ['/auth/csrf', ['get']],
        ['/auth/login', ['post']],
        ['/auth/logout', ['post']],
        ['/me', ['get']],
        ['/preferences', ['get', 'patch']],
        ['/projects', ['get', 'post']],
        ['/search', ['get']],
        ['/projects/{project_id}', ['get', 'patch']],
        ['/projects/{project_id}/pause', ['post']],
        ['/projects/{project_id}/resume', ['post']],
        ['/projects/{project_id}/archive', ['post']],
        ['/projects/{project_id}/unarchive', ['post']],
        ['/projects/{project_id}/activity', ['get']],
        ['/projects/{project_id}/ideas', ['get', 'post']],
        ['/ideas/{idea_id}', ['get', 'patch', 'delete']],
        ['/ideas/{idea_id}/convert', ['post']],
        ['/ideas/{idea_id}/restore', ['post']],
        ['/tasks', ['get', 'post']],
        ['/tasks/ready', ['get']],
        ['/tasks/{task_id}', ['get', 'patch', 'delete']],
        ['/tasks/{task_id}/restore', ['post']],
        ['/tasks/{task_id}/move', ['post']],
        ['/tasks/{task_id}/cancel', ['post']],
        ['/tasks/{task_id}/reopen', ['post']],
        ['/tasks/{task_id}/dependencies', ['get', 'post', 'delete']],
        ['/tasks/{task_id}/blocker', ['put', 'delete']],
        ['/tasks/{task_id}/comments', ['get', 'post']],
        ['/questions/{question_id}/comments', ['get', 'post']],
        ['/openapi.json', ['get']],
      ])
        for (const method of methods)
          assert.ok(paths[path]?.[method], `OpenAPI omits ${method} ${path}`);
      assert.equal(spec.components.securitySchemes.bearerAuth.type, 'http');
      assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
      assert.equal(spec.components.securitySchemes.cookieAuth.in, 'cookie');
      assert.ok(
        Array.isArray(paths['/openapi.json'].get.security ?? spec.security),
      );
      const resolve = (schema) =>
        schema?.$ref
          ? spec.components.schemas[schema.$ref.split('/').at(-1)]
          : schema;
      const resolveParameter = (parameter) =>
        parameter?.$ref
          ? spec.components.parameters?.[parameter.$ref.split('/').at(-1)]
          : parameter;
      const patch = resolve(
        paths['/tasks/{task_id}'].patch.requestBody?.content?.[
          'application/json'
        ]?.schema,
      );
      assert.equal(patch.additionalProperties, false);
      for (const name of [
        'lifecycle',
        'claim_generation',
        'created_by_id',
        'workspace_id',
        'project_id',
        'version',
        'parent_id',
        'blocking_prerequisite_count',
        'manual_blocker',
        'origin_idea_id',
      ])
        assert.ok(
          !Object.hasOwn(patch.properties ?? {}, name),
          'OpenAPI task PATCH must close managed fields',
        );
      for (const [path, method, name] of [
        ['/projects', 'post', 'Idempotency-Key'],
        ['/projects/{project_id}/pause', 'post', 'If-Match'],
        ['/projects/{project_id}/resume', 'post', 'If-Match'],
        ['/projects/{project_id}/archive', 'post', 'If-Match'],
        ['/projects/{project_id}/unarchive', 'post', 'If-Match'],
        ['/tasks', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}', 'delete', 'Idempotency-Key'],
        ['/tasks/{task_id}/restore', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/move', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/cancel', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/reopen', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/dependencies', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/dependencies', 'delete', 'Idempotency-Key'],
        ['/tasks/{task_id}/blocker', 'put', 'Idempotency-Key'],
        ['/tasks/{task_id}/blocker', 'delete', 'Idempotency-Key'],
        ['/projects/{project_id}/ideas', 'post', 'Idempotency-Key'],
        ['/ideas/{idea_id}', 'delete', 'Idempotency-Key'],
        ['/ideas/{idea_id}/convert', 'post', 'Idempotency-Key'],
        ['/ideas/{idea_id}/restore', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}/comments', 'post', 'Idempotency-Key'],
        ['/questions/{question_id}/comments', 'post', 'Idempotency-Key'],
        ['/tasks/{task_id}', 'patch', 'If-Match'],
        ['/tasks/{task_id}', 'delete', 'If-Match'],
        ['/tasks/{task_id}/restore', 'post', 'If-Match'],
        ['/tasks/{task_id}/move', 'post', 'If-Match'],
        ['/tasks/{task_id}/cancel', 'post', 'If-Match'],
        ['/tasks/{task_id}/reopen', 'post', 'If-Match'],
        ['/tasks/{task_id}/dependencies', 'post', 'If-Match'],
        ['/tasks/{task_id}/dependencies', 'delete', 'If-Match'],
        ['/tasks/{task_id}/blocker', 'put', 'If-Match'],
        ['/tasks/{task_id}/blocker', 'delete', 'If-Match'],
        ['/ideas/{idea_id}', 'patch', 'If-Match'],
        ['/ideas/{idea_id}', 'delete', 'If-Match'],
        ['/ideas/{idea_id}/convert', 'post', 'If-Match'],
        ['/ideas/{idea_id}/restore', 'post', 'If-Match'],
      ])
        assert.ok(
          [
            ...(paths[path].parameters ?? []),
            ...(paths[path][method].parameters ?? []),
          ]
            .map(resolveParameter)
            .some(
              (parameter) =>
                parameter?.in === 'header' &&
                parameter.name.toLowerCase() === name.toLowerCase() &&
                parameter.required === true,
            ),
          `OpenAPI must require ${name} for ${method} ${path}`,
        );
      for (const path of [
        '/tasks/{task_id}/comments',
        '/questions/{question_id}/comments',
      ]) {
        const operation = paths[path].post;
        assert.ok(
          !operation.parameters
            .map(resolveParameter)
            .some(({ name }) => name === 'If-Match'),
        );
        const input = resolve(
          operation.requestBody.content['application/json'].schema,
        );
        assert.equal(input.additionalProperties, false);
        assert.deepEqual(Object.keys(input.properties), ['text']);
        assert.ok(operation.responses['201'].headers['Idempotency-Replayed']);
      }
      secretFree(spec);
    },
  );
  await pool.query('TRUNCATE public.auth_rate_limits');
  currentCheck = 'decision assertions';
  const { runDecisionAssertions } = await import('./decisions-assertions.mjs');
  await runDecisionAssertions({
    origin: origin.origin,
    pool,
    workspace,
    ownerId,
    owner,
    request,
    browser,
    secrets,
    key,
  });
  console.log(
    `Core API verification passed (${passed} real PostgreSQL/production HTTP groups).`,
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
