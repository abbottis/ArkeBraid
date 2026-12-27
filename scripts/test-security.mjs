// Security integration and concurrency verification.
//
// Runs against a disposable PostgreSQL 18 instance and the real server binary,
// without Docker. It exercises the released HTTP surface with ordinary
// synthetic fixtures only:
//
//   * credential-state x route matrix (revoked / expired / disabled / malformed
//     / absent credentials across every operation in JSON_API_ROUTE_POLICIES)
//   * valid-credential reachability across the same inventory
//   * foreign-principal and no-access denial across project/task/idea/question
//     scoped operations, plus workspace scoping (no cross-workspace leakage)
//   * domain-layer credential fence (revoked/expired/disabled actor proofs are
//     rejected inside a transaction, not only at the HTTP boundary)
//   * concurrency regressions: concurrent claim single-winner, pause vs claim,
//     stale claim generation fencing, idempotency replay/conflict/concurrency
//
// All checks use generated credentials and synthetic workspace records.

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
  revokeAgentToken,
} from '../packages/db/dist/index.js';
import {
  DomainError,
  getProjectContext,
  setProjectAccess,
} from '../packages/domain/dist/index.js';
import { JSON_API_ROUTE_POLICIES } from '../apps/server/dist/authorization/policies.js';
import { AUTH_LIMITS } from '../packages/contracts/dist/index.js';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PG_ROOT =
  process.env.ARKEBRAID_TEST_PG_ROOT ??
  `${process.env.HOME}/.local/state/arkebraid/pg-tools`;
const PG_BIN = join(PG_ROOT, 'usr/lib/postgresql/18/bin');
const PG_LIB = join(PG_ROOT, 'usr/lib/x86_64-linux-gnu');
const PG_SHARE = join(PG_ROOT, 'usr/share/postgresql/18');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const uuid = () => randomUUID();
const newToken = () => `ab_${randomBytes(32).toString('base64url')}`;

let passed = 0;
const failures = [];
const ok = (label) => {
  passed += 1;
  process.stdout.write(`[security] ok: ${label}\n`);
};
const fail = (label, detail) => {
  failures.push(`${label}: ${detail}`);
  process.stdout.write(`[security] FAIL: ${label}: ${detail}\n`);
};
const check = (label, fn) => {
  try {
    fn();
    ok(label);
  } catch (error) {
    fail(label, error?.message ?? String(error));
  }
};
const checkAsync = async (label, fn) => {
  try {
    await fn();
    ok(label);
  } catch (error) {
    fail(label, error?.message ?? String(error));
  }
};
const phase = (name) => process.stdout.write(`\n[security] --- ${name} ---\n`);

// ---------------------------------------------------------------------------
// Disposable PostgreSQL and real server (same pattern as scripts/test-context)
// ---------------------------------------------------------------------------

