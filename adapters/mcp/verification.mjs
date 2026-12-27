import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const fixture = JSON.parse(input);
const { origin, project, ownerId, writer, other, outsider, revoked } = fixture;
const target = new URL(origin);
assert.equal(target.protocol, 'http:');
assert.equal(target.hostname, '127.0.0.1');
const entry = fileURLToPath(new URL('./dist/index.js', import.meta.url));
const clients = [];
const key = () => randomUUID();

async function connect(token) {
  const client = new Client({
    name: 'arkebraid-live-verification',
    version: '1.0.0',
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ARKEBRAID_API_URL: origin, ARKEBRAID_API_TOKEN: token },
    stderr: 'pipe',
  });
  clients.push(client);
  await client.connect(transport);
  return client;
}
async function invoke(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content =
    result.structuredContent ?? JSON.parse(result.content[0].text);
  assert.ok(
    !JSON.stringify(content).includes(writer.token),
    'No credential in MCP output',
  );
  return { error: result.isError === true, ...content };
}
async function call(client, name, args) {
  const result = await invoke(client, name, args);
  assert.equal(result.error, false, name + ' must succeed');
  return result;
}
async function expectFailure(client, name, args, code, status) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(
    result.isError,
    true,
    name + ' must fail with an MCP tool error',
  );
  const payload =
    result.structuredContent ?? JSON.parse(result.content[0].text);
  assert.deepEqual(payload, { error: { code, status } });
}
function session(response) {
  const value = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('arkebraid-session='));
  assert.ok(value, 'Owner session cookie is present');
  return value.split(';', 1)[0];
}
function request(path, options = {}) {
  return fetch(origin + '/api/v1' + path, {
    ...options,
    signal: AbortSignal.timeout(10_000),
  });
}
async function loginOwner() {
  const response = await request('/auth/csrf');
  assert.equal(response.status, 200);
  const cookie = session(response);
  const { csrf_token } = await response.json();
  const login = await request('/auth/login', {
    method: 'POST',
    headers: {
      origin,
      cookie,
      'content-type': 'application/json',
      'x-csrf-token': csrf_token,
    },
    body: JSON.stringify({
      login: fixture.username,
      password: fixture.password,
    }),
  });
  assert.equal(login.status, 200);
  const data = await login.json();
  assert.equal(data.principal.id, ownerId);
  return { cookie: session(login), csrf: data.csrf_token };
}
function ownerMutation(
  auth,
  method,
  path,
  body,
  version,
  idempotencyKey = key(),
) {
  return request(path, {
    method,
    headers: {
      origin,
      cookie: auth.cookie,
      'x-csrf-token': auth.csrf,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      ...(version === undefined ? {} : { 'if-match': '"' + version + '"' }),
    },
    body: JSON.stringify(body),
  });
}
async function answerAsOwner(auth, item) {
  const response = await ownerMutation(
    auth,
    'POST',
    '/questions/' + item.id + '/answers',
    { answer: 'Use the first audience.', choice: 0 },
    item.version,
  );
  assert.equal(response.status, 200);
  return response.json();
}
const expectedTools = [
  'get_me',
  'get_project_context',
  'list_ready_tasks',
  'get_task',
  'create_task',
  'update_task',
  'start_task',
  'complete_task',
  'release_task',
  'ask_question',
  'answer_question',
  'withdraw_question',
  'save_result',
  'handoff',
  'list_questions',
  'get_question',
  'list_assigned_tasks',
  'list_project_tasks',
  'list_task_progress',
  'list_question_answers',
  'list_recurrence_series',
  'get_recurrence_series',
  'preview_recurrence_series',
];
let passed = 0;
function pass(message) {
  passed += 1;
  console.log('PASS ' + message);
}
try {
  const client = await connect(writer.token);
  const catalogue = await client.listTools();
  const names = new Set(catalogue.tools.map((tool) => tool.name));
  for (const name of expectedTools)
    assert.ok(names.has(name), 'Missing tool ' + name);
  assert.equal(
    catalogue.tools.find((item) => item.name === 'get_me').annotations
      .readOnlyHint,
    true,
  );
  assert.equal(
    catalogue.tools.find((item) => item.name === 'start_task').annotations
      .readOnlyHint,
    false,
  );
  const templates = await client.listResourceTemplates();
  assert.deepEqual(
    templates.resourceTemplates.map((resource) => resource.uriTemplate).sort(),
    [
      'arkebraid://context/summary{?project_id}',
      'arkebraid://question/{id}',
      'arkebraid://task/{id}',
      'arkebraid://task/{id}/review',
    ].sort(),
  );
  const identity = (await call(client, 'get_me')).data;
  assert.equal(identity.principal.id, writer.principalId);
  assert.equal(identity.principal.kind, 'agent');
  pass(
    'stdio discovery, input/annotation inventory and authenticated identity',
  );

  const create = {
    project_id: project,
    title: 'Prepare the campaign brief',
    assignee_id: writer.principalId,
    idempotency_key: key(),
  };
  const first = await call(client, 'create_task', create);
  const task = first.data;
  assert.equal(first.replayed, false);
  const retry = await call(client, 'create_task', create);
  assert.equal(retry.replayed, true);
  assert.equal(retry.data.id, task.id);
  await expectFailure(
    client,
    'create_task',
    { ...create, title: 'Changed task intent' },
    'idempotency_conflict',
    409,
  );
  const ready = (
    await call(client, 'list_ready_tasks', { project_id: project })
  ).data;
  assert.ok(ready.tasks.some((row) => row.id === task.id));
  const context = (
    await call(client, 'get_project_context', { project_id: project, limit: 2 })
  ).data;
  assert.equal(context.project.id, project);
  const resource = await client.readResource({
    uri: 'arkebraid://task/' + task.id,
  });
  const resourceTask = JSON.parse(resource.contents[0].text);
  assert.equal((resourceTask.data ?? resourceTask).id, task.id);
  const parent = (
    await call(client, 'create_task', {
      ...create,
      title: 'Group campaign tasks',
      idempotency_key: key(),
    })
  ).data;
  const child = (
    await call(client, 'create_task', {
      ...create,
      title: 'Review campaign sources',
      parent_id: parent.id,
      parent_version: parent.version,
      idempotency_key: key(),
    })
  ).data;
  assert.equal(child.parent_id, parent.id);
  const hierarchyReady = (
    await call(client, 'list_ready_tasks', { project_id: project })
  ).data.tasks;
  assert.ok(hierarchyReady.some((row) => row.id === child.id));
  assert.ok(!hierarchyReady.some((row) => row.id === parent.id));
  const owner = await loginOwner();
  const reason = 'Wait for the approved source list.';
  const blocked = await ownerMutation(
    owner,
    'PUT',
    `/tasks/${child.id}/blocker`,
    { reason },
    child.version,
  );
  assert.equal(blocked.status, 200);
  const current = (await call(client, 'get_task', { task_id: child.id })).data;
  assert.equal(current.manual_blocker.reason, reason);
  const blockedContext = (
    await call(client, 'get_project_context', {
      project_id: project,
      limit: 10,
    })
  ).data;
  assert.equal(
    blockedContext.assigned_tasks.items.find((row) => row.id === child.id)
      ?.manual_blocker_active,
    true,
  );
  assert.ok(
    !blockedContext.ready_tasks.items.some((row) => row.id === child.id),
  );
  pass(
    'bounded context, live resources, idempotent creation, subtask and blocked-leaf readiness',
  );

  const taskPageQuery = { project_id: project, sort: 'manual', limit: 1 };
  const page = (await call(client, 'list_project_tasks', taskPageQuery)).data;
  assert.equal(page.returned, 1);
  assert.ok(page.next_cursor);
  const next = (
    await call(client, 'list_project_tasks', {
      ...taskPageQuery,
      cursor: page.next_cursor,
    })
  ).data;
  assert.notEqual(page.tasks[0].id, next.tasks[0].id);
  const siblings = (
    await call(client, 'list_project_tasks', {
      project_id: project,
      parent_id: parent.id,
    })
  ).data;
  assert.deepEqual(
    siblings.tasks.map(({ id }) => id),
    [child.id],
  );
  pass(
    'project task pages include blocked work and preserve scoped continuations',
  );

  const updated = (
    await call(client, 'update_task', {
      task_id: task.id,
      expected_version: task.version,
      patch: { description: 'Synthetic brief details' },
    })
  ).data;
  await expectFailure(
    client,
    'update_task',
    {
      task_id: task.id,
      expected_version: task.version,
      patch: { description: 'Do not overwrite' },
    },
    'conflict_stale_version',
    409,
  );
  const otherClient = await connect(other.token);
  await expectFailure(
    otherClient,
    'start_task',
    {
      task_id: task.id,
      expected_version: updated.version,
      idempotency_key: key(),
    },
    'conflict_foreign_claim',
    409,
  );
  const claimed = (
    await call(client, 'start_task', {
      task_id: task.id,
      expected_version: updated.version,
      idempotency_key: key(),
    })
  ).data;
  const generation = claimed.active_claim.generation;
  await expectFailure(
    otherClient,
    'start_task',
    {
      task_id: task.id,
      expected_version: claimed.version,
      idempotency_key: key(),
    },
    'conflict_existing_claim',
    409,
  );
  const outsideClient = await connect(outsider.token);
  await expectFailure(
    outsideClient,
    'get_task',
    { task_id: task.id },
    'not_found',
    404,
  );
  await expectFailure(
    client,
    'get_project_context',
    { project_id: fixture.isolated },
    'not_found',
    404,
  );
  await expectFailure(
    outsideClient,
    'list_project_tasks',
    { project_id: project },
    'not_found',
    404,
  );
  const revokedClient = await connect(revoked.token);
  await expectFailure(revokedClient, 'get_me', {}, 'unauthenticated', 401);
  pass(
    'stale updates, foreign claims, revoked credentials and inaccessible project boundaries',
  );

  const handoffArgs = {
    task_id: task.id,
    expected_version: claimed.version,
    idempotency_key: key(),
    generation,
    note: 'The outline is saved. Waiting for audience confirmation.',
    release: true,
    question: {
      addressee_id: ownerId,
      text: 'Which audience should the brief use?',
      choices: ['Existing customers', 'New subscribers'],
      blocking: true,
    },
  };
  const handoff = await call(client, 'handoff', handoffArgs);
  assert.equal(handoff.data.task.active_claim, null);
  assert.equal(handoff.data.task.blocking_question_count, 1);
  assert.equal(handoff.data.task.assignee_id, writer.principalId);
  const repeated = await call(client, 'handoff', handoffArgs);
  assert.equal(repeated.replayed, true);
  assert.equal(repeated.data.progress.id, handoff.data.progress.id);
  await expectFailure(
    client,
    'start_task',
    {
      task_id: task.id,
      expected_version: handoff.data.task.version,
      idempotency_key: key(),
    },
    'blocked_question',
    409,
  );
  const item = (
    await call(client, 'get_question', {
      question_id: handoff.data.question.id,
    })
  ).data;
  assert.equal(item.state, 'open');
  const qResource = await client.readResource({
    uri: 'arkebraid://question/' + item.id,
  });
  const referenced = JSON.parse(qResource.contents[0].text);
  assert.equal((referenced.data ?? referenced).id, item.id);
  pass(
    'atomic blocking question and release, replay, blocked claim and durable question resource',
  );

  const answered = await answerAsOwner(owner, item);
  assert.equal(answered.task.blocking_question_count, 0);
  const fresh = await connect(writer.token);
  const recovered = (
    await call(fresh, 'get_question', { question_id: item.id })
  ).data;
  assert.equal(recovered.current_answer.choice_text, 'Existing customers');
  assert.equal(recovered.answer_revision, 1);
  const second = (
    await call(fresh, 'start_task', {
      task_id: task.id,
      expected_version: answered.task.version,
      idempotency_key: key(),
    })
  ).data;
  assert.notEqual(second.active_claim.generation, generation);
  const ordinary = await ownerMutation(
    owner,
    'POST',
    `/tasks/${task.id}/comments`,
    { text: '  Ordinary collaboration leaves execution intact.  ' },
  );
  assert.equal(ordinary.status, 201);
  assert.equal((await ordinary.json()).author_id, ownerId);
  const afterComment = (await call(fresh, 'get_task', { task_id: task.id }))
    .data;
  assert.equal(afterComment.version, second.version);
  assert.deepEqual(afterComment.active_claim, second.active_claim);
  await expectFailure(
    fresh,
    'save_result',
    {
      task_id: task.id,
      expected_version: second.version,
      idempotency_key: key(),
      generation,
      result: 'Stale result',
    },
    'claim_invalid_generation',
    409,
  );
  const saved = (
    await call(fresh, 'save_result', {
      task_id: task.id,
      expected_version: second.version,
      idempotency_key: key(),
      generation: second.active_claim.generation,
      result: 'Current progress',
    })
  ).data;
  const completed = (
    await call(fresh, 'complete_task', {
      task_id: task.id,
      expected_version: saved.task.version,
      idempotency_key: key(),
      generation: second.active_claim.generation,
      result: 'Campaign brief completed',
    })
  ).data;
  assert.equal(completed.lifecycle, 'done');
  assert.equal(completed.completion.result, 'Campaign brief completed');
  pass(
    'fresh stdio client reads the answer, rejects stale results and completes with its current generation after an ordinary HTTP comment',
  );

  const ideaResponse = await ownerMutation(
    owner,
    'POST',
    `/projects/${project}/ideas`,
    {
      title: 'Draft campaign experiment',
      description: '  Exact idea content.  ',
    },
  );
  assert.equal(ideaResponse.status, 201);
  const idea = await ideaResponse.json();
  const conversionKey = key();
  const convert = () =>
    ownerMutation(
      owner,
      'POST',
      `/ideas/${idea.id}/convert`,
      {},
      idea.version,
      conversionKey,
    );
  const converted = await convert();
  const replayed = await convert();
  assert.equal(converted.status, 201);
  assert.equal(replayed.status, 201);
  assert.equal(converted.headers.get('idempotency-replayed'), 'false');
  assert.equal(replayed.headers.get('idempotency-replayed'), 'true');
  const createdFromIdea = await converted.json();
  assert.deepEqual(await replayed.json(), createdFromIdea);
  const throughMcp = (
    await call(client, 'get_task', { task_id: createdFromIdea.id })
  ).data;
  assert.equal(throughMcp.origin_idea_id, idea.id);
  assert.equal(throughMcp.description, idea.description);
  pass(
    'idea conversion replays the same task and its origin survives MCP reads',
  );

  const readProject = async () =>
    (await call(client, 'get_project', { project_id: project })).data;
  const repoUrl = 'https://example.test/campaign.git';
  const beforeMetadata = await readProject();
  const metadata = await ownerMutation(
    owner,
    'PATCH',
    `/projects/${project}`,
    {
      repo_url: repoUrl,
      repo_default_branch: 'main',
      repo_monorepo_dir: 'campaign/site',
    },
    beforeMetadata.version,
  );
  assert.equal(metadata.status, 200);
  const editedProject = await metadata.json();
  assert.deepEqual(await readProject(), {
    ...editedProject,
    current_role: 'contributor',
  });
  const pause = await ownerMutation(
    owner,
    'POST',
    `/projects/${project}/pause`,
    {},
    editedProject.version,
  );
  assert.equal(pause.status, 200);
  const pausedProject = await pause.json();
  assert.equal(pausedProject.status, 'paused');
  assert.deepEqual(await readProject(), {
    ...pausedProject,
    current_role: 'contributor',
  });
  assert.deepEqual(
    (await call(client, 'list_ready_tasks', { project_id: project })).data
      .tasks,
    [],
  );
  const resume = await ownerMutation(
    owner,
    'POST',
    `/projects/${project}/resume`,
    {},
    pausedProject.version,
  );
  assert.equal(resume.status, 200);
  assert.equal((await readProject()).status, 'active');
  pass(
    'MCP reads repository metadata and observes pause, empty readiness and resume',
  );

  const poolTask = (
    await call(client, 'create_task', {
      project_id: project,
      title: 'Shared pull-pool task',
      pull_enabled: true,
      idempotency_key: key(),
    })
  ).data;
  assert.equal(poolTask.assignee_id, null);
  const contenders = [
    { mcp: client, id: writer.principalId },
    { mcp: otherClient, id: other.principalId },
  ];
  const selection = async (mcp, taskId) =>
    (
      await call(mcp, 'list_ready_tasks', { project_id: project })
    ).data.tasks.find((candidate) => candidate.id === taskId)?.selection_reason;
  for (const contender of contenders)
    assert.equal(await selection(contender.mcp, poolTask.id), 'agent_pull');
  const intent = {
    task_id: poolTask.id,
    expected_version: poolTask.version,
    idempotency_key: key(),
  };
  const outcomes = await Promise.all(
    contenders.map(({ mcp }) => invoke(mcp, 'start_task', intent)),
  );
  const winnerIndex = outcomes.findIndex((outcome) => outcome.error === false);
  assert.notEqual(winnerIndex, -1);
  const winner = contenders[winnerIndex];
  const claimedPoolTask = outcomes[winnerIndex].data;
  const loser = contenders[1 - winnerIndex];
  assert.deepEqual(outcomes[1 - winnerIndex].error, {
    code: 'conflict_existing_claim',
    status: 409,
  });
  assert.equal(claimedPoolTask.assignee_id, winner.id);
  assert.equal(claimedPoolTask.active_claim.principal_id, winner.id);
  assert.equal(claimedPoolTask.version, poolTask.version + 1);
  const released = (
    await call(winner.mcp, 'release_task', {
      task_id: poolTask.id,
      generation: claimedPoolTask.active_claim.generation,
      expected_version: claimedPoolTask.version,
      idempotency_key: key(),
    })
  ).data;
  assert.equal(released.assignee_id, winner.id);
  assert.equal(released.active_claim, null);
  assert.equal(await selection(winner.mcp, poolTask.id), 'assigned_resume');
  assert.equal(await selection(loser.mcp, poolTask.id), undefined);
  pass(
    'two MCP agent identities race for one unassigned pull task and only the winner can resume it',
  );

  if (process.argv.includes('--pi')) {
    const { verifyPi } = await import('../../scripts/verify-pi-mcp.mjs');
    const piTask = (
      await call(client, 'create_task', {
        project_id: project,
        title: 'Pi verification task',
        pull_enabled: true,
        idempotency_key: key(),
      })
    ).data;
    assert.equal(piTask.assignee_id, null);
    assert.equal(await selection(client, piTask.id), 'agent_pull');
    const proof = await verifyPi(
      {
        origin,
        token: writer.token,
        principalId: writer.principalId,
        entry,
        project,
        repoUrl,
        verifyPull: true,
        ownerId,
        taskId: piTask.id,
        expectedVersion: piTask.version,
        startKey: key(),
        handoffKey: key(),
      },
      'ArkeBraid Pi pull verification',
    );
    assert.ok(proof.calls >= 3);
    assert.ok(
      proof.tools.includes('get_project'),
      'The live project read must succeed. Recorded tools: ' +
        proof.tools.join(', '),
    );
    assert.ok(
      proof.tools.includes('list_ready_tasks'),
      'Pi must read the pull candidate from the ready queue. Recorded tools: ' +
        proof.tools.join(', '),
    );
    const final = (await call(client, 'get_task', { task_id: piTask.id })).data;
    assert.equal(final.assignee_id, writer.principalId);
    assert.equal(final.active_claim, null);
    assert.equal(final.blocking_question_count, 1);
    assert.equal(final.lifecycle, 'in_progress');
    const questions = (
      await call(client, 'list_questions', { task_id: piTask.id })
    ).data;
    assert.ok(
      questions.questions.some(
        (question) =>
          question.text === 'Which audience should Pi use?' &&
          question.addressee_id === ownerId,
      ),
    );
    pass(
      'installed Pi reads the ready queue, pulls an unassigned task and saves a blocking handoff in-session',
    );
  }
  console.log('MCP verification passed (' + passed + ' groups).');
} finally {
  await Promise.allSettled(clients.map((client) => client.close()));
}
