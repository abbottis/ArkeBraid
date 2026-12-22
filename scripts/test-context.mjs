import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createDatabase,
  runMigrations,
  bootstrapOwner,
  createAgentAccount,
} from '../packages/db/dist/index.js';
import {
  getProjectContext,
  setProjectAccess,
} from '../packages/domain/dist/index.js';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PG_ROOT =
  process.env.ARKEBRAID_TEST_PG_ROOT ??
  `${process.env.HOME}/.local/state/arkebraid/pg-tools`;
const PG_BIN = join(PG_ROOT, 'usr/lib/postgresql/18/bin');
const PG_LIB = join(PG_ROOT, 'usr/lib/x86_64-linux-gnu');
const PG_SHARE = join(PG_ROOT, 'usr/share/postgresql/18');

const log = (label, value) =>
  process.stdout.write(`[context] ${label}: ${value}\n`);
const check = (label, fn) => {
  fn();
  log('ok', label);
};

async function startPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'arkebraid-context-pg.'));
  const socket = join(dir, 'socket');
  const data = join(dir, 'data');
  await mkdir(socket, { mode: 0o700 });
  const env = { ...process.env, LD_LIBRARY_PATH: PG_LIB };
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
      `-h '' -k ${socket} -c unix_socket_permissions=0700 -c io_method=worker`,
      '-l',
      join(dir, 'server.log'),
      '-w',
      'start',
    ],
    { env, encoding: 'utf8' },
  );
  if (start.status !== 0)
    throw new Error(`pg_ctl start failed: ${start.stderr}`);
  return {
    socket,
    async stop() {
      spawnSync(
        `${PG_BIN}/pg_ctl`,
        ['-D', data, '-m', 'immediate', '-w', 'stop'],
        { env, encoding: 'utf8' },
      );
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const uuid = () => randomUUID();
const longText = (marker, codePoints) =>
  `${marker}${'x'.repeat(Math.max(0, codePoints - marker.length))}`;

async function insertTask(client, task) {
  const values = {
    id: task.id,
    workspace_id: task.workspaceId,
    project_id: task.projectId,
    number: task.number,
    title: task.title,
    description: task.description ?? '',
    acceptance_criteria: task.acceptanceCriteria ?? '',
    lifecycle: task.lifecycle ?? 'open',
    assignee_id: task.assigneeId ?? null,
    pull_enabled: task.pullEnabled ?? false,
    priority: task.priority ?? 'normal',
    position: task.position ?? 0,
    version: task.version ?? 1,
    created_by_id: task.createdById,
    parent_id: task.parentId ?? null,
    origin_idea_id: null,
    trashed_at: null,
    trashed_by_id: null,
    due_date: null,
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.tasks (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertQuestion(client, question) {
  const values = {
    id: question.id,
    workspace_id: question.workspaceId,
    project_id: question.projectId,
    task_id: question.taskId ?? null,
    requester_id: question.requesterId,
    addressee_id: question.addresseeId,
    text: question.text,
    choices: JSON.stringify(question.choices ?? []),
    blocking: question.blocking ?? false,
    state: question.state ?? 'open',
    version: question.version ?? 1,
    answer_revision: question.answerRevision ?? 0,
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.questions (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertAnswer(client, answer) {
  const values = {
    id: answer.id,
    workspace_id: answer.workspaceId,
    project_id: answer.projectId,
    question_id: answer.questionId,
    revision: answer.revision,
    question_version: answer.questionVersion,
    author_id: answer.authorId,
    answer: answer.answer,
    choice: answer.choice ?? null,
    choice_text: answer.choiceText ?? null,
    created_at: answer.createdAt ?? new Date(),
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.answer_revisions (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertHandoff(client, handoff) {
  const claimId = uuid();
  await client.query(
    `INSERT INTO public.claims (generation, workspace_id, project_id, task_id, principal_id, state, closed_at, closed_by_id)
     VALUES ($1,$2,$3,$4,$5,'released',now(),$5)`,
    [
      claimId,
      handoff.workspaceId,
      handoff.projectId,
      handoff.taskId,
      handoff.authorId,
    ],
  );
  await client.query(
    `INSERT INTO public.task_progress (id, workspace_id, project_id, task_id, generation, author_id, kind, note, question_id, released)
     VALUES ($1,$2,$3,$4,$5,$6,'handoff',$7,$8,true)`,
    [
      handoff.id,
      handoff.workspaceId,
      handoff.projectId,
      handoff.taskId,
      claimId,
      handoff.authorId,
      handoff.note,
      null,
    ],
  );
}

async function snapshotState(client) {
  const tasks = await client.query(
    `SELECT id, version, lifecycle, title, description FROM public.tasks ORDER BY id`,
  );
  const questions = await client.query(
    `SELECT id, state, version, answer_revision, text FROM public.questions ORDER BY id`,
  );
  const claims = await client.query(
    `SELECT generation FROM public.claims ORDER BY generation`,
  );
  const notifications = await client.query(
    `SELECT id, read_at FROM public.notifications ORDER BY id`,
  );
  return JSON.stringify({
    tasks: tasks.rows,
    questions: questions.rows,
    claims: claims.rows,
    notifications: notifications.rows,
  });
}

const actorFor = (agent) => ({
  principalId: agent.principalId,
  workspaceId: agent.workspaceId,
  proof: {
    kind: 'api_token',
    tokenId: agent.tokenId,
    tokenHash: agent.tokenHash,
  },
});

const fetchJson = async (url, options = {}) => {
  const response = await fetch(url, options);
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body, text };
};

const authHeaders = (token) => ({ authorization: `Bearer ${token}` });

async function waitForReady(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.status === 200) return;
      last = response.status;
    } catch (error) {
      last = error.message;
    }
    await sleep(250);
  }
  throw new Error(`server did not become ready: ${last}`);
}

function startServer(baseUrl, databaseUrl, port) {
  const child = spawn(
    process.execPath,
    [join(REPO, 'scripts/serve-context.mjs')],
    {
      cwd: REPO,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_LEVEL: 'info',
        SESSION_SECRET: randomBytes(48).toString('base64url'),
        SESSION_COOKIE_SECURE: 'false',
        APP_ORIGIN: `http://127.0.0.1:${port}`,
        TRUSTED_PROXIES: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.on('exit', (code) => {
    process.stderr.write(
      `[context] server exited ${code}\nstdout: ${stdout}\nstderr: ${stderr}\n`,
    );
  });
  return child;
}

async function main() {
  const postgres = await startPostgres();
  let database;
  let server;
  try {
    const databaseUrl = `postgresql://agent@localhost/postgres?host=${encodeURIComponent(postgres.socket)}`;
    database = createDatabase(databaseUrl);
    const migration = await runMigrations(database.pool, {
      appliedBy: 'p6.2-context-check',
    });
    log('migrations', `${migration.applied} applied of ${migration.total}`);
    const owner = await bootstrapOwner(database.pool, {
      workspaceName: 'P6.2 Context Workspace',
      ownerDisplayName: 'P6.2 Owner',
    });
    const workspaceId = owner.workspaceId;
    const ownerId = owner.ownerId;

    const makeAgent = async (name, label, level, pullEnabled, projectId) => {
      const token = `ab_${randomBytes(32).toString('base64url')}`;
      const tokenHash = sha256(token);
      const agent = await createAgentAccount(database.pool, {
        name,
        label,
        tokenHash,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      if (projectId) {
        await setProjectAccess(database.pool, {
          projectId,
          principalId: agent.principalId,
          level,
          pullEnabled,
        });
      }
      return { ...agent, token, tokenHash, workspaceId };
    };

    const projectA = {
      id: uuid(),
      workspaceId,
      name: 'P6.2 Context Project A',
    };
    const projectB = {
      id: uuid(),
      workspaceId,
      name: 'P6.2 Context Project B',
    };
    const client = await database.pool.connect();
    try {
      for (const project of [projectA, projectB]) {
        await client.query(
          `INSERT INTO public.projects (id, workspace_id, name, description, objective, working_rules)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            project.id,
            project.workspaceId,
            project.name,
            'Project A description',
            'Project A objective',
            'Project A working rules',
          ],
        );
      }
    } finally {
      client.release();
    }

    const writer = await makeAgent(
      'P6.2 Writer',
      'p6.2-writer',
      'write',
      true,
      projectA.id,
    );
    const reader = await makeAgent(
      'P6.2 Reader',
      'p6.2-reader',
      'read',
      false,
      projectA.id,
    );
    const outsider = await makeAgent(
      'P6.2 Outsider',
      'p6.2-outsider',
      'read',
      false,
      null,
    );

    const t = {};
    const taskRows = [
      {
        key: 'assigned1',
        number: 1,
        title: 'Writer assigned in progress',
        lifecycle: 'in_progress',
        assigneeId: writer.principalId,
        description: longText('Assigned one description ', 900),
        acceptanceCriteria: longText('Assigned one acceptance ', 700),
        position: 1,
      },
      {
        key: 'assigned2',
        number: 2,
        title: 'Writer assigned open',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 2,
      },
      {
        key: 'assigned3',
        number: 3,
        title: 'Writer assigned open 2',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 3,
      },
      {
        key: 'assigned4',
        number: 4,
        title: 'Writer assigned open 3',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 4,
      },
      {
        key: 'assigned5',
        number: 5,
        title: 'Writer assigned open 4',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 5,
      },
      {
        key: 'ready',
        number: 6,
        title: 'Unassigned ready pull task',
        lifecycle: 'open',
        assigneeId: null,
        pullEnabled: true,
        position: 6,
      },
      {
        key: 'blockedQuestion',
        number: 7,
        title: 'Blocked by open question',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 7,
      },
      {
        key: 'blockedPrerequisite',
        number: 8,
        title: 'Blocked by prerequisite',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 8,
      },
      {
        key: 'prerequisite',
        number: 9,
        title: 'Prerequisite task',
        lifecycle: 'open',
        assigneeId: null,
        position: 9,
      },
      {
        key: 'blockedManual',
        number: 10,
        title: 'Manual blocked task',
        lifecycle: 'open',
        assigneeId: writer.principalId,
        position: 10,
      },
      {
        key: 'readerTask',
        number: 11,
        title: 'Reader assigned task',
        lifecycle: 'open',
        assigneeId: reader.principalId,
        position: 11,
      },
      {
        key: 'doneTask',
        number: 12,
        title: 'Writer done task',
        lifecycle: 'done',
        assigneeId: writer.principalId,
        position: 12,
      },
    ];
    for (const row of taskRows) {
      const id = uuid();
      t[row.key] = { id, ...row };
      await insertTask(database.pool, {
        id,
        workspaceId,
        projectId: projectA.id,
        number: row.number,
        title: row.title,
        description: row.description,
        acceptanceCriteria: row.acceptanceCriteria,
        lifecycle: row.lifecycle,
        assigneeId: row.assigneeId,
        pullEnabled: row.pullEnabled,
        position: row.position,
        createdById: ownerId,
      });
    }

    const q = {};
    const questionRows = [
      {
        key: 'blocking',
        number: 1,
        taskId: t.blockedQuestion.id,
        requesterId: ownerId,
        addresseeId: writer.principalId,
        text: 'Should the blocked task proceed?',
        blocking: true,
        state: 'open',
      },
      {
        key: 'answeredLong',
        number: 2,
        taskId: null,
        requesterId: writer.principalId,
        addresseeId: ownerId,
        text: 'What is the durable answer?',
        blocking: false,
        state: 'answered',
        answerRevision: 2,
        version: 3,
      },
      {
        key: 'requested1',
        number: 3,
        taskId: null,
        requesterId: writer.principalId,
        addresseeId: ownerId,
        text: 'Requested question one',
        blocking: false,
        state: 'open',
      },
      {
        key: 'requested2',
        number: 4,
        taskId: null,
        requesterId: writer.principalId,
        addresseeId: ownerId,
        text: 'Requested question two',
        blocking: false,
        state: 'open',
      },
      {
        key: 'requested3',
        number: 5,
        taskId: null,
        requesterId: writer.principalId,
        addresseeId: ownerId,
        text: 'Requested question three',
        blocking: false,
        state: 'open',
      },
      {
        key: 'addressed1',
        number: 6,
        taskId: null,
        requesterId: reader.principalId,
        addresseeId: writer.principalId,
        text: 'Addressed to writer from reader',
        blocking: false,
        state: 'open',
      },
      {
        key: 'addressed2',
        number: 7,
        taskId: null,
        requesterId: ownerId,
        addresseeId: writer.principalId,
        text: 'Addressed to writer from owner',
        blocking: false,
        state: 'open',
      },
      {
        key: 'readerOnly',
        number: 8,
        taskId: null,
        requesterId: ownerId,
        addresseeId: reader.principalId,
        text: 'Reader only question',
        blocking: false,
        state: 'open',
      },
    ];
    for (const row of questionRows) {
      const id = uuid();
      q[row.key] = { id, ...row };
      await insertQuestion(database.pool, {
        id,
        workspaceId,
        projectId: projectA.id,
        taskId: row.taskId,
        requesterId: row.requesterId,
        addresseeId: row.addresseeId,
        text: row.text,
        blocking: row.blocking,
        state: row.state,
        version: row.version ?? 1,
        answerRevision: row.answerRevision ?? 0,
      });
    }
    await insertAnswer(database.pool, {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      questionId: q.answeredLong.id,
      revision: 1,
      questionVersion: 2,
      authorId: ownerId,
      answer: 'First durable answer.',
      createdAt: new Date(Date.now() - 60_000),
    });
    await insertAnswer(database.pool, {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      questionId: q.answeredLong.id,
      revision: 2,
      questionVersion: 3,
      authorId: ownerId,
      answer: longText('Long durable answer ', 1200),
      createdAt: new Date(),
    });

    for (let index = 0; index < 5; index += 1) {
      await insertHandoff(database.pool, {
        id: uuid(),
        workspaceId,
        projectId: projectA.id,
        taskId: t.assigned1.id,
        authorId: writer.principalId,
        note: `Handoff ${index + 1} ${'h'.repeat(200)}`,
      });
    }

    await database.pool.query(
      `INSERT INTO public.manual_blockers (id, workspace_id, project_id, task_id, reason, set_by_id, set_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())`,
      [
        uuid(),
        workspaceId,
        projectA.id,
        t.blockedManual.id,
        'External dependency is unavailable.',
        ownerId,
      ],
    );
    await database.pool.query(
      `INSERT INTO public.task_dependencies (workspace_id, project_id, prerequisite_project_id, prerequisite_task_id, dependent_task_id, created_by_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        workspaceId,
        projectA.id,
        projectA.id,
        t.prerequisite.id,
        t.blockedPrerequisite.id,
        ownerId,
      ],
    );

    // Domain-level bounded context read.
    const writerActor = actorFor(writer);
    const beforeSnapshot = await snapshotState(database.pool);
    const context1 = await getProjectContext(
      database.pool,
      writerActor,
      projectA.id,
      { limit: 2 },
    );
    const context2 = await getProjectContext(
      database.pool,
      writerActor,
      projectA.id,
      { limit: 2 },
    );
    const contextWide = await getProjectContext(
      database.pool,
      writerActor,
      projectA.id,
      { limit: 10 },
    );
    const afterSnapshot = await snapshotState(database.pool);
    check('domain read-only repeatability (no DB side effects)', () => {
      assert.equal(beforeSnapshot, afterSnapshot);
      assert.deepEqual(context1.assigned_work, context2.assigned_work);
      assert.deepEqual(context1.ready_work, context2.ready_work);
      assert.deepEqual(
        context1.addressed_questions,
        context2.addressed_questions,
      );
      assert.deepEqual(
        context1.requested_questions,
        context2.requested_questions,
      );
      assert.deepEqual(context1.recent_handoffs, context2.recent_handoffs);
      assert.deepEqual(
        context1.prerequisites_blockers,
        context2.prerequisites_blockers,
      );
    });
    check('domain context bounded sections and totals', () => {
      assert.equal(context1.freshness.consistency, 'single_read_transaction');
      assert.equal(context1.freshness.read_only, true);
      assert.equal(context1.identity.access.level, 'write');
      assert.equal(context1.assigned_work.limit, 2);
      assert.equal(context1.assigned_work.returned, 2);
      assert.equal(context1.assigned_work.total, 9);
      assert.equal(context1.assigned_work.truncated, true);
      assert.equal(typeof context1.assigned_work.next_cursor, 'string');
      assert.equal(context1.assigned_work.continuation.path, '/api/v1/tasks');
      assert.equal(context1.ready_work.status, 'available');
      assert.equal(context1.ready_work.limit, 2);
      assert.equal(context1.ready_work.items.length, 2);
      assert.ok(
        contextWide.ready_work.items.some((item) => item.id === t.ready.id),
      );
      assert.equal(context1.addressed_questions.total, 3);
      assert.equal(context1.addressed_questions.items.length, 2);
      assert.ok(
        context1.addressed_questions.items.every(
          (item) => item.addressee.id === writer.principalId,
        ),
      );
      assert.equal(context1.requested_questions.total, 4);
      assert.equal(context1.requested_questions.items.length, 2);
      assert.ok(
        context1.requested_questions.items.every(
          (item) => item.requester.id === writer.principalId,
        ),
      );
      assert.equal(context1.recent_handoffs.total, 5);
      assert.equal(context1.recent_handoffs.returned, 2);
      assert.equal(context1.recent_handoffs.truncated, true);
      assert.equal(
        context1.recent_handoffs.continuation.path,
        '/api/v1/projects/' + projectA.id + '/context',
      );
      assert.equal(context1.prerequisites_blockers.total, 3);
      assert.equal(context1.prerequisites_blockers.returned, 2);
      assert.equal(context1.prerequisites_blockers.truncated, true);
      assert.equal(context1.truncation.sections.length, 6);
      assert.ok(context1.freshness.as_of);
    });
    check('domain context truncation flags and detail refs', () => {
      const assigned = contextWide.assigned_work.items.find(
        (item) => item.id === t.assigned1.id,
      );
      assert.equal(assigned.description_truncated, true);
      assert.equal(assigned.detail, `/api/v1/tasks/${t.assigned1.id}`);
      const answered = contextWide.requested_questions.items.find(
        (item) => item.id === q.answeredLong.id,
      );
      assert.equal(answered.current_answer.revision, 2);
      assert.equal(answered.current_answer.question_version, 3);
      assert.equal(answered.current_answer.truncated, true);
      assert.equal(Array.from(answered.current_answer.answer).length, 600);
      assert.equal(
        answered.current_answer.detail,
        `/api/v1/questions/${q.answeredLong.id}`,
      );
      assert.equal(answered.detail, `/api/v1/questions/${q.answeredLong.id}`);
    });
    check('domain context blockers cover question/prerequisite/manual', () => {
      const blockers = contextWide.prerequisites_blockers.items;
      const kinds = blockers.map((item) => item.kind);
      assert.deepEqual(kinds, [
        'open_question',
        'unsatisfied_prerequisite',
        'manual_blocker',
      ]);
      assert.equal(blockers[0].question.id, q.blocking.id);
      assert.equal(blockers[1].prerequisite.task.id, t.prerequisite.id);
      assert.equal(
        blockers[2].manual_blocker.reason,
        'External dependency is unavailable.',
      );
    });

    // API-level checks against the real server.
    const port = 3900 + Math.floor(Math.random() * 500);
    const baseUrl = `http://127.0.0.1:${port}`;
    server = startServer(baseUrl, databaseUrl, port);
    await waitForReady(baseUrl);
    log('server', `ready on ${baseUrl}`);

    const writerContext = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2`,
      { headers: authHeaders(writer.token) },
    );
    check('API writer context 200 with canonical freshness', () => {
      assert.equal(writerContext.status, 200);
      assert.equal(
        writerContext.body.freshness.consistency,
        'single_read_transaction',
      );
      assert.equal(writerContext.body.freshness.read_only, true);
      assert.equal(
        writerContext.body.identity.principal.id,
        writer.principalId,
      );
      assert.equal(
        writerContext.headers.get('etag'),
        JSON.stringify(writerContext.body.freshness.as_of),
      );
      assert.equal(writerContext.headers.get('cache-control'), 'no-store');
    });
    const readerContext = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2`,
      { headers: authHeaders(reader.token) },
    );
    check(
      'API reader permission-filtered context and forbidden ready work',
      () => {
        assert.equal(readerContext.status, 200);
        assert.equal(readerContext.body.identity.access.level, 'read');
        assert.equal(readerContext.body.ready_work.status, 'forbidden');
        assert.equal(readerContext.body.ready_work.items.length, 0);
        assert.equal(readerContext.body.assigned_work.total, 1);
        assert.ok(
          readerContext.body.assigned_work.items.every(
            (item) => item.assignee.id === reader.principalId,
          ),
        );
        assert.equal(readerContext.body.addressed_questions.total, 1);
        assert.equal(readerContext.body.requested_questions.total, 1);
        assert.equal(readerContext.body.prerequisites_blockers.total, 0);
      },
    );
    const missing = await fetchJson(
      `${baseUrl}/api/v1/projects/${uuid()}/context`,
      { headers: authHeaders(writer.token) },
    );
    check('API missing project is 404', () =>
      assert.equal(missing.status, 404),
    );
    const readerOnB = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectB.id}/context`,
      { headers: authHeaders(reader.token) },
    );
    const outsiderOnA = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context`,
      { headers: authHeaders(outsider.token) },
    );
    check('API same-scope cross-project access is 404', () => {
      assert.equal(readerOnB.status, 404);
      assert.equal(outsiderOnA.status, 404);
    });
    const invalidLimit = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=11`,
      { headers: authHeaders(writer.token) },
    );
    check('API invalid limit is 400 validation_failed', () => {
      assert.equal(invalidLimit.status, 400);
      assert.equal(invalidLimit.body.error.code, 'validation_failed');
    });

    const assignedContinuation = writerContext.body.assigned_work.continuation;
    const assignedNext = await fetchJson(
      `${baseUrl}${assignedContinuation.path}?${new URLSearchParams(assignedContinuation.query)}`,
      { headers: authHeaders(writer.token) },
    );
    check('API assigned-work continuation resolves', () => {
      assert.equal(assignedNext.status, 200);
      assert.equal(assignedNext.body.returned, 2);
      assert.ok(
        assignedNext.body.tasks.every(
          (item) => item.assignee.id === writer.principalId,
        ),
      );
    });
    const requestedContinuation =
      writerContext.body.requested_questions.continuation;
    const requestedNext = await fetchJson(
      `${baseUrl}${requestedContinuation.path}?${new URLSearchParams(requestedContinuation.query)}`,
      { headers: authHeaders(writer.token) },
    );
    check('API requested-question continuation resolves', () => {
      assert.equal(requestedNext.status, 200);
      assert.equal(requestedNext.body.returned, 2);
      assert.ok(
        requestedNext.body.questions.every(
          (item) => item.requester.id === writer.principalId,
        ),
      );
    });
    const handoffCursor = writerContext.body.recent_handoffs.next_cursor;
    const handoffNext = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2&handoff_cursor=${encodeURIComponent(handoffCursor)}`,
      { headers: authHeaders(writer.token) },
    );
    check('API handoff continuation resolves', () => {
      assert.equal(handoffNext.status, 200);
      assert.equal(handoffNext.body.recent_handoffs.returned, 2);
      assert.notDeepEqual(
        handoffNext.body.recent_handoffs.items,
        writerContext.body.recent_handoffs.items,
      );
    });

    const taskDetail = await fetchJson(
      `${baseUrl}/api/v1/tasks/${t.assigned1.id}`,
      { headers: authHeaders(writer.token) },
    );
    const questionDetail = await fetchJson(
      `${baseUrl}/api/v1/questions/${q.answeredLong.id}`,
      { headers: authHeaders(writer.token) },
    );
    check('API detail references resolve to full bodies', () => {
      assert.equal(taskDetail.status, 200);
      assert.equal(taskDetail.body.id, t.assigned1.id);
      assert.equal(taskDetail.body.description, t.assigned1.description);
      assert.equal(questionDetail.status, 200);
      assert.equal(questionDetail.body.id, q.answeredLong.id);
      assert.equal(questionDetail.body.current_answer.revision, 2);
      assert.equal(
        questionDetail.body.current_answer.answer,
        longText('Long durable answer ', 1200),
      );
    });

    const apiBefore = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2`,
      { headers: authHeaders(writer.token) },
    );
    const apiBeforeSnapshot = await snapshotState(database.pool);
    const apiRepeat = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2`,
      { headers: authHeaders(writer.token) },
    );
    const apiAfterSnapshot = await snapshotState(database.pool);
    check('API read-only repeatability (no DB side effects)', () => {
      assert.equal(apiBeforeSnapshot, apiAfterSnapshot);
      assert.deepEqual(
        apiRepeat.body.assigned_work,
        apiBefore.body.assigned_work,
      );
      assert.deepEqual(apiRepeat.body.ready_work, apiBefore.body.ready_work);
      assert.deepEqual(
        apiRepeat.body.addressed_questions,
        apiBefore.body.addressed_questions,
      );
      assert.deepEqual(
        apiRepeat.body.requested_questions,
        apiBefore.body.requested_questions,
      );
      assert.deepEqual(
        apiRepeat.body.recent_handoffs,
        apiBefore.body.recent_handoffs,
      );
      assert.deepEqual(
        apiRepeat.body.prerequisites_blockers,
        apiBefore.body.prerequisites_blockers,
      );
    });

    const asOf1 = apiBefore.body.freshness.as_of;
    const currentVersion = apiBefore.body.assigned_work.items.find(
      (item) => item.id === t.assigned1.id,
    ).version;
    const mutationStarted = Date.now();
    const patch = await fetchJson(`${baseUrl}/api/v1/tasks/${t.assigned1.id}`, {
      method: 'PATCH',
      headers: {
        ...authHeaders(writer.token),
        'content-type': 'application/json',
        'if-match': JSON.stringify(String(currentVersion)),
      },
      body: JSON.stringify({
        description: 'Mutated after the first context snapshot.',
      }),
    });
    const mutationFinished = Date.now();
    const apiAfter = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectA.id}/context?limit=2`,
      { headers: authHeaders(writer.token) },
    );
    check('API freshness boundary reflects concurrent mutation', () => {
      assert.equal(patch.status, 200);
      assert.equal(patch.body.version, currentVersion + 1);
      assert.equal(apiAfter.status, 200);
      assert.ok(Date.parse(apiAfter.body.freshness.as_of) > Date.parse(asOf1));
      assert.ok(Date.parse(asOf1) <= mutationStarted);
      assert.ok(Date.parse(apiAfter.body.freshness.as_of) >= mutationFinished);
      const mutated = apiAfter.body.assigned_work.items.find(
        (item) => item.id === t.assigned1.id,
      );
      assert.equal(
        mutated.description,
        'Mutated after the first context snapshot.',
      );
      assert.equal(mutated.version, currentVersion + 1);
    });

    const projectStrict = {
      id: uuid(),
      workspaceId,
      name: 'P6.2 Strict Context Project',
    };
    await database.pool.query(
      `INSERT INTO public.projects (id, workspace_id, name, description, objective, working_rules, readiness_policy)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        projectStrict.id,
        workspaceId,
        projectStrict.name,
        'Strict project description',
        'Strict project objective',
        'Strict project working rules',
        JSON.stringify({
          mode: 'strict',
          require_description: true,
          require_acceptance_criteria: false,
        }),
      ],
    );
    const strictWriter = await makeAgent(
      'P6.2 Strict Writer',
      'p6.2-strict-writer',
      'write',
      true,
      projectStrict.id,
    );
    const strictBlank = {
      id: uuid(),
    };
    const strictReady = {
      id: uuid(),
    };
    const strictAssigned = {
      id: uuid(),
    };
    await insertTask(database.pool, {
      id: strictBlank.id,
      workspaceId,
      projectId: projectStrict.id,
      number: 100,
      title: 'Strict blank task',
      description: ' ',
      acceptanceCriteria: 'done',
      lifecycle: 'open',
      assigneeId: strictWriter.principalId,
      pullEnabled: false,
      position: 0,
      createdById: ownerId,
    });
    await insertTask(database.pool, {
      id: strictReady.id,
      workspaceId,
      projectId: projectStrict.id,
      number: 101,
      title: 'Strict ready task',
      description: '\u0085',
      acceptanceCriteria: 'done',
      lifecycle: 'open',
      assigneeId: null,
      pullEnabled: true,
      position: 1,
      createdById: ownerId,
    });
    await insertTask(database.pool, {
      id: strictAssigned.id,
      workspaceId,
      projectId: projectStrict.id,
      number: 102,
      title: 'Strict assigned task',
      description: 'Assigned work stays visible',
      acceptanceCriteria: 'done',
      lifecycle: 'open',
      assigneeId: strictWriter.principalId,
      pullEnabled: false,
      position: 2,
      createdById: ownerId,
    });
    const strictContext = await getProjectContext(
      database.pool,
      actorFor(strictWriter),
      projectStrict.id,
      { limit: 10 },
    );
    check('strict readiness is shared by the bounded context queue', () => {
      assert.equal(strictContext.ready_work.status, 'available');
      assert.deepEqual(
        strictContext.ready_work.items.map((item) => item.id),
        [strictReady.id, strictAssigned.id],
      );
      assert.ok(
        strictContext.assigned_work.items.some(
          (item) => item.id === strictAssigned.id,
        ),
      );
      // The caller's own incomplete strict task stays in assigned_work while
      // it is excluded from the ready queue.
      assert.ok(
        strictContext.assigned_work.items.some(
          (item) => item.id === strictBlank.id,
        ),
      );
      assert.ok(
        !strictContext.ready_work.items.some(
          (item) => item.id === strictBlank.id,
        ),
      );
    });
    const strictApi = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectStrict.id}/context?limit=10`,
      { headers: authHeaders(strictWriter.token) },
    );
    check('strict readiness is shared by the HTTP project context', () => {
      assert.equal(strictApi.status, 200);
      assert.deepEqual(
        strictApi.body.ready_work.items.map((item) => item.id),
        [strictReady.id, strictAssigned.id],
      );
    });

    const firstStrictContext = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectStrict.id}/context?limit=1`,
      { headers: authHeaders(strictWriter.token) },
    );
    check(
      'strict readiness continuation is exposed by the startup context',
      () => {
        assert.equal(firstStrictContext.status, 200);
        assert.deepEqual(
          firstStrictContext.body.ready_work.items.map((item) => item.id),
          [strictReady.id],
        );
        const continuation = firstStrictContext.body.ready_work.continuation;
        assert.ok(continuation);
        assert.equal(continuation.path, '/api/v1/tasks/ready');
        assert.equal(continuation.query.project_id, projectStrict.id);
        assert.equal(continuation.query.limit, '1');
        assert.ok(continuation.query.cursor);
      },
    );
    const continuationQuery = new URLSearchParams(
      Object.fromEntries(
        Object.entries(
          firstStrictContext.body.ready_work.continuation.query,
        ).map(([name, value]) => [name, String(value)]),
      ),
    );
    const continuedReady = await fetchJson(
      `${baseUrl}${firstStrictContext.body.ready_work.continuation.path}?${continuationQuery.toString()}`,
      { headers: authHeaders(strictWriter.token) },
    );
    check('strict readiness continuation returns the second ready row', () => {
      assert.equal(continuedReady.status, 200);
      assert.equal(continuedReady.body.scope, 'eligible_flat_leaf');
      assert.deepEqual(
        continuedReady.body.tasks.map((item) => item.id),
        [strictAssigned.id],
      );
      assert.equal(continuedReady.body.next_cursor, null);
    });
    const strictSnapshotBefore = await snapshotState(database.pool);
    const strictRepeat = await fetchJson(
      `${baseUrl}/api/v1/projects/${projectStrict.id}/context?limit=10`,
      { headers: authHeaders(strictWriter.token) },
    );
    const strictSnapshotAfter = await snapshotState(database.pool);
    check('strict context reads remain repeatable and write-free', () => {
      assert.equal(strictSnapshotBefore, strictSnapshotAfter);
      assert.deepEqual(strictRepeat.body.ready_work, strictApi.body.ready_work);
    });

    log('result', 'all P6.2 context checks passed');
  } finally {
    if (server) server.kill('SIGTERM');
    if (database) await database.close();
    await postgres.stop();
  }
}

await main();
