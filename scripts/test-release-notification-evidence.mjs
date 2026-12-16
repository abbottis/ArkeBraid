#!/usr/bin/env node
/* global location */
// Narrow P7.4 evidence regression for AC-15 and AC-16.
//
// AC-15: answers must not trigger automatic agent execution or an outgoing
// agent webhook. The answer is performed by a synthetic agent through the
// supported bearer-token API. The harness records every outbound fetch and
// every child process started during the answer, then inspects the durable
// rows. The notification delivery is created in the pending state only; the
// human outbox is left intact for its separate process.
//
// AC-16: the link is the real output of the supported notification template
// for the captured delivery payload. The same generated link is opened by an
// anonymous visitor, the authorised human, and an authenticated human without
// project access in a fresh Chromium context.
//
// The script uses a disposable local PostgreSQL instance and synthetic
// objects only. It does not contact providers, production or another worktree.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Release-notification evidence requires an explicit disposable database guard.',
  );

const root = fileURLToPath(new URL('..', import.meta.url));
const distWeb = join(root, 'apps/web/dist');
const migrationsDirectory = fileURLToPath(
  new URL('../packages/db/migrations/', import.meta.url),
);
const PG_ROOT =
  process.env.ARKEBRAID_TEST_PG_ROOT ??
  `${process.env.HOME}/.local/state/arkebraid/pg-tools`;
const PG_BIN = join(PG_ROOT, 'usr/lib/postgresql/18/bin');
const PG_LIB = join(PG_ROOT, 'usr/lib/x86_64-linux-gnu');
const PG_SHARE = join(PG_ROOT, 'usr/share/postgresql/18');

const chromiumLibPath = process.env.CHROMIUM_LIB_PATH;
if (chromiumLibPath && existsSync(chromiumLibPath)) {
  process.env.LD_LIBRARY_PATH = `${chromiumLibPath}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
}

const PROJECT_NAME = 'AC-15/AC-16 evidence project';
const QUESTION_TEXT =
  'Which protected notification link should be regression covered?';
const ANSWER_TEXT =
  'The generated link requires login and exposes no scoped content without access.';
const EMAIL_DESTINATION = 'ac15-owner@example.test';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

function run(label, args) {
  const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0)
    throw new Error(`${label} failed (exit ${result.status})`);
}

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
  const dir = await mkdtemp(
    join(tmpdir(), 'arkebraid-release-notification-evidence.'),
  );
  const socket = join(dir, 'socket');
  const data = join(dir, 'data');
  const env = pgEnv();
  const port = await freePort();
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
      { env, encoding: 'utf8' },
    );
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

class ApiSession {
  constructor(origin) {
    this.origin = origin;
    this.cookie = '';
    this.csrfToken = null;
  }

  store(response) {
    for (const entry of response.headers.getSetCookie()) {
      const pair = entry.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator > 0 && pair.slice(0, separator) === 'arkebraid-session')
        this.cookie = pair;
    }
  }

  async csrf() {
    if (this.csrfToken === null) {
      const response = await fetch(`${this.origin}/api/v1/auth/csrf`, {
        headers: this.cookie ? { cookie: this.cookie } : {},
      });
      this.store(response);
      this.csrfToken = (await response.json()).csrf_token;
    }
    return this.csrfToken;
  }

  async login(loginName, password) {
    const token = await this.csrf();
    const response = await fetch(`${this.origin}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': token,
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: JSON.stringify({ login: loginName, password }),
    });
    this.store(response);
    const text = await response.text();
    if (!response.ok) throw new Error(`login failed (${response.status})`);
    const json = JSON.parse(text);
    this.csrfToken = json.csrf_token;
    return json;
  }

  async request(method, path, options = {}) {
    const { body, csrf = false, ifMatch, authorization } = options;
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    if (csrf) headers['x-csrf-token'] = await this.csrf();
    if (ifMatch !== undefined) headers['if-match'] = ifMatch;
    if (authorization !== undefined) headers.authorization = authorization;
    if (method !== 'GET') headers['idempotency-key'] = randomUUID();
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    this.store(response);
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }
}

