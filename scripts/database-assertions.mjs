import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

if (process.env.ARKEBRAID_TEST_DATABASE !== '1') {
  throw new Error(
    'Database assertions require ARKEBRAID_TEST_DATABASE=1 and a disposable database.',
  );
}
if (!process.env.DATABASE_URL) {
  throw new Error('Database assertions require DATABASE_URL.');
}

const { bootstrapOwner, checkDatabase, createDatabase, runMigrations } =
  await import('../packages/db/dist/index.js');
const { projects, workspaces } = await import('../packages/db/dist/schema.js');

const migrationsDirectory = decodeURIComponent(
  new URL('../packages/db/migrations/', import.meta.url).pathname,
);
const manifestJournal = JSON.parse(
  await readFile(
    path.join(migrationsDirectory, 'meta', '_journal.json'),
    'utf8',
  ),
);
const migrationCount = manifestJournal.entries.length;
const pendingTag = `${String(migrationCount).padStart(4, '0')}_broken`;
const database = createDatabase(process.env.DATABASE_URL);
const competingDatabase = createDatabase(process.env.DATABASE_URL);
const { pool } = database;
const migrationOptions = {
  migrationsDirectory,
  appliedBy: 'p12-database-assertions',
};
const ownerOptions = {
  workspaceName: 'Foundation workspace',
  ownerDisplayName: 'Foundation owner',
};
const ids = {
  workspace: '00000000-0000-4000-8000-000000000001',
  owner: '00000000-0000-4000-8000-000000000002',
  secondWorkspace: '00000000-0000-4000-8000-000000000010',
  secondMember: '00000000-0000-4000-8000-000000000011',
  generalProject: '00000000-0000-4000-8000-000000000020',
  secondProject: '00000000-0000-4000-8000-000000000021',
  otherProject: '00000000-0000-4000-8000-000000000022',
  additionalMember: '00000000-0000-4000-8000-000000000030',
  parentTask: '00000000-0000-4000-8000-000000000041',
  childTask: '00000000-0000-4000-8000-000000000042',
  foreignTask: '00000000-0000-4000-8000-000000000043',
  otherTask: '00000000-0000-4000-8000-000000000044',
  idea: '00000000-0000-4000-8000-000000000045',
  ideaTask: '00000000-0000-4000-8000-000000000046',
};
let passedChecks = 0;
let temporaryDirectory;

async function check(name, assertion) {
  await assertion();
  passedChecks += 1;
  console.log(`PASS ${name}`);
}

async function expectSqlState(statement, values, code) {
  await assert.rejects(() => pool.query(statement, values), { code });
}

async function assertHealthy() {
  await checkDatabase(pool, { migrationsDirectory });
  const repeated = await runMigrations(pool, migrationOptions);
  assert.equal(repeated.applied, 0);
  assert.equal(repeated.total, migrationCount);
}

async function migrationCopy(name) {
  const directory = path.join(temporaryDirectory, name);
  await cp(migrationsDirectory, directory, { recursive: true });
  return directory;
}

async function readJournal(directory) {
  return JSON.parse(
    await readFile(path.join(directory, 'meta', '_journal.json'), 'utf8'),
  );
}

async function writeJournal(directory, journal) {
  await writeFile(
    path.join(directory, 'meta', '_journal.json'),
    `${JSON.stringify(journal, null, 2)}\n`,
  );
}

async function assertMigrationFilesRejected(name, mutate) {
  const directory = await migrationCopy(name);
  await mutate(directory);
  await assert.rejects(() =>
    runMigrations(pool, {
      ...migrationOptions,
      migrationsDirectory: directory,
    }),
  );
  await assertHealthy();
}

