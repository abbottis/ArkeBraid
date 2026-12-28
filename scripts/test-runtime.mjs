import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { backupDatabase, restoreDatabase } from './postgres-tools.mjs';
import {
  RuntimeClient,
  assertStaticOrigin,
  assertWorkerHealth,
} from './runtime-assertions.mjs';
import { runCandidateImageRehearsal } from './runtime-rehearsal.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
// The verified previous source uses schema 15 (merged P7.2 gallery main).
const previousRef = 'd86d5e291732d61c96bffb624153250ce0605dc9';
const previousTagRef = 'refs/tags/schema-15-test-baseline';
const previousRepository = 'https://github.com/abbottis/ArkeBraid.git';
const previousMigrationTags = [
  '0000_foundation',
  '0001_authentication',
  '0002_audit_integrity',
  '0003_preference_versions',
  '0004_core_tasks',
  '0005_execution_claims',
  '0006_questions_handoffs',
  '0007_task_hierarchy',
  '0008_task_readiness',
  '0009_idea_inbox',
  '0010_comments_activity',
  '0011_project_view_preferences',
  '0012_inbox_notifications',
  '0013_outbox_delivery_state',
  '0014_notification_delivery_payload',
];
const addedMigrationTags = [
  '0015_project_saved_views',
  '0016_project_labels',
  '0017_outgoing_webhooks',
  '0018_task_external_links',
  '0019_claim_activity_and_readiness',
  '0020_handoff_receipts_and_task_activity',
  '0021_human_subusers_roles',
  '0022_user_invitations_and_subuser_notifications',
  '0023_stronger_signin',
  '0024_cross_project_dependencies',
  '0025_decision_records',
  '0026_artifact_references',
  '0027_agent_capability_presets',
  '0028_task_evidence',
  '0029_task_review_kernel',
  '0030_review_notifications',
  '0031_task_reminders',
  '0032_recurring_work',
  '0033_v6_recurrence_provenance',
  '0034_task_templates',
  '0035_milestone_planning',
  '0036_context_snapshots',
  '0037_context_policy',
  '0038_task_estimate_minutes',
];
const previousMigrationCount = previousMigrationTags.length;
const migrationCount = previousMigrationCount + addedMigrationTags.length;
const suffix = randomBytes(5).toString('hex');
const project = 'arkebraid-p53-runtime-' + suffix;
const temporary = mkdtempSync(join(tmpdir(), 'arkebraid-p53-runtime-'));
const previousRoot = join(temporary, 'previous');
const previousTag = project + ':previous';
const candidateTag = project + ':candidate';
const sourceDatabase = 'arkebraid_runtime';
const restoredDatabase = 'arkebraid_restored_' + suffix;
const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000016';
const projectName = 'Runtime continuity / Café';
const taskId = '20000000-0000-4000-8000-000000000021';
const taskTitle = 'Previous-release runtime task';
const taskDescription = 'Created before the inbox notification migration.';
const activeTaskId = '20000000-0000-4000-8000-000000000022';
const completedTaskId = '20000000-0000-4000-8000-000000000023';
const activeGeneration = '30000000-0000-4000-8000-000000000022';
const completedGeneration = '30000000-0000-4000-8000-000000000023';
const completionId = '40000000-0000-4000-8000-000000000023';
const completionResult =
  "  Owner's durable result / Café e\u0301 😀\r\nhttps://example.test/artifact\n";
const agentId = '00000000-0000-4000-8000-000000000050';
const handoffTaskId = '20000000-0000-4000-8000-000000000024';
const handoffGeneration = '30000000-0000-4000-8000-000000000024';
const blockingQuestionId = '50000000-0000-4000-8000-000000000021';
const answeredQuestionId = '50000000-0000-4000-8000-000000000022';
const projectQuestionId = '50000000-0000-4000-8000-000000000023';
const resultProgressId = '60000000-0000-4000-8000-000000000021';
const handoffProgressId = '60000000-0000-4000-8000-000000000022';
const answerIds = [
  '70000000-0000-4000-8000-000000000021',
  '70000000-0000-4000-8000-000000000022',
];
const notificationIds = [
  '80000000-0000-4000-8000-000000000021',
  '80000000-0000-4000-8000-000000000022',
  '80000000-0000-4000-8000-000000000023',
];
const legacyReadAt = '2025-01-01T08:00:00.000000Z';
const blockingQuestionText = "  Which owner's audience / Café e\u0301 😀?\n";
const answeredQuestionText = 'Which audience should the saved handoff target?';
const projectQuestionText = 'Project-level clarification without a task.';
const originalAnswer = "  Initial answer / l'équipe 😀\r\n";
const revisedAnswer = '  Revised answer / Café e\u0301 😀\n';
const handoffNote =
  "  Agent's durable handoff / Café e\u0301 😀\r\nhttps://example.test/progress\n";
const resultNote = "  Owner's intermediate result while blocked / 😀\n";
const groupingTaskId = '20000000-0000-4000-8000-000000000025';
const childTaskId = '20000000-0000-4000-8000-000000000026';
const groupingCompletionId = '40000000-0000-4000-8000-000000000025';
const groupingResult = "  Owner's grouping result / Café 😀\n";
const clearedBlockerId = '90000000-0000-4000-8000-000000000021';
const activeBlockerId = '90000000-0000-4000-8000-000000000022';
const clearedBlockerReason = 'Wait for the earlier checklist.';
const activeBlockerReason = "  Wait for the owner's approval / Café 😀\n";
const convertedIdeaId = 'a0000000-0000-4000-8000-000000000021';
const convertedTaskId = '20000000-0000-4000-8000-000000000027';
const ideaTitle = '  Investigate conversion provenance / Café 😀  ';
const ideaDescription =
  '  Keep the original author and text / Café e\u0301 😀\r\n';
const separateCommentText =
  '  Ordinary comment on the task / Café e\u0301 😀\r\n';
const questionCommentText = '  Ordinary comment on the answered question.\n';

const projectDescription = 'Durable description before recovery.';
const password = randomBytes(36).toString('base64url');
const username = 'runtime.' + suffix;
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise((resolve, reject) =>
  probe.close((error) => (error ? reject(error) : resolve())),
);
const origin = 'http://127.0.0.1:' + port;
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: candidateTag,
  ARKEBRAID_PORT: String(port),
  NODE_ENV: 'test',
  APP_ORIGIN: origin,
  SESSION_COOKIE_SECURE: 'false',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid_runtime',
  POSTGRES_DB: sourceDatabase,
  POSTGRES_PASSWORD: randomBytes(30).toString('base64url'),
};
const sourceDatabaseUrl =
  'postgresql://arkebraid_runtime:' +
  env.POSTGRES_PASSWORD +
  '@postgres:5432/' +
  sourceDatabase;
env.DATABASE_URL = sourceDatabaseUrl;
const secrets = [
  password,
  env.SESSION_SECRET,
  env.POSTGRES_PASSWORD,
  env.DATABASE_URL,
];
const receipt = { previousSource: previousRef, checks: [] };
let activeFiles = [join(root, 'docker-compose.yml')];
let postgresId;
let candidateId;
let previousId;
let passed = 0;
let currentCheck = 'runtime preparation';

function scrub(value) {
  let text = String(value ?? '');
  for (const secret of secrets) text = text.split(secret).join('[redacted]');
  return text;
}
function run(
  command,
  args,
  {
    input,
    allowFailure = false,
    sensitive = false,
    cwd = root,
    timeoutMs = 600_000,
  } = {},
) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure)
    throw new Error(
      sensitive
        ? 'Private runtime fixture command failed.'
        : 'Runtime command failed:\n' +
            scrub(result.stdout) +
            '\n' +
            scrub(result.stderr),
    );
  return result;
}
const docker = (args, options) => run('docker', args, options);
function compose(args, { files = activeFiles, ...options } = {}) {
  return docker(
    [
      'compose',
      ...files.flatMap((file) => ['--file', file]),
      '--project-name',
      project,
      '--env-file',
      join(dirname(files[0]), '.env.example'),
      ...args,
    ],
    options,
  );
}
function container(service) {
  const id = compose(['ps', '--all', '--quiet', service]).stdout.trim();
  assert.match(id, /^[a-f0-9]{12,64}$/);
  const info = JSON.parse(docker(['inspect', id]).stdout)[0];
  assert.equal(info.Config.Labels['com.docker.compose.project'], project);
  assert.equal(info.Config.Labels['com.docker.compose.service'], service);
  return info;
}
function sql(statement, database = sourceDatabase) {
  // The container ID and database/user guard below restrict all fault injection to this fixture.
  return docker(
    [
      'exec',
      '-i',
      postgresId,
      'sh',
      '-c',
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql --no-password --username="$POSTGRES_USER" --dbname="$1" --set=ON_ERROR_STOP=1 --tuples-only --no-align',
      '--',
      database,
    ],
    { input: statement, sensitive: true },
  ).stdout.trim();
}
const previousBusinessTables = [
  'workspaces',
  'principals',
  'memberships',
  'preferences',
  'projects',
  'project_access',
  'auth_accounts',
  'sessions',
  'auth_rate_limits',
  'activity_log',
  'tasks',
  'idempotency_records',
  'claims',
  'task_completions',
  'questions',
  'answer_revisions',
  'question_events',
  'task_progress',
  'notifications',
  'notification_deliveries',
  'notification_channels',
  'task_dependencies',
  'manual_blockers',
  'ideas',
  'comments',
  'project_view_preferences',
];
// The candidate schema keeps every previous table and adds the reviewed saved-views table.
const businessTables = [
  ...previousBusinessTables,
  'project_saved_views',
  'project_labels',
  'task_labels',
  'idea_labels',
  'webhook_endpoints',
  'webhook_deliveries',
  'task_external_links',
  'user_invitations',
  'notification_channel_challenges',
  'mfa_totp_factors',
  'mfa_recovery_codes',
  'oidc_identities',
  'decisions',
  'decision_revisions',
  'decision_revision_links',
  'decision_events',
  'task_submissions',
  'task_evidence',
  // 0029 adds the review kernel; the human queue stays HTTP/UI only.
  'project_review_policies',
  'task_reviews',
  'task_review_decisions',
  'task_review_pending',
  // 0031 adds the silent reminder opt-in and its bounded occurrence identity.
  'reminder_preferences',
  'reminder_occurrences',
  // 0032 adds an immutable series revision, the mutable series cursor and the
  // bounded occurrence identity that references the exact revision.
  'task_series_revisions',
  'task_series',
  'recurrence_occurrences',
  // 0034 adds the project-scoped immutable portable template snapshot.
  'task_templates',
  // 0035 adds the optional project-scoped milestone and its scoped task link.
  'project_milestones',
  'task_milestone_links',
  // 0036 adds the immutable, bounded context-snapshot record for a real claim.
  'context_snapshots',
  // 0037 adds the opt-in per-project context policy and the retained text for
  // one claim when that policy was enabled at capture time.
  'project_context_policies',
  'context_snapshot_texts',
];
// Columns added by later migrations did not exist in the schema-fifteen
// baseline. Strip them from previous-release snapshots so a real upgrade does
// not look changed.
const additivePreviousColumns = {
  projects: ['readiness_policy'],
  claims: [
    'last_progress_at',
    'acknowledged_handoff_id',
    // 0029 pins review policy and review binding onto the claim row.
    'review_required',
    'review_policy_revision_id',
  ],
  task_progress: ['handoff_receipt'],
  // 0027 adds a nullable preset; existing grants stay NULL, asserted at the upgrade.
  project_access: ['role', 'preset'],
  task_dependencies: ['prerequisite_project_id'],
  // 0038 adds the optional authored effort estimate. Existing tasks stay NULL
  // after the upgrade (no default, no backfill), asserted at the upgrade.
  tasks: ['estimate_minutes'],
};
function snapshotQuery({
  normalized = true,
  ledger = false,
  tables = businessTables,
} = {}) {
  const entries = tables.map((table) => {
    // Cookie deadlines and throttle counters are request-time state. Keep session identity,
    // generations/revocation and the complete rate bucket key set in continuity snapshots.
    let projection = 'to_jsonb(t)';
    if (normalized && table === 'sessions')
      projection =
        "(to_jsonb(t)-'expires_at'-'data') || jsonb_build_object('data',t.data-'cookie')";
    if (normalized && table === 'auth_rate_limits')
      projection = "jsonb_build_object('key_hash',t.key_hash)";
    if (tables === previousBusinessTables)
      for (const column of additivePreviousColumns[table] ?? [])
        projection += `-'${column}'`;
    return (
      "('" +
      table +
      "',(SELECT COALESCE(jsonb_agg(payload ORDER BY payload::text),'[]'::jsonb) FROM (SELECT " +
      projection +
      ' AS payload FROM public.' +
      table +
      ' t) stable))'
    );
  });
  if (ledger)
    entries.push(
      "('migrations',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY idx),'[]'::jsonb) FROM public.arkebraid_migrations t))",
    );
  // jsonb_object_agg over one VALUES row per table avoids jsonb_build_object's
  // fixed argument arity, which PostgreSQL rejects with SQLSTATE 54023 once the
  // business tables plus the migration ledger exceed 100 arguments.
  return (
    "SELECT COALESCE(jsonb_object_agg(name,payload),'{}'::jsonb) FROM (VALUES " +
    entries.join(',') +
    ') AS snapshot(name,payload);'
  );
}
const previousSnapshot = (database = sourceDatabase, { raw = false } = {}) =>
  sql(
    snapshotQuery({
      normalized: !raw,
      tables: previousBusinessTables,
    }),
    database,
  );
