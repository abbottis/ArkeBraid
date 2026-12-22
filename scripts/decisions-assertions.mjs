import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const origin = process.env.DECISIONS_HTTP_ORIGIN;
assert.ok(
  process.env.ARKEBRAID_TEST_DATABASE === '1',
  'Decision assertions require an isolated test database.',
);
assert.ok(
  /^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL ?? ''),
  'Decision assertions require a PostgreSQL URL.',
);
assert.ok(
  new URL(origin).origin === 'http://app:3000',
  'Decision assertions require the disposable app origin.',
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
const decisionsPath = (projectId) => `/projects/${projectId}/decisions`;
const decisionPath = (projectId, id) => `${decisionsPath(projectId)}/${id}`;
const contextPath = (projectId, query = {}) =>
  `/projects/${projectId}/context?${new URLSearchParams(query)}`;
let owner;
let agent;
let contributor;
let outsider;
let maintainer;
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
async function request(actor, method, path, options = {}) {
  const headers = new Headers();
  if (actor?.cookie) headers.set('Cookie', actor.cookie);
  if (actor?.csrf) headers.set('x-csrf-token', actor.csrf);
  if (options.body !== undefined)
    headers.set('Content-Type', 'application/json');
  if (options.version !== undefined)
    headers.set('If-Match', `"${options.version}"`);
  if (options.idem !== undefined) headers.set('Idempotency-Key', options.idem);
  if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    !Object.keys(options).some((name) => name.toLowerCase() === 'origin')
  )
    headers.Origin = process.env.APP_ORIGIN;
  const response = await fetch(new URL(`/api/v1${path}`, origin), {
    method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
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
function error(response, expected, code) {
  status(response, expected);
  assert.equal(response.value.error.code, code);
}
function secretFree(value) {
  for (const secret of secrets) {
    assert.ok(
      !JSON.stringify(value).includes(secret),
      'Private fixture material must never reach the response',
    );
  }
}
function browser(response) {
  const cookie = sessionCookie(
    response,
    'Login must issue a rotated session cookie',
  );
  secrets.add(cookie);
  secrets.add(response.value.csrf_token);
  return { cookie, csrf: response.value.csrf_token };
}
function sessionCookie(response, label) {
  const cookie = response.headers
    .getSetCookie()
    .find((line) => line.startsWith('arkebraid-session='))
    ?.split(';', 1)[0];
  assert.ok(cookie, label);
  return cookie;
}

/**
 * Ordinary disposable owner provisioning and login: the workspace owner and
 * its password credential are created by the existing bootstrap helpers, then
 * a real session is established over HTTP with the normal CSRF + login helper.
 * No session row is constructed and no cookie string is turned into a domain
 * actor.
 */
async function ownerLogin() {
  await db.bootstrapOwner(pool, {
    workspaceName: 'Decision assertions workspace',
    ownerDisplayName: 'Decision owner',
  });
  await credentials.provisionOwnerCredentials(pool, { login, password });
  const csrf = await request(null, 'GET', '/auth/csrf');
  status(csrf, 200);
  const initial = browser(csrf);
  const response = await request(initial, 'POST', '/auth/login', {
    body: { login, password },
  });
  status(response, 200);
  return browser(response);
}

/**
 * A distinct real human workspace member, created through the normal
 * invitation flow: the owner issues the invitation and the invitee accepts it
 * over HTTP, which establishes a genuine session cookie. The project role is
 * granted through the ordinary member route.
 */
async function inviteHuman(label, options = {}) {
  const invitePassword = randomBytes(32).toString('base64url');
  const issued = await request(owner, 'POST', '/users/invitations', {
    body: {
      login: `${label}.${randomBytes(6).toString('hex')}`,
      display_name: label,
    },
    idem: key(),
  });
  status(issued, 201);
  assert.ok(
    contracts.userInvitationIssueResponseSchema.safeParse(issued.value).success,
  );
  const accepted = await request(null, 'POST', '/auth/accept-invite', {
    body: {
      token: issued.value.invite_token,
      password: invitePassword,
      display_name: label,
    },
  });
  status(accepted, 201);
  const cookie = sessionCookie(
    accepted,
    'Invite acceptance must issue a session cookie',
  );
  secrets.add(cookie);
  const csrf = await request({ cookie }, 'GET', '/auth/csrf');
  status(csrf, 200);
  const actor = { cookie, csrf: csrf.value.csrf_token };
  if (options.projectId !== undefined) {
    const principalId = accepted.value.principal.id;
    const grant = await request(
      owner,
      'PUT',
      `/projects/${options.projectId}/members/${principalId}`,
      {
        body: { role: options.projectRole },
        idem: key(),
      },
    );
    status(grant, 200);
    assert.equal(grant.value.role, options.projectRole);
  }
  return { actor, principalId: accepted.value.principal.id };
}

/**
 * Read the genuine session row created by the ordinary login so the domain
 * authority check uses a real proof instead of a fabricated one.
 */
async function sessionProof(cookie, label) {
  const sessionHash = cookie.split('arkebraid-session=', 2)[1] ?? '';
  const result = await pool.query(
    `SELECT workspace_id, principal_id, credential_version,
            data #>> '{__fastifySessionMetadata,generation}' AS generation
       FROM public.sessions
      WHERE session_hash = $1 AND revoked_at IS NULL`,
    [sessionHash],
  );
  assert.ok(result.rows.length === 1, `${label} must own a real session row`);
  const row = result.rows[0];
  assert.ok(row.generation, `${label} session must carry its generation`);
  return {
    principalId: row.principal_id,
    workspaceId: row.workspace_id,
    proof: {
      kind: 'session',
      credentialVersion: row.credential_version,
      sessionHash,
      generation: row.generation,
    },
  };
}

function decision(response, expected = 200) {
  status(response, expected);
  const value = response.value?.decision ?? response.value;
  assert.ok(
    contracts.decisionDetailSchema.safeParse(value).success,
    'Decision DTO must match the exact shared contract',
  );
  assert.equal(response.headers.get('etag'), `"${value.version}"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return value;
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
const bindDecision = (
  who,
  projectId,
  item,
  action,
  body,
  idem = key(),
  version = item.version,
) =>
  request(who, 'POST', `${decisionPath(projectId, item.id)}/${action}`, {
    body,
    version,
    idem,
  });
const listDecisions = (who, projectId, query = {}) =>
  request(
    who,
    'GET',
    `${decisionsPath(projectId)}?${new URLSearchParams(query)}`,
  );

owner = await ownerLogin();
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
const contributorFixture = await inviteHuman('Decision contributor', {
  projectId: project.id,
  projectRole: 'contributor',
});
contributor = contributorFixture.actor;
const outsiderFixture = await inviteHuman('Decision outsider');
outsider = outsiderFixture.actor;
const maintainerFixture = await inviteHuman('Decision maintainer', {
  projectId: project.id,
  projectRole: 'maintainer',
});
maintainer = maintainerFixture.actor;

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
    const knownKey = key();
    const replay = decision(
      await writeDecision(
        owner,
        project.id,
        {
          title: 'Idempotent decision',
          body: 'Same key must not create a second record.',
        },
        knownKey,
      ),
      201,
    );
    const replayAgain = decision(
      await writeDecision(
        owner,
        project.id,
        {
          title: 'Idempotent decision',
          body: 'Same key must not create a second record.',
        },
        knownKey,
      ),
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
      await bindDecision(maintainer, project.id, agentDecision, 'accept', {
        reason: 'maintainer reason',
      }),
      200,
    );
    assert.equal(accepted.state, 'accepted');
    assert.equal(accepted.created_by_id, agent.principalId);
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
  // A terminal state refuses a second binding transition.
  const terminal = await bindDecision(owner, project.id, old, 'accept', {
    reason: 'terminal',
  });
  error(terminal, 409, 'invalid_transition');
  // A stale version is refused independently of the state check.
  const stale = await bindDecision(
    owner,
    project.id,
    accepted,
    'accept',
    { reason: 'stale' },
    key(),
    accepted.version - 1,
  );
  error(stale, 409, 'conflict_stale_version');
});

await check(
  'task_id filtering applies before pagination and keeps the cursor bound',
  async () => {
    // The linked record is seeded first, so it is the oldest and belongs to the
    // second page of the newest-first list.
    const linked = decision(
      await writeDecision(owner, project.id, {
        title: 'Linked decision oldest',
        body: 'Body',
        links: [{ task_id: task.id }],
      }),
      201,
    );
    for (let index = 0; index < 10; index += 1) {
      decision(
        await writeDecision(owner, project.id, {
          title: `Linked decision ${index + 1}`,
          body: 'Body',
        }),
        201,
      );
    }
    const firstPage = decisionList(
      await listDecisions(owner, project.id, { limit: 10 }),
    );
    assert.equal(firstPage.decisions.length, 10);
    assert.ok(
      !firstPage.decisions.some((item) => item.id === linked.id),
      'The oldest linked record must not appear on the first page',
    );
    const secondPage = decisionList(
      await listDecisions(owner, project.id, {
        limit: 10,
        cursor: firstPage.next_cursor ?? '',
      }),
    );
    assert.ok(secondPage.decisions.some((item) => item.id === linked.id));
    const filtered = decisionList(
      await listDecisions(owner, project.id, { task_id: task.id, limit: 10 }),
    );
    assert.deepEqual(
      filtered.decisions.map((item) => item.id),
      [linked.id],
    );
    const outside = await listDecisions(outsider, project.id);
    error(outside, 403, 'forbidden');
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
    status(imported, 200);
    assert.equal(imported.value.schema_version, 2);
    assert.ok(imported.value.created.decisions > 0);
    assert.ok(imported.value.appended_history.decision_events > 0);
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
    // A second restore with a fresh key skips the identical history and writes
    // no additional local attestation.
    const again = await request(owner, 'POST', '/projects/import', {
      body: { bundle: v2.value, restore_decisions: true },
      idem: key(),
    });
    status(again, 200);
    assert.equal(again.value.created.decisions, 0);
    assert.equal(again.value.appended_history.decision_events, 0);
    const secondEvents = await request(
      owner,
      'GET',
      `/projects/${again.value.project_id}/decision-activity`,
    );
    status(secondEvents, 200);
    assert.ok(
      secondEvents.value.activity.filter((item) => item.event === 'restored')
        .length <
        events.value.activity.length + 1,
    );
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
  const contributorProof = await sessionProof(
    contributor.cookie,
    'Contributor',
  );
  await assert.rejects(
    domain.acceptDecision(
      pool,
      contributorProof,
      project.id,
      proposal.id,
      proposal.version,
      { reason: 'contributor' },
      key(),
    ),
    (failure) => failure.code === 'forbidden',
  );
  const outsiderProof = await sessionProof(outsider.cookie, 'Outsider');
  await assert.rejects(
    domain.acceptDecision(
      pool,
      outsiderProof,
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
    contributorProof,
    project.id,
    { title: 'Contributor proposal', body: 'Body' },
    key(),
  );
  assert.equal(created.value.created_by_id, contributorFixture.principalId);
  const ownerProof = await sessionProof(owner.cookie, 'Owner');
  const accepted = await domain.acceptDecision(
    pool,
    ownerProof,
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
