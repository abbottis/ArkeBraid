import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrationCount = JSON.parse(
  readFileSync(join(root, 'packages/db/migrations/meta/_journal.json'), 'utf8'),
).entries.length;
const suffix = randomBytes(5).toString('hex');
const project = `arkebraid-p12-test-${suffix}`;
const buildImage = `${project}:build`;
const appImage = `${project}:app`;
const temporary = mkdtempSync(join(tmpdir(), 'arkebraid-p12-backup-'));
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise((resolve, reject) =>
  probe.close((error) => (error ? reject(error) : resolve())),
);
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: appImage,
  ARKEBRAID_PORT: String(port),
  POSTGRES_USER: 'arkebraid',
  POSTGRES_DB: 'arkebraid',
  POSTGRES_PASSWORD: 'local-p12-fixture',
  DATABASE_URL:
    'postgresql://arkebraid:local-p12-fixture@postgres:5432/arkebraid',
  ARKEBRAID_TEST_DATABASE: '1',
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: `http://127.0.0.1:${port}`,
  TRUSTED_PROXIES: '',
};
const composeArgs = [
  'compose',
  '--file',
  join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  join(root, '.env.example'),
];

function run(command, args, { allowFailure = false, selectedEnv = env } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: selectedEnv,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure) {
    throw new Error(
      `Verification command failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  }
  return result;
}
const docker = (args, options) => run('docker', args, options);
const compose = (args, options) => docker([...composeArgs, ...args], options);
const cli = (name, args, options) =>
  run(process.execPath, [join(root, 'scripts', name), ...args], options);

async function health(route, expected) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health/${route}`, {
        signal: AbortSignal.timeout(5_000),
      });
      last = response.status;
      const body = await response.json();
      assert.ok(
        !JSON.stringify(body).includes('local-p12-fixture'),
        'Health must not leak credentials',
      );
      if (response.status === expected) return body;
    } catch {
      /* startup/reconnect may still be in progress */
    }
    await delay(200);
  }
  throw new Error(`Expected ${route} HTTP ${expected}; last status ${last}`);
}

let databaseContainer;
function sql(databaseName, query) {
  return docker([
    'exec',
    databaseContainer,
    'sh',
    '-c',
    'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql --no-password --username="$POSTGRES_USER" --dbname="$1" --tuples-only --no-align --set=ON_ERROR_STOP=1 --command "$2"',
    '--',
    databaseName,
    query,
  ]).stdout.trim();
}

const snapshotQuery = `SELECT json_build_object(
  'workspaces', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM workspaces t),
  'principals', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM principals t),
  'memberships', (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id, principal_id) FROM memberships t),
  'preferences', (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id, principal_id) FROM preferences t),
  'project_view_preferences', (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id, principal_id, project_id) FROM project_view_preferences t),
  'projects', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM projects t),
  'project_access', (SELECT jsonb_agg(to_jsonb(t) ORDER BY project_id, principal_id) FROM project_access t),
  'auth_accounts', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM auth_accounts t),
  'sessions', (SELECT jsonb_agg(to_jsonb(t) ORDER BY session_hash) FROM sessions t),
  'auth_rate_limits', (SELECT jsonb_agg(to_jsonb(t) ORDER BY key_hash) FROM auth_rate_limits t),
  'activity_log', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM activity_log t),
  'ideas', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ideas t),
  'comments', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM comments t),
  'tasks', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM tasks t),
  'task_completions', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM task_completions t),
  'task_dependencies', (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id, project_id, dependent_task_id, prerequisite_task_id) FROM task_dependencies t),
  'manual_blockers', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM manual_blockers t),
  'notifications', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM notifications t),
  'notification_deliveries', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM notification_deliveries t),
  'notification_channels', (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id, principal_id, channel) FROM notification_channels t),
  'migrations', (SELECT jsonb_agg(to_jsonb(t) ORDER BY idx) FROM arkebraid_migrations t))`;

