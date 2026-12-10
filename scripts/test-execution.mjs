import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `arkebraid-p23-execution-${randomBytes(5).toString('hex')}`;
const buildImage = `${project}:build`;
const runtimeImage = `${project}:runtime`;
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise((resolve, reject) =>
  probe.close((failure) => (failure ? reject(failure) : resolve())),
);
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: runtimeImage,
  ARKEBRAID_PORT: String(port),
  NODE_ENV: 'test',
  APP_ORIGIN: `http://127.0.0.1:${port}`,
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid_test',
  POSTGRES_DB: 'arkebraid_test',
  POSTGRES_PASSWORD: randomBytes(30).toString('base64url'),
  ARKEBRAID_TEST_DATABASE: '1',
  EXECUTION_HTTP_ORIGIN: 'http://app:3000',
};
env.DATABASE_URL = `postgresql://arkebraid_test:${env.POSTGRES_PASSWORD}@postgres:5432/arkebraid_test`;
const secrets = [env.POSTGRES_PASSWORD, env.DATABASE_URL, env.SESSION_SECRET];
const prefix = [
  'compose',
  '--file',
  join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  join(root, '.env.example'),
];
const scrub = (value) =>
  secrets.reduce(
    (text, secret) => text.split(secret).join('[redacted]'),
    String(value ?? ''),
  );
function docker(args, allowFailure = false) {
  const result = spawnSync('docker', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure)
    throw new Error(
      `Execution verification failed:\n${scrub(result.stdout)}\n${scrub(result.stderr)}`,
    );
  return result;
}
try {
  console.log('Building isolated execution production and assertion images...');
  docker(['build', '--target', 'build', '--tag', buildImage, '.']);
  docker(['build', '--tag', runtimeImage, '.']);
  docker([
    ...prefix,
    'up',
    '--detach',
    '--no-build',
    '--wait',
    '--wait-timeout',
    '90',
    'app',
  ]);
  const ready = await fetch(`${env.APP_ORIGIN}/health/ready`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(
    ready.status,
    200,
    'Production execution app must migrate before serving',
  );
  const result = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    '--label',
    `com.docker.compose.project=${project}`,
    '--label',
    'com.docker.compose.service=execution-assertions',
    ...[
      'DATABASE_URL',
      'ARKEBRAID_TEST_DATABASE',
      'EXECUTION_HTTP_ORIGIN',
      'APP_ORIGIN',
    ].flatMap((name) => ['--env', name]),
    buildImage,
    'node',
    'scripts/execution-assertions.mjs',
  ]);
  console.log(scrub(result.stdout).trim());
} finally {
  const cleanup = docker(
    [...prefix, 'down', '--volumes', '--remove-orphans'],
    true,
  );
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated execution fixtures.');
    process.exitCode = 1;
  }
  const images = docker(['image', 'rm', buildImage, runtimeImage], true);
  if (images.error || images.status !== 0)
    console.error('Some isolated execution test images could not be removed.');
}
