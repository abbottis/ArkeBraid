import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Decision assertions require an explicit disposable database guard.',
  );
let databaseUrl, origin;
try {
  databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  origin = new URL(process.env.DECISIONS_HTTP_ORIGIN ?? '');
} catch {
  throw new Error('Decision assertions require private fixture endpoints.');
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
    'Decision assertions require the isolated arkebraid_test database and app service.',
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
const login = `decisions.${randomBytes(8).toString('hex')}`;
const secrets = new Set([password, process.env.DATABASE_URL]);
const key = () => randomUUID();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const decisionsPath = (projectId) => `/projects/${projectId}/decisions`;
const decisionPath = (projectId, id) => `${decisionsPath(projectId)}/${id}`;
let owner;
let agent;
let contributor;
let outsider;
let contributorActor;
let passed = 0;

async function check(name, operation) {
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
    throw new Error(`Decision API returned non-JSON HTTP ${response.status}`);
  }
  secretFree(value);
  return { status: response.status, headers: response.headers, value };
}
function browser(response) {
  const cookie = response.headers
    .getSetCookie()
    .find((line) => line.startsWith('arkebraid-session='))
    ?.split(';', 1)[0];
  assert.ok(cookie, 'Login must issue a rotated session cookie');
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
function decision(response, expected = 200) {
  status(response, expected);
  assert.ok(
    contracts.decisionDetailSchema.safeParse(response.value).success,
    'Decision DTO must match the exact shared contract',
  );
  assert.equal(response.headers.get('etag'), `"${response.value.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.value;
}
function decisionList(response, expected = 200) {
  status(response, expected);
  assert.ok(
    contracts.decisionListResponseSchema.safeParse(response.value).success,
    'Decision list must match the bounded shared contract',
  );
  return response.value;
}
const actorFor = (value) => ({
  principalId: value.principalId,
  workspaceId: workspace,
  proof: {
    kind: 'api_token',
    tokenId: value.tokenId,
    tokenHash: credentials.hashAgentToken(value.token),
  },
});
async function agentFixture(label) {
  const value = await credentials.createAgentCredentials(pool, {
    name: `${label} ${randomUUID()}`,
    label: 'Decision fixture',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  secrets.add(value.token);
  return { ...value, actor: actorFor(value) };
}
const makeProject = async (name) => {
  const response = await request(owner, 'POST', '/projects', {
    body: { name },
    idem: key(),
  });
  status(response, 201);
  assert.ok(contracts.projectSchema.safeParse(response.value).success);
  return response.value;
};
const createTask = async (projectId, extra = {}) => {
  const response = await request(owner, 'POST', '/tasks', {
    body: { project_id: projectId, title: `Task ${randomUUID()}`, ...extra },
    idem: key(),
  });
  status(response, 201);
  assert.ok(contracts.taskSchema.safeParse(response.value).success);
  return response.value;
};
const createQuestion = async (projectId, body = {}) => {
  const response = await request(
    owner,
    'POST',
    `/projects/${projectId}/questions`,
    {
      body: { text: 'Should we ship staged ordering?', ...body },
      idem: key(),
    },
  );
  status(response, 201);
  assert.ok(contracts.questionSchema.safeParse(response.value).success);
  return response.value;
};
const answerQuestion = async (question, body) => {
  const response = await request(
    owner,
    'POST',
    `/questions/${question.id}/answers`,
    {
      body,
      idem: key(),
    },
  );
  status(response, 200);
  assert.ok(contracts.questionSchema.safeParse(response.value).success);
  return response.value;
};
const writeDecision = (who, projectId, body, idem = key()) =>
  request(who, 'POST', decisionsPath(projectId), { body, idem });
const readDecision = (who, projectId, id) =>
  request(who, 'GET', decisionPath(projectId, id));
const reviseDecision = (who, projectId, item, body, idem = key()) =>
  request(who, 'PATCH', decisionPath(projectId, item.id), {
    body,
    version: item.version,
    idem,
  });
const bindDecision = (who, projectId, item, action, body, idem = key()) =>
  request(who, 'POST', `${decisionPath(projectId, item.id)}/${action}`, {
    body,
    version: item.version,
    idem,
  });
const listDecisions = (who, projectId, query = {}) =>
  request(
    who,
    'GET',
    `${decisionsPath(projectId)}?${new URLSearchParams(query)}`,
  );
const contextPath = (projectId, query = {}) =>
  `/projects/${projectId}/context?${new URLSearchParams(query)}`;

async function insertHuman(label, role) {
  const principalId = randomUUID();
  const credentialId = randomUUID();
  const sessionHash = randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO public.principals (id, workspace_id, kind, status, display_name)
     VALUES ($1,$2,'human','active',$3)`,
    [principalId, workspace, label],
  );
  await pool.query(
    `INSERT INTO public.memberships (workspace_id, principal_id, role) VALUES ($1,$2,$3)`,
    [workspace, principalId, role],
  );
  await pool.query(
    `INSERT INTO public.auth_accounts
       (id, workspace_id, principal_id, kind, version, secret_hash, revoked_at, expires_at)
     VALUES ($1,$2,$3,'password',1,$4,NULL,NULL)`,
    [credentialId, workspace, principalId, hash(`secret-${principalId}`)],
  );
  await pool.query(
    `INSERT INTO public.sessions
       (session_hash, workspace_id, principal_id, credential_version, generation, data, revoked_at, expires_at)
     VALUES ($1,$2,$3,1,'1','{"__fastifySessionMetadata":{"generation":"1"}}',NULL,clock_timestamp() + interval '60 minutes')`,
    [sessionHash, workspace, principalId],
  );
  return {
    principalId,
    actor: {
      workspaceId: workspace,
      principalId,
      proof: {
        kind: 'session',
        credentialVersion: 1,
        sessionHash,
        generation: '1',
      },
    },
  };
}

const ownerSession = await ownerLogin();
owner = { ...ownerSession, actor: null };
const project = await makeProject('Decision assertions');
const task = await createTask(project.id, { description: 'Scoped work' });
const question = await createQuestion(project.id);
const answered = await answerQuestion(question, {
  result: 'yes',
  body: 'Ship staged ordering after the contract lands.',
});
agent = await agentFixture('decision-agent');
await domain.setProjectAccess(pool, {
  projectId: project.id,
  principalId: agent.principalId,
  level: 'write',
  pullEnabled: false,
});
contributor = await insertHuman('Decision contributor', 'member');
await domain.setProjectAccess(pool, {
  projectId: project.id,
  principalId: contributor.principalId,
  level: 'write',
  pullEnabled: false,
});
contributorActor = contributor.actor;
outsider = await insertHuman('Decision outsider', 'member');
const outsiderActor = outsider.actor;
const maintainerActor = {
  workspaceId: workspace,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash: ownerSession.cookie.split('arkebraid-session=', 2)[1] ?? '',
    generation: '1',
  },
};

