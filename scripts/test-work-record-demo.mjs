#!/usr/bin/env node
/**
 * Disposable WP06 runtime verification for the agent-handoff fixture.
 *
 * Exercises the real product HTTP surface (Fastify `app.inject`) against a
 * Judge-provisioned disposable PostgreSQL database reached over a private
 * unix socket. The script never opens a TCP listener, never starts a
 * database, never provisions roles, and never touches the network.
 *
 * Required environment (supplied by the private Judge runner):
 *   ARKEBRAID_TEST_DATABASE=1
 *   WP06_SOCKET=/tmp/wp06-handoff-<id>/socket
 *   WP06_ADMIN_URL=postgresql://<admin>@localhost/wp06_handoff?host=<socket>
 *   WP06_RUNTIME_URL=postgresql://<runtime>@localhost/wp06_handoff?host=<socket>
 *
 * Each URL must set exactly one `host` query parameter, equal to
 * `WP06_SOCKET`, and must set no other query parameter. The approved fixture
 * runner supplies only `host`.
 *
 * The admin URL is used only to apply the migration manifest. The runtime URL
 * backs bootstrap, credential provisioning, project access and the app pool.
 *
 * Synthetic data only. No token, password or cookie is ever logged.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const TEST_DB = 'wp06_handoff';
const FIXTURE_ID = 'wp06-agent-handoff-tranche1';
const EVIDENCE_CLASS = 'sdk_or_http_fixture_execution';

function fail(message) {
  throw new Error(`test-work-record-demo: ${message}`);
}

function expect(condition, message) {
  if (!condition) fail(`assertion failed: ${message}`);
}

// ---------------------------------------------------------------------------
// Environment guards - evaluated before any database access.
// ---------------------------------------------------------------------------

if (process.env.ARKEBRAID_TEST_DATABASE !== '1') {
  fail(
    'requires the explicit disposable-database guard ARKEBRAID_TEST_DATABASE=1',
  );
}

const socketDir = process.env.WP06_SOCKET;
if (typeof socketDir !== 'string' || !socketDir.startsWith('/')) {
  fail(
    'WP06_SOCKET must be an absolute path to the private unix socket directory',
  );
}
if (!basename(dirname(socketDir)).startsWith('wp06-handoff-')) {
  fail(
    'WP06_SOCKET must live inside an agent-owned /tmp/wp06-handoff-* directory',
  );
}
if (process.env.WP06_ADMIN_URL === undefined)
  fail('WP06_ADMIN_URL is required');
if (process.env.WP06_RUNTIME_URL === undefined)
  fail('WP06_RUNTIME_URL is required');

function disposableUrl(name, raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`${name} must be a PostgreSQL URL`);
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    fail(`${name} must use the postgres:// or postgresql:// scheme`);
  }
  if (url.port !== '') fail(`${name} must not specify a TCP port`);
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)) {
    fail(`${name} must use a loopback placeholder host, not a TCP server`);
  }
  if (decodeURIComponent(url.pathname) !== `/${TEST_DB}`) {
    fail(`${name} must target the ${TEST_DB} database`);
  }
  // The guard and the pinned driver must consume the same unambiguous URL:
  // require exactly one host entry equal to the private socket and reject
  // every other query key.
  const hostEntries = url.searchParams.getAll('host');
  if (hostEntries.length !== 1) {
    fail(
      `${name} must set exactly one host query parameter for the private unix socket`,
    );
  }
  const host = hostEntries[0];
  if (host === '') fail(`${name} host must not be empty`);
  if (host !== socketDir) {
    fail(`${name} host must equal the private WP06_SOCKET directory`);
  }
  for (const key of url.searchParams.keys()) {
    if (key !== 'host') {
      fail(`${name} must not set the ${key} query parameter`);
    }
  }
  if (decodeURIComponent(url.username) === '') {
    fail(`${name} must name a database role`);
  }
  return url;
}

const adminUrl = disposableUrl('WP06_ADMIN_URL', process.env.WP06_ADMIN_URL);
const runtimeUrl = disposableUrl(
  'WP06_RUNTIME_URL',
  process.env.WP06_RUNTIME_URL,
);
if (
  decodeURIComponent(adminUrl.username) ===
  decodeURIComponent(runtimeUrl.username)
) {
  fail('WP06_ADMIN_URL and WP06_RUNTIME_URL must use distinct roles');
}

async function assertPrivateSocket() {
  const uid = process.getuid?.();
  if (uid === undefined) {
    fail('cannot verify socket ownership without process.getuid()');
  }
  const directory = await stat(socketDir);
  if (!directory.isDirectory()) fail('WP06_SOCKET must be a directory');
  if (directory.uid !== uid) {
    fail('WP06_SOCKET is not owned by the current user');
  }
  if ((directory.mode & 0o077) !== 0) {
    fail('WP06_SOCKET must not be group- or world-accessible');
  }
  const parent = await stat(dirname(socketDir));
  if (parent.uid !== uid) {
    fail('the wp06-handoff directory is not owned by the current user');
  }
  if ((parent.mode & 0o007) !== 0) {
    fail('the wp06-handoff directory must not be world-accessible');
  }
  const entries = await readdir(socketDir);
  if (!entries.some((name) => name.startsWith('.s.PGSQL.'))) {
    fail('WP06_SOCKET does not contain a PostgreSQL unix socket');
  }
}

await assertPrivateSocket();

const guards = {
  test_database_flag: true,
  private_socket: true,
  disposable_database: TEST_DB,
  admin_role_separated: true,
};

// ---------------------------------------------------------------------------
// Built workspace imports (no side effects; no connection until used).
// ---------------------------------------------------------------------------

const { createDatabase, checkDatabase, runMigrations, bootstrapOwner } =
  await import('../packages/db/dist/index.js');
const { buildApp } = await import('../apps/server/dist/app.js');
const { loadAuthConfig, sessionCookieName } =
  await import('../apps/server/dist/auth/config.js');
const { provisionOwnerCredentials, createAgentCredentials } =
  await import('../apps/server/dist/auth/credentials.js');
const { setProjectAccess } = await import('../packages/domain/dist/index.js');

const migrationsDirectory = fileURLToPath(
  new URL('../packages/db/migrations/', import.meta.url),
);

const phases = [];
const checks = [];
const outcomes = {};

async function phase(name, run) {
  const start = performance.now();
  const value = await run();
  phases.push({
    name,
    ms: Math.round((performance.now() - start) * 1000) / 1000,
  });
  return value;
}

function check(name, condition, detail) {
  expect(condition, detail === undefined ? name : `${name}: ${detail}`);
  checks.push(name);
}

const etag = (version) => `"${version}"`;

const admin = createDatabase(adminUrl.toString());
const runtime = createDatabase(runtimeUrl.toString());

const authConfig = loadAuthConfig({
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://arkebraid.test',
  TRUSTED_PROXIES: '',
});
const cookieName = sessionCookieName(authConfig);
const origin = authConfig.origin;

const app = buildApp({
  logger: false,
  auth: { pool: runtime.pool, config: authConfig },
  database: {
    check: () => checkDatabase(runtime.pool, { migrationsDirectory }),
    close: async () => {},
  },
});

const sql = (text, values) => runtime.pool.query(text, values);

let taskId;
let projectId;
let questionId;
let decisionId;
let ownerId;
let generationA;
let generationB;
let derivedResult;

function sessionCookie(response) {
  const found = response.cookies.find((cookie) => cookie.name === cookieName);
  expect(found !== undefined, 'the session cookie was set');
  return `${found.name}=${found.value}`;
}

async function main() {
  // Migrations and the workspace owner must exist before any credential
  // provisioning: createAgentCredentials and provisionOwnerCredentials run in
  // the auth-admin transaction, which requires an owner membership.
  const migration = await phase('migrations', () =>
    runMigrations(admin.pool, {
      migrationsDirectory,
      appliedBy: 'wp06-runtime-fixture',
    }),
  );
  outcomes.migrations_applied = migration.applied;
  outcomes.migrations_total = migration.total;

  await phase('bootstrap', () =>
    bootstrapOwner(runtime.pool, {
      workspaceName: 'WP06 handoff demo',
      ownerDisplayName: 'Synthetic owner',
    }),
  );

  const writerA = await phase('credentials_writer_a', () =>
    createAgentCredentials(runtime.pool, {
      name: 'Synthetic writer A',
      label: 'wp06-writer-a',
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );
  const writerB = await phase('credentials_writer_b', () =>
    createAgentCredentials(runtime.pool, {
      name: 'Synthetic writer B',
      label: 'wp06-writer-b',
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );
  const viewer = await phase('credentials_viewer', () =>
    createAgentCredentials(runtime.pool, {
      name: 'Synthetic read-only viewer',
      label: 'wp06-viewer',
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );
  const outsider = await phase('credentials_outsider', () =>
    createAgentCredentials(runtime.pool, {
      name: 'Synthetic outsider',
      label: 'wp06-outsider',
      expiresAt: new Date(Date.now() + 3_600_000),
    }),
  );

  const ownerLogin = `owner@wp06.test`;
  const ownerPassword = randomBytes(24).toString('base64url');
  await phase('owner_credentials', () =>
    provisionOwnerCredentials(runtime.pool, {
      login: ownerLogin,
      password: ownerPassword,
    }),
  );

  const ownerSession = { cookie: '', csrf: '' };
  const ownerHeaders = () => ({
    cookie: ownerSession.cookie,
    'x-csrf-token': ownerSession.csrf,
    origin,
  });
  const agentHeaders = (token) => ({ authorization: `Bearer ${token}` });
  const writerAHeaders = agentHeaders(writerA.token);
  const writerBHeaders = agentHeaders(writerB.token);
  const viewerHeaders = agentHeaders(viewer.token);
  const outsiderHeaders = agentHeaders(outsider.token);

  await phase('app_ready', () => app.ready());

  await phase('owner_session', async () => {
    const csrf = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/csrf',
    });
    expect(csrf.statusCode === 200, `csrf returned ${csrf.statusCode}`);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: {
        cookie: sessionCookie(csrf),
        'x-csrf-token': csrf.json().csrf_token,
        origin,
      },
      payload: { login: ownerLogin, password: ownerPassword },
    });
    expect(
      login.statusCode === 200,
      `owner login returned ${login.statusCode}`,
    );
    ownerSession.cookie = sessionCookie(login);
    ownerSession.csrf = login.json().csrf_token;
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: ownerHeaders(),
    });
    expect(me.statusCode === 200, `owner identity returned ${me.statusCode}`);
    ownerId = me.json().principal.id;
  });

  async function readTask(headers) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/tasks/${taskId}`,
      headers,
    });
    expect(
      response.statusCode === 200,
      `read task returned ${response.statusCode}`,
    );
    return { body: response.json(), etag: response.headers.etag };
  }

  await phase('project_and_task', async () => {
    const project = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { ...ownerHeaders(), 'idempotency-key': randomUUID() },
      payload: {
        name: 'Handoff demo',
        objective: 'Exercise a blocking handoff with an accepted decision.',
        working_rules: 'Disposable synthetic data only.',
      },
    });
    expect(
      project.statusCode === 201,
      `project create returned ${project.statusCode}`,
    );
    projectId = project.json().id;

    await setProjectAccess(runtime.pool, {
      projectId,
      principalId: writerA.principalId,
      level: 'write',
      pullEnabled: true,
    });
    await setProjectAccess(runtime.pool, {
      projectId,
      principalId: writerB.principalId,
      level: 'write',
      pullEnabled: true,
    });
    await setProjectAccess(runtime.pool, {
      projectId,
      principalId: viewer.principalId,
      level: 'read',
      pullEnabled: false,
    });

    const task = await app.inject({
      method: 'POST',
      url: '/api/v1/tasks',
      headers: { ...ownerHeaders(), 'idempotency-key': randomUUID() },
      payload: {
        project_id: projectId,
        title: 'Prepare a campaign brief',
        description: 'Draft a short campaign brief for one audience.',
        acceptance_criteria:
          'The brief names the accepted audience and is recorded as the final result.',
        pull_enabled: true,
      },
    });
    expect(task.statusCode === 201, `task create returned ${task.statusCode}`);
    taskId = task.json().id;
  });

  let draftProgressId;
  let handoffProgressId;
  let finalProgressId;

  await phase('writer_a_claim_progress_artifact_handoff', async () => {
    let task = await readTask(writerAHeaders);
    const claim = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerAHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {},
    });
    expect(
      claim.statusCode === 200,
      `writer A claim returned ${claim.statusCode}`,
    );
    generationA = claim.json().active_claim.generation;
    check(
      'writer_a_claimed',
      claim.json().active_claim.principal_id === writerA.principalId,
    );

    task = await readTask(writerAHeaders);
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/results`,
      headers: {
        ...writerAHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {
        generation: generationA,
        result: 'Campaign outline draft saved before the blocking question.',
      },
    });
    expect(
      result.statusCode === 200,
      `writer A result returned ${result.statusCode}`,
    );
    draftProgressId = result.json().progress.id;

    task = await readTask(writerAHeaders);
    const artifact = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/references`,
      headers: {
        ...writerAHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {
        kind: 'generic_reference',
        url: 'https://example.com/handoff/campaign-outline.md',
        title: 'Campaign outline (synthetic)',
        progress_id: draftProgressId,
      },
    });
    expect(
      artifact.statusCode === 201,
      `writer A artifact returned ${artifact.statusCode}`,
    );
    outcomes.outline_artifact_id = artifact.json().id;

    task = await readTask(writerAHeaders);
    const handoff = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/handoff`,
      headers: {
        ...writerAHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {
        generation: generationA,
        note: 'Campaign outline saved. Waiting for an audience decision.',
        release: true,
        question: {
          addressee_id: ownerId,
          text: 'Which audience should the campaign brief use?',
          choices: ['Existing customers', 'New subscribers'],
          blocking: true,
        },
      },
    });
    expect(
      handoff.statusCode === 200,
      `writer A handoff returned ${handoff.statusCode}`,
    );
    handoffProgressId = handoff.json().progress.id;
    questionId = handoff.json().question.id;
    outcomes.handoff_progress_id = handoffProgressId;
  });

  await phase('blocked_observation', async () => {
    const task = await readTask(ownerHeaders());
    check(
      'blocker_visible',
      task.body.blocking_question_count === 1,
      `blocking_question_count=${task.body.blocking_question_count}`,
    );
    check('handoff_released_claim', task.body.active_claim === null);
    check(
      'assignee_still_writer_a',
      task.body.assignee_id === writerA.principalId,
    );

    const foreign = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {},
    });
    check(
      'blocked_foreign_claim',
      foreign.statusCode === 409 &&
        foreign.json().error.code === 'conflict_foreign_claim',
      `status=${foreign.statusCode}`,
    );

    const assignee = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerAHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {},
    });
    check(
      'blocked_assignee_claim',
      assignee.statusCode === 409 &&
        assignee.json().error.code === 'blocked_question',
      `status=${assignee.statusCode}`,
    );
  });

  await phase('owner_answer_decision', async () => {
    const question = await app.inject({
      method: 'GET',
      url: `/api/v1/questions/${questionId}`,
      headers: ownerHeaders(),
    });
    expect(
      question.statusCode === 200,
      `question read returned ${question.statusCode}`,
    );
    const answer = await app.inject({
      method: 'POST',
      url: `/api/v1/questions/${questionId}/answers`,
      headers: {
        ...ownerHeaders(),
        'if-match': etag(question.json().version),
        'idempotency-key': randomUUID(),
      },
      payload: { answer: 'Existing customers', choice: 0 },
    });
    expect(answer.statusCode === 200, `answer returned ${answer.statusCode}`);
    check('question_answered', answer.json().question.state === 'answered');
    check('answer_revision_one', answer.json().question.answer_revision === 1);

    const decision = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/decisions`,
      headers: { ...ownerHeaders(), 'idempotency-key': randomUUID() },
      payload: {
        title: 'Campaign audience: existing customers',
        body: 'Accept the audience named in the live answer.',
        origin: {
          origin_kind: 'answer',
          origin_question_id: questionId,
          origin_answer_revision: 1,
        },
        links: [{ task_id: taskId }],
      },
    });
    expect(
      decision.statusCode === 201,
      `decision create returned ${decision.statusCode}`,
    );
    decisionId = decision.json().decision.id;
    check(
      'decision_origin_answer_revision',
      decision.json().decision.origin.origin_answer_revision === 1,
    );

    const accept = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/decisions/${decisionId}/accept`,
      headers: {
        ...ownerHeaders(),
        'if-match': etag(decision.json().decision.version),
        'idempotency-key': randomUUID(),
      },
      payload: { reason: 'Synthetic owner accepted the audience answer.' },
    });
    expect(
      accept.statusCode === 200,
      `decision accept returned ${accept.statusCode}`,
    );
    check('decision_accepted', accept.json().decision.state === 'accepted');
  });

  await phase('foreign_claim_and_reassign', async () => {
    let task = await readTask(writerBHeaders);
    const foreign = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {},
    });
    check(
      'foreign_claim_before_reassignment',
      foreign.statusCode === 409 &&
        foreign.json().error.code === 'conflict_foreign_claim',
      `status=${foreign.statusCode}`,
    );

    const reassign = await app.inject({
      method: 'PATCH',
      url: `/api/v1/tasks/${taskId}`,
      headers: {
        ...ownerHeaders(),
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: { assignee_id: writerB.principalId },
    });
    expect(
      reassign.statusCode === 200,
      `reassign returned ${reassign.statusCode}`,
    );
    check(
      'reassigned_to_writer_b',
      reassign.json().assignee_id === writerB.principalId,
    );
  });

  await phase('writer_b_context_and_claim', async () => {
    const context = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/context?limit=5&decisions=true&references=true`,
      headers: writerBHeaders,
    });
    expect(
      context.statusCode === 200,
      `context returned ${context.statusCode}`,
    );
    const body = context.json();
    check(
      'context_identity',
      body.identity.principal.id === writerB.principalId,
    );
    check('context_freshness', typeof body.freshness.as_of === 'string');
    check('context_bounded', Array.isArray(body.truncation.sections));
    check(
      'context_task_visible',
      body.assigned_work.items.some((item) => item.id === taskId),
    );
    check(
      'context_decision_visible',
      body.decisions?.items.some((item) => item.id === decisionId) ?? false,
    );
    check(
      'context_reference_visible',
      body.references?.items.some(
        (item) => item.id === outcomes.outline_artifact_id,
      ) ?? false,
    );

    const live = await app.inject({
      method: 'GET',
      url: `/api/v1/questions/${questionId}`,
      headers: writerBHeaders,
    });
    expect(
      live.statusCode === 200,
      `live question returned ${live.statusCode}`,
    );
    derivedResult = `Campaign brief: ${live.json().current_answer.answer}`;
    check(
      'derived_result',
      derivedResult === 'Campaign brief: Existing customers',
      derivedResult,
    );

    const ready = await app.inject({
      method: 'GET',
      url: `/api/v1/tasks/ready?project_id=${projectId}`,
      headers: writerBHeaders,
    });
    expect(
      ready.statusCode === 200,
      `ready tasks returned ${ready.statusCode}`,
    );
    const offered = ready.json().tasks.find((item) => item.id === taskId);
    check(
      'assigned_resume',
      offered?.selection_reason === 'assigned_resume',
      offered?.selection_reason,
    );

    const before = await readTask(writerBHeaders);

    // A real progress row that is not a handoff cannot be acknowledged as one.
    const invalidAck = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(before.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: { acknowledged_handoff_id: draftProgressId },
    });
    check(
      'non_handoff_acknowledgement_rejected',
      invalidAck.statusCode === 400 &&
        invalidAck.json().error.code === 'validation_failed',
      `status=${invalidAck.statusCode}`,
    );

    const claim = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/claim`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(before.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: { acknowledged_handoff_id: handoffProgressId },
    });
    expect(
      claim.statusCode === 200,
      `writer B claim returned ${claim.statusCode}`,
    );
    generationB = claim.json().active_claim.generation;
    check('new_generation', generationB !== generationA);
    check(
      'acknowledged_handoff_echoed',
      claim.json().active_claim.acknowledged_handoff_id === handoffProgressId,
    );

    const staleGeneration = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/results`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(claim.json().version),
        'idempotency-key': randomUUID(),
      },
      payload: { generation: generationA, result: 'stale' },
    });
    check(
      'stale_generation_rejected',
      staleGeneration.statusCode === 409 &&
        staleGeneration.json().error.code === 'claim_invalid_generation',
      `status=${staleGeneration.statusCode}`,
    );

    const staleVersion = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/results`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(before.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: { generation: generationB, result: 'stale' },
    });
    check(
      'stale_version_rejected',
      staleVersion.statusCode === 409 &&
        staleVersion.json().error.code === 'conflict_stale_version',
      `status=${staleVersion.statusCode}`,
    );
  });

  await phase('writer_b_result_artifact_complete', async () => {
    let task = await readTask(writerBHeaders);
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/results`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: { generation: generationB, result: derivedResult },
    });
    expect(
      result.statusCode === 200,
      `writer B result returned ${result.statusCode}`,
    );
    finalProgressId = result.json().progress.id;

    task = await readTask(writerBHeaders);
    const artifact = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/references`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {
        kind: 'generic_reference',
        url: 'https://example.com/handoff/final-brief.md',
        title: 'Final campaign brief (synthetic)',
        progress_id: finalProgressId,
      },
    });
    expect(
      artifact.statusCode === 201,
      `writer B artifact returned ${artifact.statusCode}`,
    );
    outcomes.final_artifact_id = artifact.json().id;

    task = await readTask(writerBHeaders);
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${taskId}/complete`,
      headers: {
        ...writerBHeaders,
        'if-match': etag(task.body.version),
        'idempotency-key': randomUUID(),
      },
      payload: {
        mode: 'claimed',
        generation: generationB,
        result: derivedResult,
      },
    });
    expect(
      complete.statusCode === 200,
      `writer B complete returned ${complete.statusCode}`,
    );
    check('final_lifecycle', complete.json().lifecycle === 'done');
    check('final_active_claim', complete.json().active_claim === null);
    check(
      'final_completion_author',
      complete.json().completion?.author_id === writerB.principalId,
    );
    outcomes.final_etag = complete.headers.etag;
  });

  await phase('direct_completion', async () => {
    const task = await app.inject({
      method: 'POST',
      url: '/api/v1/tasks',
      headers: { ...ownerHeaders(), 'idempotency-key': randomUUID() },
      payload: {
        project_id: projectId,
        title: 'Record the direct brief',
        description: 'A human owner completes without a decision or artifact.',
        acceptance_criteria: 'The brief is recorded as the final result.',
      },
    });
    expect(
      task.statusCode === 201,
      `direct task create returned ${task.statusCode}`,
    );
    const directId = task.json().id;
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/tasks/${directId}/complete`,
      headers: {
        ...ownerHeaders(),
        'if-match': etag(task.json().version),
        'idempotency-key': randomUUID(),
      },
      payload: { mode: 'quick', result: 'Direct brief recorded by the owner.' },
    });
    expect(
      complete.statusCode === 200,
      `direct completion returned ${complete.statusCode}`,
    );
    check('direct_completion_done', complete.json().lifecycle === 'done');
    check(
      'direct_completion_author',
      complete.json().completion?.author_id === ownerId,
    );
    check('direct_completion_no_claim', complete.json().active_claim === null);
  });

  await phase('access_and_stale_checks', async () => {
    const outsiderRead = await app.inject({
      method: 'GET',
      url: `/api/v1/tasks/${taskId}`,
      headers: outsiderHeaders,
    });
    check(
      'outsider_read_denied',
      outsiderRead.statusCode === 404 &&
        outsiderRead.json().error.code === 'not_found',
      `status=${outsiderRead.statusCode}`,
    );

    const viewerRead = await app.inject({
      method: 'GET',
      url: `/api/v1/tasks/${taskId}`,
      headers: viewerHeaders,
    });
    check('viewer_read_allowed', viewerRead.statusCode === 200);

    const viewerWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/tasks',
      headers: { ...viewerHeaders, 'idempotency-key': randomUUID() },
      payload: { project_id: projectId, title: 'Not allowed' },
    });
    check(
      'viewer_write_denied',
      viewerWrite.statusCode === 403 &&
        viewerWrite.json().error.code === 'forbidden',
      `status=${viewerWrite.statusCode}`,
    );

    const stalePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/tasks/${taskId}`,
      headers: {
        ...ownerHeaders(),
        'if-match': etag(1),
        'idempotency-key': randomUUID(),
      },
      payload: { title: 'Stale title' },
    });
    check(
      'stale_patch_rejected',
      stalePatch.statusCode === 409 &&
        stalePatch.json().error.code === 'conflict_stale_version',
      `status=${stalePatch.statusCode}`,
    );
  });

  await phase('stored_state_assertions', async () => {
    const claims = await sql(
      'SELECT generation, principal_id, state, acknowledged_handoff_id FROM claims WHERE task_id=$1 ORDER BY acquired_at',
      [taskId],
    );
    check(
      'stored_claims',
      claims.rows.length === 2 &&
        claims.rows[0].state === 'released' &&
        claims.rows[0].principal_id === writerA.principalId &&
        claims.rows[1].state === 'completed' &&
        claims.rows[1].principal_id === writerB.principalId &&
        claims.rows[1].generation === generationB &&
        claims.rows[1].acknowledged_handoff_id === handoffProgressId,
    );

    const completions = await sql(
      'SELECT author_id, result FROM task_completions WHERE task_id=$1',
      [taskId],
    );
    check(
      'stored_completion',
      completions.rows[0]?.author_id === writerB.principalId &&
        completions.rows[0]?.result === derivedResult,
    );

    const answers = await sql(
      'SELECT revision, author_id, answer, choice_text FROM answer_revisions WHERE question_id=$1 ORDER BY revision',
      [questionId],
    );
    check(
      'stored_answer',
      answers.rows[0]?.revision === 1 &&
        answers.rows[0]?.author_id === ownerId &&
        answers.rows[0]?.answer === 'Existing customers' &&
        answers.rows[0]?.choice_text === 'Existing customers',
    );

    const decisions = await sql(
      'SELECT created_by_id, state, origin_kind, origin_answer_revision FROM decisions WHERE id=$1',
      [decisionId],
    );
    check(
      'stored_decision',
      decisions.rows[0]?.created_by_id === ownerId &&
        decisions.rows[0]?.state === 'accepted' &&
        decisions.rows[0]?.origin_kind === 'answer' &&
        decisions.rows[0]?.origin_answer_revision === 1,
    );

    const progress = await sql(
      'SELECT id, kind, author_id, released, question_id FROM task_progress WHERE task_id=$1 ORDER BY created_at',
      [taskId],
    );
    check(
      'stored_progress',
      progress.rows.length === 3 &&
        progress.rows[0]?.kind === 'result' &&
        progress.rows[0]?.author_id === writerA.principalId &&
        progress.rows[1]?.kind === 'handoff' &&
        progress.rows[1]?.author_id === writerA.principalId &&
        progress.rows[1]?.released === true &&
        progress.rows[1]?.question_id === questionId &&
        progress.rows[2]?.kind === 'result' &&
        progress.rows[2]?.author_id === writerB.principalId,
    );

    const links = await sql(
      'SELECT id, kind, progress_id, url FROM task_external_links WHERE task_id=$1 ORDER BY created_at',
      [taskId],
    );
    check(
      'stored_links',
      links.rows.length === 2 &&
        links.rows[0]?.id === outcomes.outline_artifact_id &&
        links.rows[0]?.progress_id === draftProgressId &&
        links.rows[1]?.id === outcomes.final_artifact_id &&
        links.rows[1]?.progress_id === finalProgressId,
    );

    const active = await sql(
      "SELECT count(*)::int AS count FROM claims WHERE task_id=$1 AND state='active'",
      [taskId],
    );
    check('no_active_claim', active.rows[0]?.count === 0);

    const finalTask = await readTask(ownerHeaders());
    check(
      'latest_etag',
      finalTask.etag === etag(finalTask.body.version) &&
        finalTask.etag === outcomes.final_etag,
    );
    check('final_stored_lifecycle', finalTask.body.lifecycle === 'done');
    check(
      'final_stored_assignee',
      finalTask.body.assignee_id === writerB.principalId,
    );
    check(
      'final_stored_completion_author',
      finalTask.body.completion?.author_id === writerB.principalId,
    );
    check(
      'final_stored_no_blocker',
      finalTask.body.blocking_question_count === 0,
    );
  });

  outcomes.task_id = taskId;
  outcomes.question_id = questionId;
  outcomes.decision_id = decisionId;
  outcomes.generation_first = generationA;
  outcomes.generation_resumed = generationB;
  outcomes.generations_differ = generationA !== generationB;
  outcomes.final_lifecycle = 'done';
  outcomes.final_active_claim = null;
  outcomes.final_completion_author = 'writer_second';
  outcomes.derived_result = derivedResult;
  outcomes.foreign_claim_before_reassignment = 'conflict_foreign_claim';
  outcomes.blocked_claim_while_blocked = 'blocked_question';
  outcomes.blocked_foreign_claim = 'conflict_foreign_claim';
  outcomes.second_claim = 'assigned_resume';
  outcomes.outsider_access = 'not_found';
  outcomes.viewer_write = 'forbidden';
  outcomes.stale_generation = 'claim_invalid_generation';
  outcomes.stale_version = 'conflict_stale_version';
  outcomes.direct_completion = 'done';

  return {
    fixture_id: FIXTURE_ID,
    evidence_class: EVIDENCE_CLASS,
    synthetic: true,
    guards,
    phases,
    checks,
    outcomes,
    unknowns: [
      'Reconstruction input tokens are not observable through the HTTP surface.',
      'GitHub Issues venue is approved but this assignment makes no external writes.',
      'A cross-harness claim requires a different harness; two Pi sessions evidence separate identities only.',
    ],
  };
}

try {
  const report = await main();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  process.stderr.write(
    `test-work-record-demo failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
} finally {
  await app.close().catch(() => {});
  await admin.pool.end().catch(() => {});
  await runtime.pool.end().catch(() => {});
}
