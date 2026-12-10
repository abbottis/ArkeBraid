import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise((resolve, reject) =>
  probe.close((error) => (error ? reject(error) : resolve())),
);

const project = `arkebraid-compose-smoke-${randomBytes(4).toString('hex')}`;
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: process.env.ARKEBRAID_IMAGE ?? 'arkebraid:test-runtime',
  ARKEBRAID_PORT: String(port),
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  APP_ORIGIN: `http://127.0.0.1:${port}`,
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid',
  POSTGRES_DB: 'arkebraid',
  POSTGRES_PASSWORD: 'local-smoke-only',
  DATABASE_URL:
    'postgresql://arkebraid:local-smoke-only@postgres:5432/arkebraid',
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

function run(args, allowFailure = false) {
  const result = spawnSync('docker', args, {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(
      `Docker command failed:\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result;
}

function compose(args, allowFailure = false) {
  return run([...prefix, ...args], allowFailure);
}

try {
  compose(['up', '--detach', '--no-build', '--wait', '--wait-timeout', '90']);
  for (const route of ['live', 'ready']) {
    const response = await fetch(`http://127.0.0.1:${port}/health/${route}`, {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200, `${route} must respond`);
    const body = await response.json();
    assert.equal(body.status, 'ok');
    if (route === 'ready') {
      assert.equal(body.scope, 'database');
      assert.deepEqual(body.checks, { postgres: 'ok', migrations: 'ok' });
    }
  }
  for (const service of ['app', 'worker', 'postgres']) {
    const uid = compose(['exec', '-T', service, 'id', '-u']).stdout.trim();
    assert.match(uid, /^\d+$/);
    assert.notEqual(uid, '0', `${service} must run without root`);
    const id = compose(['ps', '--quiet', service]).stdout.trim();
    const bindings = JSON.parse(
      run(['inspect', '--format', '{{json .HostConfig.PortBindings}}', id])
        .stdout,
    );
    if (service === 'app') {
      assert.deepEqual(bindings, {
        '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }],
      });
    } else {
      assert.ok(
        !bindings || Object.keys(bindings).length === 0,
        `${service} must have no published ports`,
      );
    }
  }
  compose(['stop', 'app', 'worker']);
  for (const service of ['app', 'worker']) {
    const id = compose(['ps', '--all', '--quiet', service]).stdout.trim();
    assert.equal(
      run(['inspect', '--format', '{{.State.ExitCode}}', id]).stdout.trim(),
      '0',
      `${service} must stop cleanly`,
    );
  }
  console.log(
    'Compose smoke passed: database/schema health, non-root users, loopback app port, private database, clean app/worker shutdown.',
  );
  console.log(
    'Integrated restart/rollback/restore proof runs in test:runtime; notification delivery is checked separately.',
  );
} catch (error) {
  const logs = compose(['logs', '--no-color', '--tail', '80'], true);
  console.error(logs.stdout, logs.stderr);
  throw error;
} finally {
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], true);
  if (cleanup.status !== 0) {
    console.error(cleanup.stderr);
    process.exitCode = 1;
  }
}