try {
  console.log('Building the isolated database test and production images...');
  docker(['build', '--target', 'build', '--tag', buildImage, '.']);
  docker(['build', '--tag', appImage, '.']);
  compose(['up', '--detach', '--wait', '--wait-timeout', '90', 'postgres']);
  databaseContainer = compose(['ps', '--quiet', 'postgres']).stdout.trim();
  const result = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    '--env',
    'DATABASE_URL',
    '--env',
    'ARKEBRAID_TEST_DATABASE',
    '--label',
    `com.docker.compose.project=${project}`,
    '--label',
    'com.docker.compose.service=database-assertions',
    buildImage,
    'node',
    'scripts/database-assertions.mjs',
  ]);
  console.log(result.stdout.trim());

  compose([
    'up',
    '--detach',
    '--no-build',
    '--wait',
    '--wait-timeout',
    '90',
    'app',
    'worker',
  ]);
  assert.deepEqual((await health('ready', 200)).checks, {
    postgres: 'ok',
    migrations: 'ok',
  });
  await health('live', 200);
  console.log('PASS server migration startup and real database readiness');

  const original = sql('arkebraid', snapshotQuery);
  const dbCli = ['node', 'apps/server/node_modules/@arkebraid/db/dist/cli.js'];
  const missingSeed = compose(['exec', '-T', 'app', ...dbCli, 'seed'], {
    allowFailure: true,
  });
  assert.notEqual(
    missingSeed.status,
    0,
    'Packaged seed CLI must require explicit owner inputs',
  );
  const seeded = compose([
    'exec',
    '-T',
    '-e',
    'BOOTSTRAP_WORKSPACE_NAME=CLI workspace',
    '-e',
    'BOOTSTRAP_OWNER_NAME=CLI owner',
    'app',
    ...dbCli,
    'seed',
  ]);
  assert.equal(
    JSON.parse(seeded.stdout).ownerId,
    '00000000-0000-4000-8000-000000000002',
  );
  assert.deepEqual(
    JSON.parse(compose(['exec', '-T', 'app', ...dbCli, 'migrate']).stdout),
    { applied: 0, total: migrationCount },
  );
  assert.equal(
    sql('arkebraid', snapshotQuery),
    original,
    'Packaged CLI reruns must preserve existing data',
  );
  console.log(
    'PASS packaged migrate/seed CLI: explicit inputs required, no-op replay preserves data',
  );
  const archive = join(temporary, 'foundation.dump');
  cli('backup-database.mjs', [
    '--container',
    databaseContainer,
    '--output',
    archive,
  ]);
  assert.ok(statSync(archive).size > 0);
  assert.equal(statSync(archive).mode & 0o077, 0, 'Backup must be owner-only');
  const digest = createHash('sha256')
    .update(readFileSync(archive))
    .digest('hex');
  const duplicate = cli(
    'backup-database.mjs',
    ['--container', databaseContainer, '--output', archive],
    { allowFailure: true },
  );
  assert.notEqual(
    duplicate.status,
    0,
    'An existing backup must never be overwritten',
  );
  assert.equal(
    createHash('sha256').update(readFileSync(archive)).digest('hex'),
    digest,
  );

  const restoredName = `arkebraid_restore_${suffix}`;
  cli('restore-database.mjs', [
    '--container',
    databaseContainer,
    '--input',
    archive,
    '--database',
    restoredName,
  ]);
  assert.equal(
    sql(restoredName, snapshotQuery),
    original,
    'Restored schema ledger, owner, preferences and all fixture rows must match',
  );
  const restoredEnv = {
    ...env,
    DATABASE_URL: `postgresql://arkebraid:local-p12-fixture@postgres:5432/${restoredName}`,
  };
  docker(
    [
      'run',
      '--rm',
      '--network',
      `${project}_default`,
      '--env',
      'DATABASE_URL',
      '--label',
      `com.docker.compose.project=${project}`,
      '--label',
      'com.docker.compose.service=restored-database-check',
      buildImage,
      'node',
      '--input-type=module',
      '-e',
      "import {createDatabase,checkDatabase} from './packages/db/dist/index.js'; const db=createDatabase(process.env.DATABASE_URL); try { await checkDatabase(db.pool); } finally { await db.close(); }",
    ],
    { selectedEnv: restoredEnv },
  );
  const existing = cli(
    'restore-database.mjs',
    [
      '--container',
      databaseContainer,
      '--input',
      archive,
      '--database',
      'arkebraid',
    ],
    { allowFailure: true },
  );
  assert.notEqual(
    existing.status,
    0,
    'Restoring into an existing database must be refused',
  );
  assert.equal(
    sql('arkebraid', snapshotQuery),
    original,
    'Source data must stay untouched',
  );
  console.log(
    'PASS pg_dump/custom restore: all data and ledger match; private archive, no overwrite, source preserved',
  );

  const broken = join(temporary, 'broken.dump');
  writeFileSync(broken, 'PGDMP-invalid-fixture', { mode: 0o600 });
  const brokenName = `arkebraid_restore_broken_${suffix}`;
  const brokenRestore = cli(
    'restore-database.mjs',
    [
      '--container',
      databaseContainer,
      '--input',
      broken,
      '--database',
      brokenName,
    ],
    { allowFailure: true },
  );
  assert.notEqual(brokenRestore.status, 0);
  assert.equal(
    sql(
      'postgres',
      `SELECT count(*) FROM pg_database WHERE datname = '${brokenName}'`,
    ),
    '0',
  );
  console.log(
    'PASS failed restore cleans up only its newly created destination',
  );

  const checksum = sql(
    'arkebraid',
    'SELECT checksum FROM arkebraid_migrations WHERE idx=0',
  );
  sql(
    'arkebraid',
    `UPDATE arkebraid_migrations SET checksum='${'0'.repeat(64)}' WHERE idx=0`,
  );
  await health('ready', 503);
  await health('live', 200);
  sql(
    'arkebraid',
    `UPDATE arkebraid_migrations SET checksum='${checksum}' WHERE idx=0`,
  );
  await health('ready', 200);
  console.log(
    'PASS schema ledger drift fails readiness without breaking liveness',
  );

  compose(['stop', 'postgres']);
  await health('ready', 503);
  await health('live', 200);
  compose(['start', 'postgres']);
  await health('ready', 200);
  console.log(
    'PASS database interruption: readiness fails and recovers; liveness stays independent',
  );
  console.log(
    'P1.2 database/migration/backup verification passed. Integrated runtime proof runs in test:runtime; production operations remain separate.',
  );
} catch (error) {
  const logs = compose(['logs', '--no-color', '--tail', '80'], {
    allowFailure: true,
  });
  console.error(logs.stdout, logs.stderr);
  throw error;
} finally {
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], {
    allowFailure: true,
  });
  docker(['image', 'rm', buildImage, appImage], { allowFailure: true });
  rmSync(temporary, { recursive: true, force: true });
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up the isolated P1.2 Compose project');
    process.exitCode = 1;
  }
}
