import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `arkebraid-p13-auth-${randomBytes(5).toString('hex')}`;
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
      'com.docker.compose.service=auth-admin-check',
      '--env',
      'DATABASE_URL',
      ...Object.keys(variables).flatMap((key) => ['--env', key]),
      'arkebraid:test-runtime',
      'node',
      'apps/server/dist/auth/admin-cli.js',
      command,
    ],
    { selectedEnv, input, allowFailure: true, sensitive: true },
  );
}

try {
  console.log('Building isolated authentication verification images...');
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
  const result = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    ...label,
    '--label',
    'com.docker.compose.service=authentication-assertions',
    '--env',
    'DATABASE_URL',
    '--env',
    'ARKEBRAID_TEST_DATABASE',
    'arkebraid:test-runtime-build',
    'node',
    'scripts/authentication-assertions.mjs',
  ]);
  console.log(result.stdout.trim());
  const benchmark = docker([
    'run',
    '--rm',
    ...label,
    '--label',
    'com.docker.compose.service=auth-benchmark',
    'arkebraid:test-runtime-build',
    'node',
    'scripts/benchmark-password.mjs',
  ]);
  console.log(benchmark.stdout.trim());

  const missing = admin('provision-owner', { OWNER_LOGIN: 'cli.owner' });
  assert.notEqual(
    missing.status,
    0,
    'Packaged CLI must reject a missing password',
  );
  for (const invalidInput of [
    Buffer.from([0xff, ...Buffer.from('a'.repeat(20))]),
    Buffer.alloc(515, 0x61),
  ]) {
    const rejected = admin(
      'provision-owner',
      { OWNER_LOGIN: 'cli.owner' },
      invalidInput,
    );
    assert.notEqual(
      rejected.status,
      0,
      'Packaged CLI must reject invalid UTF-8 and oversized stdin',
    );
    assert.equal(rejected.stdout, '');
    assert.deepEqual(JSON.parse(rejected.stderr), {
      ok: false,
      error: 'invalid_arguments',
    });
  }
  const password = randomBytes(32).toString('base64url');
  const provision = admin(
    'provision-owner',
    { OWNER_LOGIN: 'cli.owner' },
    `${password}\n`,
  );
  assert.equal(provision.status, 0, 'Packaged CLI must provision the owner');
  assert.ok(JSON.parse(provision.stdout).ok);
  assert.ok(
    !provision.stdout.includes(password) &&
      !provision.stderr.includes(password),
    'Owner command must not print the password',
  );
  const created = admin('create-agent', {
    AGENT_NAME: 'Packaged CLI agent',
    TOKEN_LABEL: 'CLI fixture',
    TOKEN_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
  });
  assert.equal(created.status, 0, 'Packaged CLI must create an agent');
  const agent = JSON.parse(created.stdout);
  assert.ok(
    /^ab_[A-Za-z0-9_-]{43}$/.test(agent.token),
    'CLI must return a fresh token once',
  );
  const issued = admin('issue-token', {
    AGENT_ID: agent.principalId,
    TOKEN_LABEL: 'Second CLI fixture',
    TOKEN_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
  });
  assert.equal(issued.status, 0, 'Packaged CLI must issue a token');
  assert.ok(
    JSON.parse(issued.stdout).token !== agent.token,
    'Tokens must be independently random',
  );
  const revoked = admin('revoke-token', { TOKEN_ID: agent.tokenId });
  assert.equal(revoked.status, 0, 'Packaged CLI must revoke a token');
  assert.equal(JSON.parse(revoked.stdout).revoked, true);
  const replay = admin('revoke-token', { TOKEN_ID: agent.tokenId });
  assert.equal(replay.status, 0);
  assert.equal(JSON.parse(replay.stdout).revoked, false);
  console.log(
    'PASS deployed non-root credential CLI: explicit stdin password, one-time token output, independent issue and idempotent revoke',
  );
} finally {
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], {
    allowFailure: true,
  });
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated authentication fixtures');
    process.exitCode = 1;
  }
}
