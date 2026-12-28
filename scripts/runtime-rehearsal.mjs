import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { backupDatabase, restoreDatabase } from './postgres-tools.mjs';
import { RuntimeClient } from './runtime-assertions.mjs';

// WP17 S2 candidate-image rehearsal.
//
// This is the smallest combined released-image to candidate-image acceptance
// fixture. It runs one disposable synthetic source on the already published
// v0.3.0 image, captures an operational custom-format checkpoint, restores it
// into a fresh independent PostgreSQL instance, applies exactly the current
// forward migrations there and proves the exact candidate image serves the
// preserved state.
//
// It reuses the protected Compose conventions (random project name, service
// labels, private database, read-only non-root app, `--wait` health gates and
// `--volumes --remove-orphans` cleanup) but never reuses the existing fixture
// containers, the existing application, the persistent `postgres-data` volume
// or any production service. The existing schema-15 fixture stays untouched.
const RELEASED_IMAGE =
  'ghcr.io/abbottis/arkebraid@sha256:c64608b54dec5bbe49f56794129c869a18d3ef81ba20d3f41a4b25787331a475';
const RELEASED_REVISION = '96084a2cebba82901d7e505b30958ea7292db044';
const RELEASED_SOURCE = 'https://github.com/abbottis/ArkeBraid';
const RELEASED_VERSION = '0.3.0';
const POSTGRES_IMAGE = 'postgres:18.7-bookworm';
const PUBLISHED_MIGRATIONS = 27;
const TARGET_MIGRATIONS = 39;
const FORWARD_MIGRATIONS = [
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
const SOURCE_DATABASE = 'arkebraid_runtime';
const RESTORED_DATABASE = 'arkebraid_restored';
const LEDGER_TABLE = 'arkebraid_migrations';
const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const MIGRATION_SERVICE = 'rehearsal-migrate';
const FIXTURE_SERVICES = new Set([
  'postgres',
  'restore_postgres',
  'app',
  'candidate_app',
  MIGRATION_SERVICE,
]);

// The only diagnostics that may cross this helper's boundary. Every phase and
// cleanup token below is a fixed literal: no credential, argument list,
// subprocess message, response body, arbitrary error text or cause chain is
// ever copied into a thrown message, a log line or the evidence receipt. The
// boundary is structural rather than a per-credential redaction list, so a
// value the fixture did not anticipate cannot leak through it.
const PHASES = new Set([
  'preparation',
  'released image verification',
  'source start',
  'credential provisioning',
  'fixture seeding',
  'pre-restore read proof',
  'checkpoint capture',
  'independent restore',
  'forward migration',
  'runtime role provisioning',
  'restored state proof',
  'candidate start',
  'candidate reauthentication',
  'candidate read proof',
  'import boundary proof',
  'source preservation proof',
]);
const CLEANUP_PROBLEMS = {
  composeDown: 'compose down failed',
  containerListing: 'container listing failed',
  containerInspection: 'container inspection failed',
  foreignContainer: 'refused to remove a foreign container',
  containerRemoval: 'container removal failed',
  volumeListing: 'volume listing failed',
  networkListing: 'network listing failed',
  containersRemain: 'fixture containers remain',
  volumesRemain: 'fixture volumes remain',
  networksRemain: 'fixture networks remain',
  resourceCleanup: 'resource cleanup threw',
  tempDirectory: 'temp directory removal failed',
  notRun: 'cleanup did not run',
};

// Only the representative released rows plus the published ledger. The
// independent socket proof already covered the decision, question and artifact
// history graph, so this image rehearsal seeds the smallest project, named
// Read grant, task and claim that still exercises every forward-added column.
const LEGACY_TABLES = [
  'projects',
  'project_access',
  'tasks',
  'claims',
  LEDGER_TABLE,
];

function legacyProjection(table) {
  if (table === 'project_access') return `to_jsonb("source") - 'preset'`;
  if (table === 'tasks') return `to_jsonb("source") - 'estimate_minutes'`;
  if (table === 'claims') {
    return `to_jsonb("source") - ARRAY['review_required','review_policy_revision_id']`;
  }
  return 'to_jsonb("source")';
}

function legacyFilter(table) {
  return table === LEDGER_TABLE ? `WHERE idx < ${PUBLISHED_MIGRATIONS}` : '';
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value, label) {
  assert.match(String(value), UUID_PATTERN, `The ${label} is a UUID`);
  return String(value);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

async function distinctLoopbackPorts() {
  for (;;) {
    const [first, second] = await Promise.all([freePort(), freePort()]);
    if (first !== second) return [first, second];
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Runs the rehearsal inside its own disposable Compose project.
 *
 * @param {object} options
 * @param {string} options.root Repository root (used for the privilege script).
 * @param {string} options.candidateId Exact built candidate image ID.
 * @param {string} options.baseProject Existing fixture project name prefix.
 * @param {(name: string) => void} [options.log] Receipt line sink.
 * @returns {Promise<object>} Private evidence receipt.
 */
export async function runCandidateImageRehearsal({
  root,
  candidateId,
  baseProject,
  log = () => {},
}) {
  assert.match(
    candidateId,
    /^sha256:[a-f0-9]{64}$/,
    'The rehearsal requires an exact candidate image ID',
  );

  const suffix = randomBytes(5).toString('hex');
  const project = `${baseProject}-rehearsal-${suffix}`;
  // Compose names the project's dedicated resources deterministically, so the
  // cleanup proof can match them exactly instead of trusting a label alone.
  const sourceVolume = `${project}_source-data`;
  const restoreVolume = `${project}_restore-data`;
  const defaultNetwork = `${project}_default`;

  // The boundary is structural, not redaction: this helper never assembles a
  // diagnostic from a credential, an argument list, subprocess output, a
  // response body or an arbitrary error. Only the fixed phase and cleanup
  // tokens above can be thrown or logged. The outer fixture wrapper keeps its
  // own credential scrub as a second layer for the legacy checks.
  const sourcePassword = randomBytes(24).toString('base64url');
  const adminPassword = randomBytes(24).toString('base64url');
  const runtimePassword = randomBytes(24).toString('base64url');
  const sessionSecret = randomBytes(48).toString('base64url');
  const ownerLogin = `rehearsal.${suffix}`;
  const ownerPassword = randomBytes(36).toString('base64url');
  const sourceUrl = `postgresql://arkebraid_runtime:${sourcePassword}@postgres:5432/${SOURCE_DATABASE}`;
  const migrationUrl = `postgresql://postgres:${adminPassword}@restore_postgres:5432/${RESTORED_DATABASE}`;
  const restoreUrl = `postgresql://arkebraid_runtime:${runtimePassword}@restore_postgres:5432/${RESTORED_DATABASE}`;

  const workspaceName = 'WP17 release rehearsal';
  const ownerDisplayName = 'WP17 rehearsal owner';
  const agentName = 'WP17 release-read identity';
  const projectId = uuid(randomUUID(), 'project id');
  const foreignProjectId = uuid(randomUUID(), 'foreign project id');
  const taskId = uuid(randomUUID(), 'task id');
  const generation = uuid(randomUUID(), 'claim generation');

  const receipt = {
    scope: 'hosted_compose_released_image_upgrade_restore',
    releasedImage: RELEASED_IMAGE,
    releasedRevision: RELEASED_REVISION,
    releasedVersion: RELEASED_VERSION,
    candidateImage: candidateId,
    publishedMigrations: PUBLISHED_MIGRATIONS,
    forwardMigrations: FORWARD_MIGRATIONS,
    targetMigrations: TARGET_MIGRATIONS,
    checks: [],
  };

  let phase = 'preparation';
  let directory;
  let composeFile;
  // Only a file this fixture actually wrote may be handed back to Compose.
  let composeFileWritten = false;
  let archive;
  let sourcePort;
  let candidatePort;
  let sourceOrigin;
  let candidateOrigin;
  let sourceContainer;
  let restoreContainer;
  let agent;

  function command(name, args, { input, allowFailure = false, cwd } = {}) {
    const result = spawnSync(name, args, {
      cwd,
      input,
      encoding: 'utf8',
      env: process.env,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 600_000,
    });
    if (!allowFailure && (result.error || result.status !== 0)) {
      // Fixed diagnostic: the argument list, exit status and subprocess output
      // are deliberately dropped so nothing derived from them can escape.
      throw new Error('A rehearsal command failed.');
    }
    return result;
  }

  function compose(args, options = {}) {
    assert.ok(composeFile, 'The rehearsal Compose file is created first');
    return command(
      'docker',
      ['compose', '--project-name', project, '--file', composeFile, ...args],
      options,
    );
  }

  function inspect(id) {
    const result = command('docker', ['inspect', id]);
    return JSON.parse(result.stdout)[0];
  }

  function container(service) {
    const ids = compose(['ps', '--all', '--quiet', service]).stdout.trim();
    assert.notEqual(ids, '', `The rehearsal ${service} container exists`);
    const id = ids.split('\n')[0];
    const info = inspect(id);
    assert.equal(
      info.Config.Labels[PROJECT_LABEL],
      project,
      `The rehearsal ${service} container carries this project label`,
    );
    assert.equal(
      info.Config.Labels[SERVICE_LABEL],
      service,
      `The rehearsal ${service} container carries this service label`,
    );
    return id;
  }

  function psql(containerId, database, statement) {
    const result = command(
      'docker',
      [
        'exec',
        '-i',
        containerId,
        'sh',
        '-c',
        'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql --no-password --username="$POSTGRES_USER" --dbname="$1" --set=ON_ERROR_STOP=1 --tuples-only --no-align -f -',
        '--',
        database,
      ],
      { input: statement },
    );
    return result.stdout;
  }

  function scalar(containerId, database, statement) {
    return psql(containerId, database, statement).trim();
  }

  function ledger(containerId, database) {
    const raw = scalar(
      containerId,
      database,
      `SELECT COALESCE(jsonb_agg(to_jsonb("ledger") ORDER BY "ledger".idx), '[]'::jsonb) FROM public."${LEDGER_TABLE}" AS "ledger";`,
    );
    return raw === '' ? [] : JSON.parse(raw);
  }

  function legacySnapshot(containerId, database) {
    const snapshot = {};
    for (const table of LEGACY_TABLES) {
      const projection = legacyProjection(table);
      const raw = scalar(
        containerId,
        database,
        `SELECT COALESCE(jsonb_agg("snapshot_row" ORDER BY "snapshot_row"::text), '[]'::jsonb) FROM (SELECT ${projection} AS "snapshot_row" FROM public."${table}" AS "source" ${legacyFilter(table)}) AS "snapshot";`,
      );
      snapshot[table] = raw === '' ? [] : JSON.parse(raw);
    }
    return snapshot;
  }

  async function waitReady(origin) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${origin}/health/ready`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(3000),
        });
        if (response.status === 200) {
          const body = await response.json();
          if (body.status === 'ok') return;
        }
      } catch {
        // Not listening yet.
      }
      await delay(500);
    }
    throw new Error('The rehearsal readiness gate timed out.');
  }

  async function bearer(origin, path, { method = 'GET', body, headers } = {}) {
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${agent.token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(headers ?? {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text };
  }

  const readyHealthcheck = {
    test: [
      'CMD',
      'node',
      '-e',
      "fetch('http://127.0.0.1:3000/health/ready').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))",
    ],
    interval: '5s',
    timeout: '3s',
    retries: 24,
  };

  const postgresHealthcheck = (user, database) => ({
    test: ['CMD-SHELL', `pg_isready -U ${user} -d ${database}`],
    interval: '2s',
    timeout: '3s',
    retries: 30,
  });

  const appEnvironment = (databaseUrl, origin) => ({
    HOST: '0.0.0.0',
    PORT: '3000',
    LOG_LEVEL: 'info',
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    APP_ORIGIN: origin,
    SESSION_SECRET: sessionSecret,
    SESSION_COOKIE_SECURE: 'false',
    TRUSTED_PROXIES: '',
  });

  function writeComposeFile() {
    writeFileSync(
      composeFile,
      JSON.stringify(
        {
          services: {
            postgres: {
              image: POSTGRES_IMAGE,
              user: 'postgres',
              restart: 'no',
              environment: {
                POSTGRES_USER: 'arkebraid_runtime',
                POSTGRES_DB: SOURCE_DATABASE,
                POSTGRES_PASSWORD: sourcePassword,
              },
              volumes: ['source-data:/var/lib/postgresql'],
              healthcheck: postgresHealthcheck(
                'arkebraid_runtime',
                SOURCE_DATABASE,
              ),
              stop_grace_period: '10s',
            },
            restore_postgres: {
              image: POSTGRES_IMAGE,
              user: 'postgres',
              restart: 'no',
              environment: {
                POSTGRES_USER: 'postgres',
                POSTGRES_DB: 'postgres',
                POSTGRES_PASSWORD: adminPassword,
              },
              volumes: ['restore-data:/var/lib/postgresql'],
              healthcheck: postgresHealthcheck('postgres', 'postgres'),
              stop_grace_period: '10s',
            },
            app: {
              image: RELEASED_IMAGE,
              pull_policy: 'never',
              init: true,
              read_only: true,
              restart: 'no',
              environment: {
                ...appEnvironment(sourceUrl, sourceOrigin),
                DATABASE_MIGRATION_MODE: 'startup',
              },
              depends_on: { postgres: { condition: 'service_healthy' } },
              ports: [`127.0.0.1:${sourcePort}:3000`],
              healthcheck: readyHealthcheck,
              stop_grace_period: '10s',
            },
            candidate_app: {
              image: candidateId,
              pull_policy: 'never',
              init: true,
              read_only: true,
              restart: 'no',
              environment: {
                ...appEnvironment(restoreUrl, candidateOrigin),
                DATABASE_MIGRATION_MODE: 'separate',
              },
              depends_on: {
                restore_postgres: { condition: 'service_healthy' },
              },
              ports: [`127.0.0.1:${candidatePort}:3000`],
              healthcheck: readyHealthcheck,
              stop_grace_period: '10s',
            },
          },
          volumes: { 'source-data': {}, 'restore-data': {} },
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
    composeFileWritten = true;
  }

  function record(name) {
    receipt.checks.push(name);
    log(name);
  }

  function enter(next) {
    assert.ok(PHASES.has(next), 'The rehearsal phase is allowlisted');
    phase = next;
  }

  async function rehearsal() {
    // 1. Prove the pulled released image is the reviewed immutable artifact.
    enter('released image verification');
    command('docker', ['pull', RELEASED_IMAGE]);
    const released = inspect(RELEASED_IMAGE);
    assert.equal(released.Os, 'linux', 'The released image is a Linux image');
    assert.equal(
      released.Architecture,
      'amd64',
      'The released image is an amd64 image',
    );
    assert.ok(
      (released.RepoDigests ?? []).includes(RELEASED_IMAGE),
      'The pulled released image resolves to the reviewed immutable digest',
    );
    assert.equal(
      released.Config.Labels['org.opencontainers.image.revision'],
      RELEASED_REVISION,
      'The released image carries the reviewed source revision label',
    );
    assert.equal(
      released.Config.Labels['org.opencontainers.image.source'],
      RELEASED_SOURCE,
      'The released image carries the reviewed source label',
    );
    assert.equal(
      released.Config.Labels['org.opencontainers.image.version'],
      RELEASED_VERSION,
      'The released image carries the reviewed version label',
    );
    receipt.releasedImageId = released.Id;
    receipt.releasedDigest = RELEASED_IMAGE;
    record(
      'verified the published amd64 v0.3.0 image digest and source labels',
    );

    // 2. Start the disposable synthetic source on the released image.
    enter('source start');
    compose([
      'up',
      '--detach',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '180',
      'postgres',
      'app',
    ]);
    sourceContainer = container('postgres');
    assert.equal(
      inspect(container('app')).Image,
      released.Id,
      'The released source runs the pulled released image',
    );
    await waitReady(sourceOrigin);
    record('started the disposable synthetic source on the released image');

    // 3. Provision the real owner credential and a named Read identity
    //    through the released image.
    enter('credential provisioning');
    const seed = JSON.parse(
      compose([
        'exec',
        '-T',
        '-e',
        `BOOTSTRAP_WORKSPACE_NAME=${workspaceName}`,
        '-e',
        `BOOTSTRAP_OWNER_NAME=${ownerDisplayName}`,
        'app',
        'node',
        'apps/server/node_modules/@arkebraid/db/dist/cli.js',
        'seed',
      ]).stdout,
    );
    const workspaceId = uuid(seed.workspaceId, 'seeded workspace id');
    const ownerId = uuid(seed.ownerId, 'seeded owner id');
    compose(
      [
        'exec',
        '-T',
        '-e',
        `OWNER_LOGIN=${ownerLogin}`,
        'app',
        'node',
        'apps/server/dist/auth/admin-cli.js',
        'provision-owner',
      ],
      { input: `${ownerPassword}\n` },
    );
    agent = JSON.parse(
      compose([
        'exec',
        '-T',
        '-e',
        `AGENT_NAME=${agentName}`,
        '-e',
        'TOKEN_LABEL=wp17-s2',
        '-e',
        `TOKEN_EXPIRES_AT=${new Date(Date.now() + 10 * 60_000).toISOString()}`,
        'app',
        'node',
        'apps/server/dist/auth/admin-cli.js',
        'create-agent',
      ]).stdout,
    );
    assert.equal(agent.ok, true, 'The read identity is created');
    const agentPrincipalId = uuid(agent.principalId, 'agent principal id');
    record('provisioned a real owner credential and a named Read identity');

    // 4. Seed the representative released rows with the released schema.
    enter('fixture seeding');
    psql(
      sourceContainer,
      SOURCE_DATABASE,
      `
        INSERT INTO public.projects (id, workspace_id, name, description, next_task_number)
        VALUES ('${projectId}', '${workspaceId}', 'Release rehearsal / Café', 'Created by the released image before the forward migrations.', 8);
        INSERT INTO public.projects (id, workspace_id, name, description, next_task_number)
        VALUES ('${foreignProjectId}', '${workspaceId}', 'Release rehearsal / Fremde', 'Untouched foreign project.', 1);
        INSERT INTO public.project_access (workspace_id, project_id, principal_id, level)
        VALUES ('${workspaceId}', '${projectId}', '${agentPrincipalId}', 'read');
        INSERT INTO public.tasks (id, workspace_id, project_id, number, position, title, description, created_by_id)
        VALUES ('${taskId}', '${workspaceId}', '${projectId}', 1, 0, 'Released image task', 'Created before the forward migrations.', '${ownerId}');
        INSERT INTO public.claims (generation, workspace_id, project_id, task_id, principal_id, state, closed_at, closed_by_id)
        VALUES ('${generation}', '${workspaceId}', '${projectId}', '${taskId}', '${ownerId}', 'released', now(), '${ownerId}');
      `,
    );
    record('seeded the representative released project, Read grant and task');

    // 5. Prove the old named Read identity really reads before the restore.
    enter('pre-restore read proof');
    const sourceMe = await bearer(sourceOrigin, '/api/v1/me');
    assert.equal(
      sourceMe.status,
      200,
      'The released runtime authorizes the named Read identity',
    );
    assert.equal(
      sourceMe.json.principal.id,
      agentPrincipalId,
      'The released runtime resolves the named Read identity',
    );
    const sourceTask = await bearer(sourceOrigin, `/api/v1/tasks/${taskId}`);
    assert.equal(
      sourceTask.status,
      200,
      'The released runtime serves the seeded old task to the Read identity',
    );
    assert.equal(
      sourceTask.json.id,
      taskId,
      'The released runtime serves the old task identity',
    );
    record('proved the old named Read identity against the released runtime');

    // 6. Capture the released ledger, preserved state and private checkpoint.
    enter('checkpoint capture');
    const sourceLedger = ledger(sourceContainer, SOURCE_DATABASE);
    assert.equal(
      sourceLedger.length,
      PUBLISHED_MIGRATIONS,
      'The released source has exactly the published migration ledger',
    );
    assert.equal(
      sourceLedger[PUBLISHED_MIGRATIONS - 1].idx,
      PUBLISHED_MIGRATIONS - 1,
      'The released ledger is contiguous',
    );
    const sourceSnapshot = legacySnapshot(sourceContainer, SOURCE_DATABASE);
    receipt.source = {
      database: SOURCE_DATABASE,
      ledger: sourceLedger.map((entry) => ({
        idx: entry.idx,
        tag: entry.tag,
        checksum: entry.checksum,
      })),
      snapshotDigest: digest(JSON.stringify(sourceSnapshot)),
      tables: LEGACY_TABLES,
    };
    backupDatabase({ container: sourceContainer, outputFile: archive });
    record(
      'captured the released ledger, preserved state and custom-format checkpoint',
    );

    // 7. Restore the checkpoint into a fresh independent PostgreSQL instance.
    enter('independent restore');
    compose([
      'up',
      '--detach',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '180',
      'restore_postgres',
    ]);
    restoreContainer = container('restore_postgres');
    assert.ok(
      !inspect(restoreContainer).Mounts.some(
        (mount) => mount.Name === sourceVolume,
      ),
      'The restore destination does not share the released source volume',
    );
    restoreDatabase({
      container: restoreContainer,
      inputFile: archive,
      databaseName: RESTORED_DATABASE,
    });
    assert.equal(
      ledger(restoreContainer, RESTORED_DATABASE).length,
      PUBLISHED_MIGRATIONS,
      'The restored destination starts from the published migration ledger',
    );
    record(
      'restored the checkpoint into a fresh independent PostgreSQL instance',
    );

    // 8. Apply exactly the current forward migrations in the restored
    //    destination using the candidate image migration role.
    enter('forward migration');
    const migrated = JSON.parse(
      command('docker', [
        'run',
        '--rm',
        '--name',
        `${project}-${MIGRATION_SERVICE}`,
        '--network',
        `${project}_default`,
        '--label',
        `${PROJECT_LABEL}=${project}`,
        '--label',
        `${SERVICE_LABEL}=${MIGRATION_SERVICE}`,
        '--env',
        `DATABASE_URL=${migrationUrl}`,
        '--env',
        'NODE_ENV=test',
        candidateId,
        'node',
        'apps/server/node_modules/@arkebraid/db/dist/cli.js',
        'migrate',
      ]).stdout,
    );
    assert.equal(
      migrated.applied,
      FORWARD_MIGRATIONS.length,
      'Exactly the current forward migrations are applied in the restored destination',
    );
    assert.equal(
      migrated.total,
      TARGET_MIGRATIONS,
      'The restored destination reaches the current migration total',
    );
    const restoredLedger = ledger(restoreContainer, RESTORED_DATABASE);
    assert.equal(
      restoredLedger.length,
      TARGET_MIGRATIONS,
      'The restored destination ledger reaches the current total',
    );
    assert.deepEqual(
      restoredLedger.slice(0, PUBLISHED_MIGRATIONS).map((entry) => entry.tag),
      sourceLedger.map((entry) => entry.tag),
      'The published ledger prefix is preserved in the restored destination',
    );
    assert.deepEqual(
      restoredLedger.slice(PUBLISHED_MIGRATIONS).map((entry) => entry.tag),
      FORWARD_MIGRATIONS,
      'Only the current forward migrations are added in the restored destination',
    );
    assert.equal(
      ledger(sourceContainer, SOURCE_DATABASE).length,
      PUBLISHED_MIGRATIONS,
      'The released source ledger is untouched by the forward migrations',
    );
    record(
      'applied exactly the current forward migrations in the restored destination',
    );

    // 9. Provision the standard runtime role on the restored destination.
    //    The documented grant script is reapplied after the upgrade.
    enter('runtime role provisioning');
    const rolesScript = readFileSync(
      join(root, 'scripts/provision-db-roles.sql'),
      'utf8',
    );
    command(
      'docker',
      [
        'exec',
        '-i',
        restoreContainer,
        'sh',
        '-c',
        'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql --no-password --username="$POSTGRES_USER" --dbname="$1" --set=ON_ERROR_STOP=1 --set=DBNAME="$1" -f -',
        '--',
        RESTORED_DATABASE,
      ],
      { input: rolesScript },
    );
    psql(
      restoreContainer,
      'postgres',
      `ALTER ROLE "arkebraid_runtime" WITH PASSWORD '${runtimePassword}';`,
    );
    record('provisioned the standard runtime role on the restored destination');

    // 10. Prove the preserved released state, the published ledger rows and
    //     the explicit null estimate default on the restored destination.
    enter('restored state proof');
    const restoredSnapshot = legacySnapshot(
      restoreContainer,
      RESTORED_DATABASE,
    );
    assert.deepEqual(
      restoredSnapshot,
      sourceSnapshot,
      'The released business state is preserved apart from the documented projection',
    );
    assert.deepEqual(
      restoredSnapshot[LEDGER_TABLE],
      sourceSnapshot[LEDGER_TABLE],
      'The published migration ledger rows are preserved exactly',
    );
    assert.equal(
      scalar(
        restoreContainer,
        RESTORED_DATABASE,
        `SELECT (estimate_minutes IS NULL)::text FROM public.tasks WHERE id = '${taskId}';`,
      ),
      'true',
      'The restored old task keeps the explicit null estimate default',
    );
    receipt.restored = {
      database: RESTORED_DATABASE,
      applied: migrated.applied,
      total: migrated.total,
      ledgerTags: restoredLedger.map((entry) => entry.tag),
      snapshotDigest: digest(JSON.stringify(restoredSnapshot)),
    };
    record('preserved the released business state and published ledger rows');

    // 11. Serve the preserved state with the exact candidate image.
    enter('candidate start');
    compose([
      'up',
      '--detach',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '180',
      'candidate_app',
    ]);
    const candidateContainer = container('candidate_app');
    assert.equal(
      inspect(candidateContainer).Image,
      candidateId,
      'The candidate app runs the exact built candidate image',
    );
    await waitReady(candidateOrigin);
    receipt.candidateImageId = candidateId;
    record('served the restored state with the exact built candidate image');

    // 12. Reauthenticate the owner against the candidate. This is a fresh
    //     credential exchange, not a claim that a browser session survived.
    enter('candidate reauthentication');
    const candidateClient = new RuntimeClient(candidateOrigin);
    const candidateLogin = await candidateClient.login(
      ownerLogin,
      ownerPassword,
    );
    assert.equal(
      candidateLogin.principal.id,
      ownerId,
      'The candidate reauthenticates the restored owner credential',
    );
    await candidateClient.project(projectId);
    record('reauthenticated the owner credential against the candidate');

    // 13. Prove authorized old reads under the exact candidate image.
    enter('candidate read proof');
    const me = await bearer(candidateOrigin, '/api/v1/me');
    assert.equal(
      me.status,
      200,
      'The candidate authorizes the restored Read identity',
    );
    assert.equal(
      me.json.principal.id,
      agentPrincipalId,
      'The candidate resolves the restored Read identity',
    );
    const task = await bearer(candidateOrigin, `/api/v1/tasks/${taskId}`);
    assert.equal(
      task.status,
      200,
      'The candidate serves the restored old task',
    );
    assert.equal(task.json.id, taskId, 'The candidate serves the old task');
    assert.equal(
      Object.hasOwn(task.json, 'estimate_minutes'),
      false,
      'The old task keeps the frozen default projection',
    );
    const planning = await bearer(
      candidateOrigin,
      `/api/v1/tasks/${taskId}/planning`,
    );
    assert.equal(
      planning.status,
      200,
      'The candidate serves the restored task planning projection',
    );
    assert.equal(
      planning.json.estimate_minutes,
      null,
      'The restored old task reports the explicit null planning default',
    );
    const foreign = await bearer(
      candidateOrigin,
      `/api/v1/projects/${foreignProjectId}`,
    );
    assert.equal(
      foreign.status,
      404,
      'The candidate keeps unrelated projects outside the Read identity scope',
    );
    record('proved authorized old reads and the frozen default projection');

    // 14. Prove the owner-only project import boundary under the candidate.
    enter('import boundary proof');
    const exported = await bearer(
      candidateOrigin,
      `/api/v1/projects/${projectId}/export`,
    );
    assert.equal(
      exported.status,
      200,
      'The candidate exports the restored project as the Read identity',
    );
    assert.equal(
      exported.json.schema_version,
      1,
      'The default project export stays on the released V1 projection',
    );
    assert.equal(
      Object.hasOwn(exported.json, 'decisions'),
      false,
      'The default project export does not widen to the decision graph',
    );
    const imported = await bearer(candidateOrigin, '/api/v1/projects/import', {
      method: 'POST',
      body: { bundle: exported.json },
      headers: { 'idempotency-key': uuid(randomUUID(), 'idempotency key') },
    });
    assert.equal(
      imported.status,
      403,
      'The Read identity cannot import into the restored workspace',
    );
    record(
      'proved the default V1 export and the owner-only project import boundary',
    );

    // 15. Prove the released source is untouched and the restore is disposable.
    enter('source preservation proof');
    assert.equal(
      ledger(sourceContainer, SOURCE_DATABASE).length,
      PUBLISHED_MIGRATIONS,
      'The released source ledger is unchanged after the rehearsal',
    );
    assert.deepEqual(
      legacySnapshot(sourceContainer, SOURCE_DATABASE),
      sourceSnapshot,
      'The released source state is unchanged after the rehearsal',
    );
    record('proved the released source and its checkpoint are untouched');
  }

  // Cleanup proof. A failed `compose down`, listing or inspection is never
  // treated as evidence of success: the receipt records the observed exit and
  // only a positive listing of this project's labeled resources is accepted.
  function tryList(args) {
    const result = command('docker', args, { allowFailure: true });
    if (result.error || result.status !== 0) {
      return { problem: true };
    }
    return {
      lines: result.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    };
  }

  function removeFixtureContainers(problems) {
    const listed = tryList([
      'ps',
      '-a',
      '--filter',
      `label=${PROJECT_LABEL}=${project}`,
      '--format',
      '{{.ID}}',
    ]);
    if (listed.problem) {
      problems.push(CLEANUP_PROBLEMS.containerListing);
      return;
    }
    for (const id of listed.lines) {
      let labels;
      try {
        labels = inspect(id)?.Config?.Labels ?? {};
      } catch {
        problems.push(CLEANUP_PROBLEMS.containerInspection);
        continue;
      }
      if (
        labels[PROJECT_LABEL] !== project ||
        !FIXTURE_SERVICES.has(labels[SERVICE_LABEL])
      ) {
        problems.push(CLEANUP_PROBLEMS.foreignContainer);
        continue;
      }
      const removed = command('docker', ['rm', '--force', id], {
        allowFailure: true,
      });
      if (removed.error || removed.status !== 0) {
        problems.push(CLEANUP_PROBLEMS.containerRemoval);
      }
    }
  }

  function matchNames(expected, listing, problem, problems) {
    if (listing.problem) {
      problems.push(problem);
      return [];
    }
    return listing.lines.filter((name) => expected.includes(name));
  }

  function cleanupResources() {
    const problems = [];
    // Compose is only ever invoked with the file this fixture wrote; if no
    // file was written there is nothing of ours to tear down with Compose.
    let downExit = null;
    if (composeFileWritten) {
      const down = command(
        'docker',
        [
          'compose',
          '--project-name',
          project,
          '--file',
          composeFile,
          'down',
          '--volumes',
          '--remove-orphans',
        ],
        { allowFailure: true },
      );
      downExit = down.signal ?? down.status;
      if (down.error || Boolean(down.signal) || down.status !== 0) {
        problems.push(CLEANUP_PROBLEMS.composeDown);
      }
    }

    removeFixtureContainers(problems);

    const containers = tryList([
      'ps',
      '-a',
      '--filter',
      `label=${PROJECT_LABEL}=${project}`,
      '--format',
      '{{.ID}}',
    ]);
    const volumes = tryList(['volume', 'ls', '--format', '{{.Name}}']);
    const networks = tryList(['network', 'ls', '--format', '{{.Name}}']);

    if (containers.problem) {
      problems.push(CLEANUP_PROBLEMS.containerListing);
    }
    const remainingContainers = containers.lines ?? [];
    const remainingVolumes = matchNames(
      [sourceVolume, restoreVolume],
      volumes,
      CLEANUP_PROBLEMS.volumeListing,
      problems,
    );
    const remainingNetworks = matchNames(
      [defaultNetwork],
      networks,
      CLEANUP_PROBLEMS.networkListing,
      problems,
    );
    if (remainingContainers.length > 0) {
      problems.push(CLEANUP_PROBLEMS.containersRemain);
    }
    if (remainingVolumes.length > 0) {
      problems.push(CLEANUP_PROBLEMS.volumesRemain);
    }
    if (remainingNetworks.length > 0) {
      problems.push(CLEANUP_PROBLEMS.networksRemain);
    }

    return {
      project,
      composeDownExit: downExit,
      containersRemaining: containers.lines ? remainingContainers.length : null,
      volumesRemaining: volumes.lines ? remainingVolumes.length : null,
      networksRemaining: networks.lines ? remainingNetworks.length : null,
      problems,
    };
  }

  let failurePhase = null;
  let cleanup = { project, problems: [CLEANUP_PROBLEMS.notRun] };
  try {
    directory = mkdtempSync(join(tmpdir(), 'arkebraid-wp17-rehearsal-'));
    composeFile = join(directory, 'compose.json');
    archive = join(directory, 'released-checkpoint.dump');
    [sourcePort, candidatePort] = await distinctLoopbackPorts();
    sourceOrigin = `http://127.0.0.1:${sourcePort}`;
    candidateOrigin = `http://127.0.0.1:${candidatePort}`;
    writeComposeFile();
    await rehearsal();
  } catch {
    // The original error object is deliberately discarded: only the fixed
    // phase and cleanup status may cross this boundary, so no raw error,
    // argument, subprocess message, response body or cause chain escapes.
    failurePhase = phase;
  } finally {
    try {
      cleanup = cleanupResources();
    } catch {
      cleanup = {
        ...cleanup,
        problems: [
          ...(cleanup.problems ?? []),
          CLEANUP_PROBLEMS.resourceCleanup,
        ],
      };
    } finally {
      // The protected temp directory is removed even when resource cleanup
      // throws, so no partial fixture configuration survives.
      if (directory) {
        try {
          rmSync(directory, { recursive: true, force: true });
        } catch {
          cleanup = {
            ...cleanup,
            problems: [
              ...(cleanup.problems ?? []),
              CLEANUP_PROBLEMS.tempDirectory,
            ],
          };
        }
      }
    }
  }
  receipt.cleanup = cleanup;

  // Fixed, allowlisted diagnostics only: the counts are numbers or the literal
  // 'unknown' and every problem entry comes from CLEANUP_PROBLEMS.
  const cleanupStatus =
    `containers=${cleanup.containersRemaining ?? 'unknown'} ` +
    `volumes=${cleanup.volumesRemaining ?? 'unknown'} ` +
    `networks=${cleanup.networksRemaining ?? 'unknown'}`;
  const distinctProblems = [...new Set(cleanup.problems)];
  const cleanupProblems =
    distinctProblems.length > 0
      ? `Cleanup problems: ${distinctProblems.join(', ')}.`
      : 'Cleanup reported no problems.';
  if (failurePhase !== null) {
    throw new Error(
      `Candidate image rehearsal failed during ${failurePhase}. ` +
        `Cleanup status: ${cleanupStatus}. ${cleanupProblems}`,
    );
  }
  if (cleanup.problems.length > 0) {
    throw new Error(
      `Candidate image rehearsal cleanup failed. ` +
        `Cleanup status: ${cleanupStatus}. ${cleanupProblems}`,
    );
  }
  // Exactly one sanitized machine-readable line: the CI default does not pass
  // --capture-evidence, so this is the recorded hosted evidence. It carries no
  // archive path, data-subject ID, credential URL or token.
  console.log(
    'WP17 candidate rehearsal: ' +
      JSON.stringify({
        releasedDigest: RELEASED_IMAGE,
        candidateImageId: candidateId,
        publishedMigrations: PUBLISHED_MIGRATIONS,
        restoredApplied: receipt.restored.applied,
        restoredTotal: receipt.restored.total,
        cleanup: {
          containers: cleanup.containersRemaining,
          volumes: cleanup.volumesRemaining,
          networks: cleanup.networksRemaining,
        },
      }),
  );
  return receipt;
}