async function startPostgres() {
  const directory = await mkdtemp(join(tmpdir(), 'arkebraid-security-pg.'));
  const socket = join(directory, 'socket');
  const data = join(directory, 'data');
  await mkdir(socket, { mode: 0o700 });
  const env = { ...process.env, LD_LIBRARY_PATH: PG_LIB };
  const initdb = spawnSync(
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
  if (initdb.status !== 0) {
    throw new Error(`initdb failed: ${initdb.stderr}`);
  }
  const pgCtl = spawnSync(
    `${PG_BIN}/pg_ctl`,
    [
      '-D',
      data,
      '-o',
      `-h '' -k ${socket} -c unix_socket_permissions=0700 -c io_method=worker`,
      '-l',
      join(directory, 'server.log'),
      '-w',
      'start',
    ],
    { env, encoding: 'utf8' },
  );
  if (pgCtl.status !== 0) {
    throw new Error(`pg_ctl failed: ${pgCtl.stderr}\n${pgCtl.stdout}`);
  }
  return {
    directory,
    socket,
    async stop() {
      spawnSync(
        `${PG_BIN}/pg_ctl`,
        ['-D', data, '-m', 'immediate', '-w', 'stop'],
        {
          env,
          encoding: 'utf8',
        },
      );
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function waitForReady(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.ok) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    await sleep(100);
  }
  throw new Error(`server did not become ready: ${last}`);
}

async function startServer(databaseUrl) {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const baseUrl = `http://127.0.0.1:${port}`;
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
        LOG_LEVEL: 'warn',
        SESSION_SECRET: randomBytes(48).toString('base64url'),
        SESSION_COOKIE_SECURE: 'false',
        APP_ORIGIN: baseUrl,
        TRUSTED_PROXIES: '',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  child.on('exit', (code) => {
    if (code)
      process.stderr.write(`[security] server exited ${code}: ${stderr}\n`);
  });
  await waitForReady(baseUrl);
  return {
    baseUrl,
    async stop() {
      child.kill('SIGTERM');
      await sleep(150);
    },
  };
}

async function fetchJson(
  baseUrl,
  method,
  path,
  { token, headers = {}, body } = {},
) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  const init = { method, headers: requestHeaders };
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    requestHeaders['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${path}`, init);
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    headers: response.headers,
    body: json,
    text,
  };
}

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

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
    parent_id: null,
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

async function insertIdea(client, idea) {
  const values = {
    id: idea.id,
    workspace_id: idea.workspaceId,
    project_id: idea.projectId,
    title: idea.title,
    description: idea.description ?? '',
    created_by_id: idea.createdById,
    version: 1,
    created_at: new Date(),
    updated_at: new Date(),
    converted_at: null,
    converted_by_id: null,
    trashed_at: null,
    trashed_by_id: null,
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.ideas (${keys.join(',')})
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
    version: 1,
    answer_revision: 0,
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.questions (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertNotification(client, notification) {
  const values = {
    id: notification.id,
    workspace_id: notification.workspaceId,
    project_id: notification.projectId,
    task_id: notification.taskId ?? null,
    task_version: notification.taskVersion ?? null,
    question_id: notification.questionId ?? null,
    question_version: notification.questionVersion ?? null,
    event: notification.event,
    actor_id: notification.actorId,
    recipient_id: notification.recipientId,
    locale: 'en',
    created_at: new Date(),
    read_at: null,
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.notifications (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertDelivery(client, delivery) {
  const values = {
    id: delivery.id,
    workspace_id: delivery.workspaceId,
    project_id: delivery.projectId,
    notification_id: delivery.notificationId,
    channel: delivery.channel,
    state: 'pending',
    locale: 'en',
    template_version: 1,
    created_at: new Date(),
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.notification_deliveries (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertSavedView(client, view) {
  const values = {
    id: view.id,
    workspace_id: view.workspaceId,
    principal_id: view.principalId,
    project_id: view.projectId,
    name: view.name,
    lifecycle: view.lifecycle ?? null,
    assignee: view.assignee ?? null,
    trashed: view.trashed ?? false,
    surface: view.surface ?? 'list',
    list_mode: view.listMode ?? 'tree',
    board_order: view.boardOrder ?? 'manual',
    version: 1,
    created_at: new Date(),
    updated_at: new Date(),
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.project_saved_views (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertLabel(client, label) {
  const values = {
    id: label.id,
    workspace_id: label.workspaceId,
    project_id: label.projectId,
    name: label.name,
    color: label.color ?? 'slate',
    description: label.description ?? '',
    version: 1,
    created_at: new Date(),
    updated_at: new Date(),
  };
  const keys = Object.keys(values);
  await client.query(
    `INSERT INTO public.project_labels (${keys.join(',')})
     VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
    keys.map((key) => values[key]),
  );
}

async function insertForeignWorkspace(client) {
  const workspaceId = uuid();
  const projectId = uuid();
  const ownerId = uuid();
  const agentPrincipalId = uuid();
  await client.query(
    `INSERT INTO public.workspaces (id, name) VALUES ($1,$2)`,
    [workspaceId, 'Security Foreign Workspace'],
  );
  await client.query(
    `INSERT INTO public.principals (id, workspace_id, kind, display_name, status)
     VALUES ($1,$2,'human',$3,'active')`,
    [ownerId, workspaceId, 'Security Foreign Owner'],
  );
  await client.query(
    `INSERT INTO public.memberships (workspace_id, principal_id, role) VALUES ($1,$2,'owner')`,
    [workspaceId, ownerId],
  );
  await client.query(
    `INSERT INTO public.preferences (workspace_id, principal_id, locale, timezone, theme)
     VALUES ($1,$2,'en','UTC','system')`,
    [workspaceId, ownerId],
  );
  await client.query(
    `INSERT INTO public.projects (id, workspace_id, name, description, objective, working_rules)
     VALUES ($1,$2,$3,'','','')`,
    [projectId, workspaceId, 'Security Foreign Project'],
  );
  await client.query(
    `INSERT INTO public.principals (id, workspace_id, kind, display_name, status)
     VALUES ($1,$2,'agent',$3,'active')`,
    [agentPrincipalId, workspaceId, 'Security Foreign Agent'],
  );
  await client.query(
    `INSERT INTO public.memberships (workspace_id, principal_id, role) VALUES ($1,$2,'member')`,
    [workspaceId, agentPrincipalId],
  );
  await client.query(
    `INSERT INTO public.preferences (workspace_id, principal_id, locale, timezone, theme)
     VALUES ($1,$2,'en','UTC','system')`,
    [workspaceId, agentPrincipalId],
  );
  const token = newToken();
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + 3_600_000);
  const account = await client.query(
    `INSERT INTO public.auth_accounts
       (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
     VALUES ($1,$2,'api_token',NULL,$3,1,'security-foreign',$4,NULL,$5)
     RETURNING id`,
    [workspaceId, agentPrincipalId, tokenHash, expiresAt, ownerId],
  );
  return {
    workspaceId,
    projectId,
    principalId: agentPrincipalId,
    token,
    tokenId: account.rows[0].id,
  };
}

// ---------------------------------------------------------------------------
// Route inventory
// ---------------------------------------------------------------------------

const OPERATIONS = Object.entries(JSON_API_ROUTE_POLICIES).map(
  ([key, policy]) => {
    const space = key.indexOf(' ');
    return {
      key,
      method: key.slice(0, space),
      path: key.slice(space + 1),
      policy,
    };
  },
);
const PUBLIC_OPERATIONS = OPERATIONS.filter(
  (operation) => operation.policy === 'public',
);
const PROTECTED_OPERATIONS = OPERATIONS.filter(
  (operation) => operation.policy !== 'public',
);

const PARAMS = {
  project_id: null,
  task_id: null,
  idea_id: null,
  question_id: null,
  notification_id: null,
  delivery_id: null,
  view_id: null,
  label_id: null,
  agent_id: null,
  invitation_id: null,
  principal_id: null,
  token_id: null,
  webhook_id: null,
  link_id: null,
  reference_id: null,
  decision_id: null,
  series_id: null,
  template_id: null,
  milestone_id: null,
  generation: null,
  channel: 'email',
};

function resolveUrl(path) {
  return path.replace(/:([a-z_]+)/g, (_, name) => {
    if (!(name in PARAMS))
      throw new Error(`unknown path parameter ${name} in ${path}`);
    return PARAMS[name];
  });
}

function errorCode(response) {
  return response.body?.error?.code ?? null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const postgres = await startPostgres();
  let database;
  let server;
  try {
    const databaseUrl = `postgresql://agent@localhost/postgres?host=${encodeURIComponent(postgres.socket)}`;
    database = createDatabase(databaseUrl);
    const migration = await runMigrations(database.pool, {
      appliedBy: 'p7.1-integration-check',
    });
    process.stdout.write(
      `[security] migrations: ${migration.applied} applied of ${migration.total}\n`,
    );

    const owner = await bootstrapOwner(database.pool, {
      workspaceName: 'Security Integration Workspace',
      ownerDisplayName: 'Security Owner',
    });
    const workspaceId = owner.workspaceId;

    const makeAgent = async (name, label, accesses) => {
      const token = newToken();
      const agent = await createAgentAccount(database.pool, {
        name,
        label,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      for (const access of accesses) {
        await setProjectAccess(database.pool, {
          projectId: access.projectId,
          principalId: agent.principalId,
          level: access.level,
          pullEnabled: access.pullEnabled,
        });
      }
      return { ...agent, token, tokenHash: sha256(token), workspaceId };
    };

    const client = await database.pool.connect();
    let projectA;
    let projectProbe;
    let foreign;
    try {
      projectA = { id: uuid(), workspaceId, name: 'Security Project A' };
      projectProbe = {
        id: uuid(),
        workspaceId,
        name: 'Security Probe Project',
      };
      for (const project of [projectA, projectProbe]) {
        await client.query(
          `INSERT INTO public.projects (id, workspace_id, name, description, objective, working_rules)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            project.id,
            project.workspaceId,
            project.name,
            'Security description',
            'Security objective',
            'Security working rules',
          ],
        );
      }
      foreign = await insertForeignWorkspace(client);
    } finally {
      client.release();
    }

    const writer = await makeAgent('Security Writer', 'security-writer', [
      { projectId: projectA.id, level: 'write', pullEnabled: true },
      { projectId: projectProbe.id, level: 'write', pullEnabled: true },
    ]);
    const reader = await makeAgent('Security Reader', 'security-reader', [
      { projectId: projectA.id, level: 'read', pullEnabled: false },
    ]);
    const outsider = await makeAgent(
      'Security Outsider',
      'security-outsider',
      [],
    );
    const matrixAgent = await makeAgent('Security Matrix', 'security-matrix', [
      { projectId: projectProbe.id, level: 'write', pullEnabled: true },
    ]);

    const stateAgents = {};
    for (const state of ['revoked', 'expired', 'disabled']) {
      stateAgents[state] = await makeAgent(
        `Security ${state}`,
        `security-${state}`,
        [{ projectId: projectA.id, level: 'write', pullEnabled: true }],
      );
    }

    const actorOf = (agent) => ({
      principalId: agent.principalId,
      workspaceId: agent.workspaceId,
      proof: {
        kind: 'api_token',
        tokenId: agent.tokenId,
        tokenHash: agent.tokenHash,
      },
    });

    const setState = async (state) => {
      const agent = stateAgents[state];
      if (state === 'revoked') {
        await revokeAgentToken(database.pool, agent.tokenId);
      } else if (state === 'expired') {
        await database.pool.query(
          `UPDATE public.auth_accounts SET expires_at = now() - interval '1 minute' WHERE id = $1`,
          [agent.tokenId],
        );
      } else if (state === 'disabled') {
        await database.pool.query(
          `UPDATE public.principals SET status = 'disabled' WHERE id = $1`,
          [agent.principalId],
        );
      }
    };
    const resetState = async (state) => {
      const agent = stateAgents[state];
      await database.pool.query(
        `UPDATE public.auth_accounts SET revoked_at = NULL, expires_at = now() + interval '1 hour' WHERE id = $1`,
        [agent.tokenId],
      );
      await database.pool.query(
        `UPDATE public.principals SET status = 'active' WHERE id = $1`,
        [agent.principalId],
      );
    };

    // --- Fixtures in project A (authorised behaviour + foreign denial) ---
    const taskA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      number: 1,
      title: 'Security authorised task',
      createdById: writer.principalId,
      pullEnabled: true,
    };
    const ideaA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      title: 'Security authorised idea',
      createdById: writer.principalId,
    };
    const questionA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      taskId: taskA.id,
      requesterId: writer.principalId,
      addresseeId: writer.principalId,
      text: 'Security authorised question',
    };
    const notificationA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      taskId: taskA.id,
      taskVersion: 1,
      event: 'task_assigned',
      actorId: owner.ownerId,
      recipientId: writer.principalId,
    };
    const deliveryA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      notificationId: notificationA.id,
      channel: 'email',
    };
    const viewA = {
      id: uuid(),
      workspaceId,
      principalId: writer.principalId,
      projectId: projectA.id,
      name: 'Security writer view',
    };
    const labelA = {
      id: uuid(),
      workspaceId,
      projectId: projectA.id,
      name: 'Security label A',
    };

    // --- Fixtures in the probe project (valid-credential sweep isolation) ---
    const taskProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      number: 1,
      title: 'Security probe task',
      createdById: matrixAgent.principalId,
      pullEnabled: true,
    };
    const ideaProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      title: 'Security probe idea',
      createdById: matrixAgent.principalId,
    };
    const questionProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      taskId: taskProbe.id,
      requesterId: matrixAgent.principalId,
      addresseeId: matrixAgent.principalId,
      text: 'Security probe question',
    };
    const notificationProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      taskId: taskProbe.id,
      taskVersion: 1,
      event: 'task_assigned',
      actorId: writer.principalId,
      recipientId: matrixAgent.principalId,
    };
    const deliveryProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      notificationId: notificationProbe.id,
      channel: 'email',
    };
    const viewProbe = {
      id: uuid(),
      workspaceId,
      principalId: matrixAgent.principalId,
      projectId: projectProbe.id,
      name: 'Security probe view',
    };
    const labelProbe = {
      id: uuid(),
      workspaceId,
      projectId: projectProbe.id,
      name: 'Security probe label',
    };

    const fixtureClient = await database.pool.connect();
    try {
      await insertTask(fixtureClient, taskA);
      await insertTask(fixtureClient, taskProbe);
      await insertIdea(fixtureClient, ideaA);
      await insertIdea(fixtureClient, ideaProbe);
      await insertQuestion(fixtureClient, questionA);
      await insertQuestion(fixtureClient, questionProbe);
      await insertNotification(fixtureClient, notificationA);
      await insertNotification(fixtureClient, notificationProbe);
      await insertDelivery(fixtureClient, deliveryA);
      await insertDelivery(fixtureClient, deliveryProbe);
      await insertSavedView(fixtureClient, viewA);
      await insertSavedView(fixtureClient, viewProbe);
      await insertLabel(fixtureClient, labelA);
      await insertLabel(fixtureClient, labelProbe);
    } finally {
      fixtureClient.release();
    }

    // Probe ids are used for the broad sweeps so authorised side effects stay
    // inside the disposable probe project.
    PARAMS.project_id = projectProbe.id;
    PARAMS.task_id = taskProbe.id;
    PARAMS.idea_id = ideaProbe.id;
    PARAMS.question_id = questionProbe.id;
    PARAMS.notification_id = notificationProbe.id;
    PARAMS.delivery_id = deliveryProbe.id;
    PARAMS.view_id = viewProbe.id;
    PARAMS.label_id = labelProbe.id;
    PARAMS.agent_id = matrixAgent.principalId;
    PARAMS.invitation_id = uuid();
    PARAMS.principal_id = uuid();
    PARAMS.token_id = matrixAgent.tokenId;
    PARAMS.webhook_id = uuid();
    PARAMS.link_id = uuid();
    PARAMS.reference_id = uuid();
    PARAMS.series_id = uuid();
    PARAMS.template_id = uuid();
    PARAMS.milestone_id = uuid();
    PARAMS.generation = uuid();

    server = await startServer(databaseUrl);
    const base = server.baseUrl;
    process.stdout.write(
      `[security] server ready at ${base}; ${OPERATIONS.length} operations (${PUBLIC_OPERATIONS.length} public, ${PROTECTED_OPERATIONS.length} protected)\n`,
    );

    // Decision fixtures are created through the ordinary authorized HTTP surface
    // so the route matrix resolves real decision ids in both the probe project
    // (broad sweeps) and the scoped project (foreign / no-access denial).
    const probeDecisionResponse = await fetchJson(
      base,
      'POST',
      `/api/v1/projects/${projectProbe.id}/decisions`,
      {
        token: matrixAgent.token,
        headers: { 'idempotency-key': uuid() },
        body: {
          title: 'Security probe decision',
          body: 'Security probe decision body',
        },
      },
    );
    check('matrix agent creates a probe decision', () => {
      assert.equal(probeDecisionResponse.status, 201);
      assert.ok(probeDecisionResponse.body?.decision?.id);
    });
    const scopeDecisionResponse = await fetchJson(
      base,
      'POST',
      `/api/v1/projects/${projectA.id}/decisions`,
      {
        token: writer.token,
        headers: { 'idempotency-key': uuid() },
        body: {
          title: 'Security scoped decision',
          body: 'Security scoped decision body',
        },
      },
    );
    check('writer creates a scoped decision', () => {
      assert.equal(scopeDecisionResponse.status, 201);
      assert.ok(scopeDecisionResponse.body?.decision?.id);
    });
    PARAMS.decision_id = probeDecisionResponse.body.decision.id;

    // -----------------------------------------------------------------------
    // Phase 1: credential state x route matrix
    // -----------------------------------------------------------------------
    phase('credential state x route matrix');
    for (const state of ['revoked', 'expired', 'disabled']) {
      await setState(state);
      let denied = 0;
      for (const operation of PROTECTED_OPERATIONS) {
        const response = await fetchJson(
          base,
          operation.method,
          resolveUrl(operation.path),
          {
            token: stateAgents[state].token,
            body: {},
          },
        );
        if (
          response.status === 401 &&
          errorCode(response) === 'unauthenticated'
        ) {
          denied += 1;
        } else {
          fail(
            `${state} credential on ${operation.key}`,
            `status ${response.status} code ${errorCode(response)}`,
          );
        }
      }
      await resetState(state);
      check(
        `${state} credential denied on all ${PROTECTED_OPERATIONS.length} protected operations`,
        () => {
          assert.equal(denied, PROTECTED_OPERATIONS.length);
        },
      );
    }

    for (const [label, headers] of [
      ['malformed bearer', { authorization: 'Bearer not-a-token' }],
      ['wrong scheme', { authorization: 'Basic Zm9vOmJhcg==' }],
      ['absent credential', {}],
    ]) {
      let denied = 0;
      for (const operation of PROTECTED_OPERATIONS) {
        const response = await fetchJson(
          base,
          operation.method,
          resolveUrl(operation.path),
          {
            headers,
            body: {},
          },
        );
        if (
          response.status === 401 &&
          errorCode(response) === 'unauthenticated'
        )
          denied += 1;
        else
          fail(
            `${label} on ${operation.key}`,
            `status ${response.status} code ${errorCode(response)}`,
          );
      }
      check(
        `${label} denied on all ${PROTECTED_OPERATIONS.length} protected operations`,
        () => {
          assert.equal(denied, PROTECTED_OPERATIONS.length);
        },
      );
    }

    // Public operations must stay reachable without credentials.
    for (const operation of PUBLIC_OPERATIONS) {
      const response = await fetchJson(
        base,
        operation.method,
        resolveUrl(operation.path),
        { body: {} },
      );
      check(`public ${operation.key} reachable without credentials`, () => {
        assert.notEqual(response.status, 401);
      });
    }

    // A valid credential must not be denied by the auth boundary itself.
    let reachable = 0;
    for (const operation of PROTECTED_OPERATIONS) {
      const response = await fetchJson(
        base,
        operation.method,
        resolveUrl(operation.path),
        {
          token: matrixAgent.token,
          body: {},
        },
      );
      if (response.status !== 401) reachable += 1;
      else
        fail(
          `valid credential on ${operation.key}`,
          `status 401 code ${errorCode(response)}`,
        );
    }
    check(
      `valid credential not denied on all ${PROTECTED_OPERATIONS.length} protected operations`,
      () => {
        assert.equal(reachable, PROTECTED_OPERATIONS.length);
      },
    );

    // -----------------------------------------------------------------------
    // Phase 2: foreign / no-access denial on scoped operations
    // -----------------------------------------------------------------------
    await database.pool.query('DELETE FROM public.auth_rate_limits');
    phase('foreign and no-access denial');
    PARAMS.project_id = projectA.id;
    PARAMS.task_id = taskA.id;
    PARAMS.idea_id = ideaA.id;
    PARAMS.question_id = questionA.id;
    PARAMS.notification_id = notificationA.id;
    PARAMS.delivery_id = deliveryA.id;
    PARAMS.view_id = viewA.id;
    PARAMS.label_id = labelA.id;
    PARAMS.link_id = uuid();
    PARAMS.reference_id = uuid();
    PARAMS.series_id = uuid();
    PARAMS.template_id = uuid();
    PARAMS.milestone_id = uuid();
    PARAMS.generation = uuid();
    PARAMS.decision_id = scopeDecisionResponse.body.decision.id;

    const isDomainResourceScope = (operation) =>
      /^(project|task|idea|question):/.test(operation.policy) &&
      /:(project_id|task_id|idea_id|question_id)/.test(operation.path);
    const scopedOperations = OPERATIONS.filter(isDomainResourceScope);

    // Every scoped operation is probed with both synthetic principals, which is
    // more requests than one agent token may spend in a single window. The
    // fixture therefore resets its own disposable bucket between batches instead
    // of relaxing the policy, skipping an operation or altering a denial.
    const agentBudget = AUTH_LIMITS.agentTokenMax;
    const batches = (items, size) => {
      const chunks = [];
      for (let index = 0; index < items.length; index += size)
        chunks.push(items.slice(index, index + size));
      return chunks;
    };

    for (const [label, token] of [
      ['outsider', outsider.token],
      ['foreign', foreign.token],
    ]) {
      let denied = 0;
      for (const batch of batches(scopedOperations, agentBudget)) {
        await database.pool.query('DELETE FROM public.auth_rate_limits');
        for (const operation of batch) {
          const response = await fetchJson(
            base,
            operation.method,
            resolveUrl(operation.path),
            {
              token,
              body: {},
            },
          );
          if (response.status === 404 && errorCode(response) === 'not_found')
            denied += 1;
          else
            fail(
              `${label} on ${operation.key}`,
              `status ${response.status} code ${errorCode(response)}`,
            );
        }
      }
      check(
        `${label} principal denied with 404 on all ${scopedOperations.length} scoped operations`,
        () => {
          assert.equal(denied, scopedOperations.length);
        },
      );
    }

    const unscopedOperations = OPERATIONS.filter(
      (operation) =>
        !isDomainResourceScope(operation) && operation.policy !== 'public',
    );

    // The scoped probes above already spent this token's window.
    await database.pool.query('DELETE FROM public.auth_rate_limits');

    for (const [label, token] of [
      ['outsider', outsider.token],
      ['foreign', foreign.token],
    ]) {
      let allowed = 0;
      for (const operation of unscopedOperations) {
        const response = await fetchJson(
          base,
          operation.method,
          resolveUrl(operation.path),
          {
            token,
            body: {},
          },
        );
        if (response.status !== 401) allowed += 1;
        else
          fail(
            `${label} on unscoped ${operation.key}`,
            `status 401 code ${errorCode(response)}`,
          );
      }
      check(
        `${label} principal not authentication-denied on unscoped operations`,
        () => {
          assert.equal(allowed, unscopedOperations.length);
        },
      );
    }

    // -----------------------------------------------------------------------
    // Phase 3: authorised ordinary behaviour (proves the matrix is not vacuous)
    // -----------------------------------------------------------------------
    await database.pool.query('DELETE FROM public.auth_rate_limits');
    phase('authorised ordinary behaviour');

    // Cross-workspace isolation: foreign search/projects must not leak project A.
    const foreignSearch = await fetchJson(
      base,
      'GET',
      '/api/v1/search?q=Security',
      { token: foreign.token },
    );
    check('foreign search does not leak the other workspace project', () => {
      assert.equal(foreignSearch.status, 200);
      assert.equal(foreignSearch.text.includes(projectA.id), false);
      assert.equal(foreignSearch.text.includes(projectA.name), false);
    });
    const foreignProjects = await fetchJson(base, 'GET', '/api/v1/projects', {
      token: foreign.token,
    });
    check(
      'foreign project list does not include the other workspace project',
      () => {
        assert.equal(foreignProjects.status, 200);
        const ids =
          (foreignProjects.body?.items ?? foreignProjects.body ?? []).map?.(
            (item) => item.id,
          ) ?? [];
        assert.equal(ids.includes(projectA.id), false);
      },
    );

    const contextA = await fetchJson(
      base,
      'GET',
      `/api/v1/projects/${projectA.id}/context`,
      { token: writer.token },
    );
    check('writer can read project context', () => {
      assert.equal(contextA.status, 200);
      assert.equal(contextA.text.includes(taskA.id), true);
    });
    const taskRead = await fetchJson(base, 'GET', `/api/v1/tasks/${taskA.id}`, {
      token: writer.token,
    });
    check('writer can read task detail', () => {
      assert.equal(taskRead.status, 200);
      assert.equal(taskRead.body?.id, taskA.id);
    });
    const readerContext = await fetchJson(
      base,
      'GET',
      `/api/v1/projects/${projectA.id}/context`,
      { token: reader.token },
    );
    check('reader can read project context', () => {
      assert.equal(readerContext.status, 200);
    });
    const writerSearch = await fetchJson(
      base,
      'GET',
      '/api/v1/search?q=Security%20authorised%20task',
      { token: writer.token },
    );
    check('writer search returns the matching task', () => {
      assert.equal(writerSearch.status, 200);
      assert.equal(writerSearch.text.includes(taskA.id), true);
    });
    const outsiderContext = await fetchJson(
      base,
      'GET',
      `/api/v1/projects/${projectA.id}/context`,
      { token: outsider.token },
    );
    check('outsider cannot read project context', () => {
      assert.equal(outsiderContext.status, 404);
    });
    const foreignContext = await fetchJson(
      base,
      'GET',
      `/api/v1/projects/${projectA.id}/context`,
      { token: foreign.token },
    );
    check('foreign principal cannot read project context', () => {
      assert.equal(foreignContext.status, 404);
    });
    const ideaRead = await fetchJson(base, 'GET', `/api/v1/ideas/${ideaA.id}`, {
      token: writer.token,
    });
    check('writer can read idea detail', () => {
      assert.equal(ideaRead.status, 200);
    });
    const questionRead = await fetchJson(
      base,
      'GET',
      `/api/v1/questions/${questionA.id}`,
      { token: writer.token },
    );
    check('writer can read question detail', () => {
      assert.equal(questionRead.status, 200);
    });
    const inbox = await fetchJson(
      base,
      'GET',
      `/api/v1/projects/${projectA.id}/inbox-preview`,
      { token: writer.token },
    );
    check('inbox preview is owner-only (writer gets 403)', () => {
      assert.equal(inbox.status, 403);
      assert.equal(errorCode(inbox), 'forbidden');
    });

    // -----------------------------------------------------------------------
    // Phase 4: domain-layer credential fence
    // -----------------------------------------------------------------------
    phase('domain credential fence');
    for (const state of ['revoked', 'expired', 'disabled']) {
      await setState(state);
      await checkAsync(
        `${state} actor proof rejected by domain fence`,
        async () => {
          await assert.rejects(
            getProjectContext(
              database.pool,
              actorOf(stateAgents[state]),
              projectA.id,
              { limit: 1 },
            ),
            (error) =>
              error instanceof DomainError && error.code === 'unauthenticated',
          );
        },
      );
      await resetState(state);
    }
    await checkAsync('valid actor proof passes the domain fence', async () => {
      const context = await getProjectContext(
        database.pool,
        actorOf(writer),
        projectA.id,
        { limit: 1 },
      );
      assert.ok(context);
    });

    // -----------------------------------------------------------------------
    // Phase 5: concurrency regressions
    // -----------------------------------------------------------------------
    await database.pool.query('DELETE FROM public.auth_rate_limits');
    phase('concurrency regressions');
    const claimClient = await database.pool.connect();
    let raceTask;
    let pauseTask;
    try {
      raceTask = {
        id: uuid(),
        workspaceId,
        projectId: projectA.id,
        number: 2,
        title: 'Security concurrent claim task',
        createdById: writer.principalId,
        pullEnabled: true,
      };
      pauseTask = {
        id: uuid(),
        workspaceId,
        projectId: projectA.id,
        number: 3,
        title: 'Security pause race task',
        createdById: writer.principalId,
        pullEnabled: true,
      };
      await insertTask(claimClient, raceTask);
      await insertTask(claimClient, pauseTask);
    } finally {
      claimClient.release();
    }

    // 5a. Concurrent claim: exactly one winner.
    const claimAttempts = Array.from({ length: 8 }, () =>
      fetchJson(base, 'POST', `/api/v1/tasks/${raceTask.id}/claim`, {
        token: writer.token,
        headers: { 'if-match': '"1"', 'idempotency-key': uuid() },
        body: {},
      }),
    );
    const claimResults = await Promise.all(claimAttempts);
    const winners = claimResults.filter((result) => result.status === 200);
    const losers = claimResults.filter((result) => result.status === 409);
    check('concurrent claim has exactly one winner and 409 losers', () => {
      assert.equal(winners.length, 1);
      assert.equal(losers.length, 7);
      for (const loser of losers) {
        assert.ok(
          ['conflict_existing_claim', 'conflict_stale_version'].includes(
            errorCode(loser),
          ),
          `unexpected loser code ${errorCode(loser)}`,
        );
      }
    });
    const generation1 = winners[0]?.body?.active_claim?.generation;
    check('claim response exposes the active claim generation', () => {
      assert.ok(generation1);
    });
    const activeClaims = await database.pool.query(
      `SELECT generation FROM public.claims WHERE workspace_id=$1 AND task_id=$2 AND state='active'`,
      [workspaceId, raceTask.id],
    );
    check('exactly one active claim row remains after the race', () => {
      assert.equal(activeClaims.rowCount, 1);
      assert.equal(activeClaims.rows[0].generation, generation1);
    });

    // Release, re-claim, then fence the stale generation.
    const release1 = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${raceTask.id}/release`,
      {
        token: writer.token,
        headers: { 'if-match': '"2"', 'idempotency-key': uuid() },
        body: { generation: generation1 },
      },
    );
    check('release with the current generation succeeds', () => {
      assert.equal(release1.status, 200);
    });
    const reclaim = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${raceTask.id}/claim`,
      {
        token: writer.token,
        headers: { 'if-match': '"3"', 'idempotency-key': uuid() },
        body: {},
      },
    );
    const generation2 = reclaim.body?.active_claim?.generation;
    check('re-claim issues a fresh generation', () => {
      assert.equal(reclaim.status, 200);
      assert.ok(generation2);
      assert.notEqual(generation2, generation1);
    });
    const staleRelease = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${raceTask.id}/release`,
      {
        token: writer.token,
        headers: { 'if-match': '"3"', 'idempotency-key': uuid() },
        body: { generation: generation1 },
      },
    );
    check('stale claim generation cannot release', () => {
      assert.equal(staleRelease.status, 409);
      assert.equal(errorCode(staleRelease), 'claim_invalid_generation');
    });
    const staleComplete = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${raceTask.id}/complete`,
      {
        token: writer.token,
        headers: { 'if-match': '"3"', 'idempotency-key': uuid() },
        body: { mode: 'claimed', generation: generation1, result: '' },
      },
    );
    check('stale claim generation cannot complete', () => {
      assert.equal(staleComplete.status, 409);
      assert.equal(errorCode(staleComplete), 'claim_invalid_generation');
    });
    const release2 = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${raceTask.id}/release`,
      {
        token: writer.token,
        headers: {
          'if-match': `"${reclaim.body?.version}"`,
          'idempotency-key': uuid(),
        },
        body: { generation: generation2 },
      },
    );
    check('current generation can release after stale attempts', () => {
      assert.equal(release2.status, 200);
    });

    // 5b. Pause vs claim race: no partial state, no 5xx.
    const projectVersion = (
      await database.pool.query(
        `SELECT version FROM public.projects WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, projectA.id],
      )
    ).rows[0].version;
    const [pauseResult, raceClaim] = await Promise.all([
      fetchJson(base, 'POST', `/api/v1/projects/${projectA.id}/pause`, {
        token: writer.token,
        headers: { 'if-match': `"${projectVersion}"` },
        body: {},
      }),
      fetchJson(base, 'POST', `/api/v1/tasks/${pauseTask.id}/claim`, {
        token: writer.token,
        headers: { 'if-match': '"1"', 'idempotency-key': uuid() },
        body: {},
      }),
    ]);
    check('pause vs claim race returns no server error', () => {
      assert.ok(pauseResult.status < 500, `pause status ${pauseResult.status}`);
      assert.ok(raceClaim.status < 500, `claim status ${raceClaim.status}`);
    });
    check('pause wins or claim is rejected as project_paused', () => {
      assert.equal(pauseResult.status, 200);
      assert.ok(
        raceClaim.status === 200 ||
          (raceClaim.status === 409 &&
            errorCode(raceClaim) === 'project_paused'),
        `unexpected claim status ${raceClaim.status} code ${errorCode(raceClaim)}`,
      );
    });
    const afterRace = await database.pool.query(
      `SELECT status FROM public.projects WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, projectA.id],
    );
    const pausedClaims = await database.pool.query(
      `SELECT 1 FROM public.claims WHERE workspace_id=$1 AND task_id=$2 AND state='active'`,
      [workspaceId, pauseTask.id],
    );
    check(
      'pause/claim race leaves a consistent project and claim state',
      () => {
        assert.equal(afterRace.rows[0].status, 'paused');
        if (raceClaim.status === 200) assert.equal(pausedClaims.rowCount, 1);
        else assert.equal(pausedClaims.rowCount, 0);
      },
    );
    const resume = await fetchJson(
      base,
      'POST',
      `/api/v1/projects/${projectA.id}/resume`,
      {
        token: writer.token,
        headers: { 'if-match': `"${projectVersion + 1}"` },
        body: {},
      },
    );
    check('project resumes after the race', () => {
      assert.equal(resume.status, 200);
    });
    await fetchJson(base, 'POST', `/api/v1/tasks/${pauseTask.id}/claim`, {
      token: writer.token,
      headers: { 'if-match': '"1"', 'idempotency-key': uuid() },
      body: {},
    });
    // The project is active again, so this claim succeeds; the point is that
    // a paused project rejects claims deterministically.
    const pauseAgain = await fetchJson(
      base,
      'POST',
      `/api/v1/projects/${projectA.id}/pause`,
      {
        token: writer.token,
        headers: { 'if-match': `"${projectVersion + 2}"` },
        body: {},
      },
    );
    const claimWhilePaused = await fetchJson(
      base,
      'POST',
      `/api/v1/tasks/${pauseTask.id}/claim`,
      {
        token: writer.token,
        headers: { 'if-match': '"1"', 'idempotency-key': uuid() },
        body: {},
      },
    );
    check('paused project rejects claim with project_paused', () => {
      assert.equal(pauseAgain.status, 200);
      assert.equal(claimWhilePaused.status, 409);
      assert.equal(errorCode(claimWhilePaused), 'project_paused');
    });
    const resumeAgain = await fetchJson(
      base,
      'POST',
      `/api/v1/projects/${projectA.id}/resume`,
      {
        token: writer.token,
        headers: { 'if-match': `"${projectVersion + 3}"` },
        body: {},
      },
    );
    check('project resumes for the remaining checks', () => {
      assert.equal(resumeAgain.status, 200);
    });

    // 5c. Idempotency: replay, conflict and concurrent same-key.
    // Direct fixture inserts bypass the API counter, so resynchronise it
    // before exercising API-created tasks on the same project.
    await database.pool.query(
      `UPDATE public.projects SET next_task_number = (
         SELECT COALESCE(MAX(number), 0) + 1 FROM public.tasks
         WHERE workspace_id=$1 AND project_id=$2
       ) WHERE id=$2`,
      [workspaceId, projectA.id],
    );
    const idemKey = uuid();
    const idemBody = {
      project_id: projectA.id,
      title: 'Security idempotent task',
    };
    const firstCreate = await fetchJson(base, 'POST', '/api/v1/tasks', {
      token: writer.token,
      headers: { 'idempotency-key': idemKey },
      body: idemBody,
    });
    const replayCreate = await fetchJson(base, 'POST', '/api/v1/tasks', {
      token: writer.token,
      headers: { 'idempotency-key': idemKey },
      body: idemBody,
    });
    check('idempotent task creation replays the same id', () => {
      assert.equal(firstCreate.status, 201);
      assert.equal(replayCreate.status, 201);
      assert.equal(replayCreate.body?.id, firstCreate.body?.id);
      assert.equal(replayCreate.headers.get('idempotency-replayed'), 'true');
    });
    const conflictCreate = await fetchJson(base, 'POST', '/api/v1/tasks', {
      token: writer.token,
      headers: { 'idempotency-key': idemKey },
      body: { project_id: projectA.id, title: 'Security different body' },
    });
    check('same idempotency key with a different body conflicts', () => {
      assert.equal(conflictCreate.status, 409);
      assert.equal(errorCode(conflictCreate), 'idempotency_conflict');
    });
    const concurrentKey = uuid();
    const concurrentBody = {
      project_id: projectA.id,
      title: 'Security concurrent idempotent task',
    };
    const concurrentCreates = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetchJson(base, 'POST', '/api/v1/tasks', {
          token: writer.token,
          headers: { 'idempotency-key': concurrentKey },
          body: concurrentBody,
        }),
      ),
    );
    const created = concurrentCreates.filter(
      (result) => result.headers.get('idempotency-replayed') !== 'true',
    );
    const replayed = concurrentCreates.filter(
      (result) => result.headers.get('idempotency-replayed') === 'true',
    );
    check('concurrent same-key creation yields one create and replays', () => {
      assert.equal(created.length, 1);
      assert.equal(created[0]?.status, 201);
      assert.equal(replayed.length, 3);
      const ids = new Set(concurrentCreates.map((result) => result.body?.id));
      assert.equal(ids.size, 1);
    });
    const idemRows = await database.pool.query(
      `SELECT id FROM public.tasks WHERE workspace_id=$1 AND project_id=$2 AND title=$3`,
      [workspaceId, projectA.id, 'Security concurrent idempotent task'],
    );
    check('concurrent same-key creation stores exactly one task row', () => {
      assert.equal(idemRows.rowCount, 1);
    });

    // -----------------------------------------------------------------------
    phase('summary');
    process.stdout.write(
      `[security] passed: ${passed}, failed: ${failures.length}\n`,
    );
    if (failures.length > 0) {
      for (const failure of failures)
        process.stdout.write(`[security] failure: ${failure}\n`);
      throw new Error(`${failures.length} Security check(s) failed`);
    }
  } finally {
    if (server) await server.stop();
    if (database) await database.close();
    await postgres.stop();
  }
}

main().catch((error) => {
  process.stderr.write(`[security] fatal: ${error?.stack ?? error}\n`);
  process.exit(1);
});
