import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `arkebraid-p14-access-${randomBytes(5).toString('hex')}`;
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: 'arkebraid:test-runtime',
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://127.0.0.1:3000',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid_test',
  POSTGRES_DB: 'arkebraid_test',
  POSTGRES_PASSWORD: 'local-auth-fixture',
  DATABASE_URL:
    'postgresql://arkebraid_test:local-auth-fixture@postgres:5432/arkebraid_test',
  ARKEBRAID_TEST_DATABASE: '1',
};
const prefix = [
  'compose',
  '--file',
  join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  join(root, '.env.example'),
];
function docker(
  args,
  { selectedEnv = env, input, allowFailure = false, sensitive = false } = {},
) {
  const result = spawnSync('docker', args, {
    cwd: root,
    env: selectedEnv,
    input,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure) {
    throw new Error(
      sensitive
        ? 'Packaged credential command failed (output suppressed).'
        : `Authentication verification failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  }
  return result;
}
const compose = (args, options) => docker([...prefix, ...args], options);
const label = ['--label', `com.docker.compose.project=${project}`];
function admin(command, variables = {}, input = '') {
  const selectedEnv = { ...env, ...variables };
  return docker(
    [
      'run',
      '--rm',
      '-i',
      '--network',
      `${project}_default`,
      ...label,
      '--label',
      'com.docker.compose.service=access-admin-check',
      '--env',
      'DATABASE_URL',
      ...Object.keys(variables).flatMap((key) => ['--env', key]),
      'arkebraid:test-runtime',
      'node',
      'apps/server/dist/authorization/admin-cli.js',
      command,
    ],
    { selectedEnv, input, allowFailure: true, sensitive: true },
  );
}

try {
  console.log('Building isolated authorization verification images...');
  docker([
    'build',
    '--target',
    'build',
    '--tag',
    'arkebraid:test-runtime-build',
    '.',
  ]);
  docker(['build', '--tag', 'arkebraid:test-runtime', '.']);
  compose(['up', '--detach', '--wait', '--wait-timeout', '90', 'postgres']);
  const assertions = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    ...label,
    '--label',
    'com.docker.compose.service=authorization-assertions',
    '--env',
    'DATABASE_URL',
    '--env',
    'ARKEBRAID_TEST_DATABASE',
    'arkebraid:test-runtime-build',
    'node',
    'scripts/authorization-assertions.mjs',
  ]);
  console.log(assertions.stdout.trim());
  const fixture = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    ...label,
    '--label',
    'com.docker.compose.service=access-cli-fixture',
    '--env',
    'DATABASE_URL',
    'arkebraid:test-runtime-build',
    'node',
    '--input-type=module',
    '-e',
    `import {createDatabase,INITIAL_WORKSPACE_ID} from './packages/db/dist/index.js';
     import {createAgentCredentials} from './apps/server/dist/auth/credentials.js';
     const d=createDatabase(process.env.DATABASE_URL);
     try {
       const a=await createAgentCredentials(d.pool,{name:'Deployed ACL CLI agent',label:'ACL CLI fixture',expiresAt:new Date(Date.now()+3600000)});
       const p=await d.pool.query('INSERT INTO projects(workspace_id,name) VALUES($1,$2) RETURNING id',[INITIAL_WORKSPACE_ID,'Deployed ACL CLI fixture']);
       console.log(JSON.stringify({project:p.rows[0].id,agent:a.principalId}));
     }finally{await d.close();}`,
  ]);
  const ids = JSON.parse(fixture.stdout);
  const vars = {
    PROJECT_ID: ids.project,
    AGENT_ID: ids.agent,
    PROJECT_ACCESS_LEVEL: 'write',
    PROJECT_PULL_ENABLED: 'true',
  };
  const missing = admin('grant-project');
  assert.notEqual(
    missing.status,
    0,
    'Local access CLI requires explicit selectors',
  );
  const invalid = admin('grant-project', {
    ...vars,
    PROJECT_ACCESS_LEVEL: 'read',
  });
  assert.notEqual(invalid.status, 0, 'Read-only access cannot enable pull');
  for (const [command, changed] of [
    ['grant-project', true],
    ['grant-project', false],
    ['revoke-project', true],
    ['revoke-project', false],
  ]) {
    const result = admin(command, vars);
    assert.equal(
      result.status,
      0,
      'Deployed access administration must succeed',
    );
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, changed });
    assert.equal(result.stderr, '');
  }
  console.log(
    'PASS deployed non-root access CLI: explicit selectors, strict levels, idempotent grant/revoke',
  );
} finally {
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], {
    allowFailure: true,
  });
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated authorization fixtures');
    process.exitCode = 1;
  }
}
