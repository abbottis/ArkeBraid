import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect as playwrightExpect } from '@playwright/test';

const expect = playwrightExpect.configure({ timeout: 15_000 });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const [phase, privateDir] = process.argv.slice(2);
let step = 'read the private fixture';
let browser;

async function readFixture() {
  assert.ok(['prepare', 'answer', 'completion'].includes(phase) && privateDir);
  const file = await open(
    join(privateDir, 'browser-fixture.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  let fixture;
  try {
    const info = await file.stat();
    assert.ok(info.isFile() && (info.mode & 0o777) === 0o600);
    fixture = JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
  const string = (key) =>
    typeof fixture[key] === 'string' && fixture[key].trim().length > 0;
  const id = (key) => string(key) && uuid.test(fixture[key]);
  assert.ok(
    [
      'origin',
      'username',
      'password',
      'title',
      'answerText',
      'choiceText',
    ].every(string) &&
      id('project') &&
      id('ownerId'),
  );
  const origin = new URL(fixture.origin);
  assert.ok(
    origin.origin === fixture.origin &&
      origin.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname),
  );
  if (phase !== 'prepare') assert.ok(id('taskId'));
  if (phase === 'answer') {
    assert.ok(id('questionId') && string('questionText'));
    assert.ok(
      Array.isArray(fixture.answerChoices) &&
        fixture.answerChoices.length > 0 &&
        fixture.answerChoices.every((choice) => typeof choice === 'string') &&
        fixture.answerChoices[0] === fixture.choiceText,
    );
  }
  if (phase === 'completion') assert.ok(string('expectedResult'));
  return fixture;
}

function waitForResponse(page, method, path) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      new URL(response.url()).pathname === `/api/v1${path}`,
  );
}

async function readState(page, origin, path) {
  const response = await page.request.get(`${origin}/api/v1${path}`, {
    headers: { origin },
  });
  assert.equal(response.status(), 200);
  return response.json();
}

async function screenshot(page, name) {
  const png = await page.screenshot({ fullPage: true, animations: 'disabled' });
  await writeFile(join(privateDir, name), png, { mode: 0o600 });
}

async function prepare(page, fixture) {
  step = 'create an unassigned task in the browser';
  await page.getByTestId('new-task-button').click();
  await page.getByTestId('task-create-title').fill(fixture.title);
  await expect(page.getByTestId('task-create-assign')).not.toBeChecked();
  const [created] = await Promise.all([
    waitForResponse(page, 'POST', '/tasks'),
    page.getByTestId('task-create-submit').click(),
  ]);
  assert.equal(created.status(), 201);
  const task = await created.json();
  assert.ok(uuid.test(task.id));
  assert.equal(task.project_id, fixture.project);
  assert.equal(task.created_by_id, fixture.ownerId);
  assert.equal(task.title, fixture.title);
  assert.equal(task.lifecycle, 'open');
  assert.equal(task.assignee_id, null);
  assert.equal(task.pull_enabled, false);

  step = 'enable pull in the task editor';
  await page.getByTestId(`task-row-${task.id}`).click();
  const pull = page.getByTestId('task-edit-pull');
  await expect(pull).not.toBeChecked();
  await pull.check();
  const [saved] = await Promise.all([
    waitForResponse(page, 'PATCH', `/tasks/${task.id}`),
    page.getByTestId('task-save').click(),
  ]);
  assert.equal(saved.status(), 200);
  assert.equal(saved.request().headers()['if-match'], `"${task.version}"`);
  const updated = await saved.json();
  assert.equal(updated.id, task.id);
  assert.equal(updated.title, fixture.title);
  assert.equal(updated.lifecycle, 'open');
  assert.equal(updated.assignee_id, null);
  assert.equal(updated.pull_enabled, true);
  assert.equal(updated.version, task.version + 1);
  await expect(page.getByTestId('task-detail-notice')).toBeVisible();
  await expect(pull).toBeChecked();
  return { taskId: updated.id, version: updated.version, title: updated.title };
}