await check(
  'create, read, list and search a project-scoped decision',
  async () => {
    const created = decision(
      await writeDecision(owner, project.id, {
        title: 'Ship staged ordering',
        body: 'Land the contract before the UI.',
        origin: {
          origin_kind: 'answer',
          origin_question_id: question.id,
          origin_answer_revision: answered.current_answer.revision,
        },
        links: [{ task_id: task.id }],
      }),
      201,
    );
    assert.equal(created.state, 'proposed');
    assert.equal(created.created_by_id, ownerId);
    assert.equal(created.origin.origin_question_id, question.id);
    assert.equal(created.links.length, 1);
    assert.equal(created.links[0].task_id, task.id);
    const location = await writeDecision(owner, project.id, {
      title: 'Idempotent decision',
      body: 'Same key must not create a second record.',
    });
    const replay = decision(location, 201);
    const replayAgain = decision(
      await request(owner, 'POST', decisionsPath(project.id), {
        body: {
          title: 'Idempotent decision',
          body: 'Same key must not create a second record.',
        },
        idem: location.headers.get('idempotency-key') ?? '',
      }),
      201,
    );
    assert.equal(replayAgain.id, replay.id);
    const list = decisionList(await listDecisions(owner, project.id));
    assert.ok(list.decisions.some((item) => item.id === created.id));
    const search = await request(
      owner,
      'GET',
      `/projects/${project.id}/decision-search?q=staged`,
    );
    status(search, 200);
    assert.ok(
      contracts.decisionSearchResponseSchema.safeParse(search.value).success,
    );
    assert.ok(search.value.items.some((item) => item.id === created.id));
  },
);