const snapshot = (database = sourceDatabase, raw = false) =>
  sql(snapshotQuery({ normalized: !raw, ledger: true }), database);
const ledgerSnapshot = (database = sourceDatabase) =>
  sql(
    "SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY idx),'[]'::jsonb) FROM public.arkebraid_migrations t;",
    database,
  );
const digest = (value) => createHash('sha256').update(value).digest('hex');
function unchanged(expected, label, database = sourceDatabase, raw = false) {
  assert.ok(
    snapshot(database, raw) === expected,
    label + ': durable state must match at a quiescent point',
  );
}
function unchangedPrevious(
  expected,
  label,
  database = sourceDatabase,
  options,
) {
  assert.ok(
    previousSnapshot(database, options) === expected,
    label + ': previous-release rows and counters must match',
  );
}
function assertTables(database = sourceDatabase, tables = businessTables) {
  const found = JSON.parse(
    sql(
      "SELECT jsonb_agg(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> 'arkebraid_migrations';",
      database,
    ),
  );
  assert.deepEqual(
    found,
    [...tables].sort(),
    'Only the reviewed schema tables may be present',
  );
}
function assertLedgerPrefix(prefix, count, database = sourceDatabase) {
  const actual = JSON.parse(ledgerSnapshot(database));
  assert.equal(actual.length, count);
  assert.ok(
    JSON.stringify(actual.slice(0, prefix.length)) === JSON.stringify(prefix),
    'Previously applied ledger rows must remain unchanged',
  );
  if (count === migrationCount)
    addedMigrationTags.forEach((tag, index) => {
      const entry = actual[previousMigrationCount + index];
      assert.ok(
        entry.idx === previousMigrationCount + index &&
          entry.tag === tag &&
          entry.checksum === receipt.newMigrationChecksums[index],
        'The reviewed migrations must be applied',
      );
    });
}
async function check(name, action) {
  currentCheck = name;
  await action();
  receipt.checks.push(name);
  passed += 1;
  console.log('PASS ' + name);
}
async function waitFor(name, action, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await action()) return;
    } catch {
      /* Retry bounded startup/recovery only. */
    }
    await delay(300);
  }
  throw new Error('Timed out waiting for ' + name);
}
async function health(route, expected = 200) {
  const response = await fetch(origin + '/health/' + route, {
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(response.status, expected, route + ' status');
  const data = await response.json();
  assert.equal(data.status, expected === 200 ? 'ok' : 'not_ready');
  return data;
}
async function ready() {
  await waitFor('database-backed app readiness', async () => {
    const data = await health('ready');
    return data.checks?.postgres === 'ok' && data.checks?.migrations === 'ok';
  });
}
function workerHealth() {
  const result = compose(
    [
      'exec',
      '-T',
      'worker',
      'node',
      '--input-type=module',
      '-e',
      "const r=await fetch('http://127.0.0.1:3001/health/live',{signal:AbortSignal.timeout(2000)}); if(!r.ok)process.exit(1); console.log(JSON.stringify(await r.json()));",
    ],
    { allowFailure: true },
  );
  if (result.status !== 0) throw new Error('Worker liveness is unavailable');
  const data = JSON.parse(result.stdout);
  assertWorkerHealth(data);
  return data;
}
function overlay(name, image, { restart } = {}) {
  const path = join(temporary, name + '.json');
  const service = {
    image,
    pull_policy: 'never',
    ...(restart ? { restart } : {}),
  };
  writeFileSync(
    path,
    JSON.stringify({ services: { app: service, worker: service } }),
    { mode: 0o600 },
  );
  return path;
}
async function startPair(files) {
  activeFiles = files;
  compose([
    'up',
    '--detach',
    '--no-build',
    '--no-deps',
    '--wait',
    '--wait-timeout',
    '90',
    'app',
    'worker',
  ]);
  await ready();
}
function stopPair() {
  compose(['stop', 'app', 'worker']);
  for (const service of ['app', 'worker']) {
    const info = container(service);
    assert.equal(info.State.Running, false);
    assert.equal(info.State.ExitCode, 0, service + ' idle stop exits cleanly');
  }
}
const client = new RuntimeClient(origin);
let expectedPreferences;
let markedReadAt = null;
function verifyExecutionFixture(database = sourceDatabase) {
  const retained = JSON.parse(
    sql(
      `SELECT jsonb_build_object(
        'active_task',(SELECT to_jsonb(t) FROM public.tasks t WHERE id='${activeTaskId}'),
        'active_claim',(SELECT to_jsonb(c) FROM public.claims c WHERE generation='${activeGeneration}'),
        'completed_task',(SELECT to_jsonb(t) FROM public.tasks t WHERE id='${completedTaskId}'),
        'completed_claim',(SELECT to_jsonb(c) FROM public.claims c WHERE generation='${completedGeneration}'),
        'completion',(SELECT to_jsonb(c) FROM public.task_completions c WHERE id='${completionId}')
      );`,
      database,
    ),
  );
  for (const [key, id, number, lifecycle] of [
    ['active_task', activeTaskId, 2, 'in_progress'],
    ['completed_task', completedTaskId, 3, 'done'],
  ]) {
    const task = retained[key];
    assert.ok(
      task?.id === id &&
        task.workspace_id === workspaceId &&
        task.project_id === projectId &&
        task.number === number &&
        task.assignee_id === ownerId &&
        task.created_by_id === ownerId &&
        task.lifecycle === lifecycle &&
        task.trashed_at === null,
      'SQL execution fixture tasks retain their scope, responsibility and lifecycle',
    );
  }
  for (const [key, generation, id, state] of [
    ['active_claim', activeGeneration, activeTaskId, 'active'],
    ['completed_claim', completedGeneration, completedTaskId, 'completed'],
  ]) {
    const claim = retained[key];
    assert.ok(
      claim?.generation === generation &&
        claim.workspace_id === workspaceId &&
        claim.project_id === projectId &&
        claim.task_id === id &&
        claim.principal_id === ownerId &&
        claim.state === state &&
        claim.recovery_reason === null &&
        claim.recovered_by_id === null,
      'SQL execution fixture generations retain their task scope and history',
    );
  }
  assert.equal(retained.active_claim.closed_at, null);
  assert.equal(retained.active_claim.closed_by_id, null);
  assert.ok(retained.completed_claim.closed_at !== null);
  assert.equal(retained.completed_claim.closed_by_id, ownerId);
  assert.ok(
    retained.completion?.id === completionId &&
      retained.completion.workspace_id === workspaceId &&
      retained.completion.project_id === projectId &&
      retained.completion.task_id === completedTaskId &&
      retained.completion.generation === completedGeneration &&
      retained.completion.author_id === ownerId &&
      retained.completion.result === completionResult,
    'SQL completion fixture retains the authored result and generation linkage',
  );
}
const sqlText = (value) =>
  `convert_from(decode('${Buffer.from(value).toString('hex')}','hex'),'UTF8')`;

/** Direct SQL establishes retention fixtures only; test:questions proves HTTP/domain commands. */
function installCollaborationFixture() {
  sql(`BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
    INSERT INTO public.principals(id,workspace_id,kind,display_name,status)
      VALUES('${agentId}','${workspaceId}','agent','Runtime retention agent','active');
    INSERT INTO public.memberships(workspace_id,principal_id,role)
      VALUES('${workspaceId}','${agentId}','member');
    INSERT INTO public.preferences(workspace_id,principal_id)
      VALUES('${workspaceId}','${agentId}');
    INSERT INTO public.project_access(workspace_id,project_id,principal_id,level,pull_enabled)
      VALUES('${workspaceId}','${projectId}','${agentId}','write',false);
    WITH allocated AS (
      UPDATE public.projects SET next_task_number=next_task_number+1
      WHERE id='${projectId}' RETURNING workspace_id,id,next_task_number-1 AS number
    ) INSERT INTO public.tasks(
      id,workspace_id,project_id,number,title,description,lifecycle,assignee_id,position,version,created_by_id
    ) SELECT '${handoffTaskId}',workspace_id,id,number,'Released handoff retention',
      'SQL collaboration retention fixture.','in_progress','${agentId}',number,5,'${agentId}' FROM allocated;
    INSERT INTO public.claims(
      generation,workspace_id,project_id,task_id,principal_id,state,closed_at,closed_by_id
    ) VALUES('${handoffGeneration}','${workspaceId}','${projectId}','${handoffTaskId}',
      '${agentId}','released',clock_timestamp(),'${agentId}');
    INSERT INTO public.questions(
      id,workspace_id,project_id,task_id,requester_id,addressee_id,text,choices,blocking,state,version,answer_revision
    ) VALUES
      ('${blockingQuestionId}','${workspaceId}','${projectId}','${activeTaskId}',
        '${agentId}','${ownerId}',${sqlText(blockingQuestionText)},'[]'::jsonb,true,'open',1,0),
      ('${answeredQuestionId}','${workspaceId}','${projectId}','${handoffTaskId}',
        '${agentId}','${ownerId}',${sqlText(answeredQuestionText)},'["Audience A","Audience B"]'::jsonb,true,'answered',3,2),
      ('${projectQuestionId}','${workspaceId}','${projectId}',null,
        '${agentId}','${ownerId}',${sqlText(projectQuestionText)},'[]'::jsonb,false,'open',1,0);
    UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp() WHERE id='${activeTaskId}';
    INSERT INTO public.answer_revisions(
      id,workspace_id,project_id,question_id,revision,question_version,author_id,answer,choice,choice_text
    ) VALUES
      ('${answerIds[0]}','${workspaceId}','${projectId}','${answeredQuestionId}',1,2,
        '${ownerId}',${sqlText(originalAnswer)},0,'Audience A'),
      ('${answerIds[1]}','${workspaceId}','${projectId}','${answeredQuestionId}',2,3,
        '${ownerId}',${sqlText(revisedAnswer)},1,'Audience B');
    INSERT INTO public.question_events(
      workspace_id,project_id,question_id,question_version,event,author_id,state,addressee_id
    ) VALUES
      ('${workspaceId}','${projectId}','${blockingQuestionId}',1,'created','${agentId}','open','${ownerId}'),
      ('${workspaceId}','${projectId}','${answeredQuestionId}',1,'created','${agentId}','open','${ownerId}'),
      ('${workspaceId}','${projectId}','${answeredQuestionId}',2,'answered','${ownerId}','answered','${ownerId}'),
      ('${workspaceId}','${projectId}','${answeredQuestionId}',3,'revised','${ownerId}','answered','${ownerId}'),
      ('${workspaceId}','${projectId}','${projectQuestionId}',1,'created','${agentId}','open','${ownerId}');
    INSERT INTO public.task_progress(
      id,workspace_id,project_id,task_id,generation,author_id,kind,note,question_id,released
    ) VALUES
      ('${resultProgressId}','${workspaceId}','${projectId}','${activeTaskId}',
        '${activeGeneration}','${ownerId}','result',${sqlText(resultNote)},null,false),
      ('${handoffProgressId}','${workspaceId}','${projectId}','${handoffTaskId}',
        '${handoffGeneration}','${agentId}','handoff',${sqlText(handoffNote)},'${answeredQuestionId}',true);
    INSERT INTO public.notifications(
      id,workspace_id,project_id,question_id,task_id,recipient_id,actor_id,event,question_version,locale
    ) VALUES
      ('${notificationIds[0]}','${workspaceId}','${projectId}','${blockingQuestionId}','${activeTaskId}',
        '${ownerId}','${agentId}','question_created',1,'de'),
      ('${notificationIds[1]}','${workspaceId}','${projectId}','${answeredQuestionId}','${handoffTaskId}',
        '${ownerId}','${agentId}','question_created',1,'de'),
      ('${notificationIds[2]}','${workspaceId}','${projectId}','${projectQuestionId}',null,
        '${ownerId}','${agentId}','question_created',1,'de');
    UPDATE public.notifications
      SET created_at='2025-01-01T07:59:00Z',read_at='${legacyReadAt}'
      WHERE id='${notificationIds[0]}';
    INSERT INTO public.notification_deliveries(
      workspace_id,project_id,notification_id,channel,state,locale,template_version
    ) SELECT '${workspaceId}','${projectId}',id,channel,'pending','de',1
      FROM public.notifications CROSS JOIN (VALUES('email'),('telegram')) AS channels(channel)
      WHERE id IN ('${notificationIds.join("','")}');
    COMMIT;`);
}

function verifyCollaborationFixture(database = sourceDatabase) {
  const retained = JSON.parse(
    sql(
      `SELECT jsonb_build_object(
      'questions',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM public.questions q),
      'answers',(SELECT jsonb_agg(to_jsonb(a) ORDER BY revision) FROM public.answer_revisions a),
      'history',(SELECT jsonb_agg(to_jsonb(e) ORDER BY question_id,question_version) FROM public.question_events e),
      'progress',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.task_progress p),
      'notifications',(SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM public.notifications n),
      'deliveries',(SELECT jsonb_agg(to_jsonb(d) ORDER BY notification_id,channel) FROM public.notification_deliveries d),
      'handoff_task',(SELECT to_jsonb(t) FROM public.tasks t WHERE id='${handoffTaskId}'),
      'handoff_claim',(SELECT to_jsonb(c) FROM public.claims c WHERE generation='${handoffGeneration}')
    );`,
      database,
    ),
  );
  for (const rows of [
    retained.questions,
    retained.answers,
    retained.history,
    retained.progress,
    retained.notifications,
    retained.deliveries,
  ])
    assert.ok(
      rows.every(
        (row) =>
          row.workspace_id === workspaceId && row.project_id === projectId,
      ),
      'All collaboration retention rows keep their workspace/project scope',
    );
  assert.equal(retained.questions.length, 3);
  const [blocking, answered, projectOnly] = retained.questions;
  assert.ok(
    blocking.id === blockingQuestionId &&
      blocking.task_id === activeTaskId &&
      blocking.text === blockingQuestionText &&
      blocking.blocking === true &&
      blocking.state === 'open' &&
      blocking.answer_revision === 0 &&
      blocking.version === 1,
    'The newly blocking question retains its text/state and does not erase the existing active claim',
  );
  assert.ok(
    answered.id === answeredQuestionId &&
      answered.task_id === handoffTaskId &&
      answered.text === answeredQuestionText &&
      answered.blocking === true &&
      answered.state === 'answered' &&
      answered.answer_revision === 2 &&
      answered.version === 3,
    'The answered question retains the current revision and explicit state',
  );
  assert.deepEqual(answered.choices, ['Audience A', 'Audience B']);
  assert.ok(
    projectOnly.id === projectQuestionId &&
      projectOnly.task_id === null &&
      projectOnly.blocking === false &&
      projectOnly.text === projectQuestionText &&
      projectOnly.state === 'open',
    'A project-level question remains durable without an originating task',
  );
  for (const question of retained.questions) {
    assert.equal(question.requester_id, agentId);
    assert.equal(question.addressee_id, ownerId);
  }
  assert.equal(retained.answers.length, 2);
  for (const [index, answer] of retained.answers.entries()) {
    assert.ok(
      answer.id === answerIds[index] &&
        answer.question_id === answeredQuestionId &&
        answer.author_id === ownerId &&
        answer.revision === index + 1 &&
        answer.question_version === index + 2 &&
        answer.answer === [originalAnswer, revisedAnswer][index] &&
        answer.choice === index &&
        answer.choice_text === ['Audience A', 'Audience B'][index],
      'Both immutable answer revisions keep authored Unicode, actor and selected choice',
    );
  }
  assert.equal(retained.history.length, 5);
  assert.deepEqual(
    retained.history
      .filter((event) => event.question_id === answeredQuestionId)
      .map((event) => [
        event.question_version,
        event.event,
        event.author_id,
        event.state,
      ]),
    [
      [1, 'created', agentId, 'open'],
      [2, 'answered', ownerId, 'answered'],
      [3, 'revised', ownerId, 'answered'],
    ],
  );
  assert.ok(
    retained.history.every(
      (event) => event.reason === '' && event.addressee_id === ownerId,
    ),
  );
  assert.equal(retained.progress.length, 2);
  const [result, handoff] = retained.progress;
  assert.ok(
    result.id === resultProgressId &&
      result.task_id === activeTaskId &&
      result.generation === activeGeneration &&
      result.author_id === ownerId &&
      result.kind === 'result' &&
      result.note === resultNote &&
      result.question_id === null &&
      result.released === false,
    'Intermediate work remains tied to its still-active generation while question-blocked',
  );
  assert.ok(
    handoff.id === handoffProgressId &&
      handoff.task_id === handoffTaskId &&
      handoff.generation === handoffGeneration &&
      handoff.author_id === agentId &&
      handoff.kind === 'handoff' &&
      handoff.note === handoffNote &&
      handoff.question_id === answeredQuestionId &&
      handoff.released === true,
    'The saved handoff retains its exact note, question and released generation',
  );
  assert.ok(
    retained.handoff_task.id === handoffTaskId &&
      retained.handoff_task.number === 4 &&
      retained.handoff_task.lifecycle === 'in_progress' &&
      retained.handoff_task.assignee_id === agentId &&
      retained.handoff_task.version === 5,
    'Handoff release preserves unfinished responsibility',
  );
  assert.ok(
    retained.handoff_claim.generation === handoffGeneration &&
      retained.handoff_claim.task_id === handoffTaskId &&
      retained.handoff_claim.principal_id === agentId &&
      retained.handoff_claim.state === 'released' &&
      retained.handoff_claim.closed_by_id === agentId &&
      retained.handoff_claim.closed_at !== null,
    'The historical released generation stays fenced and attributed',
  );
  assert.equal(retained.notifications.length, 3);
  for (const [index, notice] of retained.notifications.entries()) {
    const expectedReadAt =
      index === 0
        ? legacyReadAt
        : index === 1 && database === sourceDatabase
          ? markedReadAt
          : null;
    assert.ok(
      notice.id === notificationIds[index] &&
        notice.recipient_id === ownerId &&
        notice.actor_id === agentId &&
        notice.event === 'question_created' &&
        notice.question_version === 1 &&
        notice.locale === 'de' &&
        (expectedReadAt === null
          ? notice.read_at === null
          : Date.parse(notice.read_at) === Date.parse(expectedReadAt)),
      'Human inbox records retain the recipient, actor, locale, source revision and exact read state',
    );
    assert.equal(
      notice.question_id,
      [blockingQuestionId, answeredQuestionId, projectQuestionId][index],
    );
    assert.equal(notice.task_id, [activeTaskId, handoffTaskId, null][index]);
    const deliveries = retained.deliveries.filter(
      (delivery) => delivery.notification_id === notice.id,
    );
    assert.deepEqual(
      deliveries.map((delivery) => delivery.channel),
      ['email', 'telegram'],
    );
    assert.ok(
      deliveries.every(
        (delivery) =>
          delivery.state === 'pending' &&
          delivery.locale === 'de' &&
          delivery.template_version === 1 &&
          (delivery.binding_id === null ||
            !Object.hasOwn(delivery, 'binding_id')),
      ),
      'Both legacy channels retain independent pending obligations without a verified binding',
    );
  }
  assert.equal(retained.deliveries.length, 6);
}

/**
 * P5.5 delivery-ledger fixture. Rows are added late so existing retention,
 * inbox and preference assertions stay scoped to their original fixtures.
 * The recipient-owned channels let the owner retry both a transport failure
 * and a dead-letter row without any live provider call.
 */
function installDeliveryLedgerFixture() {
  const ids = {
    failedEmail: 'e0000000-0000-4000-8000-000000000024',
    deadLetterTelegram: 'e0000000-0000-4000-8000-000000000025',
    sentEmail: 'e0000000-0000-4000-8000-000000000026',
    pendingEmail: 'e0000000-0000-4000-8000-000000000027',
  };
  const notifications = {
    failedEmail: '80000000-0000-4000-8000-000000000024',
    deadLetterTelegram: '80000000-0000-4000-8000-000000000025',
    sentEmail: '80000000-0000-4000-8000-000000000026',
    pendingEmail: '80000000-0000-4000-8000-000000000027',
  };
  const emailBinding = 'a0000000-0000-4000-8000-000000000001';
  const telegramBinding = 'a0000000-0000-4000-8000-000000000002';
  sql(`BEGIN;
    -- The inbox fixture already enabled the owner email preference channel.
    -- Normalize only the exact ledger fixture channels so this insert is safe on a
    -- clean database as well as one already seeded by the preceding scenarios.
    DELETE FROM public.notification_channels
    WHERE workspace_id='${workspaceId}'
      AND principal_id='${ownerId}'
      AND channel IN ('email','telegram');
    INSERT INTO public.notification_channels(
      workspace_id,principal_id,channel,enabled,version,destination,binding_id,verified_at
    ) VALUES
      ('${workspaceId}','${ownerId}','email',true,1,
        'delivery-owner@example.test','${emailBinding}',clock_timestamp()),
      ('${workspaceId}','${ownerId}','telegram',true,1,
        '2233445566','${telegramBinding}',clock_timestamp());
    INSERT INTO public.notifications(
      id,workspace_id,project_id,question_id,task_id,recipient_id,actor_id,
      event,question_version,locale,created_at
    ) VALUES
      ('${notifications.failedEmail}','${workspaceId}','${projectId}',
        '${blockingQuestionId}',null,'${ownerId}','${agentId}',
        'question_answered',1,'de','2030-01-05T09:59:00Z'),
      ('${notifications.deadLetterTelegram}','${workspaceId}','${projectId}',
        '${answeredQuestionId}',null,'${ownerId}','${agentId}',
        'question_reopened',3,'fr','2030-01-05T08:59:00Z'),
      ('${notifications.sentEmail}','${workspaceId}','${projectId}',
        '${projectQuestionId}',null,'${ownerId}','${agentId}',
        'question_answered',1,'es','2030-01-05T07:59:00Z'),
      ('${notifications.pendingEmail}','${workspaceId}','${projectId}',
        '${answeredQuestionId}',null,'${ownerId}','${agentId}',
        'question_reassigned',2,'en','2030-01-05T06:59:00Z');
    INSERT INTO public.notification_deliveries(
      id,workspace_id,project_id,notification_id,channel,state,locale,
      template_version,attempts,binding_id,created_at,last_attempt_at,
      next_attempt_at,last_error_code,sent_at
    ) VALUES
      ('${ids.failedEmail}','${workspaceId}','${projectId}',
        '${notifications.failedEmail}','email','failed','de',2,2,'${emailBinding}',
        '2030-01-05T10:00:00Z','2030-01-05T09:58:00Z',null,'transport_timeout',null),
      ('${ids.deadLetterTelegram}','${workspaceId}','${projectId}',
        '${notifications.deadLetterTelegram}','telegram','dead_letter','fr',1,5,
        '${telegramBinding}','2030-01-05T09:00:00Z',
        '2030-01-05T08:58:00Z',null,'binding_unverified',null),
      ('${ids.sentEmail}','${workspaceId}','${projectId}',
        '${notifications.sentEmail}','email','sent','es',1,1,'${emailBinding}',
        '2030-01-05T08:00:00Z','2030-01-05T08:00:00Z',null,null,
        '2030-01-05T08:00:01Z'),
      ('${ids.pendingEmail}','${workspaceId}','${projectId}',
        '${notifications.pendingEmail}','email','pending','en',1,0,'${emailBinding}',
        '2030-01-05T07:00:00Z',null,null,null,null);
    COMMIT;`);
  return { ids, notifications, emailBinding, telegramBinding };
}

/** This SQL fixture checks retention of P3.1 hierarchy through the actual upgrade and restore. */
function installHierarchyFixture() {
  sql(`BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
    WITH allocated AS (
      UPDATE public.projects SET next_task_number=next_task_number+2
      WHERE id='${projectId}' RETURNING next_task_number-2 AS number
    ) INSERT INTO public.tasks(
      id,workspace_id,project_id,number,title,lifecycle,position,created_by_id
    ) SELECT '${groupingTaskId}','${workspaceId}','${projectId}',number,
       'Grouping task retention','done',number,'${ownerId}' FROM allocated;
    INSERT INTO public.tasks(
      id,workspace_id,project_id,parent_id,number,title,lifecycle,position,created_by_id
    ) VALUES('${childTaskId}','${workspaceId}','${projectId}','${groupingTaskId}',
      6,'Subtask retention','done',6,'${ownerId}');
    INSERT INTO public.task_completions(id,workspace_id,project_id,task_id,author_id,result)
    VALUES('${groupingCompletionId}','${workspaceId}','${projectId}','${groupingTaskId}',
      '${ownerId}',${sqlText(groupingResult)});
    COMMIT;`);
}

function verifyHierarchyFixture(database = sourceDatabase) {
  const retained = JSON.parse(
    sql(
      `SELECT jsonb_build_object(
        'parent',(SELECT parent_id FROM public.tasks WHERE id='${groupingTaskId}'),
        'child_parent',(SELECT parent_id FROM public.tasks WHERE id='${childTaskId}'),
        'completion',(SELECT to_jsonb(c) FROM public.task_completions c WHERE id='${groupingCompletionId}'),
        'claim_count',(SELECT count(*) FROM public.claims WHERE task_id='${groupingTaskId}')
      );`,
      database,
    ),
  );
  assert.equal(retained.parent, null);
  assert.equal(retained.child_parent, groupingTaskId);
  assert.equal(retained.claim_count, 0);
  assert.ok(
    retained.completion?.id === groupingCompletionId &&
      retained.completion.workspace_id === workspaceId &&
      retained.completion.project_id === projectId &&
      retained.completion.task_id === groupingTaskId &&
      retained.completion.generation === null &&
      retained.completion.author_id === ownerId &&
      retained.completion.result === groupingResult,
    'Claim-free grouping completion retains its scoped task and authored result',
  );
}

/** SQL inserts prove readiness-row retention; the command suite checks the API. */
function installReadinessFixture() {
  sql(`BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
    INSERT INTO public.task_dependencies (
      workspace_id,project_id,prerequisite_task_id,dependent_task_id,created_by_id
    ) VALUES ('${workspaceId}','${projectId}','${taskId}','${activeTaskId}','${ownerId}');
    INSERT INTO public.manual_blockers (
      id,workspace_id,project_id,task_id,reason,set_by_id,cleared_by_id,cleared_at
    ) VALUES (
      '${clearedBlockerId}','${workspaceId}','${projectId}','${activeTaskId}',
      ${sqlText(clearedBlockerReason)},'${ownerId}','${agentId}',clock_timestamp()
    ), (
      '${activeBlockerId}','${workspaceId}','${projectId}','${activeTaskId}',
      ${sqlText(activeBlockerReason)},'${agentId}',NULL,NULL
    );
    UPDATE public.tasks SET version=version+1,updated_at=clock_timestamp()
    WHERE id IN ('${taskId}','${activeTaskId}');
    COMMIT;`);
}

function verifyReadinessFixture(database = sourceDatabase) {
  const retained = JSON.parse(
    sql(
      `SELECT jsonb_build_object(
        'dependency',(SELECT to_jsonb(d) FROM public.task_dependencies d
          WHERE dependent_task_id='${activeTaskId}' AND prerequisite_task_id='${taskId}'),
        'blockers',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id)
          FROM public.manual_blockers b WHERE task_id='${activeTaskId}')
      );`,
      database,
    ),
  );
  const dependency = retained.dependency;
  assert.ok(
    dependency?.workspace_id === workspaceId &&
      dependency.project_id === projectId &&
      dependency.prerequisite_task_id === taskId &&
      dependency.dependent_task_id === activeTaskId &&
      dependency.created_by_id === ownerId,
    'The readiness dependency retains its original scope, direction and author',
  );
  assert.equal(retained.blockers.length, 2);
  const [cleared, active] = retained.blockers;
  for (const [blocker, id, reason, author] of [
    [cleared, clearedBlockerId, clearedBlockerReason, ownerId],
    [active, activeBlockerId, activeBlockerReason, agentId],
  ])
    assert.ok(
      blocker.id === id &&
        blocker.workspace_id === workspaceId &&
        blocker.project_id === projectId &&
        blocker.task_id === activeTaskId &&
        blocker.reason === reason &&
        blocker.set_by_id === author,
      'The blocker keeps its scoped task, reason and set attribution',
    );
  assert.equal(cleared.cleared_by_id, agentId);
  assert.notEqual(cleared.cleared_at, null);
  assert.equal(active.cleared_by_id, null);
  assert.equal(active.cleared_at, null);
}

/** Retain a converted idea and its scoped task origin through restart and restore. */
function installIdeaFixture() {
  sql(`BEGIN;
    SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
    INSERT INTO public.ideas (
      id,workspace_id,project_id,title,description,created_by_id
    ) VALUES ('${convertedIdeaId}','${workspaceId}','${projectId}',
      ${sqlText(ideaTitle)},${sqlText(ideaDescription)},'${agentId}');
    WITH allocated AS (
      UPDATE public.projects SET next_task_number=next_task_number+1
      WHERE id='${projectId}' RETURNING workspace_id,id,next_task_number-1 AS number
    ) INSERT INTO public.tasks (
      id,workspace_id,project_id,number,title,description,position,created_by_id,origin_idea_id
    ) SELECT '${convertedTaskId}',allocated.workspace_id,allocated.id,allocated.number,
             idea.title,idea.description,allocated.number,'${ownerId}',idea.id
      FROM allocated JOIN public.ideas idea
        ON idea.workspace_id=allocated.workspace_id AND idea.project_id=allocated.id
      WHERE idea.id='${convertedIdeaId}';
    UPDATE public.ideas SET converted_at=clock_timestamp(),converted_by_id='${ownerId}',
      version=version+1,updated_at=clock_timestamp() WHERE id='${convertedIdeaId}';
    COMMIT;`);
}

function verifyIdeaFixture(database = sourceDatabase) {
  const retained = JSON.parse(
    sql(
      `SELECT jsonb_build_object(
        'idea',(SELECT to_jsonb(i) FROM public.ideas i WHERE id='${convertedIdeaId}'),
        'tasks',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id)
          FROM public.tasks t WHERE origin_idea_id='${convertedIdeaId}')
      );`,
      database,
    ),
  );
  const { idea, tasks } = retained;
  assert.ok(
    idea?.workspace_id === workspaceId &&
      idea.project_id === projectId &&
      idea.title === ideaTitle &&
      idea.description === ideaDescription &&
      idea.created_by_id === agentId &&
      idea.converted_at !== null &&
      idea.converted_by_id === ownerId &&
      idea.trashed_at === null &&
      idea.version === 2,
    'The idea retains its exact title, description, source author and conversion marker',
  );
  assert.equal(tasks.length, 1);
  const [task] = tasks;
  assert.ok(
    task.id === convertedTaskId &&
      task.workspace_id === workspaceId &&
      task.project_id === projectId &&
      task.number === 7 &&
      task.origin_idea_id === convertedIdeaId &&
      task.title === ideaTitle &&
      task.description === ideaDescription &&
      task.created_by_id === ownerId,
    'Exactly one task retains the converted idea, content and converter',
  );
}

async function verifySession({
  candidate = true,
  database = sourceDatabase,
} = {}) {
  assert.equal((await client.me()).principal.id, ownerId);
  const pref = (await client.preferences()).preferences;
  assert.ok(
    JSON.stringify(pref) === JSON.stringify(expectedPreferences),
    'The saved profile survives without signing in again',
  );
  const item = await client.project(projectId);
  assert.equal(item.name, projectName);
  assert.equal(item.description, projectDescription);
  for (const field of ['repo_url', 'repo_default_branch', 'repo_monorepo_dir'])
    assert.equal(item[field], null);
  const task = JSON.parse(
    sql(
      "SELECT to_jsonb(t) FROM public.tasks t WHERE id='" + taskId + "';",
      database,
    ),
  );
  assert.ok(
    task?.id === taskId &&
      task.workspace_id === workspaceId &&
      task.project_id === projectId &&
      task.number === 1 &&
      task.title === taskTitle &&
      task.description === taskDescription &&
      task.assignee_id === ownerId &&
      task.created_by_id === ownerId &&
      task.lifecycle === 'open' &&
      task.priority === 'high' &&
      task.due_date === '2028-02-29' &&
      task.trashed_at === null,
    'The previous-release task survives upgrade and isolated recovery',
  );
  assert.equal(
    Number(
      sql(
        "SELECT next_task_number FROM public.projects WHERE id='" +
          projectId +
          "';",
        database,
      ),
    ),
    8,
  );
  verifyExecutionFixture(database);
  verifyCollaborationFixture(database);
  verifyHierarchyFixture(database);
  verifyReadinessFixture(database);
  verifyIdeaFixture(database);
  await verifyCommentFixture();
  assert.deepEqual(
    (await client.projectViewPreferences(projectId)).preferences,
    expectedViewPreferences,
    'Project view preferences survive without signing in again',
  );
  if (candidate) {
    await verifyInboxFixture();
    assert.deepEqual(
      await client.notificationPreferences(),
      expectedNotificationPreferences,
      'Private channel preferences survive without signing in again',
    );
  }
}

let commentFixture;
let expectedViewPreferences;
const defaultViewPreferences = {
  surface: 'list',
  list_mode: 'tree',
  board_order: 'manual',
  expanded_task_ids: [],
  version: 0,
};
const defaultNotificationPreference = {
  enabled: false,
  verified: false,
  version: 0,
};
const expectedNotificationPreferences = {
  email: { ...defaultNotificationPreference, enabled: true, version: 1 },
  telegram: defaultNotificationPreference,
};

async function installViewPreferenceFixture() {
  assert.deepEqual(
    (await client.projectViewPreferences(projectId)).preferences,
    defaultViewPreferences,
  );
  const preferences = {
    surface: 'board',
    list_mode: 'flat',
    board_order: 'priority',
    expanded_task_ids: [groupingTaskId],
  };
  expectedViewPreferences = (
    await client.updateProjectViewPreferences(
      projectId,
      preferences,
      defaultViewPreferences.version,
    )
  ).preferences;
  assert.deepEqual(expectedViewPreferences, { ...preferences, version: 1 });
}

async function verifyInboxFixture() {
  const items = await client.inbox();
  assert.equal(items.length, notificationIds.length);
  assert.deepEqual(items.map((item) => item.id).sort(), notificationIds);
  const read = [legacyReadAt, markedReadAt, null];
  for (const item of items) {
    const index = notificationIds.indexOf(item.id);
    assert.equal(item.project_id, projectId);
    assert.equal(item.project_name, projectName);
    assert.equal(item.event, 'question_created');
    assert.equal(
      item.question_id,
      [blockingQuestionId, answeredQuestionId, projectQuestionId][index],
    );
    assert.equal(item.task_id, [activeTaskId, handoffTaskId, null][index]);
    assert.equal(item.read_at, read[index]);
  }
  assert.deepEqual(
    await client.inbox('unread'),
    items.filter((item) => item.read_at === null),
    'Reading the workspace inbox leaves existing read state untouched',
  );
}

async function installInboxFixture() {
  await verifyInboxFixture();
  assert.equal(
    (await client.markNotificationRead(notificationIds[0])).read_at,
    legacyReadAt,
    'Explicit retry preserves the timestamp of an already read legacy entry',
  );
  const marked = await client.markNotificationRead(notificationIds[1]);
  markedReadAt = marked.read_at;
  assert.deepEqual(
    await client.markNotificationRead(notificationIds[1]),
    marked,
    'Repeated marks return the same durable timestamp',
  );
  assert.deepEqual(await client.notificationPreferences(), {
    email: defaultNotificationPreference,
    telegram: defaultNotificationPreference,
  });
  assert.deepEqual(
    await client.updateNotificationPreference('email', true, 0),
    expectedNotificationPreferences.email,
  );
}

async function installCommentFixture() {
  commentFixture = [
    await client.createComment('task', activeTaskId, separateCommentText),
    await client.createComment(
      'question',
      answeredQuestionId,
      questionCommentText,
    ),
  ];
}

async function verifyCommentFixture() {
  const taskComments = await client.comments('task', activeTaskId);
  const questionComments = await client.comments(
    'question',
    answeredQuestionId,
  );
  assert.deepEqual(taskComments, [commentFixture[0]]);
  assert.deepEqual(questionComments, [commentFixture[1]]);
  assert.equal(taskComments[0]?.text, separateCommentText);
  assert.equal(questionComments[0]?.text, questionCommentText);
  assert.ok(
    commentFixture.every(
      (comment) =>
        comment.author_id === ownerId && comment.project_id === projectId,
    ),
  );
}
async function restartCrash(service) {
  const before = container(service);
  const beforeState = snapshot();
  const pid =
    service === 'app' ? (await health('live')).pid : workerHealth().pid;
  assert.ok(
    Number.isInteger(pid) && pid > 1,
    'Target is the actual Node child, not container init',
  );
  compose(
    [
      'exec',
      '-T',
      service,
      'node',
      '-e',
      'process.kill(Number(process.argv[1]),"SIGKILL")',
      String(pid),
    ],
    { allowFailure: true },
  );
  await waitFor(service + ' automatic crash restart', async () => {
    const after = container(service);
    return (
      after.Id === before.Id &&
      after.State.Running &&
      after.RestartCount > before.RestartCount &&
      Date.parse(after.State.StartedAt) > Date.parse(before.State.StartedAt) &&
      after.State.Health?.Status === 'healthy'
    );
  });
  unchanged(beforeState, service + ' crash restart');
  await ready();
  workerHealth();
  await verifySession();
}

try {
  await check(
    'build exact previous/candidate images and verify the reviewed migration prefix',
    async () => {
      const available = run(
        'git',
        ['cat-file', '-e', previousRef + '^{commit}'],
        { allowFailure: true },
      );
      if (available.status !== 0)
        run('git', [
          'fetch',
          '--no-tags',
          '--depth=1',
          previousRepository,
          previousTagRef,
        ]);
      mkdirSync(previousRoot);
      const archive = join(temporary, 'previous-source.tar');
      run('git', [
        'archive',
        '--format=tar',
        '--output=' + archive,
        previousRef,
      ]);
      run('tar', ['-xf', archive, '-C', previousRoot]);
      const currentDirectory = join(root, 'packages/db/migrations');
      const previousDirectory = join(previousRoot, 'packages/db/migrations');
      const oldJournal = JSON.parse(
        readFileSync(join(previousDirectory, 'meta/_journal.json'), 'utf8'),
      );
      const candidateJournal = JSON.parse(
        readFileSync(join(currentDirectory, 'meta/_journal.json'), 'utf8'),
      );
      const oldEntries = oldJournal.entries;
      const entries = candidateJournal.entries;
      assert.equal(oldJournal.version, '7');
      assert.equal(oldJournal.dialect, 'postgresql');
      assert.equal(candidateJournal.version, oldJournal.version);
      assert.equal(candidateJournal.dialect, oldJournal.dialect);
      assert.equal(
        oldEntries.length,
        previousMigrationCount,
        'The checked previous source must have exactly fifteen migrations',
      );
      assert.deepEqual(
        oldEntries.map((entry) => entry.tag),
        previousMigrationTags,
      );
      assert.equal(
        entries.length,
        migrationCount,
        'Future migrations require another reviewed rehearsal',
      );
      assert.deepEqual(
        entries.slice(0, previousMigrationCount),
        oldEntries,
        'All applied manifest entries must remain unchanged',
      );
      addedMigrationTags.forEach((tag, index) => {
        const entry = entries[previousMigrationCount + index];
        assert.ok(
          entry.idx === previousMigrationCount + index &&
            entry.tag === tag &&
            entry.version === '7' &&
            entry.breakpoints === true &&
            Number.isSafeInteger(entry.when),
          'Only the reviewed migrations may be appended',
        );
      });
      for (const [directory, tags] of [
        [previousDirectory, previousMigrationTags],
        [currentDirectory, [...previousMigrationTags, ...addedMigrationTags]],
      ]) {
        assert.deepEqual(
          readdirSync(directory)
            .filter((name) => name.endsWith('.sql'))
            .sort(),
          tags.map((tag) => tag + '.sql').sort(),
          'Every SQL file must belong to the reviewed manifest',
        );
      }
      receipt.previousMigrationCount = previousMigrationCount;
      receipt.migrationCount = migrationCount;
      receipt.migrationPrefix = [];
      for (const entry of oldEntries) {
        const oldSql = readFileSync(
          join(previousDirectory, entry.tag + '.sql'),
        );
        assert.ok(
          oldSql.equals(
            readFileSync(join(currentDirectory, entry.tag + '.sql')),
          ),
          'Applied SQL bytes must remain unchanged',
        );
        const snapshotName =
          String(entry.idx).padStart(4, '0') + '_snapshot.json';
        assert.ok(
          readFileSync(join(previousDirectory, 'meta', snapshotName)).equals(
            readFileSync(join(currentDirectory, 'meta', snapshotName)),
          ),
          'Applied snapshots must remain unchanged',
        );
        receipt.migrationPrefix.push({
          idx: entry.idx,
          tag: entry.tag,
          checksum: digest(oldSql),
        });
      }
      receipt.newMigrationChecksums = addedMigrationTags.map((tag) =>
        digest(readFileSync(join(currentDirectory, tag + '.sql'))),
      );
      docker(['build', '--tag', previousTag, previousRoot]);
      docker(['build', '--tag', candidateTag, '.']);
      previousId = docker([
        'image',
        'inspect',
        '--format',
        '{{.Id}}',
        previousTag,
      ]).stdout.trim();
      candidateId = docker([
        'image',
        'inspect',
        '--format',
        '{{.Id}}',
        candidateTag,
      ]).stdout.trim();
      assert.match(previousId, /^sha256:[a-f0-9]{64}$/);
      assert.match(candidateId, /^sha256:[a-f0-9]{64}$/);
      assert.notEqual(candidateId, previousId);
      receipt.previousImage = previousId;
      receipt.candidateImage = candidateId;
    },
  );

  const candidateFiles = [
    join(root, 'docker-compose.yml'),
    overlay('candidate', candidateId),
  ];
  const previousFiles = [
    join(previousRoot, 'docker-compose.yml'),
    overlay('previous', previousId),
  ];
  await check(
    'start the checked previous runtime on its fifteen-migration schema',
    async () => {
      assert.equal(
        docker([
          'volume',
          'ls',
          '--quiet',
          '--filter',
          'label=com.docker.compose.project=' + project,
        ]).stdout.trim(),
        '',
      );
      activeFiles = previousFiles;
      compose([
        'up',
        '--detach',
        '--no-build',
        '--no-deps',
        '--wait',
        '--wait-timeout',
        '90',
        'postgres',
      ]);
      postgresId = container('postgres').Id;
      assert.equal(
        sql("SELECT current_database() || ':' || current_user;"),
        sourceDatabase + ':arkebraid_runtime',
      );
      await startPair(previousFiles);
      assert.equal(container('app').Image, previousId);
      assert.equal(container('worker').Image, previousId);
      assert.equal(
        Number(sql('SELECT count(*) FROM public.arkebraid_migrations;')),
        previousMigrationCount,
      );
      assertTables(sourceDatabase, previousBusinessTables);
      assert.equal(
        Number(
          sql(
            "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='projects' AND column_name='next_task_number';",
          ),
        ),
        1,
      );
      assert.equal(
        Number(sql('SELECT count(*) FROM public.auth_accounts;')),
        0,
        'Cold start invents no owner credentials',
      );
      assert.equal(
        Number(
          sql(
            "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='tasks' AND column_name='parent_id';",
          ),
        ),
        1,
        'The previous release already supports task hierarchy',
      );
      await health('live');
      workerHealth();
      await assertStaticOrigin(origin, { privateStrings: secrets });
    },
  );

  await check(
    'provision earlier fixtures and save the owner profile and project view through the previous runtime',
    async () => {
      compose([
        'exec',
        '-T',
        '-e',
        'BOOTSTRAP_WORKSPACE_NAME=Runtime rehearsal',
        '-e',
        'BOOTSTRAP_OWNER_NAME=Runtime owner',
        'app',
        'node',
        'apps/server/node_modules/@arkebraid/db/dist/cli.js',
        'seed',
      ]);
      compose(
        [
          'exec',
          '-T',
          '-e',
          'OWNER_LOGIN=' + username,
          'app',
          'node',
          'apps/server/dist/auth/admin-cli.js',
          'provision-owner',
        ],
        { input: password + '\n', sensitive: true },
      );
      sql(
        "INSERT INTO public.projects(id,workspace_id,name,description) VALUES('" +
          projectId +
          "','" +
          workspaceId +
          "','" +
          projectName +
          "','" +
          projectDescription +
          "');",
      );
      sql(
        `BEGIN;
        SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
        WITH allocated AS (
          UPDATE public.projects SET next_task_number=next_task_number+1
          WHERE id='${projectId}' RETURNING workspace_id,id,next_task_number-1 AS number
        ) INSERT INTO public.tasks(
          id,workspace_id,project_id,number,title,description,assignee_id,priority,position,due_date,created_by_id
        ) SELECT '${taskId}',workspace_id,id,number,'${taskTitle}','${taskDescription}',
          '${ownerId}','high',number,'2028-02-29','${ownerId}' FROM allocated;
        COMMIT;`,
      );
      sql(
        // The execution suite verifies the HTTP commands separately.
        `BEGIN;
        SELECT pg_advisory_xact_lock(hashtextextended('arkebraid:project:${projectId}',0));
        WITH allocated AS (
          UPDATE public.projects SET next_task_number=next_task_number+2
          WHERE id='${projectId}' RETURNING workspace_id,id,next_task_number-2 AS number
        ) INSERT INTO public.tasks(
          id,workspace_id,project_id,number,title,description,lifecycle,assignee_id,position,created_by_id
        ) SELECT '${activeTaskId}'::uuid,workspace_id,id,number,'Active execution retention',
          'SQL retention fixture.','in_progress','${ownerId}'::uuid,number,'${ownerId}'::uuid FROM allocated
        UNION ALL SELECT '${completedTaskId}'::uuid,workspace_id,id,number+1,'Completed execution retention',
          'SQL retention fixture.','done','${ownerId}'::uuid,number+1,'${ownerId}'::uuid FROM allocated;
        INSERT INTO public.claims(generation,workspace_id,project_id,task_id,principal_id)
        VALUES('${activeGeneration}','${workspaceId}','${projectId}','${activeTaskId}','${ownerId}');
        INSERT INTO public.claims(
          generation,workspace_id,project_id,task_id,principal_id,state,closed_at,closed_by_id
        ) VALUES('${completedGeneration}','${workspaceId}','${projectId}','${completedTaskId}',
          '${ownerId}','completed',clock_timestamp(),'${ownerId}');
        INSERT INTO public.task_completions(id,workspace_id,project_id,task_id,generation,author_id,result)
        VALUES('${completionId}','${workspaceId}','${projectId}','${completedTaskId}',
          '${completedGeneration}','${ownerId}',
          convert_from(decode('${Buffer.from(completionResult).toString('hex')}','hex'),'UTF8'));
        COMMIT;`,
      );
      installCollaborationFixture();
      installHierarchyFixture();
      installReadinessFixture();
      installIdeaFixture();
      await client.login(username, password);
      await client.login(username, password);
      const before = (await client.preferences()).preferences;
      expectedPreferences = (
        await client.updatePreferences(
          { locale: 'de', theme: 'dark', timezone: 'Europe/Berlin' },
          before.version,
        )
      ).preferences;
      await installCommentFixture();
      await installViewPreferenceFixture();
      await verifySession({ candidate: false });
    },
  );

  const archive = join(temporary, 'schema15-before-upgrade.dump');
  let checkpoint;
  let checkpointRaw;
  let checkpointLedger;
  let changedSource;
  await check(
    'quiesce the previous runtime and capture a private non-overwriting schema-fifteen checkpoint',
    async () => {
      stopPair();
      checkpoint = previousSnapshot();
      checkpointRaw = previousSnapshot(sourceDatabase, { raw: true });
      checkpointLedger = JSON.parse(ledgerSnapshot());
      assertLedgerPrefix(checkpointLedger, previousMigrationCount);
      backupDatabase({ container: postgresId, outputFile: archive });
      assert.equal(statSync(archive).mode & 0o777, 0o600);
      assert.ok(statSync(archive).size > 0);
      const checksum = digest(readFileSync(archive));
      assert.throws(() =>
        backupDatabase({ container: postgresId, outputFile: archive }),
      );
      assert.equal(
        digest(readFileSync(archive)),
        checksum,
        'The published checkpoint cannot be overwritten',
      );
      unchangedPrevious(
        checkpointRaw,
        'Quiescent checkpoint source',
        sourceDatabase,
        { raw: true },
      );
      assertLedgerPrefix(checkpointLedger, previousMigrationCount);
      receipt.checkpointArchive = checksum;
      receipt.checkpointPreviousSnapshot = digest(checkpointRaw);
      receipt.checkpointLedger = digest(JSON.stringify(checkpointLedger));
      receipt.previousSnapshotTables = [...previousBusinessTables];
    },
  );

  await check(
    'apply migration 15, retain earlier rows and save inbox read state and channel preferences',
    async () => {
      const databaseContainer = postgresId;
      await startPair(candidateFiles);
      assert.equal(container('app').Image, candidateId);
      assert.equal(container('worker').Image, candidateId);
      assert.equal(container('postgres').Id, databaseContainer);
      assertTables();
      for (const table of [
        'project_saved_views',
        'project_labels',
        'task_labels',
        'idea_labels',
        'webhook_endpoints',
        'webhook_deliveries',
        'task_external_links',
        // 0029 adds the review kernel with no rows: an upgrade never invents
        // review history, authority or a live pending pointer.
        'project_review_policies',
        'task_reviews',
        'task_review_decisions',
        'task_review_pending',
        // 0031 adds reminder identity with no rows: an upgrade never invents
        // an opt-in or an occurrence.
        'reminder_preferences',
        'reminder_occurrences',
        // 0032 adds recurring work with no rows: an upgrade never invents a
        // series, a revision or an occurrence.
        'task_series_revisions',
        'task_series',
        'recurrence_occurrences',
        // 0034 adds the project-scoped immutable template snapshot with no
        // rows: an upgrade never invents a template.
        'task_templates',
        // 0035 adds the optional milestone and its scoped task link with no
        // rows: an upgrade never invents a milestone or an assignment.
        'project_milestones',
        'task_milestone_links',
        // 0036 adds the immutable context-snapshot record with no rows: an
        // upgrade never invents a snapshot or backfills historical claims.
        'context_snapshots',
        // 0037 adds the opt-in policy and its retained text with no rows: an
        // upgrade never invents a policy revision, a copy or a backfill.
        'project_context_policies',
        'context_snapshot_texts',
      ]) {
        assert.equal(
          Number(sql(`SELECT count(*) FROM public.${table};`)),
          0,
          `The candidate schema adds the ${table} table before any row exists`,
        );
      }
      assertLedgerPrefix(checkpointLedger, migrationCount);
      // No authenticated probe runs before these raw checks, so even volatile values
      // from the checkpoint must have survived the actual DDL upgrade exactly.
      unchangedPrevious(
        checkpointRaw,
        'Actual schema upgrade',
        sourceDatabase,
        { raw: true },
      );
      unchangedPrevious(
        checkpoint,
        'Normalized schema upgrade continuity',
        sourceDatabase,
      );
      // 0027 adds a nullable preset; the historical projection ignores only that
      // intentionally absent column, so prove no existing grant gained a value.
      assert.equal(
        Number(
          sql(
            'SELECT count(*) FROM public.project_access WHERE preset IS NOT NULL;',
          ),
        ),
        0,
        'The upgrade leaves every preserved grant at a legacy NULL preset',
      );
      assert.equal(
        Number(
          sql(
            "SELECT count(*) FROM public.project_access WHERE project_id='" +
              projectId +
              "' AND principal_id='" +
              agentId +
              "' AND level='write' AND pull_enabled=false AND preset IS NULL;",
          ),
        ),
        1,
        'The seeded previous-release grant survives the upgrade as a legacy grant',
      );
      assert.equal(Number(sql('SELECT count(*) FROM public.tasks;')), 7);
      // 0038 adds a nullable estimate column; the historical projection
      // ignores only that intentionally absent column, so prove no existing
      // task gained an estimate and none was backfilled.
      assert.equal(
        Number(
          sql(
            'SELECT count(*) FROM public.tasks WHERE estimate_minutes IS NOT NULL;',
          ),
        ),
        0,
        'The upgrade leaves every preserved task at an unknown (NULL) estimate',
      );
      assert.equal(
        Number(
          sql('SELECT count(*) FROM public.tasks WHERE parent_id IS NOT NULL;'),
        ),
        1,
        'The previous-release subtask retains its parent',
      );
      assert.equal(Number(sql('SELECT count(*) FROM public.claims;')), 3);
      assert.equal(
        Number(
          sql('SELECT count(*) FROM public.claims WHERE review_required;'),
        ),
        0,
        'The upgrade leaves every preserved claim direct and unpinned',
      );
      assert.equal(
        Number(
          sql(
            'SELECT count(*) FROM public.claims WHERE review_policy_revision_id IS NOT NULL;',
          ),
        ),
        0,
      );
      assert.equal(
        Number(sql('SELECT count(*) FROM public.task_completions;')),
        2,
      );
      assert.equal(
        Number(sql('SELECT count(*) FROM public.idempotency_records;')),
        commentFixture.length,
      );
      assert.equal(
        Number(
          sql(
            "SELECT next_task_number FROM public.projects WHERE id='" +
              projectId +
              "';",
          ),
        ),
        8,
      );
      assert.equal(Number(sql('SELECT count(*) FROM public.comments;')), 2);
      assert.equal(
        Number(sql('SELECT count(*) FROM public.project_view_preferences;')),
        1,
        'The earlier project view preference row remains intact',
      );
      assert.equal(
        Number(sql('SELECT count(*) FROM public.notification_channels;')),
        0,
        'The candidate starts without any inferred delivery targets',
      );
      assert.equal(
        Number(
          sql(
            'SELECT count(*) FROM public.notifications WHERE task_version IS NOT NULL;',
          ),
        ),
        0,
      );
      assert.equal(
        Number(
          sql(
            'SELECT count(*) FROM public.tasks WHERE origin_idea_id IS NOT NULL;',
          ),
        ),
        1,
        'The existing converted task retains its idea origin',
      );
      verifyExecutionFixture();
      verifyCollaborationFixture();
      verifyHierarchyFixture();
      verifyReadinessFixture();
      await installInboxFixture();
      receipt.viewPreferenceFixture = {
        scope: 'production_http',
        checksum: digest(JSON.stringify(expectedViewPreferences)),
      };
      receipt.inboxFixture = {
        scope: 'production_http',
        migratedNotificationCount: notificationIds.length,
        legacyUnreadCount: 2,
        candidateUnreadCount: 1,
        legacyReadAt,
        markedReadAtChecksum: digest(markedReadAt),
        channelPreferences: expectedNotificationPreferences,
      };
      await verifySession();
      workerHealth();
      await assertStaticOrigin(origin, { privateStrings: secrets });
      receipt.candidateUpgradeSnapshot = digest(snapshot());
      receipt.candidateSnapshotTables = [...businessTables];
      receipt.hierarchyFixture = {
        scope: 'sql_retention_only',
        migratedTaskCount: 7,
        groupingTaskId,
        childTaskId,
        groupingCompletionId,
        resultChecksum: digest(groupingResult),
      };
      receipt.readinessFixture = {
        scope: 'sql_retention_only',
        prerequisiteTaskId: taskId,
        dependentTaskId: activeTaskId,
        activeBlockerId,
        clearedBlockerId,
        activeReasonChecksum: digest(activeBlockerReason),
      };
      receipt.ideaFixture = {
        scope: 'sql_retention_only',
        ideaId: convertedIdeaId,
        taskId: convertedTaskId,
        ideaAuthorId: agentId,
        converterId: ownerId,
        taskCount: 1,
        contentChecksum: digest(ideaDescription),
      };
      receipt.commentFixture = {
        scope: 'production_http',
        count: commentFixture.length,
        taskCommentChecksum: digest(separateCommentText),
        questionCommentChecksum: digest(questionCommentText),
      };
      receipt.executionFixture = {
        scope: 'sql_retention_only',
        activeGeneration,
        completedGeneration,
        completionId,
        resultChecksum: digest(completionResult),
      };
      receipt.collaborationFixture = {
        scope: 'sql_retention_only',
        questions: 3,
        answerRevisions: 2,
        questionEvents: 5,
        progressRecords: 2,
        humanInboxRecords: 3,
        pendingChannelObligations: 6,
        handoffGeneration,
        blockingQuestionId,
        answeredQuestionId,
        projectQuestionId,
        answerChecksum: digest(revisedAnswer),
        handoffChecksum: digest(handoffNote),
      };
    },
  );

  await check(
    'candidate runtime boundaries retain non-root users, read-only images, private ports and secret separation',
    async () => {
      for (const service of ['app', 'worker', 'postgres']) {
        const info = container(service);
        assert.equal(info.HostConfig.RestartPolicy.Name, 'unless-stopped');
        const uid = compose(['exec', '-T', service, 'id', '-u']).stdout.trim();
        assert.match(uid, /^\d+$/);
        assert.notEqual(uid, '0');
        if (service !== 'postgres') {
          assert.equal(info.Image, candidateId);
          assert.equal(info.HostConfig.ReadonlyRootfs, true);
          assert.ok(
            !info.Mounts.some((mount) => mount.Source.endsWith('docker.sock')),
          );
        }
        const ports = info.HostConfig.PortBindings;
        if (service === 'app')
          assert.deepEqual(ports, {
            '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }],
          });
        else assert.ok(!ports || Object.keys(ports).length === 0);
        if (service === 'worker') {
          const keys = info.Config.Env.map((value) => value.split('=', 1)[0]);
          assert.ok(
            !keys.some((key) =>
              [
                'DATABASE_URL',
                'POSTGRES_PASSWORD',
                'SESSION_SECRET',
                'OWNER_LOGIN',
              ].includes(key),
            ),
          );
        }
      }
    },
  );

  await check(
    `idle SIGTERM and explicit stop stay stopped, then manual candidate start preserves all ${businessTables.length} business tables`,
    async () => {
      const before = snapshot();
      stopPair();
      await delay(1200);
      assert.equal(container('app').State.Running, false);
      assert.equal(container('worker').State.Running, false);
      await startPair(candidateFiles);
      workerHealth();
      unchanged(before, 'Explicit candidate stop/start');
      await verifySession();
    },
  );
  await check(
    'app crash automatically restarts the same container with schema-sixteen saved-views state and earlier records',
    () => restartCrash('app'),
  );
  await check(
    'worker crash automatically restarts the same idle-liveness container without database access',
    () => restartCrash('worker'),
  );

  await check(
    'database outage fails readiness while liveness persists and recovery needs no app restart',
    async () => {
      const beforeApp = container('app');
      const before = snapshot();
      compose(['stop', 'postgres']);
      await waitFor(
        'readiness rejection during database outage',
        async () => {
          await health('ready', 503);
          return true;
        },
        30_000,
      );
      await health('live');
      workerHealth();
      assert.equal(
        (await fetch(origin, { signal: AbortSignal.timeout(5000) })).status,
        200,
      );
      assert.equal(container('app').Id, beforeApp.Id);
      assert.equal(container('app').RestartCount, beforeApp.RestartCount);
      assert.equal(container('app').State.StartedAt, beforeApp.State.StartedAt);
      compose(['start', 'postgres']);
      await ready();
      const recoveredApp = container('app');
      assert.equal(recoveredApp.Id, beforeApp.Id);
      assert.equal(recoveredApp.RestartCount, beforeApp.RestartCount);
      assert.equal(recoveredApp.State.StartedAt, beforeApp.State.StartedAt);
      unchanged(before, 'Candidate database outage recovery');
      await verifySession();
    },
  );

  await check(
    'full stack recreation reuses the volume and retains inbox and project view state',
    async () => {
      const before = snapshot();
      const previousPostgres = container('postgres');
      const volume = previousPostgres.Mounts.find(
        (mount) => mount.Type === 'volume',
      ).Name;
      compose(['down', '--remove-orphans']);
      compose([
        'up',
        '--detach',
        '--no-build',
        '--no-deps',
        '--wait',
        '--wait-timeout',
        '90',
        'postgres',
      ]);
      postgresId = container('postgres').Id;
      assert.notEqual(
        postgresId,
        previousPostgres.Id,
        'A recreated stack must create a new database container',
      );
      assert.equal(
        container('postgres').Mounts.find((mount) => mount.Type === 'volume')
          .Name,
        volume,
      );
      await startPair(candidateFiles);
      workerHealth();
      unchanged(before, 'Candidate stack recreation');
      await verifySession();
    },
  );

  await check(
    'the actual previous image rejects the schema-sixteen ledger and preserves the source',
    async () => {
      stopPair();
      sql(
        "BEGIN; UPDATE public.projects SET description='Controlled post-checkpoint fixture edit.',version=version+1,updated_at=clock_timestamp() WHERE id='" +
          projectId +
          "'; UPDATE public.tasks SET description='Controlled post-checkpoint task edit.',version=version+1,updated_at=clock_timestamp() WHERE id='" +
          taskId +
          "'; COMMIT;",
      );
      assertLedgerPrefix(checkpointLedger, migrationCount);
      verifyExecutionFixture();
      verifyCollaborationFixture();
      verifyHierarchyFixture();
      verifyReadinessFixture();
      verifyIdeaFixture();
      changedSource = snapshot(sourceDatabase, true);
      const name = project + '-rejected-old';
      const result = docker(
        [
          'run',
          '--rm',
          '--name',
          name,
          '--network',
          project + '_default',
          '--label',
          'com.docker.compose.project=' + project,
          '--label',
          'com.docker.compose.service=rollback-rejection',
          '--env',
          'DATABASE_URL',
          '--env',
          'APP_ORIGIN',
          '--env',
          'SESSION_SECRET',
          '--env',
          'NODE_ENV',
          '--env',
          'SESSION_COOKIE_SECURE',
          '--env',
          'TRUSTED_PROXIES',
          previousId,
        ],
        { allowFailure: true, sensitive: true, timeoutMs: 45_000 },
      );
      assert.ok(
        !result.error &&
          Number.isInteger(result.status) &&
          result.status > 0 &&
          result.signal === null,
        'The old runtime must exit nonzero itself, rather than time out or accept the new ledger',
      );
      assert.ok(
        result.stdout.includes('Server startup failed') ||
          result.stderr.includes('Server startup failed'),
        'The rejected startup must report only its bounded generic failure',
      );
      for (const secret of secrets)
        assert.ok(
          !result.stdout.includes(secret) && !result.stderr.includes(secret),
          'Rejected startup must not disclose private configuration',
        );
      unchanged(
        changedSource,
        'Actual previous-image startup rejection',
        sourceDatabase,
        true,
      );
      receipt.sourceCandidateSnapshot = digest(changedSource);
    },
  );

  await check(
    'restore the checkpoint into a new schema-fifteen database and preserve schema sixteen',
    async () => {
      restoreDatabase({
        container: postgresId,
        inputFile: archive,
        databaseName: restoredDatabase,
      });
      assertTables(restoredDatabase, previousBusinessTables);
      unchangedPrevious(
        checkpointRaw,
        'Isolated raw checkpoint restore',
        restoredDatabase,
        { raw: true },
      );
      assertLedgerPrefix(
        checkpointLedger,
        previousMigrationCount,
        restoredDatabase,
      );
      unchanged(
        changedSource,
        'Schema-sixteen source preserved by isolated restore',
        sourceDatabase,
        true,
      );
      assert.throws(() =>
        restoreDatabase({
          container: postgresId,
          inputFile: archive,
          databaseName: restoredDatabase,
        }),
      );
      unchangedPrevious(
        checkpointRaw,
        'Existing restore destination is never overwritten',
        restoredDatabase,
        { raw: true },
      );
      unchanged(
        changedSource,
        'Source preserved after refused destination overwrite',
        sourceDatabase,
        true,
      );
      receipt.restoredSnapshot = digest(
        previousSnapshot(restoredDatabase, { raw: true }),
      );
    },
  );

  await check(
    'run the matching previous image/config on the restored checkpoint and recover its session, project view and assets',
    async () => {
      env.DATABASE_URL =
        'postgresql://arkebraid_runtime:' +
        env.POSTGRES_PASSWORD +
        '@postgres:5432/' +
        restoredDatabase;
      secrets.push(env.DATABASE_URL);
      await startPair(previousFiles);
      assert.equal(container('app').Image, previousId);
      assert.equal(container('worker').Image, previousId);
      assertTables(restoredDatabase, previousBusinessTables);
      assertLedgerPrefix(
        checkpointLedger,
        previousMigrationCount,
        restoredDatabase,
      );
      unchangedPrevious(
        checkpointRaw,
        'Restored previous runtime before authenticated probes',
        restoredDatabase,
        { raw: true },
      );
      unchangedPrevious(
        checkpoint,
        'Restored previous business/auth/session continuity',
        restoredDatabase,
      );
      await verifySession({ candidate: false, database: restoredDatabase });
      await health('live');
      workerHealth();
      await assertStaticOrigin(origin, { privateStrings: secrets });
      unchanged(
        changedSource,
        'Candidate source including inbox state and earlier records remains intact',
        sourceDatabase,
        true,
      );
      assert.equal(
        Number(
          sql(
            "SELECT count(*) FROM public.tasks WHERE id='" +
              taskId +
              "' AND description='Controlled post-checkpoint task edit.';",
          ),
        ),
        1,
      );
      verifyExecutionFixture();
      verifyCollaborationFixture();
      verifyHierarchyFixture();
      verifyReadinessFixture();
      verifyIdeaFixture();
      stopPair();
    },
  );

  await check(
    'owner notification delivery ledger keeps captured locales and accepts a safe manual retry',
    async () => {
      // The isolated restore probe stopped the pair and pointed DATABASE_URL at
      // its own database. Restore the migrated source connection and bring the
      // candidate pair back up before exercising the ledger through HTTP.
      env.DATABASE_URL = sourceDatabaseUrl;
      await startPair(candidateFiles);
      const deliveryLedger = installDeliveryLedgerFixture();
      const all = await client.notificationDeliveries();
      assert.equal(all.length, 10);
      assert.deepEqual(
        all.slice(0, 4).map((delivery) => delivery.id),
        [
          deliveryLedger.ids.failedEmail,
          deliveryLedger.ids.deadLetterTelegram,
          deliveryLedger.ids.sentEmail,
          deliveryLedger.ids.pendingEmail,
        ],
        'Newest captured delivery obligations are returned first',
      );
      const failed = all.find(
        (delivery) => delivery.id === deliveryLedger.ids.failedEmail,
      );
      assert.ok(
        failed.state === 'failed' &&
          failed.locale === 'de' &&
          failed.template_version === 2 &&
          failed.attempts === 2 &&
          failed.last_error_code === 'transport_timeout',
        'The owner sees the captured locale, template revision, attempt count and error code',
      );
      assert.equal(
        (await client.notificationDeliveries('failed')).filter(
          (delivery) => delivery.id === failed.id,
        ).length,
        1,
      );
      const retried = await client.retryNotificationDelivery(failed.id);
      assert.ok(
        retried.id === failed.id &&
          retried.notification_id === failed.notification_id &&
          retried.channel === 'email' &&
          retried.state === 'pending' &&
          retried.locale === 'de' &&
          retried.template_version === 2 &&
          retried.attempts === 0 &&
          retried.last_error_code === null &&
          retried.next_attempt_at === null &&
          retried.sent_at === null,
        'Manual retry queues the original obligation without changing its captured locale or payload revision',
      );
      assert.equal(
        (await client.notificationDeliveries('failed')).filter(
          (delivery) => delivery.id === failed.id,
        ).length,
        0,
        'The retried obligation is no longer presented as failed',
      );
      const deadLetter = await client.retryNotificationDelivery(
        deliveryLedger.ids.deadLetterTelegram,
      );
      assert.ok(
        deadLetter.state === 'pending' && deadLetter.locale === 'fr',
        'A dead-letter obligation can be returned to the queue with its captured locale',
      );
      await assert.rejects(
        () => client.retryNotificationDelivery(failed.id),
        /HTTP 404/,
        'Retrying an already queued obligation does not create a duplicate send request',
      );
      const anonymous = await fetch(
        origin + '/api/v1/notification-deliveries',
        { signal: AbortSignal.timeout(7000) },
      );
      assert.equal(
        anonymous.status,
        401,
        'Unauthenticated delivery ledger reads are rejected',
      );
      receipt.deliveryLedger = {
        scope: 'production_http',
        listed: all.length,
        retriedLocalePreserved: retried.locale,
        deadLetterRetriedLocalePreserved: deadLetter.locale,
      };
    },
  );

  // WP17 S2: the smallest combined released-image to candidate-image
  // upgrade/restore rehearsal. It reuses this run's exact built candidate
  // image and a separate disposable Compose project, and never reuses this
  // fixture's containers, application or persistent volume.
  await check(
    'candidate image rehearses the released v0.3.0 upgrade and restore',
    async () => {
      receipt.candidateImageRehearsal = await runCandidateImageRehearsal({
        root,
        candidateId,
        baseProject: project,
        log: (name) => console.log('  PASS ' + name),
      });
    },
  );

  if (process.argv.includes('--capture-evidence')) {
    const path = join(root, 'docs/evidence/p5.2');
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, 'runtime-summary.json'),
      JSON.stringify(
        {
          ...receipt,
          count: passed,
          snapshotNormalization: [
            'The previous source has 26 business tables and a fifteen-entry ledger. The candidate has 27 business tables and a sixteen-entry ledger. The previous schema already carries the P5.3 delivery payload column, so the cross-schema row comparison includes it; the new saved-views table is asserted through the candidate inventory and snapshot.',
            'Request-time session expires_at/data.cookie and rate-limit hits/expires_at are normalized; identity/generation/revocation and every throttle key remain checked.',
            'Previous-release rows and counters are compared before and after upgrade and before probes against the isolated restore. No channel settings are inferred for existing recipients. The quiescent source and isolated restore use complete same-schema row comparisons.',
          ],
          limitations: [
            'The previous image is rejected by the actual candidate ledger; recovery restores a pre-upgrade archive into a different database, with no in-place schema downgrade or arbitrary DDL rollback.',
            'The protected fixture origin and session secret are reused only to prove continuity; real recovery must reassess revocations and invalidate restored sessions before use.',
            'Prior task, execution, collaboration, hierarchy, readiness and idea conversion rows are direct SQL retention fixtures. Comments and project view preferences are written through production HTTP before upgrade. Explicit mark-read and channel opt-in use authenticated HTTP after upgrade and survive restart, outage and volume recreation.',
            'Idle worker liveness does not establish notification processing or readiness.',
            'SIGTERM evidence covers idle shutdown, not every in-flight request or long migration.',
            'Source rebuild compatibility is not byte-identical image reproducibility.',
            'No Docker daemon restart, host reboot, production deployment or real notification send was performed.',
          ],
        },
        null,
        2,
      ) + '\n',
    );
  }
  console.log(
    'Runtime verification passed (' +
      passed +
      ' checks): real schema-fifteen to schema-sixteen upgrade, saved-views schema continuity plus inbox read and channel preference persistence, prior business and session continuity, actual old-image rejection and isolated pre-upgrade recovery.',
  );
} catch (error) {
  console.error('FAIL ' + currentCheck + '\n' + scrub(error?.message ?? error));
  process.exitCode = 1;
} finally {
  // Removal remains limited to this random Compose project and its labeled one-off.
  const leftover = docker(['inspect', project + '-rejected-old'], {
    allowFailure: true,
  });
  if (leftover.status === 0) {
    const info = JSON.parse(leftover.stdout)[0];
    if (
      info.Config.Labels['com.docker.compose.project'] === project &&
      info.Config.Labels['com.docker.compose.service'] === 'rollback-rejection'
    )
      docker(['rm', '--force', info.Id], { allowFailure: true });
    else {
      console.error(
        'Refused to remove a runtime container with foreign ownership labels.',
      );
      process.exitCode = 1;
    }
  }
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], {
    files: [join(root, 'docker-compose.yml')],
    allowFailure: true,
  });
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated runtime fixtures.');
    process.exitCode = 1;
  }
  docker(['image', 'rm', previousTag], { allowFailure: true });
  docker(['image', 'rm', candidateTag], { allowFailure: true });
  rmSync(temporary, { recursive: true, force: true });
}