function childPids() {
  const result = spawnSync(
    'ps',
    ['--ppid', String(process.pid), '-o', 'pid='],
    { encoding: 'utf8' },
  );
  if (result.status !== 0)
    throw new Error(`could not inspect child processes: ${result.stderr}`);
  const pids = new Set(
    result.stdout
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean),
  );
  // The ps process is itself a child while it enumerates; exclude it.
  pids.delete(String(result.pid));
  return pids;
}

try {
  run('contracts build', ['--filter', '@arkebraid/contracts', 'build']);
  run('i18n build', ['--filter', '@arkebraid/i18n', 'build']);
  run('db build', ['--filter', '@arkebraid/db', 'build']);
  run('domain build', ['--filter', '@arkebraid/domain', 'build']);
  run('server build', ['--filter', '@arkebraid/server', 'build']);
  run('worker build', ['--filter', '@arkebraid/worker', 'build']);
  run('web build', ['--filter', '@arkebraid/web', 'build']);

  const postgres = await startPostgres();
  let app;
  let browser;
  try {
    process.env.DATABASE_URL = postgres.url;
    const db = await import('../packages/db/dist/index.js');
    const domain = await import('../packages/domain/dist/index.js');
    const credentials = await import('../apps/server/dist/auth/credentials.js');
    const { buildApp } = await import('../apps/server/dist/app.js');
    const { loadAuthConfig } =
      await import('../apps/server/dist/auth/config.js');
    const { hashPassword } =
      await import('../apps/server/dist/auth/password.js');
    const { renderNotificationEmail, buildProtectedNotificationLink } =
      await import('../apps/worker/dist/email-templates.js');
    const { pool } = db.createDatabase(postgres.url);
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const config = loadAuthConfig({
      NODE_ENV: 'test',
      SESSION_SECRET: randomBytes(48).toString('base64url'),
      SESSION_COOKIE_SECURE: 'false',
      APP_ORIGIN: origin,
      TRUSTED_PROXIES: '',
      DATABASE_URL: postgres.url,
    });
    app = buildApp({
      logger: false,
      auth: { pool, config },
      web: { root: distWeb },
      database: db.createDatabase(postgres.url),
    });
    await app.listen({ host: '127.0.0.1', port });

    await db.runMigrations(pool, {
      migrationsDirectory,
      appliedBy: 'release-notification-evidence',
    });
    await db.bootstrapOwner(pool, {
      workspaceName: 'Release notification evidence workspace',
      ownerDisplayName: 'Release notification evidence owner',
    });
    const ownerLogin = `ac15-owner-${randomBytes(8).toString('hex')}@example.test`;
    const ownerPassword = randomBytes(32).toString('base64url');
    await credentials.provisionOwnerCredentials(pool, {
      login: ownerLogin,
      password: ownerPassword,
    });

    const owner = new ApiSession(origin);
    await owner.login(ownerLogin, ownerPassword);
    const ownerMe = (await owner.request('GET', '/api/v1/me')).json.principal;
    const ownerWorkspace = ownerMe.workspace_id;

    // Human inbox obligation: enable and locally attest the email binding.
    const preference = await owner.request(
      'PATCH',
      '/api/v1/notification-preferences/email',
      { body: { enabled: true }, csrf: true, ifMatch: '"0"' },
    );
    if (preference.status !== 200)
      throw new Error(`notification preference failed: ${preference.text}`);
    const attestation = await domain.attestNotificationBinding(
      pool,
      ownerWorkspace,
      'email',
      EMAIL_DESTINATION,
    );
    check(
      'human email inbox binding is locally attested',
      attestation === true,
    );

    const projectResponse = await owner.request('POST', '/api/v1/projects', {
      body: { name: PROJECT_NAME },
      csrf: true,
    });
    if (projectResponse.status !== 201)
      throw new Error(`project creation failed: ${projectResponse.text}`);
    const project = projectResponse.json;

    const agent = await credentials.createAgentCredentials(pool, {
      name: 'AC-15 answer agent',
      label: 'AC-15 evidence',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await pool.query(
      `INSERT INTO public.project_access
        (workspace_id, project_id, principal_id, level, role, pull_enabled)
       VALUES ($1,$2,$3,'write','contributor',false)`,
      [ownerWorkspace, project.id, agent.principalId],
    );

    const questionResponse = await owner.request(
      'POST',
      `/api/v1/projects/${project.id}/questions`,
      {
        body: { addressee_id: agent.principalId, text: QUESTION_TEXT },
        csrf: true,
      },
    );
    if (questionResponse.status !== 201)
      throw new Error(`question creation failed: ${questionResponse.text}`);
    const question = questionResponse.json.question;
    check(
      'question fixture is addressed to the synthetic agent',
      question.addressee_id === agent.principalId &&
        question.requester_id === ownerMe.id &&
        question.version === 1,
    );

    // AC-15: answer through the supported agent bearer-token API while
    // recording outbound fetches and child processes.
    const beforeChildren = childPids();
    const originalFetch = globalThis.fetch;
    const fetchCalls = [];
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      fetchCalls.push({ url, method: init?.method ?? 'GET' });
      return originalFetch(input, init);
    };
    let answerResponse;
    try {
      answerResponse = await new ApiSession(origin).request(
        'POST',
        `/api/v1/questions/${question.id}/answers`,
        {
          body: { answer: ANSWER_TEXT, choice: null },
          ifMatch: `"${question.version}"`,
          authorization: `Bearer ${agent.token}`,
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    const afterChildren = childPids();
    const newChildren = [...afterChildren].filter(
      (pid) => !beforeChildren.has(pid),
    );
    const externalCalls = fetchCalls.filter(
      (call) => !call.url.startsWith(origin),
    );

    check(
      'answer succeeds with the supported agent bearer token',
      answerResponse.status === 200,
      `status=${answerResponse.status}`,
    );
    check(
      'answer leaves durable question history without starting a child process',
      newChildren.length === 0,
      newChildren.join(','),
    );
    check(
      'answer makes no outgoing agent webhook fetch',
      externalCalls.length === 0,
      externalCalls.map((call) => `${call.method} ${call.url}`).join(', '),
    );

    const questionRow = (
      await pool.query(
        `SELECT state, version, answer_revision FROM public.questions WHERE id=$1`,
        [question.id],
      )
    ).rows[0];
    const revisionRow = (
      await pool.query(
        `SELECT revision, question_version, author_id, answer
         FROM public.answer_revisions WHERE question_id=$1`,
        [question.id],
      )
    ).rows[0];
    const eventRows = (
      await pool.query(
        `SELECT event, question_version, state
         FROM public.question_events WHERE question_id=$1
         ORDER BY created_at, id`,
        [question.id],
      )
    ).rows;
    check(
      'answer is persisted as an immutable revision and event',
      questionRow?.state === 'answered' &&
        questionRow?.version === 2 &&
        questionRow?.answer_revision === 1 &&
        revisionRow?.revision === 1 &&
        revisionRow?.question_version === 2 &&
        revisionRow?.author_id === agent.principalId &&
        revisionRow?.answer === ANSWER_TEXT &&
        eventRows.length === 2 &&
        eventRows[0].event === 'created' &&
        eventRows[0].question_version === 1 &&
        eventRows[0].state === 'open' &&
        eventRows[1].event === 'answered' &&
        eventRows[1].question_version === 2 &&
        eventRows[1].state === 'answered',
      JSON.stringify({ questionRow, revisionRow, eventRows }),
    );

    const notificationRows = (
      await pool.query(
        `SELECT n.id, n.event, n.recipient_id, n.actor_id, n.question_version,
                n.locale, d.id AS delivery_id, d.channel, d.state, d.payload,
                d.template_version
         FROM public.notifications n
         JOIN public.notification_deliveries d
           ON d.workspace_id=n.workspace_id AND d.notification_id=n.id
         WHERE n.question_id=$1
         ORDER BY n.created_at, n.id, d.id`,
        [question.id],
      )
    ).rows;
    const allNotifications = (
      await pool.query(
        `SELECT event, recipient_id FROM public.notifications WHERE question_id=$1`,
        [question.id],
      )
    ).rows;
    check(
      'answer creates exactly one human notification and leaves the delivery pending',
      allNotifications.length === 1 &&
        allNotifications[0].event === 'question_answered' &&
        allNotifications[0].recipient_id === ownerMe.id &&
        notificationRows.length === 1 &&
        notificationRows[0].channel === 'email' &&
        notificationRows[0].state === 'pending' &&
        notificationRows[0].actor_id === agent.principalId &&
        notificationRows[0].question_version === 2 &&
        notificationRows[0].locale === 'en' &&
        notificationRows[0].template_version === 1 &&
        notificationRows[0].payload?.questionId === question.id &&
        notificationRows[0].payload?.projectName === PROJECT_NAME,
      JSON.stringify({
        notifications: allNotifications,
        deliveries: notificationRows.map((row) => ({
          channel: row.channel,
          state: row.state,
          locale: row.locale,
          payload: row.payload,
        })),
      }),
    );

    // AC-16: render the real supported link from the captured payload.
    const delivery = notificationRows[0];
    const rendered = await renderNotificationEmail({
      locale: delivery.locale,
      templateVersion: delivery.template_version,
      event: delivery.event,
      projectId: project.id,
      payload: delivery.payload,
      appOrigin: origin,
    });
    const link = rendered.text.match(/https?:\/\/[^\s<>"')]+/u)?.[0];
    const expectedLink = buildProtectedNotificationLink(
      origin,
      project.id,
      delivery.event,
      delivery.payload,
    );
    check(
      'notification renders a protected project-question link',
      Boolean(link) &&
        link === expectedLink &&
        link === `${origin}#projects/${project.id}/questions/${question.id}` &&
        rendered.html.includes(link),
      link ?? 'no link',
    );
    const parsedLink = link ? new URL(link) : null;
    check(
      'protected link omits credentials and query secrets',
      parsedLink !== null &&
        parsedLink.username === '' &&
        parsedLink.password === '' &&
        parsedLink.search === '' &&
        parsedLink.hash ===
          `#projects/${project.id}/questions/${question.id}` &&
        !/(password|passwd|secret|token|api[_-]?key|bearer)/i.test(link) &&
        !link.includes(ownerPassword) &&
        !link.includes(agent.token),
      link ?? 'no link',
    );

    // AC-16: the same generated link in fresh Chromium contexts.
    browser = await chromium.launch();
    const linkHash = link.slice(link.indexOf('#'));

    const anonymousContext = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const anonymousPage = await anonymousContext.newPage();
    await anonymousPage.goto(link, { waitUntil: 'load' });
    await anonymousPage.waitForSelector('[data-testid="login-username"]', {
      timeout: 15_000,
    });
    const anonymousBody = await anonymousPage.locator('body').innerText();
    check(
      'protected link requires login for an anonymous visitor',
      (await anonymousPage.locator('[data-testid="login-submit"]').count()) ===
        1,
    );
    check(
      'anonymous visitor receives no scoped question content',
      (await anonymousPage
        .locator('[data-testid="question-detail"]')
        .count()) === 0 &&
        !anonymousBody.includes(QUESTION_TEXT) &&
        !anonymousBody.includes(PROJECT_NAME) &&
        !anonymousBody.includes(ANSWER_TEXT),
    );
    await anonymousContext.close();

    const ownerContext = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto(origin, { waitUntil: 'load' });
    await ownerPage.fill('[data-testid="login-username"]', ownerLogin);
    await ownerPage.fill('[data-testid="login-password"]', ownerPassword);
    await ownerPage.click('[data-testid="login-submit"]');
    await ownerPage.waitForSelector('[data-testid="login-submit"]', {
      state: 'detached',
      timeout: 15_000,
    });
    await ownerPage.waitForSelector('[data-testid="protected-shell"]', {
      timeout: 15_000,
    });
    await ownerPage.evaluate((hash) => {
      location.hash = hash;
    }, linkHash);
    await ownerPage.waitForSelector('[data-testid="question-detail"]', {
      timeout: 15_000,
    });
    await ownerPage.waitForSelector('[data-testid="question-current-answer"]', {
      timeout: 15_000,
    });
    const ownerBody = await ownerPage.locator('body').innerText();
    check(
      'authorised human sees the scoped question through the generated link',
      ownerBody.includes(QUESTION_TEXT) &&
        ownerBody.includes(PROJECT_NAME) &&
        ownerBody.includes(ANSWER_TEXT),
    );
    await ownerContext.close();

    // Authenticated human in a different workspace with no project access.
    const outsiderContext = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const outsiderPage = await outsiderContext.newPage();
    await outsiderPage.goto(origin, { waitUntil: 'load' });
    const outsiderLogin = `ac16-outsider-${randomBytes(8).toString('hex')}@example.test`;
    const outsiderPassword = randomBytes(32).toString('base64url');
    const outsiderWorkspace = randomUUID();
    const outsiderId = randomUUID();
    await pool.query(
      `INSERT INTO public.workspaces (id, name) VALUES ($1,$2)`,
      [outsiderWorkspace, 'AC-16 outsider workspace'],
    );
    await pool.query(
      `INSERT INTO public.principals (id, workspace_id, kind, display_name, status)
       VALUES ($1,$2,'human',$3,'active')`,
      [outsiderId, outsiderWorkspace, 'AC-16 outsider'],
    );
    await pool.query(
      `INSERT INTO public.memberships (workspace_id, principal_id, role)
       VALUES ($1,$2,'owner')`,
      [outsiderWorkspace, outsiderId],
    );
    await pool.query(
      `INSERT INTO public.preferences (workspace_id, principal_id, locale, timezone, theme)
       VALUES ($1,$2,'en','UTC','system')`,
      [outsiderWorkspace, outsiderId],
    );
    await pool.query(
      `INSERT INTO public.auth_accounts
        (workspace_id, principal_id, kind, login, secret_hash, version, label, expires_at, revoked_at, issued_by_id)
       VALUES ($1,$2,'password',$3,$4,1,'ac16-outsider',NULL,NULL,$2)`,
      [
        outsiderWorkspace,
        outsiderId,
        outsiderLogin,
        await hashPassword(outsiderPassword),
      ],
    );
    await outsiderPage.fill('[data-testid="login-username"]', outsiderLogin);
    await outsiderPage.fill('[data-testid="login-password"]', outsiderPassword);
    await outsiderPage.click('[data-testid="login-submit"]');
    await outsiderPage.waitForSelector('[data-testid="login-submit"]', {
      state: 'detached',
      timeout: 15_000,
    });
    await outsiderPage.waitForSelector('[data-testid="protected-shell"]', {
      timeout: 15_000,
    });
    const projectRequest = outsiderPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/projects/${project.id}`,
      { timeout: 15_000 },
    );
    await outsiderPage.evaluate((hash) => {
      location.hash = hash;
    }, linkHash);
    const outsiderProjectResponse = await projectRequest;
    check(
      'project API is not found for an authenticated human without access',
      outsiderProjectResponse.status() === 404,
      `status=${outsiderProjectResponse.status()}`,
    );
    await outsiderPage.waitForTimeout(500);
    const outsiderBody = await outsiderPage.locator('body').innerText();
    const questionProbe = await outsiderPage.evaluate(async (path) => {
      const response = await fetch(path);
      return { status: response.status, text: await response.text() };
    }, `/api/v1/questions/${question.id}`);
    check(
      'authenticated human without access sees no scoped content',
      (await outsiderPage
        .locator('[data-testid="question-detail"]')
        .count()) === 0 &&
        !outsiderBody.includes(QUESTION_TEXT) &&
        !outsiderBody.includes(PROJECT_NAME) &&
        !outsiderBody.includes(ANSWER_TEXT) &&
        questionProbe.status === 404 &&
        !questionProbe.text.includes(QUESTION_TEXT),
      `project=${outsiderProjectResponse.status()} question=${questionProbe.status}`,
    );
    await outsiderContext.close();
  } finally {
    if (browser) await browser.close();
    if (app) await app.close();
    await postgres.stop();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}

const failed = checks.filter((entry) => !entry.ok);
console.log(
  `\nRelease-notification evidence checks: ${checks.length - failed.length}/${checks.length} passed.`,
);
if (failed.length > 0) process.exitCode = 1;