try {
  // Each pool initially has one connection, so a leaked migration lock fails
  // promptly when the other pool checks the database after a failed migration.
  await Promise.all([
    pool.query("SET lock_timeout = '5s'"),
    competingDatabase.pool.query("SET lock_timeout = '5s'"),
  ]);

  await check(
    'concurrent first migrations apply the foundation exactly once',
    async () => {
      const outcomes = await Promise.all([
        runMigrations(pool, migrationOptions),
        runMigrations(competingDatabase.pool, {
          ...migrationOptions,
          appliedBy: 'p12-competing-migrator',
        }),
      ]);
      assert.deepEqual(outcomes.map((outcome) => outcome.applied).sort(), [
        0,
        migrationCount,
      ]);
      for (const outcome of outcomes)
        assert.equal(outcome.total, migrationCount);

      const { rows } = await pool.query(
        'SELECT idx, tag, checksum, applied_at, applied_by, app_version FROM public.arkebraid_migrations ORDER BY idx',
      );
      assert.equal(rows.length, migrationCount);
      assert.deepEqual(
        rows.map((row) => row.tag),
        manifestJournal.entries.map((entry) => entry.tag),
      );
      assert.equal(rows[0].idx, 0);
      assert.equal(rows[0].tag, '0000_foundation');
      assert.match(rows[0].checksum, /^[a-f0-9]{64}$/);
      assert.ok(rows[0].applied_at);
      assert.ok(rows[0].applied_by);
      assert.ok(rows[0].app_version);
    },
  );

  await check(
    'repeated migrations are a no-op and readiness passes',
    assertHealthy,
  );

  await check(
    'concurrent owner bootstrap creates one owner and default preferences',
    async () => {
      const outcomes = await Promise.all([
        bootstrapOwner(pool, ownerOptions),
        bootstrapOwner(competingDatabase.pool, ownerOptions),
      ]);
      for (const outcome of outcomes) {
        assert.equal(outcome.workspaceId, ids.workspace);
        assert.equal(outcome.ownerId, ids.owner);
      }
      for (const table of [
        'workspaces',
        'principals',
        'memberships',
        'preferences',
      ]) {
        const { rows } = await pool.query(
          `SELECT count(*)::int AS count FROM ${table}`,
        );
        assert.equal(rows[0].count, 1, `bootstrap duplicated ${table}`);
      }
      const { rows } = await pool.query(
        `SELECT w.name, p.kind, p.display_name, p.status, m.role,
              pref.locale, pref.timezone, pref.theme
         FROM workspaces w
         JOIN principals p ON p.workspace_id = w.id
         JOIN memberships m ON m.workspace_id = w.id AND m.principal_id = p.id
         JOIN preferences pref ON pref.workspace_id = w.id AND pref.principal_id = p.id
        WHERE w.id = $1 AND p.id = $2`,
        [ids.workspace, ids.owner],
      );
      assert.deepEqual(rows, [
        {
          name: ownerOptions.workspaceName,
          kind: 'human',
          display_name: ownerOptions.ownerDisplayName,
          status: 'active',
          role: 'owner',
          locale: 'en',
          timezone: 'UTC',
          theme: 'system',
        },
      ]);
    },
  );

  await check(
    'repeated bootstrap preserves edited names and preferences',
    async () => {
      await pool.query('UPDATE workspaces SET name = $1 WHERE id = $2', [
        'Edited workspace',
        ids.workspace,
      ]);
      await pool.query(
        'UPDATE principals SET display_name = $1 WHERE id = $2',
        ['Edited owner', ids.owner],
      );
      await pool.query(
        'UPDATE preferences SET locale = $1, timezone = $2, theme = $3 WHERE workspace_id = $4 AND principal_id = $5',
        ['de', 'Europe/Berlin', 'dark', ids.workspace, ids.owner],
      );
      await bootstrapOwner(pool, ownerOptions);
      const { rows } = await pool.query(
        `SELECT w.name, p.display_name, pref.locale, pref.timezone, pref.theme
         FROM workspaces w
         JOIN principals p ON p.workspace_id = w.id
         JOIN preferences pref ON pref.workspace_id = w.id AND pref.principal_id = p.id
        WHERE w.id = $1 AND p.id = $2`,
        [ids.workspace, ids.owner],
      );
      assert.deepEqual(rows, [
        {
          name: 'Edited workspace',
          display_name: 'Edited owner',
          locale: 'de',
          timezone: 'Europe/Berlin',
          theme: 'dark',
        },
      ]);
    },
  );

  await check(
    'bootstrap rejects a conflicting principal kind without overwriting it',
    async () => {
      await pool.query("UPDATE principals SET kind = 'agent' WHERE id = $1", [
        ids.owner,
      ]);
      try {
        await assert.rejects(() => bootstrapOwner(pool, ownerOptions));
        const { rows } = await pool.query(
          'SELECT kind FROM principals WHERE id = $1',
          [ids.owner],
        );
        assert.equal(rows[0].kind, 'agent');
      } finally {
        await pool.query("UPDATE principals SET kind = 'human' WHERE id = $1", [
          ids.owner,
        ]);
      }
    },
  );

  await check(
    'bootstrap rejects a disabled owner without reactivating it',
    async () => {
      await pool.query(
        "UPDATE principals SET status = 'disabled' WHERE id = $1",
        [ids.owner],
      );
      try {
        await assert.rejects(() => bootstrapOwner(pool, ownerOptions));
        const { rows } = await pool.query(
          'SELECT status FROM principals WHERE id = $1',
          [ids.owner],
        );
        assert.equal(rows[0].status, 'disabled');
      } finally {
        await pool.query(
          "UPDATE principals SET status = 'active' WHERE id = $1",
          [ids.owner],
        );
      }
    },
  );

  await check(
    'bootstrap rejects an existing conflicting owner membership role',
    async () => {
      await pool.query(
        "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND principal_id = $2",
        [ids.workspace, ids.owner],
      );
      try {
        await assert.rejects(() => bootstrapOwner(pool, ownerOptions));
        const { rows } = await pool.query(
          'SELECT role FROM memberships WHERE workspace_id = $1 AND principal_id = $2',
          [ids.workspace, ids.owner],
        );
        assert.equal(rows[0].role, 'member');
      } finally {
        await pool.query(
          "UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND principal_id = $2",
          [ids.workspace, ids.owner],
        );
      }
      await bootstrapOwner(pool, ownerOptions);
    },
  );

  await check('Drizzle selects the actual seeded schema', async () => {
    const rows = await database.orm.select().from(workspaces);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, ids.workspace);
    assert.equal(rows[0].name, 'Edited workspace');
    assert.deepEqual(await database.orm.query.claims.findMany(), []);
    assert.deepEqual(await database.orm.query.taskCompletions.findMany(), []);
    assert.deepEqual(await database.orm.query.questions.findMany(), []);
    assert.deepEqual(await database.orm.query.answerRevisions.findMany(), []);
    assert.deepEqual(await database.orm.query.questionEvents.findMany(), []);
    assert.deepEqual(await database.orm.query.comments.findMany(), []);
    assert.deepEqual(await database.orm.query.taskProgress.findMany(), []);
    assert.deepEqual(await database.orm.query.notifications.findMany(), []);
    assert.deepEqual(
      await database.orm.query.notificationChannels.findMany(),
      [],
    );
    assert.deepEqual(
      await database.orm.query.notificationDeliveries.findMany(),
      [],
    );
  });

  await check(
    'general projects work with nullable repository metadata',
    async () => {
      await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2)', [
        ids.secondWorkspace,
        'Second workspace',
      ]);
      await pool.query(
        'INSERT INTO principals (id, workspace_id, kind, display_name) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)',
        [
          ids.secondMember,
          ids.secondWorkspace,
          'agent',
          'Second workspace agent',
          ids.additionalMember,
          ids.workspace,
          'human',
          'Additional member',
        ],
      );
      await pool.query(
        "INSERT INTO memberships (workspace_id, principal_id, role) VALUES ($1, $2, 'member'), ($3, $4, 'member')",
        [
          ids.secondWorkspace,
          ids.secondMember,
          ids.workspace,
          ids.additionalMember,
        ],
      );
      await pool.query(
        'INSERT INTO preferences (workspace_id, principal_id) VALUES ($1, $2), ($3, $4)',
        [
          ids.secondWorkspace,
          ids.secondMember,
          ids.workspace,
          ids.additionalMember,
        ],
      );
      await pool.query(
        'INSERT INTO projects (id, workspace_id, name) VALUES ($1, $2, $3), ($4, $5, $6)',
        [
          ids.generalProject,
          ids.workspace,
          'General project',
          ids.secondProject,
          ids.secondWorkspace,
          'Second workspace project',
        ],
      );
      const rows = await database.orm.select().from(projects);
      const project = rows.find((row) => row.id === ids.generalProject);
      assert.ok(project);
      assert.equal(project.description, '');
      assert.equal(project.objective, '');
      assert.equal(project.workingRules, '');
      assert.equal(project.status, 'active');
      assert.equal(project.version, 1);
      assert.equal(project.repoUrl, null);
      assert.equal(project.repoDefaultBranch, null);
      assert.equal(project.repoMonorepoDir, null);
    },
  );

  await check(
    'cross-workspace memberships and preferences are rejected',
    async () => {
      await expectSqlState(
        "INSERT INTO memberships (workspace_id, principal_id, role) VALUES ($1, $2, 'member')",
        [ids.workspace, ids.secondMember],
        '23503',
      );
      await expectSqlState(
        'INSERT INTO preferences (workspace_id, principal_id) VALUES ($1, $2)',
        [ids.workspace, ids.secondMember],
        '23503',
      );
    },
  );

  await check(
    'task parent and claim-free completion references stay in scope',
    async () => {
      const {
        parentTask: parentId,
        childTask: childId,
        foreignTask: foreignTaskId,
      } = ids;
      await pool.query(
        `INSERT INTO tasks (id, workspace_id, project_id, number, title, lifecycle, position, created_by_id)
       VALUES ($1, $2, $3, 1, 'Grouping task', 'done', 1, $4),
              ($5, $2, $3, 2, 'Child task', 'done', 2, $4),
              ($6, $7, $8, 1, 'Foreign task', 'done', 1, $9)`,
        [
          parentId,
          ids.workspace,
          ids.generalProject,
          ids.owner,
          childId,
          foreignTaskId,
          ids.secondWorkspace,
          ids.secondProject,
          ids.secondMember,
        ],
      );
      await pool.query('UPDATE tasks SET parent_id = $2 WHERE id = $1', [
        childId,
        parentId,
      ]);
      await expectSqlState(
        'UPDATE tasks SET parent_id = id WHERE id = $1',
        [childId],
        '23514',
      );
      await expectSqlState(
        'UPDATE tasks SET parent_id = $2 WHERE id = $1',
        [childId, foreignTaskId],
        '23503',
      );
      const insertCompletion = `
      INSERT INTO task_completions (workspace_id, project_id, task_id, author_id, result)
      VALUES ($1, $2, $3, $4, 'Grouping result') RETURNING generation`;
      const completion = await pool.query(insertCompletion, [
        ids.workspace,
        ids.generalProject,
        parentId,
        ids.owner,
      ]);
      assert.equal(completion.rows[0].generation, null);
      await expectSqlState(
        insertCompletion,
        [ids.workspace, ids.generalProject, foreignTaskId, ids.owner],
        '23503',
      );
      const child = await pool.query(
        'SELECT parent_id FROM tasks WHERE id = $1',
        [childId],
      );
      assert.equal(child.rows[0].parent_id, parentId);
    },
  );

  await check(
    'dependency storage confines both task endpoints and author, rejects self edges and prevents duplicate pairs',
    async () => {
      await pool.query(
        "INSERT INTO projects (id, workspace_id, name) VALUES ($1, $2, 'Other project in the same workspace')",
        [ids.otherProject, ids.workspace],
      );
      await pool.query(
        `INSERT INTO tasks (id, workspace_id, project_id, number, title, position, created_by_id)
         VALUES ($1, $2, $3, 1, 'Other project task', 1, $4)`,
        [ids.otherTask, ids.workspace, ids.otherProject, ids.owner],
      );
      const insert = `INSERT INTO task_dependencies (
        workspace_id, project_id, prerequisite_project_id, prerequisite_task_id, dependent_task_id, created_by_id
      ) VALUES ($1, $2, $3, $4, $5, $6)`;
      const scope = [ids.workspace, ids.generalProject, ids.generalProject];
      const edge = [...scope, ids.childTask, ids.parentTask, ids.owner];
      for (const invalid of [
        [...scope, ids.otherTask, ids.parentTask, ids.owner],
        [...scope, ids.childTask, ids.otherTask, ids.owner],
        [...scope, ids.foreignTask, ids.parentTask, ids.owner],
        [...scope, ids.childTask, ids.parentTask, ids.secondMember],
      ])
        await expectSqlState(insert, invalid, '23503');
      await expectSqlState(
        insert,
        [...scope, ids.childTask, ids.childTask, ids.owner],
        '23514',
      );
      await pool.query(insert, edge);
      await expectSqlState(insert, edge, '23505');
    },
  );

  await check(
    'manual blockers enforce scoped attribution, Unicode length and one active row while retaining cleared history',
    async () => {
      const insert = `INSERT INTO manual_blockers (
        workspace_id, project_id, task_id, set_by_id, reason
      ) VALUES ($1, $2, $3, $4, $5) RETURNING id`;
      const scope = [ids.workspace, ids.generalProject];
      const actor = [...scope, ids.parentTask, ids.owner];
      await expectSqlState(
        insert,
        [...scope, ids.otherTask, ids.owner, 'Wait'],
        '23503',
      );
      await expectSqlState(
        insert,
        [...scope, ids.parentTask, ids.secondMember, 'Wait'],
        '23503',
      );
      for (const reason of ['', ' \t\n ', '🚀'.repeat(1001)])
        await expectSqlState(insert, [...actor, reason], '23514');

      const originalReason = '🚀'.repeat(1000);
      const original = await pool.query(insert, [...actor, originalReason]);
      const originalId = original.rows[0].id;
      await expectSqlState(insert, [...actor, 'Replacement'], '23505');
      await expectSqlState(
        'UPDATE manual_blockers SET cleared_at = clock_timestamp() WHERE id = $1',
        [originalId],
        '23514',
      );
      const clear = `UPDATE manual_blockers
        SET cleared_at = clock_timestamp(), cleared_by_id = $2 WHERE id = $1`;
      await expectSqlState(clear, [originalId, ids.secondMember], '23503');
      await pool.query(clear, [originalId, ids.additionalMember]);
      await pool.query(insert, [...actor, 'Replacement']);
      const { rows } = await pool.query(
        `SELECT reason, set_by_id, cleared_by_id, cleared_at IS NOT NULL AS cleared
         FROM manual_blockers WHERE task_id = $1 ORDER BY cleared DESC`,
        [ids.parentTask],
      );
      assert.deepEqual(rows, [
        {
          reason: originalReason,
          set_by_id: ids.owner,
          cleared_by_id: ids.additionalMember,
          cleared: true,
        },
        {
          reason: 'Replacement',
          set_by_id: ids.owner,
          cleared_by_id: null,
          cleared: false,
        },
      ]);
    },
  );

  await check(
    'idea storage confines authors and enforces version, authored text and transition shape',
    async () => {
      const insert = `INSERT INTO public.ideas (
        id, workspace_id, project_id, created_by_id, title, description
      ) VALUES ($1, $2, $3, $4, $5, $6)`;
      const scope = [ids.idea, ids.workspace, ids.generalProject];
      await expectSqlState(
        insert,
        [...scope, ids.secondMember, 'Idea', 'Detail'],
        '23503',
      );
      await expectSqlState(
        insert,
        [ids.idea, ids.workspace, ids.secondProject, ids.owner, 'Idea', ''],
        '23503',
      );
      for (const title of ['', ' \t\n ', '🚀'.repeat(201)])
        await expectSqlState(insert, [...scope, ids.owner, title, ''], '23514');
      await expectSqlState(
        insert,
        [...scope, ids.owner, 'Idea', '🚀'.repeat(20_001)],
        '23514',
      );
      await pool.query(insert, [
        ...scope,
        ids.owner,
        '  Idee / Café 😀  ',
        '  Preserve exact source content / e\u0301\r\n',
      ]);
      for (const assignment of [
        'version = 0',
        'converted_at = clock_timestamp()',
        'trashed_by_id = created_by_id',
        'converted_at = clock_timestamp(), converted_by_id = created_by_id, trashed_at = clock_timestamp(), trashed_by_id = created_by_id',
      ])
        await expectSqlState(
          `UPDATE public.ideas SET ${assignment} WHERE id = $1`,
          [ids.idea],
          '23514',
        );
      const markConverted = `UPDATE public.ideas
        SET converted_at = clock_timestamp(), converted_by_id = $2, version = version + 1
        WHERE id = $1`;
      await expectSqlState(
        markConverted,
        [ids.idea, ids.secondMember],
        '23503',
      );
      await pool.query(markConverted, [ids.idea, ids.additionalMember]);
    },
  );

  await check(
    'the idea origin key rejects foreign origins and a second task even after the first is trashed',
    async () => {
      const link = 'UPDATE public.tasks SET origin_idea_id = $1 WHERE id = $2';
      for (const foreignTask of [ids.otherTask, ids.foreignTask])
        await expectSqlState(link, [ids.idea, foreignTask], '23503');
      await pool.query(
        `INSERT INTO public.tasks (
          id, workspace_id, project_id, number, title, description, position, created_by_id, origin_idea_id
        ) SELECT $2, workspace_id, project_id, 3, title, description, 3, converted_by_id, id
          FROM public.ideas WHERE id = $1`,
        [ids.idea, ids.ideaTask],
      );
      await expectSqlState(link, [ids.idea, ids.childTask], '23505');
      await pool.query(
        'UPDATE public.tasks SET trashed_at = clock_timestamp(), trashed_by_id = created_by_id WHERE id = $1',
        [ids.ideaTask],
      );
      await expectSqlState(link, [ids.idea, ids.childTask], '23505');
      const { rows } = await pool.query(
        `SELECT t.id, t.title = i.title AS same_title, t.description = i.description AS same_description,
                i.created_by_id AS source_author, t.created_by_id AS converter
         FROM public.ideas i JOIN public.tasks t ON t.origin_idea_id = i.id WHERE i.id = $1`,
        [ids.idea],
      );
      assert.deepEqual(rows, [
        {
          id: ids.ideaTask,
          same_title: true,
          same_description: true,
          source_author: ids.owner,
          converter: ids.additionalMember,
        },
      ]);
    },
  );

  await check(
    'comment storage enforces exactly one scoped target and durable attribution',
    async () => {
      const { rows: questions } = await pool.query(
        `INSERT INTO public.questions (workspace_id, project_id, task_id, requester_id, addressee_id, text)
         VALUES ($1,$2,$3,$4,$5,'Retained question'), ($1,$6,$7,$4,$5,'Other project question')
         RETURNING id`,
        [
          ids.workspace,
          ids.generalProject,
          ids.parentTask,
          ids.owner,
          ids.additionalMember,
          ids.otherProject,
          ids.otherTask,
        ],
      );
      const [question, otherQuestion] = questions.map(({ id }) => id);
      const insert = `INSERT INTO public.comments (workspace_id, project_id, task_id, question_id, author_id, text)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,task_id,question_id,author_id,text`;
      const scope = [ids.workspace, ids.generalProject];
      for (const targets of [
        [null, null],
        [ids.parentTask, question],
      ])
        await expectSqlState(
          insert,
          [...scope, ...targets, ids.owner, 'One target required'],
          '23514',
        );
      for (const [taskId, questionId, actor] of [
        [ids.otherTask, null, ids.owner],
        [ids.foreignTask, null, ids.owner],
        [null, otherQuestion, ids.owner],
        [null, question, ids.secondMember],
      ])
        await expectSqlState(
          insert,
          [...scope, taskId, questionId, actor, 'Wrong scope'],
          '23503',
        );
      for (const text of ['', ' \r\n\t ', '🌍'.repeat(20_001)])
        await expectSqlState(
          insert,
          [...scope, ids.parentTask, null, ids.owner, text],
          '23514',
        );

      const taskText = '  Travail sauvegardé / e\u0301 🌍\r\n  ';
      const questionText = '  Contenido preservado / Café ☀️  ';
      const {
        rows: [taskComment],
      } = await pool.query(insert, [
        ...scope,
        ids.parentTask,
        null,
        ids.owner,
        taskText,
      ]);
      const {
        rows: [questionComment],
      } = await pool.query(insert, [
        ...scope,
        null,
        question,
        ids.additionalMember,
        questionText,
      ]);
      assert.deepEqual(taskComment, {
        id: taskComment.id,
        task_id: ids.parentTask,
        question_id: null,
        author_id: ids.owner,
        text: taskText,
      });
      assert.deepEqual(questionComment, {
        id: questionComment.id,
        task_id: null,
        question_id: question,
        author_id: ids.additionalMember,
        text: questionText,
      });
      await expectSqlState(
        'UPDATE public.comments SET text=$2 WHERE id=$1',
        [taskComment.id, 'Rewrite task comment'],
        '55000',
      );
      await expectSqlState(
        'DELETE FROM public.comments WHERE id=$1',
        [questionComment.id],
        '55000',
      );
      await expectSqlState('TRUNCATE public.comments', [], '55000');
      const rows = await database.orm.query.comments.findMany();
      assert.deepEqual(
        new Map(rows.map(({ id, text }) => [id, text])),
        new Map([
          [taskComment.id, taskText],
          [questionComment.id, questionText],
        ]),
      );
    },
  );

  await check(
    'project access rejects foreign workspace projects and members',
    async () => {
      await expectSqlState(
        "INSERT INTO project_access (workspace_id, project_id, principal_id, level, role) VALUES ($1, $2, $3, 'read', 'viewer')",
        [ids.workspace, ids.secondProject, ids.owner],
        '23503',
      );
      await expectSqlState(
        "INSERT INTO project_access (workspace_id, project_id, principal_id, level, role) VALUES ($1, $2, $3, 'read', 'viewer')",
        [ids.secondWorkspace, ids.secondProject, ids.owner],
        '23503',
      );
    },
  );

  await check(
    'a second workspace owner violates the unique owner constraint',
    async () => {
      await expectSqlState(
        "UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND principal_id = $2",
        [ids.workspace, ids.additionalMember],
        '23505',
      );
    },
  );

  await check('pull access requires write permission', async () => {
    await expectSqlState(
      "INSERT INTO project_access (workspace_id, project_id, principal_id, level, pull_enabled) VALUES ($1, $2, $3, 'read', true)",
      [ids.workspace, ids.generalProject, ids.owner],
      '23514',
    );
    await pool.query(
      "INSERT INTO project_access (workspace_id, project_id, principal_id, level, role, pull_enabled) VALUES ($1, $2, $3, 'write', 'contributor', true), ($4, $5, $6, 'write', 'contributor', true)",
      [
        ids.workspace,
        ids.generalProject,
        ids.owner,
        ids.secondWorkspace,
        ids.secondProject,
        ids.secondMember,
      ],
    );
    await expectSqlState(
      "UPDATE project_access SET level = 'read' WHERE project_id = $1 AND principal_id = $2",
      [ids.generalProject, ids.owner],
      '23514',
    );
  });

  await check(
    'invalid statuses, access levels and preferences are rejected',
    async () => {
      await expectSqlState(
        "UPDATE projects SET status = 'invalid' WHERE id = $1",
        [ids.generalProject],
        '23514',
      );
      await expectSqlState(
        "UPDATE principals SET status = 'invalid' WHERE id = $1",
        [ids.owner],
        '23514',
      );
      await expectSqlState(
        "UPDATE principals SET kind = 'invalid' WHERE id = $1",
        [ids.owner],
        '23514',
      );
      await expectSqlState(
        "UPDATE memberships SET role = 'invalid' WHERE principal_id = $1",
        [ids.additionalMember],
        '23514',
      );
      await expectSqlState(
        "UPDATE project_access SET level = 'invalid' WHERE project_id = $1",
        [ids.generalProject],
        '23514',
      );
      await expectSqlState(
        "UPDATE preferences SET locale = 'it' WHERE principal_id = $1",
        [ids.owner],
        '23514',
      );
      await expectSqlState(
        "UPDATE preferences SET theme = 'invalid' WHERE principal_id = $1",
        [ids.owner],
        '23514',
      );
    },
  );

  await check(
    'blank names and timezone and a zero project version are rejected',
    async () => {
      const whitespace = ' \t\n';
      await expectSqlState(
        'UPDATE workspaces SET name = $1 WHERE id = $2',
        [whitespace, ids.workspace],
        '23514',
      );
      await expectSqlState(
        'UPDATE principals SET display_name = $1 WHERE id = $2',
        [whitespace, ids.owner],
        '23514',
      );
      await expectSqlState(
        'UPDATE projects SET name = $1 WHERE id = $2',
        [whitespace, ids.generalProject],
        '23514',
      );
      await expectSqlState(
        'UPDATE preferences SET timezone = $1 WHERE principal_id = $2',
        [whitespace, ids.owner],
        '23514',
      );
      await expectSqlState(
        'UPDATE projects SET version = 0 WHERE id = $1',
        [ids.generalProject],
        '23514',
      );
    },
  );

  await check(
    'referenced workspace, owner, membership and project deletes are restricted',
    async () => {
      await expectSqlState(
        'DELETE FROM workspaces WHERE id = $1',
        [ids.workspace],
        '23503',
      );
      await expectSqlState(
        'DELETE FROM principals WHERE id = $1',
        [ids.owner],
        '23503',
      );
      await expectSqlState(
        'DELETE FROM memberships WHERE workspace_id = $1 AND principal_id = $2',
        [ids.workspace, ids.owner],
        '23503',
      );
      await expectSqlState(
        'DELETE FROM projects WHERE id = $1',
        [ids.generalProject],
        '23503',
      );
    },
  );

  temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'arkebraid-p12-'));
  const foundationJournal = await readJournal(migrationsDirectory);
  assert.equal(foundationJournal.entries.length, migrationCount);
  const foundationEntry = foundationJournal.entries[0];
  const foundationFile = `${foundationEntry.tag}.sql`;

  await check('modified applied migration SQL is rejected', async () => {
    await assertMigrationFilesRejected('modified-sql', async (directory) => {
      const file = path.join(directory, foundationFile);
      await writeFile(
        file,
        `${await readFile(file, 'utf8')}\n-- modified checksum\n`,
      );
    });
  });

  await check('a missing migration SQL file is rejected', async () => {
    await assertMigrationFilesRejected('missing-sql', (directory) =>
      rm(path.join(directory, foundationFile)),
    );
  });

  await check(
    'malformed and empty migration journals are rejected',
    async () => {
      await assertMigrationFilesRejected('malformed-journal', (directory) =>
        writeFile(
          path.join(directory, 'meta', '_journal.json'),
          '{invalid json',
        ),
      );
      await assertMigrationFilesRejected('empty-journal', async (directory) => {
        const journal = await readJournal(directory);
        journal.entries = [];
        await writeJournal(directory, journal);
      });
    },
  );

  await check('a gapped migration journal is rejected', async () => {
    await assertMigrationFilesRejected('gapped-journal', async (directory) => {
      const journal = await readJournal(directory);
      journal.entries[0].idx = 1;
      await writeJournal(directory, journal);
    });
  });

  await check('untracked migration SQL is rejected', async () => {
    await assertMigrationFilesRejected('extra-sql', (directory) =>
      writeFile(path.join(directory, '0001_untracked.sql'), 'SELECT 1;\n'),
    );
  });

  await check(
    'unknown ahead-of-image ledger rows reject readiness and migration',
    async () => {
      await pool.query(
        `INSERT INTO public.arkebraid_migrations
         (idx, tag, checksum, applied_at, applied_by, app_version)
       SELECT $1, $2, checksum, now(), 'p12-ahead-fixture', app_version
         FROM public.arkebraid_migrations WHERE idx = 0`,
        [migrationCount, `${String(migrationCount).padStart(4, '0')}_unknown`],
      );
      try {
        await assert.rejects(() =>
          checkDatabase(pool, { migrationsDirectory }),
        );
        await assert.rejects(() => runMigrations(pool, migrationOptions));
      } finally {
        await pool.query(
          'DELETE FROM public.arkebraid_migrations WHERE idx = $1',
          [migrationCount],
        );
      }
      await assertHealthy();
    },
  );

  await check(
    'changed applied ledger checksums reject readiness and migration',
    async () => {
      const { rows } = await pool.query(
        'SELECT checksum FROM public.arkebraid_migrations WHERE idx = 0',
      );
      const checksum = rows[0].checksum;
      const changedChecksum = `${checksum[0] === '0' ? '1' : '0'}${checksum.slice(1)}`;
      await pool.query(
        'UPDATE public.arkebraid_migrations SET checksum = $1 WHERE idx = 0',
        [changedChecksum],
      );
      try {
        await assert.rejects(() =>
          checkDatabase(pool, { migrationsDirectory }),
        );
        await assert.rejects(() => runMigrations(pool, migrationOptions));
      } finally {
        await pool.query(
          'UPDATE public.arkebraid_migrations SET checksum = $1 WHERE idx = 0',
          [checksum],
        );
      }
      await assertHealthy();
    },
  );

  await check(
    'failed pending migration rolls back DDL and releases its lock',
    async () => {
      const directory = await migrationCopy('transaction-rollback');
      const journal = await readJournal(directory);
      journal.entries.push({
        ...foundationEntry,
        idx: migrationCount,
        tag: pendingTag,
        when: journal.entries.at(-1).when + 1,
      });
      await writeJournal(directory, journal);
      await writeFile(
        path.join(directory, `${pendingTag}.sql`),
        'CREATE TABLE "p12_rollback_probe" ("id" integer);\n--> statement-breakpoint\nSELECT 1 / 0;\n',
      );
      await assert.rejects(
        () =>
          runMigrations(pool, {
            ...migrationOptions,
            migrationsDirectory: directory,
          }),
        { code: '22012' },
      );
      const probe = await pool.query(
        "SELECT to_regclass('public.p12_rollback_probe') AS relation",
      );
      assert.equal(probe.rows[0].relation, null);
      const ledger = await pool.query(
        'SELECT count(*)::int AS count FROM public.arkebraid_migrations WHERE idx = $1',
        [migrationCount],
      );
      assert.equal(ledger.rows[0].count, 0);
      await checkDatabase(competingDatabase.pool, { migrationsDirectory });
      const repeated = await runMigrations(
        competingDatabase.pool,
        migrationOptions,
      );
      assert.equal(repeated.applied, 0);
      assert.equal(repeated.total, migrationCount);
      await assertHealthy();
    },
  );

  await check(
    'final disposable database remains valid and seeded for restore checks',
    async () => {
      await bootstrapOwner(pool, ownerOptions);
      await assertHealthy();
      const { rows } = await pool.query(
        `SELECT
         (SELECT count(*)::int FROM workspaces) AS workspaces,
         (SELECT count(*)::int FROM principals) AS principals,
         (SELECT count(*)::int FROM memberships) AS memberships,
         (SELECT count(*)::int FROM memberships WHERE role = 'owner') AS owners,
         (SELECT count(*)::int FROM preferences) AS preferences,
         (SELECT count(*)::int FROM projects) AS projects,
         (SELECT count(*)::int FROM project_access) AS project_access,
         (SELECT count(*)::int FROM public.arkebraid_migrations) AS migrations`,
      );
      assert.deepEqual(rows, [
        {
          workspaces: 2,
          principals: 3,
          memberships: 3,
          owners: 1,
          preferences: 3,
          projects: 3,
          project_access: 2,
          migrations: migrationCount,
        },
      ]);
    },
  );

  console.log(
    `Database foundation assertions passed (${passedChecks} checks).`,
  );
} finally {
  await Promise.allSettled([database.close(), competingDatabase.close()]);
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