async function answer(page, fixture) {
  const { origin, project, ownerId, taskId, questionId } = fixture;
  const questionPath = `/questions/${questionId}`;
  step = 'open the addressed question from the project inbox';
  await page.getByTestId('inbox-preview-open').click();
  const inbox = page.getByTestId('inbox-preview');
  await inbox.locator(`a[href="#projects/${project}${questionPath}"]`).click();
  const detail = page.getByTestId('question-detail');
  await expect(detail.getByRole('heading', { level: 2 })).toHaveText(
    fixture.questionText,
  );
  const choice = detail.getByTestId('question-answer-choice');
  await expect(choice.locator('option:not([value=""])')).toHaveText(
    fixture.answerChoices,
  );
  const before = await readState(page, origin, questionPath);
  assert.equal(before.id, questionId);
  assert.equal(before.project_id, project);
  assert.equal(before.task_id, taskId);
  assert.equal(before.addressee_id, ownerId);
  assert.equal(before.state, 'open');
  assert.equal(before.blocking, true);
  assert.equal(before.current_answer, null);
  await screenshot(page, 'recovery-question.png');

  step = 'submit the browser answer and verify the persisted answer';
  await choice.selectOption('0');
  await detail.getByTestId('question-answer-text').fill(fixture.answerText);
  const [submitted] = await Promise.all([
    waitForResponse(page, 'POST', `${questionPath}/answers`),
    detail.getByTestId('question-answer-submit').click(),
  ]);
  assert.equal(submitted.status(), 200);
  const request = submitted.request();
  assert.equal(request.headers()['if-match'], `"${before.version}"`);
  assert.ok(request.headers()['idempotency-key']);
  assert.deepEqual(request.postDataJSON(), {
    answer: fixture.answerText,
    choice: 0,
  });
  const { question, task } = await submitted.json();
  assert.equal(question.id, questionId);
  assert.equal(question.state, 'answered');
  assert.equal(question.version, before.version + 1);
  assert.equal(question.answer_revision, 1);
  assert.equal(question.current_answer.author_id, ownerId);
  assert.equal(question.current_answer.answer, fixture.answerText);
  assert.equal(question.current_answer.choice, 0);
  assert.equal(question.current_answer.choice_text, fixture.choiceText);
  assert.equal(task.id, taskId);
  assert.equal(task.lifecycle, 'in_progress');
  assert.equal(task.blocking_question_count, 0);
  assert.equal(task.active_claim, null);

  const current = detail.getByTestId('question-current-answer');
  await expect(
    current.getByText(fixture.answerText, { exact: true }),
  ).toBeVisible();
  await expect(current.locator('strong')).toHaveText(fixture.choiceText);
  const persisted = await readState(page, origin, questionPath);
  assert.deepEqual(persisted, question);
  await screenshot(page, 'recovery-answer.png');
  return {
    questionId: persisted.id,
    version: persisted.version,
    answerRevision: persisted.answer_revision,
    answerText: persisted.current_answer.answer,
    choiceText: persisted.current_answer.choice_text,
  };
}

async function completion(page, fixture) {
  const { origin, project, taskId, title, expectedResult } = fixture;
  step = 'open the completed task and verify the result in the browser';
  await page.getByTestId('task-lifecycle-filter').selectOption('done');
  await page.getByTestId(`task-row-${taskId}`).click();
  const detail = page.locator('.task-detail');
  await expect(detail.locator('.task-detail-title')).toHaveText(title);
  await expect(detail.locator('.status-done')).toBeVisible();
  await expect(detail.getByTestId('task-completion-result')).toHaveText(
    expectedResult,
  );
  const task = await readState(page, origin, `/tasks/${taskId}`);
  assert.equal(task.id, taskId);
  assert.equal(task.project_id, project);
  assert.equal(task.title, title);
  assert.equal(task.lifecycle, 'done');
  assert.equal(task.active_claim, null);
  assert.equal(task.completion.result, expectedResult);
  await screenshot(page, 'recovery-completed.png');
  return {
    taskId: task.id,
    lifecycle: task.lifecycle,
    result: task.completion.result,
  };
}

try {
  const fixture = await readFixture();
  step = 'launch Chromium';
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
    colorScheme: 'light',
    timezoneId: 'UTC',
  });
  page.setDefaultTimeout(15_000);

  step = 'sign in through the protected browser UI';
  await page.goto(`${fixture.origin}/#projects/${fixture.project}`);
  assert.equal(new URL(page.url()).origin, fixture.origin);
  await page.getByTestId('login-username').fill(fixture.username);
  await page.getByTestId('login-password').fill(fixture.password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('protected-shell')).toBeVisible();

  const run = { prepare, answer, completion }[phase];
  const result = await run(page, fixture);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const kind = error instanceof Error ? error.name : 'Unknown failure';
  process.stderr.write(`MCP recovery browser: could not ${step} (${kind}).\n`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