await check(
  'only the original proposer may revise a proposed decision',
  async () => {
    const created = decision(
      await writeDecision(owner, project.id, {
        title: 'Proposer-only revision',
        body: 'First body.',
      }),
      201,
    );
    const other = await writeDecision(owner, project.id, {
      title: 'Other writer decision',
      body: 'Owned elsewhere.',
    });
    void other;
    const asAgent = await reviseDecision(agent, project.id, created, {
      body: 'Agent rewrite.',
    });
    error(asAgent, 403, 'forbidden');
    const revised = decision(
      await reviseDecision(owner, project.id, created, {
        body: 'Second body.',
      }),
      200,
    );
    assert.equal(revised.body, 'Second body.');
    assert.equal(revised.version, 2);
    const history = await request(
      owner,
      'GET',
      `${decisionPath(project.id, created.id)}/history`,
    );
    status(history, 200);
    assert.ok(
      contracts.decisionHistoryResponseSchema.safeParse(history.value).success,
    );
    assert.ok(history.value.items.some((item) => item.event === 'revised'));
    const revisions = await request(
      owner,
      'GET',
      `${decisionPath(project.id, created.id)}/revisions`,
    );
    status(revisions, 200);
    assert.equal(revisions.value.items.length, 2);
  },
);

await check(
  'binding accept and reject require a human workspace owner or maintainer',
  async () => {
    const agentDecision = decision(
      await writeDecision(agent, project.id, {
        title: 'Agent proposal',
        body: 'Proposed by an agent write grant.',
      }),
      201,
    );
    const asAgent = await bindDecision(
      agent,
      project.id,
      agentDecision,
      'accept',
      { reason: 'agent reason' },
    );
    error(asAgent, 403, 'forbidden');
    const asContributor = await bindDecision(
      contributor,
      project.id,
      agentDecision,
      'accept',
      { reason: 'contributor reason' },
    );
    error(asContributor, 403, 'forbidden');
    const accepted = decision(
      await bindDecision(owner, project.id, agentDecision, 'accept', {
        reason: 'owner reason',
      }),
      200,
    );
    assert.equal(accepted.state, 'accepted');
    const history = await request(
      owner,
      'GET',
      `${decisionPath(project.id, accepted.id)}/history`,
    );
    status(history, 200);
    assert.ok(history.value.items.some((item) => item.event === 'accepted'));

    const rejected = decision(
      await bindDecision(
        owner,
        project.id,
        decision(
          await writeDecision(owner, project.id, {
            title: 'Rejected decision',
            body: 'Not now.',
          }),
          201,
        ),
        'reject',
        { reason: 'not now' },
      ),
      200,
    );
    assert.equal(rejected.state, 'rejected');
  },
);

