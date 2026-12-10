import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const recovery = process.argv.includes('--recovery');
const livePi = process.argv.includes('--pi');
if (livePi || recovery) {
  assert.ok(
    process.env.ARKEBRAID_PI_MODEL?.trim(),
    'Set ARKEBRAID_PI_MODEL to a configured Pi model',
  );
}
if (recovery) {
  assert.ok(
    process.env.ARKEBRAID_REX_CLI && process.env.ARKEBRAID_REX_SESSION,
    'Select a Rex session before running the MCP recovery walkthrough',
  );
  assert.ok(
    process.stdin.isTTY,
    'Run the MCP recovery walkthrough in an interactive terminal',
  );
}
const project = `arkebraid-${recovery ? 'mcp-recovery' : 'mcp'}-${randomBytes(5).toString('hex')}`;
const buildImage = `${project}:build`;
const runtimeImage = `${project}:runtime`;
const probe = createServer();
await new Promise((resolve, reject) => {
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', resolve);
});
const port = probe.address().port;
await new Promise((resolve, reject) =>
  probe.close((error) => (error ? reject(error) : resolve())),
);
const origin = `http://127.0.0.1:${port}`;
const password = randomBytes(36).toString('base64url');
const username = 'mcp.verification.owner';
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: runtimeImage,
  ARKEBRAID_PORT: String(port),
  NODE_ENV: 'test',
  APP_ORIGIN: origin,
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid_mcp',
  POSTGRES_DB: 'arkebraid_mcp',
  POSTGRES_PASSWORD: randomBytes(30).toString('base64url'),
};
env.DATABASE_URL = `postgresql://arkebraid_mcp:${env.POSTGRES_PASSWORD}@postgres:5432/arkebraid_mcp`;
const secrets = [
  password,
  env.POSTGRES_PASSWORD,
  env.SESSION_SECRET,
  env.DATABASE_URL,
];
const compose = [
  'compose',
  '--file',
  join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  join(root, '.env.example'),
];
const scrub = (text) =>
  secrets
    .reduce(
      (result, secret) => result.replaceAll(secret, '[redacted]'),
      String(text ?? ''),
    )
    .replace(/\bab_[A-Za-z0-9_-]{43}\b/g, '[redacted token]');
function command(
  binary,
  args,
  { input, allowFailure = false, sensitive = false } = {},
) {
  const result = spawnSync(binary, args, {
    cwd: root,
    env,
    input,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure) {
    if (sensitive) throw new Error('Private MCP fixture provisioning failed.');
    throw new Error(
      `MCP verification command failed.\n${scrub(result.stdout)}\n${scrub(result.stderr)}`,
    );
  }
  return result;
}

try {
  console.log('Building the isolated production API for MCP verification...');
  command('docker', ['build', '--target', 'build', '--tag', buildImage, '.']);
  command('docker', ['build', '--tag', runtimeImage, '.']);
  command('docker', [
    ...compose,
    'up',
    '--detach',
    '--no-build',
    '--wait',
    '--wait-timeout',
    '90',
    'app',
  ]);
  assert.equal(
    (
      await fetch(`${origin}/health/ready`, {
        signal: AbortSignal.timeout(10_000),
      })
    ).status,
    200,
  );
  const setup = command(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--network',
      `${project}_default`,
      '--env',
      'DATABASE_URL',
      '--label',
      `com.docker.compose.project=${project}`,
      '--label',
      'com.docker.compose.service=mcp-fixture',
      buildImage,
      'node',
      '--input-type=module',
      '-e',
      `
    import {createDatabase,bootstrapOwner,INITIAL_WORKSPACE_ID,INITIAL_OWNER_ID,revokeAgentToken} from './packages/db/dist/index.js';
    import {provisionOwnerCredentials,createAgentCredentials} from './apps/server/dist/auth/credentials.js';
    import {setProjectAccess} from './packages/domain/dist/index.js';
    let input=''; for await(const chunk of process.stdin) input+=chunk;
    const f=JSON.parse(input), d=createDatabase(process.env.DATABASE_URL);
    const project='19000000-0000-4000-8000-000000000001';
    const isolated='19000000-0000-4000-8000-000000000002';
    try {
      await bootstrapOwner(d.pool,{workspaceName:'MCP verification workspace',ownerDisplayName:'MCP verification owner'});
      await provisionOwnerCredentials(d.pool,{login:f.username,password:f.password});
      await d.pool.query('INSERT INTO public.projects (id,workspace_id,name) VALUES ($1,$3,$4),($2,$3,$5)',
        [project,isolated,INITIAL_WORKSPACE_ID,'Campaign verification','Separate project']);
      const agent = async (name) => createAgentCredentials(d.pool,{name,label:'Isolated MCP test',expiresAt:new Date(Date.now()+3600000)});
      const writer=await agent('Adapter verification agent');
      const other=await agent('Second verification agent');
      const outsider=await agent('Project outsider');
      const revoked=await agent('Revoked verification credential');
      for(const who of [writer,other]) await setProjectAccess(d.pool,{projectId:project,principalId:who.principalId,level:'write',pullEnabled:!f.recovery || who === writer});
      await revokeAgentToken(d.pool,revoked.tokenId);
      process.stdout.write(JSON.stringify({project,isolated,ownerId:INITIAL_OWNER_ID,writer,other,outsider,revoked}));
    } finally {await d.close();}
    `,
    ],
    {
      input: JSON.stringify({ username, password, recovery }),
      sensitive: true,
    },
  );
  let fixture;
  try {
    fixture = JSON.parse(setup.stdout);
  } catch {
    throw new Error('Private MCP fixtures were invalid.');
  }
  for (const agent of [
    fixture.writer,
    fixture.other,
    fixture.outsider,
    fixture.revoked,
  ])
    secrets.push(agent.token);
  const snapshot = JSON.stringify({ ...fixture, origin, username, password });
  if (recovery) {
    const directory = await mkdtemp(join(tmpdir(), 'arkebraid-mcp-recovery-'));
    try {
      await writeFile(join(directory, 'fixture.json'), snapshot, {
        mode: 0o600,
      });
      const child = spawn(
        process.execPath,
        [join(root, 'adapters/mcp/test-fixtures/recovery.mjs'), directory],
        { cwd: root, stdio: 'inherit' },
      );
      const [status] = await once(child, 'close');
      assert.equal(
        status,
        0,
        'MCP recovery walkthrough did not finish successfully',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } else {
    const result = command(
      process.execPath,
      [
        join(root, 'adapters/mcp/verification.mjs'),
        ...(livePi ? ['--pi'] : []),
      ],
      { input: snapshot },
    );
    console.log(scrub(result.stdout).trim());
  }
} finally {
  const cleanup = command(
    'docker',
    [...compose, 'down', '--volumes', '--remove-orphans'],
    { allowFailure: true },
  );
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated MCP fixtures.');
    process.exitCode = 1;
  }
  command('docker', ['image', 'rm', buildImage, runtimeImage], {
    allowFailure: true,
  });
}
