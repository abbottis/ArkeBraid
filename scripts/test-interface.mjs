import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const browserModes = new Map([
  ['--manual-browser', 'manual'],
  ['--chromium', 'chromium'],
  ['--webkit', 'webkit'],
  ['--manual-p43', 'manual'],
  ['--p43-chromium', 'chromium'],
  ['--p43-webkit', 'webkit'],
]);
const variants = process.argv
  .slice(2)
  .map((argument) => browserModes.get(argument))
  .filter(Boolean);
assert.ok(variants.length <= 1, 'Select one browser verification mode.');
const [variant] = variants;
const manual = variant === 'manual';
const focused = manual ? undefined : variant;
const suffix = randomBytes(5).toString('hex');
const project = `arkebraid-browser-${suffix}`;
const temporary = mkdtempSync('/tmp/arkebraid-browser-');
// Focused and manual runs can coexist with the ordinary Chromium suite.
const image = variant
  ? `arkebraid:test-browser-${suffix}`
  : 'arkebraid:test-runtime';
const buildImage = `${image}-build`;
let succeeded = false;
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
const env = {
  ...process.env,
  ARKEBRAID_IMAGE: image,
  ARKEBRAID_PORT: String(port),
  POSTGRES_USER: 'arkebraid_browser',
  POSTGRES_DB: 'arkebraid_browser',
  POSTGRES_PASSWORD: randomBytes(24).toString('base64url'),
  NODE_ENV: 'test',
  APP_ORIGIN: origin,
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  TRUSTED_PROXIES: '',
  ARKEBRAID_BROWSER_DATABASE: '1',
};
env.DATABASE_URL = `postgresql://arkebraid_browser:${env.POSTGRES_PASSWORD}@postgres:5432/arkebraid_browser`;
const prefix = [
  'compose',
  '--file',
  join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  join(root, '.env.example'),
];
function run(
  command,
  args,
  { input, sensitive = false, allowFailure = false, timeout = 600_000 } = {},
) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  if ((result.error || result.status !== 0) && !allowFailure)
    throw new Error(
      sensitive
        ? 'Private browser fixture setup failed (output suppressed).'
        : `Browser verification failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  return result;
}
const docker = (args, options) => run('docker', args, options);
const compose = (args, options) => docker([...prefix, ...args], options);

const deliveryLedgerSql = {
  seed: String.raw`
    BEGIN;
    -- Earlier fixture checks can create these preference channels for the same owner.
    -- Normalize only the exact fixture channels so the focused ledger scenario is
    -- deterministic whether the database is clean or already seeded.
    DELETE FROM public.notification_channels
    WHERE workspace_id='00000000-0000-4000-8000-000000000001'
      AND principal_id='00000000-0000-4000-8000-000000000002'
      AND channel IN ('email','telegram');
    INSERT INTO public.notification_channels(
      workspace_id,principal_id,channel,enabled,version,destination,binding_id,verified_at
    ) VALUES
      ('00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000002','email',false,1,NULL,NULL,NULL),
      ('00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000002','telegram',false,1,NULL,NULL,NULL);
    INSERT INTO public.questions(
      id,workspace_id,project_id,task_id,requester_id,addressee_id,text,choices,blocking,state,version,answer_revision
    ) VALUES
      ('90000000-0000-4000-8000-000000000024',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'Delivery ledger fixture question 1','[]'::jsonb,false,'open',1,0),
      ('90000000-0000-4000-8000-000000000025',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'Delivery ledger fixture question 2','[]'::jsonb,false,'open',1,0),
      ('90000000-0000-4000-8000-000000000026',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'Delivery ledger fixture question 3','[]'::jsonb,false,'open',1,0),
      ('90000000-0000-4000-8000-000000000027',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'Delivery ledger fixture question 4','[]'::jsonb,false,'open',1,0);
    INSERT INTO public.notifications(
      id,workspace_id,project_id,question_id,task_id,recipient_id,actor_id,
      event,question_version,locale,created_at
    ) VALUES
      ('80000000-0000-4000-8000-000000000024',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '90000000-0000-4000-8000-000000000024',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'question_created',1,'de','2030-01-05T10:00:00Z'),
      ('80000000-0000-4000-8000-000000000025',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '90000000-0000-4000-8000-000000000025',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'question_created',1,'fr','2030-01-05T09:00:00Z'),
      ('80000000-0000-4000-8000-000000000026',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '90000000-0000-4000-8000-000000000026',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'question_created',1,'es','2030-01-05T08:00:00Z'),
      ('80000000-0000-4000-8000-000000000027',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '90000000-0000-4000-8000-000000000027',NULL,
       '00000000-0000-4000-8000-000000000002',
       '00000000-0000-4000-8000-000000000021',
       'question_created',1,'en','2030-01-05T07:00:00Z');
    INSERT INTO public.notification_deliveries(
      id,workspace_id,project_id,notification_id,channel,state,locale,
      template_version,attempts,binding_id,created_at,last_attempt_at,
      next_attempt_at,last_error_code,sent_at
    ) VALUES
      ('e0000000-0000-4000-8000-000000000024',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '80000000-0000-4000-8000-000000000024','email','failed','de',
       2,2,'a0000000-0000-4000-8000-000000000001',
       '2030-01-05T10:00:00Z','2030-01-05T09:58:00Z',NULL,'transport_timeout',NULL),
      ('e0000000-0000-4000-8000-000000000025',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '80000000-0000-4000-8000-000000000025','telegram','dead_letter','fr',
       1,5,'a0000000-0000-4000-8000-000000000002',
       '2030-01-05T09:00:00Z','2030-01-05T08:58:00Z',NULL,'binding_unverified',NULL),
      ('e0000000-0000-4000-8000-000000000026',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '80000000-0000-4000-8000-000000000026','email','sent','es',
       1,1,'a0000000-0000-4000-8000-000000000001',
       '2030-01-05T08:00:00Z','2030-01-05T08:00:00Z',NULL,NULL,
       '2030-01-05T08:00:01Z'),
      ('e0000000-0000-4000-8000-000000000027',
       '00000000-0000-4000-8000-000000000001',
       '10000000-0000-4000-8000-000000000001',
       '80000000-0000-4000-8000-000000000027','email','pending','en',
       1,0,'a0000000-0000-4000-8000-000000000001',
       '2030-01-05T07:00:00Z',NULL,NULL,NULL,NULL);
    COMMIT;`,
  'verify-email': String.raw`
    UPDATE public.notification_channels
    SET enabled=true,
        destination='owner-delivery@example.test',
        binding_id='a0000000-0000-4000-8000-000000000001',
        verified_at=clock_timestamp(),
        version=version+1
    WHERE workspace_id='00000000-0000-4000-8000-000000000001'
      AND principal_id='00000000-0000-4000-8000-000000000002'
      AND channel='email';`,
};

function runDeliveryLedgerPhase(phase) {
  const statement = deliveryLedgerSql[phase];
  assert.ok(statement, `Unknown delivery ledger fixture phase: ${phase}`);
  compose([
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    env.POSTGRES_USER,
    '-d',
    env.POSTGRES_DB,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    statement,
  ]);
}

async function runAssertionsWithDeliveryLedger(requestPath, readyPath) {
  const child = spawn(
    process.execPath,
    [
      join(root, 'scripts/interface-assertions.mjs'),
      ...(focused ? [`--${focused}`] : []),
    ],
    { cwd: root, env, stdio: 'inherit' },
  );
  let exitCode = null;
  child.once('close', (code) => {
    exitCode = code;
  });
  const handled = new Set();
  try {
    while (exitCode === null) {
      let phase = null;
      try {
        if (existsSync(requestPath))
          phase = JSON.parse(readFileSync(requestPath, 'utf8')).phase;
      } catch {
        phase = null;
      }
      if (phase !== null && !handled.has(phase)) {
        runDeliveryLedgerPhase(phase);
        writeFileSync(readyPath, '', { mode: 0o600 });
        handled.add(phase);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    if (exitCode === null) {
      child.kill('SIGTERM');
      exitCode = -1;
    }
  }
  if (exitCode !== 0)
    throw new Error(`Browser interface assertions exited with ${exitCode}`);
}

async function waitForManualCheck() {
  await new Promise((resolve) => {
    function finish() {
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      process.stdin.off('data', finish);
      process.stdin.off('end', finish);
      process.stdin.pause();
      resolve();
    }

    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    process.stdin.once('data', finish);
    process.stdin.once('end', finish);
    process.stdin.resume();
  });
}

try {
  console.log(
    'Building and starting the production browser verification stack...',
  );
  docker(['build', '--target', 'build', '--tag', buildImage, '.']);
  docker(['build', '--tag', image, '.']);
  compose(['up', '--detach', '--wait', '--wait-timeout', '90', 'app']);
  const username = `browser.owner.${suffix}`;
  const password = randomBytes(36).toString('base64url');
  const projectId = '10000000-0000-4000-8000-000000000001';
  const projectName = 'Research / Projekt – Café <em>literal</em>';
  const fixture = {
    username,
    password,
    projectId,
    projectName,
    ownerId: '00000000-0000-4000-8000-000000000002',
    assignedAgentId: '00000000-0000-4000-8000-000000000021',
    assignedTaskId: '20000000-0000-4000-8000-000000000021',
    collaborationProjectId: '10000000-0000-4000-8000-000000000002',
    archivedProjectId: '10000000-0000-4000-8000-000000000027',
    archivedTaskId: '20000000-0000-4000-8000-000000000027',
    executionProjectId: '10000000-0000-4000-8000-000000000025',
    pausedProjectId: '10000000-0000-4000-8000-000000000026',
    foreignClaimTaskId: '20000000-0000-4000-8000-000000000031',
    foreignClaimGeneration: '30000000-0000-4000-8000-000000000031',
    foreignUnclaimedTaskId: '20000000-0000-4000-8000-000000000032',
    heldRecoveryTaskId: '20000000-0000-4000-8000-000000000033',
    heldRecoveryGeneration: '30000000-0000-4000-8000-000000000033',
    pausedOwnTaskId: '20000000-0000-4000-8000-000000000034',
    pausedOwnGeneration: '30000000-0000-4000-8000-000000000034',
    pausedForeignTaskId: '20000000-0000-4000-8000-000000000035',
    pausedForeignGeneration: '30000000-0000-4000-8000-000000000035',
    archivedExecutionTaskId: '20000000-0000-4000-8000-000000000036',
    logoutRecoveryTaskId: '20000000-0000-4000-8000-000000000037',
    dockerNetwork: `${project}_default`,
    deliveryLedgerRequestPath: join(temporary, 'delivery-ledger-request.json'),
    deliveryLedgerReadyPath: join(temporary, 'delivery-ledger-ready'),
    ...(manual && { manualProjectId: '10000000-0000-4000-8000-000000000003' }),
  };
  const fixtureSetup = docker(
    [
      'run',
      '--rm',
      '-i',
      '--network',
      `${project}_default`,
      '--label',
      `com.docker.compose.project=${project}`,
      '--label',
      'com.docker.compose.service=browser-fixture',
      '--env',
      'DATABASE_URL',
      buildImage,
      'node',
      '--input-type=module',
      '-e',
      `import {createDatabase,bootstrapOwner,INITIAL_WORKSPACE_ID} from './packages/db/dist/index.js';
     import {issueAgentCredentials,provisionOwnerCredentials} from './apps/server/dist/auth/credentials.js';
     let input=''; for await(const chunk of process.stdin) input+=chunk;
     const f=JSON.parse(input), d=createDatabase(process.env.DATABASE_URL);
     try {
       await bootstrapOwner(d.pool,{workspaceName:'ArkeBraid Browser Verification',ownerDisplayName:'Workspace owner'});
       await provisionOwnerCredentials(d.pool,{login:f.username,password:f.password});
       for(let i=1;i<=27;i++) {
         const id='10000000-0000-4000-8000-'+String(i).padStart(12,'0');
         await d.pool.query('INSERT INTO projects(id,workspace_id,name,description,objective,working_rules) VALUES($1,$2,$3,$4,$5,$6)',
           [id,INITIAL_WORKSPACE_ID,i===1?f.projectName:'Project '+String(i).padStart(2,'0'),
            'Gemeinsam planen. Claridad para cada paso.', 'Ship a thoughtful, dependable workspace.', 'Keep decisions visible.\\nRespect focused work.']);
       }
       await d.pool.query('INSERT INTO principals(id,workspace_id,kind,display_name) VALUES($1,$2,$3,$4)',
         [f.assignedAgentId,INITIAL_WORKSPACE_ID,'agent','Browser fixture agent']);
       await d.pool.query('INSERT INTO memberships(workspace_id,principal_id,role) VALUES($1,$2,$3)',
         [INITIAL_WORKSPACE_ID,f.assignedAgentId,'member']);
       await d.pool.query('INSERT INTO project_access(workspace_id,project_id,principal_id,level,role) VALUES($1,$2,$3,$4,$5)',
         [INITIAL_WORKSPACE_ID,f.projectId,f.assignedAgentId,'write','contributor']);
       await d.pool.query('INSERT INTO project_access(workspace_id,project_id,principal_id,level,role) VALUES($1,$2,$3,$4,$5)',
         [INITIAL_WORKSPACE_ID,f.collaborationProjectId,f.assignedAgentId,'write','contributor']);
       const agent=await issueAgentCredentials(d.pool,{principalId:f.assignedAgentId,label:'Isolated browser fixture',expiresAt:new Date(Date.now()+3600000)});
       await d.pool.query('INSERT INTO tasks(id,workspace_id,project_id,number,title,description,assignee_id,position,created_by_id) VALUES($1,$2,$3,1,$4,$5,$6,1,$7)',
         [f.assignedTaskId,INITIAL_WORKSPACE_ID,f.projectId,'Agent-owned planning task','Keep the named assignment.',f.assignedAgentId,f.ownerId]);
       await d.pool.query('INSERT INTO tasks(id,workspace_id,project_id,number,title,description,acceptance_criteria,position,created_by_id,trashed_at,trashed_by_id) VALUES($1,$2,$3,1,$4,$5,$6,1,$7,clock_timestamp(),$7)',
         [f.archivedTaskId,INITIAL_WORKSPACE_ID,f.archivedProjectId,'Archived historical task','Archived task description.','Archived acceptance text.',f.ownerId]);
       await d.pool.query('UPDATE projects SET next_task_number=2 WHERE id=ANY($1::uuid[])',[[f.projectId,f.archivedProjectId]]);
       for(const projectId of [f.executionProjectId,f.pausedProjectId])
         await d.pool.query('INSERT INTO project_access(workspace_id,project_id,principal_id,level,role) VALUES($1,$2,$3,$4,$5)',
           [INITIAL_WORKSPACE_ID,projectId,f.assignedAgentId,'write','contributor']);
       const executionFixtures=[
         [f.foreignClaimTaskId,f.executionProjectId,1,'Foreign active execution',f.assignedAgentId,f.foreignClaimGeneration],
         [f.foreignUnclaimedTaskId,f.executionProjectId,2,'Foreign assigned unclaimed work',f.assignedAgentId,null],
         [f.heldRecoveryTaskId,f.executionProjectId,3,'Preserve a newer recovery draft',f.assignedAgentId,f.heldRecoveryGeneration],
         [f.logoutRecoveryTaskId,f.executionProjectId,4,'Clear private recovery drafts',f.assignedAgentId,null],
         [f.pausedOwnTaskId,f.pausedProjectId,1,'Paused owner execution',f.ownerId,f.pausedOwnGeneration],
         [f.pausedForeignTaskId,f.pausedProjectId,2,'Paused foreign execution',f.assignedAgentId,f.pausedForeignGeneration],
         [f.archivedExecutionTaskId,f.archivedProjectId,2,'Archived execution remains read only',f.ownerId,null],
       ];
       for(const [id,projectId,number,title,assignee,generation] of executionFixtures) {
         await d.pool.query('INSERT INTO tasks(id,workspace_id,project_id,number,title,lifecycle,assignee_id,position,version,created_by_id) VALUES($1,$2,$3,$4,$5,$6,$7,$4,$8,$9)',
           [id,INITIAL_WORKSPACE_ID,projectId,number,title,generation?'in_progress':'open',assignee,generation?2:1,f.ownerId]);
         if(generation) await d.pool.query('INSERT INTO claims(generation,workspace_id,project_id,task_id,principal_id) VALUES($1,$2,$3,$4,$5)',
           [generation,INITIAL_WORKSPACE_ID,projectId,id,assignee]);
       }
       for(const [id,next] of [[f.executionProjectId,5],[f.pausedProjectId,3],[f.archivedProjectId,3]])
         await d.pool.query('UPDATE projects SET next_task_number=$2 WHERE id=$1',[id,next]);
       if(f.manualProjectId) {
         await d.pool.query('UPDATE projects SET name=$2,next_task_number=5 WHERE id=$1',[f.manualProjectId,'Safari Kanban verification']);
         const cards=[
           ['Draft a release note','open',100],
           ['Review the release checklist','open',200],
           ['Verify the workspace layout','in_progress',300],
           ['Collect design feedback','done',400],
         ];
         for(const [index,[title,lifecycle,position]] of cards.entries())
           await d.pool.query('INSERT INTO tasks(workspace_id,project_id,number,title,lifecycle,position,created_by_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
             [INITIAL_WORKSPACE_ID,f.manualProjectId,index+1,title,lifecycle,position,f.ownerId]);
       }
       for(const [id,status] of [[f.pausedProjectId,'paused'],[f.archivedProjectId,'archived']]) {
         const client=await d.pool.connect();
         try {
           await client.query('BEGIN');
           await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['arkebraid:project:'+id]);
           await client.query('UPDATE projects SET status=$1 WHERE id=$2',[status,id]);
           await client.query('COMMIT');
         } catch(error) {await client.query('ROLLBACK'); throw error;} finally {client.release();}
       }
       process.stdout.write(JSON.stringify({agentToken:agent.token}));
     } finally {await d.close();}`,
    ],
    { input: JSON.stringify(fixture), sensitive: true },
  );
  // Publish only a complete successful run; failures remain in the private temporary tree.
  const screenshotDir = join(temporary, 'screenshots');
  mkdirSync(screenshotDir, { recursive: true });
  const privatePath = join(temporary, 'fixture.json');
  writeFileSync(
    privatePath,
    JSON.stringify({
      ...fixture,
      agentToken: JSON.parse(fixtureSetup.stdout).agentToken,
      origin,
      screenshotDir,
    }),
    { mode: 0o600 },
  );
  env.ARKEBRAID_BROWSER_FIXTURE = privatePath;
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(
    response.headers.get('content-security-policy'),
    /script-src 'self'/,
  );
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const html = await response.text();
  assert.ok(
    !html.includes(password),
    'Private fixture secrets are absent from HTML',
  );
  for (const path of [
    '/api/v1/unknown',
    '/health/unknown',
    '/.env',
    '/package.json',
    '/src/main.tsx',
    '/missing-page',
  ]) {
    const missing = await fetch(origin + path);
    assert.equal(missing.status, 404, path);
    assert.match(missing.headers.get('content-type'), /application\/json/);
  }
  const forbidden = await fetch(origin, { method: 'POST' });
  assert.equal(forbidden.status, 404);
  if (manual) {
    console.log(
      `Open ${origin}/#projects/${fixture.manualProjectId} in Safari.`,
    );
    console.log(`Owner login is in the private fixture file ${privatePath}.`);
    console.log('Press Enter or Ctrl+C to stop and remove the local fixture.');
    await waitForManualCheck();
  } else {
    await runAssertionsWithDeliveryLedger(
      fixture.deliveryLedgerRequestPath,
      fixture.deliveryLedgerReadyPath,
    );
  }
  const interfaceEvidence = process.env.ARKEBRAID_INTERFACE_EVIDENCE;
  if (interfaceEvidence) {
    assert.ok(isAbsolute(interfaceEvidence));
    mkdirSync(interfaceEvidence, { recursive: true });
    for (const name of readdirSync(screenshotDir).filter((file) =>
      /^p4[123]-/.test(file),
    ))
      copyFileSync(join(screenshotDir, name), join(interfaceEvidence, name));
  }
  if (process.argv.includes('--capture-evidence')) {
    const evidenceDir = join(root, 'docs/evidence/p2.4');
    mkdirSync(evidenceDir, { recursive: true });
    for (const name of readdirSync(screenshotDir)) {
      if (
        (name.startsWith('question-') && name.endsWith('.png')) ||
        name === 'accessibility-summary.json'
      )
        copyFileSync(join(screenshotDir, name), join(evidenceDir, name));
    }
    console.log('Curated browser screenshots saved in docs/evidence/p2.4/.');
  }
  succeeded = true;
} catch (failure) {
  writeFileSync(
    join(temporary, 'driver-failure.log'),
    String(failure?.stack ?? failure),
    { mode: 0o600 },
  );
  console.error(`Private browser failure artifacts retained in ${temporary}.`);
  throw failure;
} finally {
  const cleanup = compose(['down', '--volumes', '--remove-orphans'], {
    allowFailure: true,
  });
  if (variant)
    docker(['image', 'rm', image, buildImage], { allowFailure: true });
  if (succeeded) rmSync(temporary, { recursive: true, force: true });
  if (cleanup.error || cleanup.status !== 0) {
    console.error('Failed to clean up isolated browser fixtures');
    process.exitCode = 1;
  }
}