await check('supersession is atomic and preserves both revisions', async () => {
  const first = decision(
    await writeDecision(owner, project.id, {
      title: 'First decision',
      body: 'Superseded body.',
    }),
    201,
  );
  const accepted = decision(
    await bindDecision(owner, project.id, first, 'accept', { reason: 'ok' }),
    200,
  );
  const successor = decision(
    await bindDecision(owner, project.id, accepted, 'supersede', {
      title: 'Second decision',
      body: 'Current body.',
      reason: 'superseded by a newer choice',
    }),
    200,
  );
  assert.equal(successor.state, 'accepted');
  assert.equal(successor.predecessor_id, accepted.id);
  const old = decision(await readDecision(owner, project.id, accepted.id));
  assert.equal(old.state, 'superseded');
  assert.equal(old.successor_id, successor.id);
  const revisions = await request(
    owner,
    'GET',
    `${decisionPath(project.id, successor.id)}/revisions`,
  );
  status(revisions, 200);
  assert.equal(revisions.value.items.length, 1);
  const oldRevisions = await request(
    owner,
    'GET',
    `${decisionPath(project.id, accepted.id)}/revisions`,
  );
  status(oldRevisions, 200);
  assert.equal(oldRevisions.value.items.length, 1);
  const stale = await bindDecision(owner, project.id, accepted, 'accept', {
    reason: 'stale',
  });
  error(stale, 409, 'conflict_stale_version');
});

await check(
  'task_id filtering applies before pagination and keeps the cursor bound',
  async () => {
    const linked = [];
    for (let index = 0; index < 11; index += 1) {
      linked.push(
        decision(
          await writeDecision(owner, project.id, {
            title: `Linked decision ${index}`,
            body: 'Body',
            links: index === 10 ? [{ task_id: task.id }] : [],
          }),
          201,
        ),
      );
    }
    const firstPage = decisionList(
      await listDecisions(owner, project.id, { limit: 10 }),
    );
    assert.equal(firstPage.decisions.length, 10);
    assert.ok(
      !firstPage.decisions.some((item) => item.id === linked[10].id),
      'The linked record is newest first and must not appear on the first page',
    );
    const secondPage = decisionList(
      await listDecisions(owner, project.id, {
        limit: 10,
        cursor: firstPage.next_cursor ?? '',
      }),
    );
    assert.ok(secondPage.decisions.some((item) => item.id === linked[10].id));
    const filtered = decisionList(
      await listDecisions(owner, project.id, { task_id: task.id, limit: 10 }),
    );
    assert.deepEqual(
      filtered.decisions.map((item) => item.id),
      [linked[10].id],
    );
    const outsider = await listDecisions(outsider, project.id);
    error(outsider, 403, 'forbidden');
  },
);

await check(
  'startup context exposes accepted decisions only when requested',
  async () => {
    const accepted = decision(
      await bindDecision(
        owner,
        project.id,
        decision(
          await writeDecision(owner, project.id, {
            title: 'Context decision',
            body: 'Accepted and bounded.',
          }),
          201,
        ),
        'accept',
        { reason: 'ok' },
      ),
      200,
    );
    const without = await request(owner, 'GET', contextPath(project.id));
    status(without, 200);
    assert.equal(without.value.decisions, undefined);
    assert.equal(
      contracts.projectContextResponseSchema.safeParse(without.value).success,
      true,
    );
    const withDecisions = await request(
      owner,
      'GET',
      contextPath(project.id, { decisions: 'true' }),
    );
    status(withDecisions, 200);
    assert.ok(
      contracts.projectContextResponseSchema.safeParse(withDecisions.value)
        .success,
    );
    assert.equal(
      withDecisions.value.decisions.scope,
      'current_accepted_decisions',
    );
    assert.ok(
      withDecisions.value.decisions.items.some(
        (item) => item.id === accepted.id,
      ),
    );
    assert.ok(
      withDecisions.value.decisions.continuation.path.endsWith('/decisions'),
    );
    assert.equal(
      withDecisions.value.truncation.sections.some(
        (item) => item.scope === 'current_accepted_decisions',
      ),
      true,
    );
  },
);

