import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

assert.ok(
  process.env.ARKEBRAID_TEST_DATABASE === '1',
  'Decision assertions require an isolated test database.',
);
assert.ok(
  /^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL ?? ''),
  'Decision assertions require a PostgreSQL URL.',
);

const domain = await import('../packages/domain/dist/index.js');
const contracts = await import('../packages/contracts/dist/index.js');
const credentials = await import('../apps/server/dist/auth/credentials.js');

const decisionsPath = (projectId) => `/projects/${projectId}/decisions`;
const decisionPath = (projectId, id) => `${decisionsPath(projectId)}/${id}`;
const contextPath = (projectId, query = {}) =>
  `/projects/${projectId}/context?${new URLSearchParams(query)}`;

/**
 * Decision assertions run inside the disposable core process so they reuse the
 * already-bootstrapped owner session and the same request/browser/redaction
 * helpers. No owner credential is provisioned and no second Compose helper is
 * started.
 */
export async function runDecisionAssertions({
  origin,
  pool,
  workspace,
  ownerId,
  owner,
  request,
  browser,
  secrets,
  key,
}) {
  assert.ok(
    new URL(origin).origin === 'http://app:3000',
    'Decision assertions require the disposable app origin.',
  );
  assert.ok(
    owner?.cookie && owner?.csrf,
    'Decision assertions require the core owner session.',
  );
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
  function error(response, expected, code) {
    status(response, expected);
    assert.equal(response.value.error.code, code);
  }

  /**
   * A distinct real human workspace member, created through the normal
   * invitation flow: the owner issues the invitation and the invitee accepts it
   * over HTTP, which establishes a genuine session cookie. The project role is
   * granted through the ordinary member route.
   *
   * `login` is a safe slug separate from the human-readable `display_name`; the
   * exact issue payload is validated against the shared invitation contract
   * before it is submitted.
   */
  async function inviteHuman({ label, slug }, options = {}) {
    const invitePassword = randomBytes(32).toString('base64url');
    secrets.add(invitePassword);
    const issueInput = {
      login: `${slug}.${randomBytes(6).toString('hex')}`,
      display_name: label,
    };
    assert.ok(
      contracts.userInvitationCreateSchema.safeParse(issueInput).success,
      'The invitation fixture must match the exact create contract.',
    );
    const issued = await request(owner, 'POST', '/users/invitations', {
      body: issueInput,
      idem: key(),
    });
    status(issued, 201);
    assert.ok(
      contracts.userInvitationIssueResponseSchema.safeParse(issued.value)
        .success,
    );
    const inviteLogin = issued.value.invitation.login;
    /**
     * The public acceptance route is CSRF-protected, so establish the ordinary
     * cookie + token context first.
     */
    const acceptCsrf = await request(null, 'GET', '/auth/csrf');
    status(acceptCsrf, 200);
    const acceptActor = browser(
      acceptCsrf,
      'Invitation acceptance CSRF must issue a cookie',
    );
    const accepted = await request(acceptActor, 'POST', '/auth/accept-invite', {
      body: {
        token: issued.value.invite_token,
        password: invitePassword,
        display_name: label,
      },
    });
    status(accepted, 201);
    assert.ok(
      contracts.acceptInviteResponseSchema.safeParse(accepted.value).success,
    );
    const principalId = accepted.value.principal.id;
    /**
     * Acceptance returns identity, not a login. Sign this distinct invitee in
     * through the same ordinary CSRF + login flow and use that session.
     */
    const loginCsrf = await request(null, 'GET', '/auth/csrf');
    status(loginCsrf, 200);
    const loginActor = browser(
      loginCsrf,
      'Invitee login CSRF must issue a cookie',
    );
    const signedIn = await request(loginActor, 'POST', '/auth/login', {
      body: { login: inviteLogin, password: invitePassword },
    });
    status(signedIn, 200);
    const actor = browser(
      signedIn,
      'Invitee login must issue a rotated cookie',
    );
    if (options.projectId !== undefined) {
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
    return { actor, principalId };
  }

  function decision(response, expected = 200) {
    status(response, expected);
    assert.ok(
      contracts.decisionWriteResponseSchema.safeParse(response.value).success,
      'Decision write response must match the exact shared envelope',
    );
    const value = response.value.decision;
    assert.equal(response.headers.get('etag'), `"${value.version}"`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return value;
  }
  function decisionRead(response, expected = 200) {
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
    const input = {
      addressee_id: ownerId,
      text: 'Should we ship staged ordering?',
      ...body,
    };
    assert.ok(
      contracts.projectQuestionCreateSchema.safeParse(input).success,
      'The question fixture must match the exact create contract.',
    );
    const response = await request(
      owner,
      'POST',
      `/projects/${projectId}/questions`,
      {
        body: input,
        idem: key(),
      },
    );
    status(response, 201);
    assert.ok(
      contracts.questionWriteResponseSchema.safeParse(response.value).success,
    );
    return response.value.question;
  };
  const answerQuestion = async (question, body) => {
    const input = {
      answer: 'Ship staged ordering after the contract lands.',
      ...body,
    };
    assert.ok(
      contracts.questionAnswerSchema.safeParse(input).success,
      'The answer fixture must match the exact answer contract.',
    );
    const response = await request(
      owner,
      'POST',
      `/questions/${question.id}/answers`,
      {
        body: input,
        version: question.version,
        idem: key(),
      },
    );
    status(response, 200);
    assert.ok(
      contracts.questionWriteResponseSchema.safeParse(response.value).success,
    );
    return response.value.question;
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

  const project = await makeProject('Decision assertions');
  const task = await createTask(project.id, { description: 'Scoped work' });
  const question = await createQuestion(project.id);
  const answered = await answerQuestion(question, {
    answer: 'Ship staged ordering after the contract lands.',
  });
  agent = await agentFixture('decision-agent');
  await domain.setProjectAccess(pool, {
    projectId: project.id,
    principalId: agent.principalId,
    level: 'write',
    pullEnabled: false,
  });
  const contributorFixture = await inviteHuman(
    { label: 'Decision contributor', slug: 'decision-contributor' },
    { projectId: project.id, projectRole: 'contributor' },
  );
  contributor = contributorFixture.actor;
  const outsiderFixture = await inviteHuman({
    label: 'Decision outsider',
    slug: 'decision-outsider',
  });
  outsider = outsiderFixture.actor;
  const maintainerFixture = await inviteHuman(
    { label: 'Decision maintainer', slug: 'decision-maintainer' },
    { projectId: project.id, projectRole: 'maintainer' },
  );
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
        contracts.searchDecisionResponseSchema.safeParse(search.value).success,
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
        contracts.decisionHistoryResponseSchema.safeParse(history.value)
          .success,
      );
      assert.ok(history.value.history.some((item) => item.event === 'revised'));
      const revisions = await request(
        owner,
        'GET',
        `${decisionPath(project.id, created.id)}/revisions`,
      );
      status(revisions, 200);
      assert.equal(revisions.value.revisions.length, 2);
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
      assert.ok(
        history.value.history.some((item) => item.event === 'accepted'),
      );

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

  await check(
    'supersession is atomic and preserves both revisions',
    async () => {
      const first = decision(
        await writeDecision(owner, project.id, {
          title: 'First decision',
          body: 'Superseded body.',
        }),
        201,
      );
      const accepted = decision(
        await bindDecision(owner, project.id, first, 'accept', {
          reason: 'ok',
        }),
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
      const old = decisionRead(
        await readDecision(owner, project.id, accepted.id),
      );
      assert.equal(old.state, 'superseded');
      assert.equal(old.successor_id, successor.id);
      const revisions = await request(
        owner,
        'GET',
        `${decisionPath(project.id, successor.id)}/revisions`,
      );
      status(revisions, 200);
      assert.equal(revisions.value.revisions.length, 1);
      const oldRevisions = await request(
        owner,
        'GET',
        `${decisionPath(project.id, accepted.id)}/revisions`,
      );
      status(oldRevisions, 200);
      assert.equal(oldRevisions.value.revisions.length, 1);
      // A terminal state refuses a second binding transition.
      const terminal = await bindDecision(owner, project.id, old, 'accept', {
        reason: 'terminal',
      });
      error(terminal, 409, 'invalid_transition');
      // A stale version is refused on a still-proposed decision whose newer
      // version follows an actual revision.
      const staleProposed = decision(
        await writeDecision(owner, project.id, {
          title: 'Stale version decision',
          body: 'First body.',
        }),
        201,
      );
      const revised = decision(
        await reviseDecision(owner, project.id, staleProposed, {
          body: 'Second body.',
        }),
        200,
      );
      assert.equal(revised.version, 2);
      const stale = await bindDecision(
        owner,
        project.id,
        revised,
        'accept',
        { reason: 'stale' },
        key(),
        revised.version - 1,
      );
      error(stale, 409, 'conflict_stale_version');
    },
  );

  await check(
    'task_id filtering applies before pagination and keeps the cursor bound',
    async () => {
      // A dedicated task isolates the filtered result: other decisions in this
      // project also link the shared fixture task.
      const filterTask = await createTask(project.id, {
        description: 'Dedicated decision filter target',
      });
      // The linked record is seeded first, so it is the oldest and belongs to the
      // second page of the newest-first list.
      const linked = decision(
        await writeDecision(owner, project.id, {
          title: 'Linked decision oldest',
          body: 'Body',
          links: [{ task_id: filterTask.id }],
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
        await listDecisions(owner, project.id, {
          task_id: filterTask.id,
          limit: 10,
        }),
      );
      assert.deepEqual(
        filtered.decisions.map((item) => item.id),
        [linked.id],
      );
      // An unfiltered cursor is bound to its own task filter and cannot be
      // replayed against a different one.
      const mixed = await listDecisions(owner, project.id, {
        task_id: filterTask.id,
        cursor: firstPage.next_cursor ?? '',
      });
      error(mixed, 400, 'validation_failed');
      const outside = await listDecisions(outsider, project.id);
      error(outside, 404, 'not_found');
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
        contextPath(project.id, { decisions: 'true', limit: '1' }),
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
      const continuation = withDecisions.value.decisions.continuation;
      assert.ok(continuation.path.endsWith('/decisions'));
      assert.equal(
        withDecisions.value.truncation.sections.some(
          (item) => item.section === 'decisions',
        ),
        true,
      );
      const continued = decisionList(
        await listDecisions(owner, project.id, continuation.query),
      );
      assert.ok(continued.decisions.length >= 1);
      assert.ok(continued.decisions.every((item) => item.state === 'accepted'));
      assert.ok(
        !continued.decisions.some((item) => item.id === accepted.id),
        'the continuation must not repeat the first accepted decision',
      );
    },
  );

  await check(
    'V1 export stays frozen while V2 carries the decision history',
    async () => {
      // A dedicated accepted decision gives the transfer a known binding
      // transition to compare source provenance against.
      const transferSource = decision(
        await writeDecision(owner, project.id, {
          title: 'Transfer source WP04',
          body: 'Binding body.',
        }),
        201,
      );
      const transferAccepted = decision(
        await bindDecision(owner, project.id, transferSource, 'accept', {
          reason: 'transfer',
        }),
        200,
      );
      const sourceHistory = await request(
        owner,
        'GET',
        `${decisionPath(project.id, transferAccepted.id)}/history`,
      );
      status(sourceHistory, 200);
      const binding = sourceHistory.value.history.find(
        (item) => item.event === 'accepted',
      );
      assert.ok(
        binding,
        'the source project must record the binding transition',
      );
      const searchDecision = async (projectId, query) => {
        const response = await request(
          owner,
          'GET',
          `/projects/${projectId}/decision-search?q=${encodeURIComponent(query)}`,
        );
        status(response, 200);
        assert.ok(
          contracts.searchDecisionResponseSchema.safeParse(response.value)
            .success,
        );
        return response.value.items;
      };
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
      const restored = decisionList(
        await listDecisions(owner, imported.value.project_id),
      );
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
      const restoredEvents = events.value.activity.filter(
        (item) => item.event === 'decision_restored',
      );
      assert.ok(restoredEvents.length > 0);

      /**
       * A self-export of the NATIVE target must be a true no-op: no decision,
       * audit or history row changes and no `project_imported` audit event.
       */
      const activityBefore = await request(
        owner,
        'GET',
        `/projects/${project.id}/activity?limit=100`,
      );
      status(activityBefore, 200);
      assert.ok(
        contracts.activityListResponseSchema.safeParse(activityBefore.value)
          .success,
      );
      const historyBefore = await request(
        owner,
        'GET',
        `${decisionPath(project.id, transferAccepted.id)}/history`,
      );
      status(historyBefore, 200);
      assert.ok(
        contracts.decisionHistoryResponseSchema.safeParse(historyBefore.value)
          .success,
      );
      const selfMerge = await request(
        owner,
        'POST',
        `/projects/${project.id}/import`,
        {
          body: {
            bundle: v2.value,
            strategy: 'merge_append_only',
            restore_decisions: true,
          },
          idem: key(),
        },
      );
      status(selfMerge, 200);
      assert.ok(
        contracts.projectImportV2ResponseSchema.safeParse(selfMerge.value)
          .success,
      );
      assert.equal(selfMerge.value.created.decisions, 0);
      assert.equal(selfMerge.value.created.decision_revision_links, 0);
      assert.equal(selfMerge.value.appended_history.decision_revisions, 0);
      assert.equal(selfMerge.value.appended_history.decision_events, 0);
      assert.equal(
        selfMerge.value.skipped.decisions,
        v2.value.decisions.length,
      );
      const activityAfter = await request(
        owner,
        'GET',
        `/projects/${project.id}/activity?limit=100`,
      );
      status(activityAfter, 200);
      assert.equal(
        activityAfter.value.activity.length,
        activityBefore.value.activity.length,
      );
      assert.equal(
        activityAfter.value.activity.filter(
          (item) => item.event === 'project_imported',
        ).length,
        activityBefore.value.activity.filter(
          (item) => item.event === 'project_imported',
        ).length,
      );
      const historyAfter = await request(
        owner,
        'GET',
        `${decisionPath(project.id, transferAccepted.id)}/history`,
      );
      status(historyAfter, 200);
      assert.deepEqual(historyAfter.value.history, historyBefore.value.history);
      const nativeList = decisionList(
        await listDecisions(owner, project.id, { limit: 100 }),
      );
      assert.equal(nativeList.decisions.length, v2.value.decisions.length);

      // A dry run reports the same decision counters without writing.
      const dryRun = await request(owner, 'POST', '/projects/import', {
        body: { bundle: v2.value, restore_decisions: true, dry_run: true },
        idem: key(),
      });
      status(dryRun, 200);
      assert.ok(dryRun.value.created.decisions > 0);
      assert.ok(dryRun.value.appended_history.decision_events > 0);

      /**
       * Re-export 1: merge the restored history into a fresh target. The new
       * attestation keeps the original binding actor/time as source provenance
       * and records the preceding restoration as a distinguishable entry.
       */
      const hop1Export = await request(
        owner,
        'GET',
        `/projects/${imported.value.project_id}/export?format=v2`,
      );
      status(hop1Export, 200);
      assert.equal(hop1Export.value.schema_version, 2);
      const mergeTarget = await makeProject('WP04 merge target');
      const hop2 = await request(
        owner,
        'POST',
        `/projects/${mergeTarget.id}/import`,
        {
          body: {
            bundle: hop1Export.value,
            strategy: 'merge_append_only',
            restore_decisions: true,
          },
          idem: key(),
        },
      );
      status(hop2, 200);
      assert.ok(
        contracts.projectImportV2ResponseSchema.safeParse(hop2.value).success,
      );
      assert.ok(hop2.value.created.decisions > 0);
      assert.ok(hop2.value.appended_history.decision_events > 0);
      const [hop2Decision] = await searchDecision(
        mergeTarget.id,
        'Transfer source WP04',
      );
      assert.ok(hop2Decision, 'hop2 must contain the transferred decision');
      const hop2History = await request(
        owner,
        'GET',
        `${decisionPath(mergeTarget.id, hop2Decision.id)}/history`,
      );
      status(hop2History, 200);
      assert.ok(
        contracts.decisionHistoryResponseSchema.safeParse(hop2History.value)
          .success,
      );
      const hop2Attestations = hop2History.value.history.filter(
        (item) => item.event === 'restored',
      );
      assert.equal(hop2Attestations.length, 1);
      assert.equal(hop2Attestations[0].metadata.local_attestation, true);
      assert.equal(
        hop2Attestations[0].metadata.source_actor_id,
        binding.actor_id,
      );
      assert.equal(
        hop2Attestations[0].metadata.source_created_at,
        binding.created_at,
      );
      const hop2Prior = hop2Attestations[0].metadata.source_restorations;
      assert.ok(Array.isArray(hop2Prior));
      assert.equal(hop2Prior.length, 1);

      /**
       * Third hop accumulates the preceding attestation without ever copying it
       * as a second locally authoritative restored event.
       */
      const hop2Export = await request(
        owner,
        'GET',
        `/projects/${mergeTarget.id}/export?format=v2`,
      );
      status(hop2Export, 200);
      const mergeTargetTwo = await makeProject('WP04 merge target two');
      const hop3 = await request(
        owner,
        'POST',
        `/projects/${mergeTargetTwo.id}/import`,
        {
          body: {
            bundle: hop2Export.value,
            strategy: 'merge_append_only',
            restore_decisions: true,
          },
          idem: key(),
        },
      );
      status(hop3, 200);
      assert.ok(
        contracts.projectImportV2ResponseSchema.safeParse(hop3.value).success,
      );
      const [hop3Decision] = await searchDecision(
        mergeTargetTwo.id,
        'Transfer source WP04',
      );
      assert.ok(hop3Decision, 'hop3 must contain the transferred decision');
      const hop3History = await request(
        owner,
        'GET',
        `${decisionPath(mergeTargetTwo.id, hop3Decision.id)}/history`,
      );
      status(hop3History, 200);
      const hop3Attestations = hop3History.value.history.filter(
        (item) => item.event === 'restored',
      );
      assert.equal(hop3Attestations.length, 1);
      assert.equal(
        hop3Attestations[0].metadata.source_actor_id,
        binding.actor_id,
      );
      const hop3Prior = hop3Attestations[0].metadata.source_restorations;
      assert.ok(Array.isArray(hop3Prior));
      assert.equal(hop3Prior.length, 2);
    },
  );

  await check(
    'auth session matrix over HTTP: contributor proposal, denial, revocation and replay',
    async () => {
      // A project writer may propose ...
      const proposal = decision(
        await writeDecision(contributor, project.id, {
          title: 'Contributor proposal',
          body: 'Body',
        }),
        201,
      );
      assert.equal(proposal.created_by_id, contributorFixture.principalId);
      // ... but a contributor is not a binding authority.
      const denied = await bindDecision(
        contributor,
        project.id,
        proposal,
        'accept',
        { reason: 'contributor self-bind' },
      );
      error(denied, 403, 'forbidden');
      const accepted = decision(
        await bindDecision(maintainer, project.id, proposal, 'accept', {
          reason: 'maintainer',
        }),
        200,
      );
      assert.equal(accepted.state, 'accepted');

      // A known key that already succeeded keeps its record across revocation.
      const knownKey = key();
      const first = decision(
        await writeDecision(
          contributor,
          project.id,
          { title: 'Replayed proposal', body: 'Body' },
          knownKey,
        ),
        201,
      );

      // A real revocation removes the grant and closes writes immediately: a
      // revoked session is an unknown project member, so the replayed key is
      // refused before idempotency can answer.
      const revoked = await request(
        owner,
        'DELETE',
        `/projects/${project.id}/members/${contributorFixture.principalId}`,
        { idem: key() },
      );
      status(revoked, 200);
      assert.equal(revoked.value.revoked, true);
      const afterRevocation = await writeDecision(
        contributor,
        project.id,
        { title: 'Replayed proposal', body: 'Body' },
        knownKey,
      );
      error(afterRevocation, 404, 'not_found');

      // Re-granting restores the write, and the same key replays the original
      // record instead of creating a second one.
      const regrant = await request(
        owner,
        'PUT',
        `/projects/${project.id}/members/${contributorFixture.principalId}`,
        { body: { role: 'contributor' }, idem: key() },
      );
      status(regrant, 200);
      assert.equal(regrant.value.role, 'contributor');
      const replayResponse = await writeDecision(
        contributor,
        project.id,
        { title: 'Replayed proposal', body: 'Body' },
        knownKey,
      );
      assert.equal(replayResponse.headers.get('idempotency-replayed'), 'true');
      const replay = decision(replayResponse, 201);
      assert.equal(replay.id, first.id);
    },
  );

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
      const read = decisionRead(
        await readDecision(owner, archived.id, created.id),
      );
      assert.equal(read.id, created.id);
      const write = await writeDecision(owner, archived.id, {
        title: 'Closed decision',
        body: 'Body',
      });
      error(write, 409, 'project_archived');
    },
  );

  console.log(
    `Decision assertions passed (${passed} real PostgreSQL/production HTTP groups).`,
  );
  return passed;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  throw new Error(
    'Decision assertions must run inside scripts/core-assertions.mjs.',
  );
}
