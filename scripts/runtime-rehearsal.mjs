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

// Legacy tables whose rows must survive the released-to-candidate upgrade
// byte-for-byte apart from the documented new-column projection. Migrations
// 0027, 0029 and 0038 are the only forward migrations that add columns to an
// already existing table; every other forward migration adds a new table.
const LEGACY_TABLES = [
  'projects',
  'project_access',
  'tasks',
  'claims',
  'task_progress',
  'questions',
  'answer_revisions',
  'task_external_links',
  'decisions',
  'decision_revisions',
  'decision_revision_links',
  'decision_events',
  LEDGER_TABLE,
];

function legacyProjection(table) {
  if (table === 'project_access') return "to_jsonb(t) - 'preset'";
  if (table === 'tasks') return "to_jsonb(t) - 'estimate_minutes'";
  if (table === 'claims') {
    return "to_jsonb(t) - ARRAY['review_required','review_policy_revision_id']";
  }
  return 'to_jsonb(t)';
}

function legacyFilter(table) {
  return table === LEDGER_TABLE ? `WHERE idx < ${PUBLISHED_MIGRATIONS}` : '';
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
  const directory = mkdtempSync(join(tmpdir(), 'arkebraid-wp17-rehearsal-'));
  const composeFile = join(directory, 'compose.json');
  const archive = join(directory, 'released-checkpoint.dump');

  const sourcePassword = randomBytes(24).toString('base64url');
  const adminPassword = randomBytes(24).toString('base64url');
  const runtimePassword = randomBytes(24).toString('base64url');
  const sessionSecret = randomBytes(48).toString('base64url');
  const ownerLogin = `rehearsal.${suffix}`;
  const ownerPassword = randomBytes(36).toString('base64url');
  const secrets = [
    sourcePassword,
    adminPassword,
    runtimePassword,
    sessionSecret,
    ownerPassword,
  ];

  const sourcePort = await freePort();
  const candidatePort = await freePort();
  const sourceOrigin = `http://127.0.0.1:${sourcePort}`;
  const candidateOrigin = `http://127.0.0.1:${candidatePort}`;
  const sourceUrl = `postgresql://arkebraid_runtime:${sourcePassword}@postgres:5432/${SOURCE_DATABASE}`;
  const migrationUrl = `postgresql://postgres:${adminPassword}@restore_postgres:5432/${RESTORED_DATABASE}`;
  const restoreUrl = `postgresql://arkebraid_runtime:${runtimePassword}@restore_postgres:5432/${RESTORED_DATABASE}`;

  const workspaceName = 'WP17 release rehearsal';
  const ownerDisplayName = 'WP17 rehearsal owner';
  const agentName = 'WP17 release-read identity';
  const projectId = randomUUID();
  const foreignProjectId = randomUUID();
  const taskId = randomUUID();
  const generation = randomUUID();
  const progressId = randomUUID();
  const linkId = randomUUID();
  const artifactId = randomUUID();
  const questionId = randomUUID();
  const decisionId = randomUUID();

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

  function scrub(text) {
    let result = String(text);
    for (const secret of secrets) {
      result = result.split(secret).join('[redacted]');
    }
    return result;
  }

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
      throw new Error(
        scrub(
          `${name} ${args.join(' ')} failed: ${
            result.signal ?? result.status
          } ${result.stderr}`,
        ),
      );
    }
    return result;
  }

  function compose(args, options = {}) {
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
      info.Config.Labels['com.docker.compose.project'],
      project,
      `The rehearsal ${service} container carries this project label`,
    );
    assert.equal(
      info.Config.Labels['com.docker.compose.service'],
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
      `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY idx), '[]'::jsonb) FROM public.${LEDGER_TABLE} t;`,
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
        `SELECT COALESCE(jsonb_agg(row), '[]'::jsonb) FROM (SELECT ${projection} AS row FROM public."${table}" ${legacyFilter(table)} ORDER BY ${projection}::text) sub;`,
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
    throw new Error(`Timed out waiting for ${origin} readiness`);
  }

  async function bearer(path, { method = 'GET', body, headers = {} } = {}) {
    const response = await fetch(`${candidateOrigin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${agent.token}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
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
            depends_on: { restore_postgres: { condition: 'service_healthy' } },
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

  let sourceContainer;
  let restoreContainer;
  let agent;

  async function rehearsal() {
    // 1. Prove the pulled released image is the reviewed immutable artifact.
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

    // 3. Provision real owner and read identity through the released image.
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
    record('provisioned a real owner session and a named Read identity');

    // 4. Seed legacy business rows with the released schema.
    psql(
      sourceContainer,
      SOURCE_DATABASE,
      `
        INSERT INTO public.projects (id, workspace_id, name, description, next_task_number)
        VALUES ('${projectId}', '${seed.workspaceId}', 'Release rehearsal / Café', 'Created by the released image before the forward migrations.', 8);
        INSERT INTO public.projects (id, workspace_id, name, description, next_task_number)
        VALUES ('${foreignProjectId}', '${seed.workspaceId}', 'Release rehearsal / Fremde', 'Untouched foreign project.', 1);
        INSERT INTO public.project_access (workspace_id, project_id, principal_id, level)
        VALUES ('${seed.workspaceId}', '${projectId}', '${agent.principalId}', 'read');
        INSERT INTO public.tasks (id, workspace_id, project_id, number, position, title, description, created_by_id)
        VALUES ('${taskId}', '${seed.workspaceId}', '${projectId}', 1, 0, 'Released image task', 'Created before the forward migrations.', '${seed.ownerId}');
        INSERT INTO public.claims (generation, workspace_id, project_id, task_id, principal_id, state, closed_at, closed_by_id)
        VALUES ('${generation}', '${seed.workspaceId}', '${projectId}', '${taskId}', '${seed.ownerId}', 'released', now(), '${seed.ownerId}');
        INSERT INTO public.task_progress (id, workspace_id, project_id, task_id, generation, author_id, kind, note)
        VALUES ('${progressId}', '${seed.workspaceId}', '${projectId}', '${taskId}', '${generation}', '${seed.ownerId}', 'result', 'Released image durable result.');
        INSERT INTO public.task_external_links
          (id, workspace_id, project_id, task_id, progress_id, provider, kind, repo_owner, repo_name, external_ref, url, title, cached_state, cached_synced_at, created_at, created_by_id)
        VALUES ('${linkId}', '${seed.workspaceId}', '${projectId}', '${taskId}', '${progressId}', 'github', 'pull_request', 'example', 'example', '123', 'https://github.com/Example/Example/pull/123', 'Prior PR', 'merged', '2026-01-02T03:04:05.123800Z', '2026-01-02T03:04:04.123900Z', '${seed.ownerId}');
        INSERT INTO public.task_external_links
          (id, workspace_id, project_id, task_id, progress_id, provider, kind, url, label, created_by_id)
        VALUES ('${artifactId}', '${seed.workspaceId}', '${projectId}', '${taskId}', '${progressId}', 'https', 'document_url', 'https://fixture.invalid/prior-artifact', 'Published artifact', '${seed.ownerId}');
        INSERT INTO public.questions (id, workspace_id, project_id, task_id, requester_id, addressee_id, text, choices, state, version, answer_revision)
        VALUES ('${questionId}', '${seed.workspaceId}', '${projectId}', '${taskId}', '${seed.ownerId}', '${seed.ownerId}', 'Released image question', '[]', 'answered', 2, 1);
        INSERT INTO public.answer_revisions (workspace_id, project_id, question_id, revision, question_version, author_id, answer)
        VALUES ('${seed.workspaceId}', '${projectId}', '${questionId}', 1, 2, '${seed.ownerId}', 'Released image answer');
        INSERT INTO public.decisions (id, workspace_id, project_id, title, created_by_id)
        VALUES ('${decisionId}', '${seed.workspaceId}', '${projectId}', 'Released image decision', '${seed.ownerId}');
        INSERT INTO public.decision_revisions (decision_id, workspace_id, project_id, revision, title, author_id)
        VALUES ('${decisionId}', '${seed.workspaceId}', '${projectId}', 1, 'Released image decision', '${seed.ownerId}');
        INSERT INTO public.decision_events (decision_id, workspace_id, project_id, event, revision, state, actor_id)
        VALUES ('${decisionId}', '${seed.workspaceId}', '${projectId}', 'proposed', 1, 'proposed', '${seed.ownerId}');
        INSERT INTO public.decision_revision_links (decision_id, workspace_id, project_id, revision, task_id)
        VALUES ('${decisionId}', '${seed.workspaceId}', '${projectId}', 1, '${taskId}');
      `,
    );
    record(
      'seeded legacy project, task, claim, links, question and decision rows',
    );

    // 5. Prove the released runtime serves the owner session and the old task.
    const sourceClient = new RuntimeClient(sourceOrigin);
    const sourceLogin = await sourceClient.login(ownerLogin, ownerPassword);
    assert.equal(
      sourceLogin.principal.id,
      seed.ownerId,
      'The released runtime resolves the seeded owner session',
    );
    await sourceClient.project(projectId);
    record(
      'proved the released runtime serves the owner session and old project',
    );

    // 6. Capture the released ledger, preserved state and private checkpoint.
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
    assert.notEqual(
      restoreContainer,
      sourceContainer,
      'The restore destination is an independent disposable instance',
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
    const migrated = JSON.parse(
      command('docker', [
        'run',
        '--rm',
        '--name',
        `${project}-migrate`,
        '--network',
        `${project}_default`,
        '--label',
        `com.docker.compose.project=${project}`,
        '--label',
        'com.docker.compose.service=rehearsal-migrate',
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

    // 10. Prove the preserved released state and the default projection.
    const restoredSnapshot = legacySnapshot(
      restoreContainer,
      RESTORED_DATABASE,
    );
    assert.deepEqual(
      restoredSnapshot,
      sourceSnapshot,
      'The released business state is preserved byte-for-byte apart from the documented projection',
    );
    assert.deepEqual(
      restoredSnapshot[LEDGER_TABLE],
      sourceSnapshot[LEDGER_TABLE],
      'The published migration ledger rows are preserved exactly',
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

    // 12. Prove the candidate serves the old owner session.
    const candidateClient = new RuntimeClient(candidateOrigin);
    const candidateLogin = await candidateClient.login(
      ownerLogin,
      ownerPassword,
    );
    assert.equal(
      candidateLogin.principal.id,
      seed.ownerId,
      'The candidate resolves the restored owner session',
    );
    await candidateClient.project(projectId);
    record(
      'proved the candidate serves the restored owner session and project',
    );

    // 13. Prove authorized old reads under the exact candidate image.
    const me = await bearer('/api/v1/me');
    assert.equal(
      me.status,
      200,
      'The candidate authorizes the restored identity',
    );
    assert.equal(
      me.json.principal.id,
      agent.principalId,
      'The candidate resolves the restored Read identity',
    );
    const task = await bearer(`/api/v1/tasks/${taskId}`);
    assert.equal(
      task.status,
      200,
      'The candidate serves the restored old task',
    );
    assert.equal(
      task.json.id,
      taskId,
      'The candidate serves the old task identity',
    );
    assert.equal(
      Object.hasOwn(task.json, 'estimate_minutes'),
      false,
      'The old task keeps the frozen default projection',
    );
    const foreign = await bearer(`/api/v1/projects/${foreignProjectId}`);
    assert.equal(
      foreign.status,
      404,
      'The candidate keeps unrelated projects outside the Read identity scope',
    );
    record('proved authorized old reads and the frozen default projection');

    // 14. Prove the owner-only project import boundary under the candidate.
    const exported = await bearer(`/api/v1/projects/${projectId}/export`);
    assert.equal(
      exported.status,
      200,
      'The candidate exports the restored project as the released owner',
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
    const imported = await bearer('/api/v1/projects/import', {
      method: 'POST',
      body: { bundle: exported.json },
      headers: { 'idempotency-key': randomUUID() },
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

    return receipt;
  }

  function record(name) {
    receipt.checks.push(name);
    log(name);
  }

  let failure;
  try {
    await rehearsal();
  } catch (error) {
    failure = error;
  }

  // Best-effort cleanup, limited to this random Compose project and its
  // labeled one-off migration container.
  compose(['down', '--volumes', '--remove-orphans'], { allowFailure: true });
  command('docker', ['rm', '--force', `${project}-migrate`], {
    allowFailure: true,
  });
  const remaining = command(
    'docker',
    [
      'ps',
      '-a',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.ID}}',
    ],
    { allowFailure: true },
  ).stdout.trim();
  rmSync(directory, { recursive: true, force: true });
  receipt.cleanup = {
    project,
    containersRemaining: remaining === '' ? 0 : remaining.split('\n').length,
  };
  if (remaining !== '') {
    const cleanupError = new Error(
      `Rehearsal containers remain after cleanup: ${remaining}`,
    );
    if (failure) {
      console.error(scrub(cleanupError.message));
    } else {
      failure = cleanupError;
    }
  }
  if (failure) throw failure;
  return receipt;
}