await check(
  'V1 export stays frozen while V2 carries the decision history',
  async () => {
    const v1 = await request(owner, 'GET', `/projects/${project.id}/export`);
    status(v1, 200);
    assert.equal(v1.value.schema_version, 1);
    assert.equal('decisions' in v1.value, false);
    assert.ok(contracts.projectExportSchema.safeParse(v1.value).success);
    const v2 = await request(
      owner,
      'GET',
      `/projects/${project.id}/export?format=v2`,
    );
    status(v2, 200);
    assert.equal(v2.value.schema_version, 2);
    assert.ok(contracts.projectExportV2Schema.safeParse(v2.value).success);
    assert.ok(v2.value.decisions.length > 0);
    const refused = await request(owner, 'POST', '/projects/import', {
      body: { bundle: v2.value },
      idem: key(),
    });
    error(refused, 400, 'validation_failed');
    const imported = await request(owner, 'POST', '/projects/import', {
      body: { bundle: v2.value, restore_decisions: true },
      idem: key(),
    });
    status(imported, 201);
    assert.equal(imported.value.schema_version, 2);
    assert.ok(imported.value.created.decisions > 0);
    const restored = await listDecisions(owner, imported.value.project_id);
    assert.ok(
      restored.decisions.some(
        (item) =>
          item.title === 'First decision' && item.state === 'superseded',
      ),
    );
    const events = await request(
      owner,
      'GET',
      `/projects/${imported.value.project_id}/decision-activity`,
    );
    status(events, 200);
    assert.ok(
      contracts.decisionActivityListResponseSchema.safeParse(events.value)
        .success,
    );
    assert.ok(events.value.activity.some((item) => item.event === 'restored'));
  },
);

await check('domain authority matrix matches the HTTP surface', async () => {
  const proposal = decision(
    await writeDecision(owner, project.id, {
      title: 'Domain proposal',
      body: 'Body',
    }),
    201,
  );
  await assert.rejects(
    domain.acceptDecision(
      pool,
      agent.actor,
      project.id,
      proposal.id,
      proposal.version,
      { reason: 'agent' },
      key(),
    ),
    (failure) => failure.code === 'forbidden',
  );
  await assert.rejects(
    domain.acceptDecision(
      pool,
      contributorActor,
      project.id,
      proposal.id,
      proposal.version,
      { reason: 'contributor' },
      key(),
    ),
    (failure) => failure.code === 'forbidden',
  );
  await assert.rejects(
    domain.acceptDecision(
      pool,
      outsiderActor,
      project.id,
      proposal.id,
      proposal.version,
      { reason: 'outsider' },
      key(),
    ),
    (failure) => failure.code === 'forbidden',
  );
  const created = await domain.createDecision(
    pool,
    contributorActor,
    project.id,
    { title: 'Contributor proposal', body: 'Body' },
    key(),
  );
  assert.equal(created.value.created_by_id, contributorActor.principalId);
  const accepted = await domain.acceptDecision(
    pool,
    maintainerActor,
    project.id,
    proposal.id,
    proposal.version,
    { reason: 'owner' },
    key(),
  );
  assert.equal(accepted.value.state, 'accepted');
});

await check(
  'archived projects keep decision reads and close writes',
  async () => {
    const archived = await makeProject('Archived decisions');
    const created = decision(
      await writeDecision(owner, archived.id, {
        title: 'Archived decision',
        body: 'Body',
      }),
      201,
    );
    const pause = await request(
      owner,
      'POST',
      `/projects/${archived.id}/pause`,
      {
        version: archived.version,
        idem: key(),
      },
    );
    status(pause, 200);
    const archive = await request(
      owner,
      'POST',
      `/projects/${archived.id}/archive`,
      { version: pause.value.version, idem: key() },
    );
    status(archive, 200);
    const read = decision(await readDecision(owner, archived.id, created.id));
    assert.equal(read.id, created.id);
    const write = await writeDecision(owner, archived.id, {
      title: 'Closed decision',
      body: 'Body',
    });
    error(write, 409, 'project_archived');
  },
);

await database.close();
console.log(
  `Decision assertions passed (${passed} real PostgreSQL/production HTTP groups).`,
);
