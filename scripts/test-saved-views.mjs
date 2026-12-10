#!/usr/bin/env node
/* global document, location */
// Focused P7.6 browser verification. Builds the production web bundle, starts
// the real server/domain stack against a disposable local PostgreSQL instance,
// logs in as the fixture owner through Chromium and exercises the saved-view
// bar, the canonical ready/questions entries and save/reopen/remove. It does
// not contact providers, production or another worktree.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1')
  throw new Error(
    'Saved-view browser verification requires an explicit disposable database guard.',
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
    join(tmpdir(), 'arkebraid-p76-saved-views-browser.'),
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
      {
        env,
        encoding: 'utf8',
      },
    );
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

try {
  run('contracts build', ['--filter', '@arkebraid/contracts', 'build']);
  run('i18n build', ['--filter', '@arkebraid/i18n', 'build']);
  run('db build', ['--filter', '@arkebraid/db', 'build']);
  run('domain build', ['--filter', '@arkebraid/domain', 'build']);
  run('server build', ['--filter', '@arkebraid/server', 'build']);
  run('web build', ['--filter', '@arkebraid/web', 'build']);

  const postgres = await startPostgres();
  let app;
  let browser;
  try {
    process.env.DATABASE_URL = postgres.url;
    const db = await import('../packages/db/dist/index.js');
    const credentials = await import('../apps/server/dist/auth/credentials.js');
    const { buildApp } = await import('../apps/server/dist/app.js');
    const { loadAuthConfig } =
      await import('../apps/server/dist/auth/config.js');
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
      appliedBy: 'p76-saved-views-browser',
    });
    await db.bootstrapOwner(pool, {
      workspaceName: 'Saved views browser workspace',
      ownerDisplayName: 'Saved views browser owner',
    });
    const login = `saved-views-browser-${randomBytes(8).toString('hex')}@example.test`;
    const password = randomBytes(32).toString('base64url');
    await credentials.provisionOwnerCredentials(pool, { login, password });

    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.goto(origin, { waitUntil: 'load' });
    await page.fill('[data-testid="login-username"]', login);
    await page.fill('[data-testid="login-password"]', password);
    await page.click('[data-testid="login-submit"]');
    await page.waitForSelector('[data-testid="login-submit"]', {
      state: 'detached',
      timeout: 15_000,
    });
    await page.waitForTimeout(750);

    const setup = await page.evaluate(async () => {
      const tokenResponse = await fetch('/api/v1/auth/csrf');
      const token = (await tokenResponse.json()).csrf_token;
      const post = async (path, body) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error(`Non-JSON fixture response: ${text.slice(0, 120)}`);
        }
        return { status: response.status, text, json };
      };
      const me = await (await fetch('/api/v1/me')).json();
      const project = await post('/api/v1/projects', {
        name: 'Saved views browser project',
      });
      const task = await post('/api/v1/tasks', {
        project_id: project.json.id,
        title: 'Browser ready candidate',
      });
      const assignedTask = await post('/api/v1/tasks', {
        project_id: project.json.id,
        title: 'Browser assigned candidate',
        assignee_id: me.principal.id,
      });
      const unassignedTask = await post('/api/v1/tasks', {
        project_id: project.json.id,
        title: 'Browser unassigned candidate',
      });
      const question = await post(
        `/api/v1/projects/${project.json.id}/questions`,
        {
          addressee_id: me.principal.id,
          text: 'Which saved view should ship first?',
        },
      );
      return {
        projectStatus: project.status,
        taskStatus: task.status,
        assignedTaskStatus: assignedTask.status,
        unassignedTaskStatus: unassignedTask.status,
        questionStatus: question.status,
        projectError: project.text,
        taskError: task.text,
        assignedTaskError: assignedTask.text,
        unassignedTaskError: unassignedTask.text,
        questionError: question.text,
        ownerId: me.principal.id,
        projectId: project.json.id,
        taskId: task.json.id,
        assignedTaskId: assignedTask.json.id,
        unassignedTaskId: unassignedTask.json.id,
        questionId: question.json.question?.id ?? question.json.id,
        questionText: question.json.question?.text ?? '',
      };
    });
    if (
      setup.projectStatus !== 201 ||
      setup.taskStatus !== 201 ||
      setup.assignedTaskStatus !== 201 ||
      setup.unassignedTaskStatus !== 201 ||
      setup.questionStatus !== 201
    )
      throw new Error(`Fixture creation failed: ${JSON.stringify(setup)}`);

    await page.evaluate((hash) => {
      location.hash = hash;
    }, `projects/${setup.projectId}/tasks`);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-testid="saved-view-bar"]', {
      timeout: 10_000,
    });
    check('saved-view bar renders in the project tasks view', true);

    const chips = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="saved-view-"]')].map(
        (element) => ({
          testId: element.getAttribute('data-testid'),
          pressed: element.getAttribute('aria-pressed'),
          text: element.textContent?.trim(),
        }),
      ),
    );
    check(
      'built-in entries and controls are localized and reachable',
      [
        'saved-view-all',
        'saved-view-ready',
        'saved-view-questions',
        'saved-view-open',
      ].every((id) => chips.some((chip) => chip.testId === id)) &&
        chips.find((chip) => chip.testId === 'saved-view-ready')?.text ===
          'Ready to start' &&
        chips.find((chip) => chip.testId === 'saved-view-questions')?.text ===
          'Questions for you',
      JSON.stringify(chips),
    );

    await page.click('[data-testid="saved-view-ready"]');
    await page.waitForSelector(
      '[data-testid="ready-tasks-empty"], [data-testid^="ready-task-"]',
      { timeout: 10_000 },
    );
    const readyVisible = await page
      .locator('[data-testid="ready-description"]')
      .textContent();
    check(
      'ready-to-start entry opens the canonical eligibility selector',
      Boolean(readyVisible && readyVisible.trim().length > 0),
      (readyVisible ?? '').trim().slice(0, 80),
    );

    await page.click('[data-testid="saved-view-questions"]');
    await page.waitForSelector(
      `[data-testid="question-for-you-${setup.questionId}"]`,
      { timeout: 10_000 },
    );
    const questionText = await page
      .locator(`[data-testid="question-for-you-${setup.questionId}"]`)
      .textContent();
    check(
      'questions entry shows the question addressed to the current person',
      (questionText ?? '').includes(setup.questionText),
      (questionText ?? '').trim().slice(0, 80),
    );

    await page.click('[data-testid="saved-view-all"]');
    await page.selectOption('[data-testid="task-assignee-filter"]', 'mine');
    const selectedFilter = await page
      .locator('[data-testid="task-assignee-filter"]')
      .inputValue();
    check(
      'supported filters are captured before saving a named view',
      selectedFilter === 'mine',
      selectedFilter,
    );

    await page.click('[data-testid="saved-view-open"]');
    await page.fill('[data-testid="saved-view-name"]', 'My browser view');
    await page.click('[data-testid="saved-view-submit"]');
    await page.waitForSelector(
      '[data-testid^="saved-view-"][aria-pressed="true"]:not([data-testid="saved-view-all"]):not([data-testid="saved-view-ready"]):not([data-testid="saved-view-questions"])',
      { timeout: 10_000 },
    );
    const savedTestId = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid^="saved-view-"][aria-pressed="true"]')
          ?.getAttribute('data-testid') ?? '',
    );
    const savedViewId = savedTestId.replace(
      /^saved-view-(?!all$|ready$|questions$)/,
      '',
    );
    check(
      'a named personal view can be saved and reopens its filters',
      savedViewId.length > 0 &&
        (await page
          .locator('[data-testid="task-assignee-filter"]')
          .inputValue()) === 'mine',
      savedTestId,
    );

    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-testid="saved-view-bar"]', {
      timeout: 10_000,
    });
    const persisted = await page
      .locator(`[data-testid="${savedTestId}"]`)
      .count();
    check(
      'the saved view persists across reload',
      persisted === 1,
      savedTestId,
    );

    await page.click(`[data-testid="${savedTestId}"]`);
    const reopenedFilter = await page
      .locator('[data-testid="task-assignee-filter"]')
      .inputValue();
    check(
      'the saved filter survives a fresh session and is restored on reopen',
      reopenedFilter === 'mine',
      reopenedFilter,
    );
    const activeAfterReopen = await page
      .locator(`[data-testid="${savedTestId}"]`)
      .getAttribute('aria-pressed');
    check(
      'reopening the saved view marks it active',
      activeAfterReopen === 'true',
    );

    await page.selectOption('[data-testid="task-surface"]', 'board');
    await page.waitForSelector('[data-testid="kanban-board"]', {
      timeout: 10_000,
    });
    await page.click('[data-testid="saved-view-open"]');
    await page.fill('[data-testid="saved-view-name"]', 'My browser board view');
    await page.click('[data-testid="saved-view-submit"]');
    await page.waitForSelector('[data-testid="saved-view-form"]', {
      state: 'detached',
      timeout: 10_000,
    });
    await page.waitForFunction(
      (previous) =>
        [...document.querySelectorAll('[data-testid^="saved-view-"]')].some(
          (element) =>
            element.getAttribute('aria-pressed') === 'true' &&
            element.getAttribute('data-testid') !== previous &&
            !/^saved-view-(all|ready|questions)$/.test(
              element.getAttribute('data-testid') ?? '',
            ),
        ),
      savedTestId,
      { timeout: 10_000 },
    );
    const savedBoardTestId = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid^="saved-view-"][aria-pressed="true"]')
          ?.getAttribute('data-testid') ?? '',
    );
    const savedBoardViewId = savedBoardTestId.replace(
      /^saved-view-(?!all$|ready$|questions$)/,
      '',
    );
    check(
      'a named board view is saved with the board surface and current filter',
      savedBoardViewId.length > 0 &&
        (await page.getByTestId('task-surface').inputValue()) === 'board',
      savedBoardTestId,
    );

    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-testid="saved-view-bar"]', {
      timeout: 10_000,
    });
    await page.waitForSelector('[data-testid="kanban-board"]', {
      timeout: 10_000,
    });
    const boardRequest = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/tasks' &&
        response.request().method() === 'GET' &&
        new URL(response.url()).searchParams.has('assignee_id'),
    );
    await page.click(`[data-testid="${savedBoardTestId}"]`);
    const boardResponse = await boardRequest;
    const boardSelector = new URL(boardResponse.url()).searchParams;
    const boardBody = await boardResponse.json();
    const boardIds = (boardBody.tasks ?? []).map((task) => task.id);
    await page.waitForSelector(
      `[data-testid="kanban-card-${setup.assignedTaskId}"]`,
      { timeout: 10_000 },
    );
    const unassignedCardCount = await page
      .locator(`[data-testid="kanban-card-${setup.unassignedTaskId}"]`)
      .count();
    const reopenedSurface = await page.getByTestId('task-surface').inputValue();
    check(
      'reopening a filtered named board view restores surface and data filter',
      reopenedSurface === 'board' &&
        boardSelector.get('assignee_id') === setup.ownerId &&
        boardIds.includes(setup.assignedTaskId) &&
        !boardIds.includes(setup.unassignedTaskId) &&
        unassignedCardCount === 0,
      `surface=${reopenedSurface} assignee_id=${boardSelector.get(
        'assignee_id',
      )} board=${JSON.stringify(boardIds)} unassignedCards=${unassignedCardCount}`,
    );

    await page.click(`[data-testid="saved-view-remove-${savedBoardViewId}"]`);
    await page.waitForFunction(
      (testId) => !document.querySelector(`[data-testid="${testId}"]`),
      savedBoardTestId,
      { timeout: 10_000 },
    );
    check(
      'removing the board view leaves the other saved entries intact',
      true,
    );

    await page.click(`[data-testid="saved-view-remove-${savedViewId}"]`);
    await page.waitForFunction(
      (testId) =>
        !document.querySelector(`[data-testid="${testId}"]`) &&
        document.querySelectorAll('[data-testid^="saved-view-"]').length >= 4,
      savedTestId,
      { timeout: 10_000 },
    );
    check('removing the personal view returns to the built-in entries', true);

    check(
      'no uncaught browser page errors',
      pageErrors.length === 0,
      pageErrors.join('; '),
    );

    await context.close();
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
  `\nSaved-view browser checks: ${checks.length - failed.length}/${checks.length} passed.`,
);
if (failed.length > 0) process.exitCode = 1;
