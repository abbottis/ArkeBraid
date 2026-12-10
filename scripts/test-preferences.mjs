import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `arkebraid-p15-preferences-${randomBytes(5).toString('hex')}`;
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
  POSTGRES_PASSWORD: 'local-preference-fixture',
  DATABASE_URL:
    'postgresql://arkebraid_test:local-preference-fixture@postgres:5432/arkebraid_test',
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
function docker(args, allowFailure = false) {
  const result = spawnSync('docker', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure)
    throw new Error(
      `Preference verification failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  return result;
}
try {
  console.log('Building isolated preference verification image...');
  docker([
    'build',
    '--target',
    'build',
    '--tag',
    'arkebraid:test-runtime-build',
    '.',
  ]);
  docker([
    ...prefix,
    'up',
    '--detach',
    '--wait',
    '--wait-timeout',
    '90',
    'postgres',
  ]);
  const result = docker([
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    '--label',
    `com.docker.compose.project=${project}`,
    '--label',
    'com.docker.compose.service=preference-assertions',
    '--env',
    'DATABASE_URL',
    '--env',
    'ARKEBRAID_TEST_DATABASE',
    'arkebraid:test-runtime-build',
    'node',
    'scripts/preferences-assertions.mjs',
  ]);
  console.log(result.stdout.trim());
} finally {
  const cleanup = docker(
    [...prefix, 'down', '--volumes', '--remove-orphans'],
    true,
  );
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated preference fixtures');
    process.exitCode = 1;
  }
}
