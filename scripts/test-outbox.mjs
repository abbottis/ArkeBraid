#!/usr/bin/env node
// P5.2 outbox worker/retry integration rehearsal. Docker required.
//
// Runs a disposable PostgreSQL stack and compiled outbox fixture against
// deterministic fixtures. It covers eligibility, per-channel dispatch,
// pre-call binding checks, fenced completion, crash/reclaim, concurrent
// lease winners and destination changes during a live claim.
//
// Usage: node scripts/test-outbox.mjs
// Set ARKEBRAID_OUTBOX_ALLOW_NO_DOCKER=1 to record a skip when Docker is
// unavailable instead of failing.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

function haveDocker() {
  const result = spawnSync(
    'docker',
    ['version', '--format', '{{.Server.Version}}'],
    {
      encoding: 'utf8',
    },
  );
  return result.status === 0 && /\d+\./.test(result.stdout ?? '');
}

if (!haveDocker()) {
  if (process.env.ARKEBRAID_OUTBOX_ALLOW_NO_DOCKER === '1') {
    console.log(
      'SKIP: Docker unavailable; P5.2 outbox integration suite was not executed.',
    );
    process.exit(0);
  }
  console.error(
    'Docker is required for the P5.2 outbox integration rehearsal. Run on GitHub Actions or a Docker host.',
  );
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, '..');
const project = `arkebraid-p52-${process.pid}-${Date.now().toString(36)}`;
const tag = `${project}:build`;
const password = 'local-p12-fixture';
const databaseUrl = `postgresql://arkebraid:${password}@postgres:5432/arkebraid`;
const seedPath = path.resolve(import.meta.dirname, 'test-outbox-seed.sql');
// Compose interpolates the whole file even when only postgres starts, so the
// disposable stack needs the same explicit example env plus a private fixture
// environment as the other harnesses. Never read a deployment .env.
const env = {
  ...process.env,
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://127.0.0.1:3000',
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  SESSION_COOKIE_SECURE: 'false',
  TRUSTED_PROXIES: '',
  POSTGRES_USER: 'arkebraid',
  POSTGRES_DB: 'arkebraid',
  POSTGRES_PASSWORD: password,
  DATABASE_URL: databaseUrl,
};
const composePrefix = [
  'compose',
  '--file',
  path.join(root, 'docker-compose.yml'),
  '--project-name',
  project,
  '--env-file',
  path.join(root, '.env.example'),
];

let postgresId;
let network;
let failures = [];

function fail(message) {
  failures.push(message);
  console.error(`FAIL: ${message}`);
}

function ok(message) {
  console.log(`  ok: ${message}`);
}

function compose(args, options = {}) {
  const { env: optionEnv, ...rest } = options;
  return spawnSync('docker', [...composePrefix, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env, ...(optionEnv ?? {}) },
    ...rest,
  });
}

function runDocker(args) {
  return spawnSync('docker', args, { encoding: 'utf8' });
}

function containerRun(commandArgs, env = {}) {
  const args = [
    'run',
    '--rm',
    '--network',
    network,
    ...Object.entries({
      DATABASE_URL: databaseUrl,
      ...env,
    }).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    '--entrypoint',
    'node',
    tag,
    ...commandArgs,
  ];
  return spawnSync('docker', args, { encoding: 'utf8' });
}

function sqlValue(query) {
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-e',
      `PGPASSWORD=${password}`,
      postgresId,
      'psql',
      '-X',
      '-At',
      '-U',
      'arkebraid',
      '-d',
      'arkebraid',
      '-c',
      query,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(
      `psql failed (${result.status}): ${result.stderr?.trim() ?? ''}`,
    );
  }
  const lines = (result.stdout ?? '').trim().split('\n').filter(Boolean);
  return lines.at(-1) ?? '';
}

function delivery(id) {
  const raw = sqlValue(
    `SELECT json_build_object('id',id,'state',state,'attempts',attempts,'binding_id',binding_id,'last_error_code',last_error_code,'locale',locale,'template_version',template_version,'lease_owner',lease_owner,'lease_token',lease_token,'lease_until',lease_until,'sent_at',sent_at,'next_attempt_at',next_attempt_at)::text FROM public.notification_deliveries WHERE id='${id}'`,
  );
  return JSON.parse(raw);
}

function channelBinding(channel, principalId) {
  return sqlValue(
    `SELECT COALESCE(binding_id::text,'NULL') FROM public.notification_channels WHERE workspace_id='11111111-1111-4111-8111-111111111111' AND principal_id='${principalId}' AND channel='${channel}'`,
  );
}

function payloadOf(id) {
  const raw = sqlValue(
    `SELECT COALESCE(payload::text,'null') FROM public.notification_deliveries WHERE id='${id}'`,
  );
  return JSON.parse(raw);
}

function assert(condition, message) {
  if (condition) ok(message);
  else fail(message);
}

function assertEqual(actual, expected, message) {
  if (actual === expected) ok(`${message} (${actual})`);
  else fail(`${message}: expected ${expected}, got ${actual}`);
}

function parseOutcome(stdout) {
  const line = (stdout ?? '')
    .split('\n')
    .reverse()
    .find((candidate) => candidate.includes('"kind":"outbox-outcome"'));
  if (!line)
    throw new Error(
      `missing outbox outcome in output: ${(stdout ?? '').slice(-2000)}`,
    );
  return JSON.parse(line.slice(line.indexOf('{')));
}

function runFixture(mode, transports, env = {}) {
  const result = containerRun(
    ['apps/worker/dist/outbox-fixture.js', mode, transports],
    {
      ARKEBRAID_FIXTURE_MODE: mode,
      ARKEBRAID_FIXTURE_TRANSPORTS: transports,
      ...env,
    },
  );
  // crash-send intentionally exits zero after provider acceptance without an
  // outcome; crash-claim exits nonzero. Only these modes emit the outcome.
  const emitsOutcome = mode === 'once' || mode === 'rebind-claim';
  return {
    result,
    outcome:
      result.status === 0 && emitsOutcome ? parseOutcome(result.stdout) : null,
  };
}

function spawnFixture(mode, transports, fixtureEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        network,
        '-e',
        `DATABASE_URL=${databaseUrl}`,
        '-e',
        `ARKEBRAID_FIXTURE_MODE=${mode}`,
        '-e',
        `ARKEBRAID_FIXTURE_TRANSPORTS=${transports}`,
        ...Object.entries(fixtureEnv).flatMap(([key, value]) => [
          '-e',
          `${key}=${value}`,
        ]),
        '--entrypoint',
        'node',
        tag,
        'apps/worker/dist/outbox-fixture.js',
        mode,
        transports,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const ids = Object.fromEntries(
  Array.from({ length: 12 }, (_, index) => [
    `delivery${index + 1}`,
    `dddddddd-0000-4000-8000-0000000000${String(index + 1).padStart(2, '0')}`,
  ]),
);

async function main() {
  console.log('P5.2 outbox worker/retry integration rehearsal');

  const build = runDocker(['build', '--target', 'build', '-t', tag, '.']);
  if (build.status !== 0)
    throw new Error(`image build failed:\n${build.stderr ?? ''}`);

  const up = compose(['up', '-d', '--wait', 'postgres']);
  if (up.status !== 0)
    throw new Error(`postgres start failed:\n${up.stderr ?? ''}`);
  const ps = compose(['ps', '-q', 'postgres']);
  postgresId = (ps.stdout ?? '').trim();
  if (!postgresId) throw new Error('could not identify postgres container');

  const networkInfo = runDocker([
    'inspect',
    postgresId,
    '--format',
    '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}',
  ]);
  network = (networkInfo.stdout ?? '').trim().split(/\s+/)[0];
  if (!network) throw new Error('could not identify compose network');

  const migrate = containerRun(['packages/db/dist/cli.js', 'migrate']);
  if (migrate.status !== 0)
    throw new Error(`migration failed:\n${migrate.stderr ?? ''}`);

  const copied = runDocker([
    'cp',
    seedPath,
    `${postgresId}:/tmp/test-outbox-seed.sql`,
  ]);
  if (copied.status !== 0)
    throw new Error(`seed copy failed:\n${copied.stderr ?? ''}`);
  const seeded = runDocker([
    'exec',
    '-e',
    `PGPASSWORD=${password}`,
    postgresId,
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'arkebraid',
    '-d',
    'arkebraid',
    '-f',
    '/tmp/test-outbox-seed.sql',
  ]);
  if (seeded.status !== 0)
    throw new Error(`seed failed:\n${seeded.stderr ?? ''}`);

  // Eligibility, current-binding dispatch, legacy rejection and lease reclaim.
  {
    const { result, outcome } = runFixture('once', 'email,telegram');
    assert(result.status === 0, 'first outbox pass completes');
    if (outcome) {
      assertEqual(outcome.claimed, 12, 'claims all twelve delivery rows');
      assertEqual(
        outcome.sent,
        7,
        'sends eligible owner destinations including reclaimed lease',
      );
      assertEqual(outcome.deadLetter, 5, 'dead-letters five ineligible rows');
      assertEqual(
        outcome.scheduled,
        0,
        'schedules none when transports are present',
      );
      assertEqual(outcome.failed, 0, 'exhausts no bounded retries');
    }
    assertEqual(delivery(ids.delivery1).state, 'sent', 'email delivery sent');
    assertEqual(
      delivery(ids.delivery2).state,
      'sent',
      'telegram delivery sent independently',
    );
    assertEqual(
      delivery(ids.delivery3).state,
      'dead_letter',
      'legacy null binding dead-lettered',
    );
    assertEqual(
      delivery(ids.delivery3).last_error_code,
      'binding_unverified',
      'legacy null binding reason recorded',
    );
    assertEqual(
      delivery(ids.delivery4).state,
      'dead_letter',
      'wrong-destination job rejected',
    );
    assertEqual(
      delivery(ids.delivery4).last_error_code,
      'binding_changed',
      'wrong-destination reason recorded',
    );
    assertEqual(
      delivery(ids.delivery5).last_error_code,
      'binding_missing',
      'missing binding rejected',
    );
    assertEqual(
      delivery(ids.delivery6).last_error_code,
      'binding_disabled',
      'disabled binding rejected',
    );
    assertEqual(
      delivery(ids.delivery7).last_error_code,
      'recipient_inactive',
      'non-owner recipient rejected',
    );
    assertEqual(
      delivery(ids.delivery8).state,
      'sent',
      'expired processing lease reclaimed',
    );
    assertEqual(
      delivery(ids.delivery8).attempts,
      4,
      'reclaim increments bounded attempt count',
    );
    assertEqual(
      delivery(ids.delivery1).locale,
      'de',
      'captured locale survives dispatch',
    );
    assertEqual(
      delivery(ids.delivery1).template_version,
      1,
      'captured template version survives dispatch',
    );
    assertEqual(
      delivery(ids.delivery1).binding_id,
      'aaaaaaaa-0000-4000-8000-000000000001',
      'binding unchanged',
    );
  }

  // Future retries and channels without a transport do not consume a claim.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=clock_timestamp()+interval '1 hour',last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery1}'`,
    );
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery9}'`,
    );
    const { result, outcome } = runFixture('once', 'email');
    assert(
      result.status === 0,
      'channel filter and deferred retry pass completes',
    );
    assertEqual(
      outcome?.claimed,
      0,
      'future retry and unavailable channel are untouched',
    );
    for (const id of [ids.delivery1, ids.delivery9]) {
      assertEqual(delivery(id).state, 'pending', 'job stays pending');
      assertEqual(delivery(id).attempts, 0, 'job consumes no attempt');
      assertEqual(delivery(id).lease_token, null, 'job acquires no lease');
    }
    sqlValue(
      `UPDATE public.notification_deliveries SET next_attempt_at=clock_timestamp()+interval '1 hour' WHERE id='${ids.delivery9}'`,
    );
  }

  // Crash after claim: the row remains fenced until its lease expires.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id IN ('${ids.delivery10}','${ids.delivery11}','${ids.delivery12}')`,
    );
    const { result } = runFixture('crash-claim', 'email,telegram');
    assert(result.status !== 0, 'simulated worker crashes after claiming');
    assert(
      (result.stderr ?? '').includes('fixture crash after claim'),
      'fixture records crash-after-claim signal',
    );
    for (const id of [ids.delivery10, ids.delivery11, ids.delivery12]) {
      assertEqual(
        delivery(id).state,
        'processing',
        `${id} remains fenced after crash`,
      );
      assertEqual(
        delivery(id).attempts,
        0,
        `${id} queued lease consumes no dispatch attempt`,
      );
      assertEqual(
        delivery(id).lease_owner,
        'outbox-worker',
        `${id} owner lease recorded`,
      );
      assert(delivery(id).lease_token !== null, `${id} lease token recorded`);
    }
    sqlValue(
      `UPDATE public.notification_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id IN ('${ids.delivery10}','${ids.delivery11}','${ids.delivery12}')`,
    );
    const { result: reclaim, outcome } = runFixture('once', 'email,telegram');
    assert(reclaim.status === 0, 'second worker reclaims expired leases');
    if (outcome) {
      assertEqual(outcome.claimed, 3, 'three expired leases reclaimed');
      assertEqual(outcome.sent, 3, 'reclaimed jobs dispatched');
    }
    assertEqual(
      delivery(ids.delivery10).state,
      'sent',
      'reclaimed email delivered',
    );
    assertEqual(
      delivery(ids.delivery11).state,
      'sent',
      'reclaimed second job delivered',
    );
    assertEqual(
      delivery(ids.delivery12).state,
      'sent',
      'reclaimed third job delivered',
    );
    assertEqual(
      delivery(ids.delivery10).attempts,
      1,
      'reclaimed job consumes one dispatch attempt',
    );
  }

  // Crash after transport acceptance: completion never observed, so retry is
  // explicitly at-least-once. The row is not re-sent inside its lease.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery10}'`,
    );
    const { result } = runFixture('crash-send', 'email');
    assert(
      result.status === 0,
      'simulated acceptance returns before durable completion',
    );
    assert(
      (result.stdout ?? '').includes('"kind":"accepted"'),
      'fixture records provider acceptance',
    );
    assertEqual(
      delivery(ids.delivery10).state,
      'processing',
      'accepted row stays processing',
    );
    assert(
      delivery(ids.delivery10).sent_at === null,
      'no completion timestamp after acceptance',
    );
    sqlValue(
      `UPDATE public.notification_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id='${ids.delivery10}'`,
    );
    const { result: replay } = runFixture('once', 'email');
    assert(replay.status === 0, 'expired accepted lease can replay');
    assertEqual(
      delivery(ids.delivery10).state,
      'sent',
      'accepted job eventually completed',
    );
    assertEqual(
      delivery(ids.delivery10).attempts,
      2,
      'replay increments attempt',
    );
  }

  // P5.5 independent provider failures: an SMTP success must not hide a
  // Telegram rejection, and a manual retry must preserve the captured locale.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id IN ('${ids.delivery1}','${ids.delivery2}')`,
    );
    const { result } = runFixture('once', 'email,telegram', {
      ARKEBRAID_FIXTURE_FAIL_CHANNELS: 'telegram',
      ARKEBRAID_FIXTURE_MAX_ATTEMPTS: '1',
    });
    assert(result.status === 0, 'mixed-provider pass completes');
    assertEqual(
      delivery(ids.delivery1).state,
      'sent',
      'SMTP double accepts its independent delivery',
    );
    assertEqual(
      delivery(ids.delivery2).state,
      'failed',
      'Telegram rejection stays isolated from the SMTP result',
    );
    assertEqual(
      delivery(ids.delivery2).attempts,
      1,
      'provider failure consumes one bounded attempt',
    );
    assertEqual(
      delivery(ids.delivery2).last_error_code,
      'transport_failed',
      'provider failure records its error code',
    );
    assertEqual(
      delivery(ids.delivery2).locale,
      'de',
      'captured locale survives a provider failure',
    );
    assertEqual(
      delivery(ids.delivery2).next_attempt_at,
      null,
      'exhausted provider failure leaves no automatic timer',
    );
    // Leave the exhausted delivery in its FAILED state so the real retry
    // operation is exercised instead of a synthetic pending transition.
    const { result: requeued } = runFixture('retry', 'email,telegram', {
      ARKEBRAID_FIXTURE_DELIVERY_ID: ids.delivery2,
    });
    assert(
      requeued.status === 0,
      'manual outbox retry requeues the obligation',
    );
    assertEqual(
      delivery(ids.delivery2).state,
      'pending',
      'manual retry returns the failed job to the queue',
    );
    assertEqual(
      delivery(ids.delivery2).locale,
      'de',
      'manual retry preserves the captured locale',
    );
    assertEqual(
      delivery(ids.delivery2).template_version,
      1,
      'manual retry preserves the captured template revision',
    );
    assertEqual(
      delivery(ids.delivery2).binding_id,
      'aaaaaaaa-0000-4000-8000-000000000002',
      'manual retry keeps the original binding',
    );
    const { result: replay } = runFixture('once', 'email,telegram', {
      ARKEBRAID_FIXTURE_FAIL_CHANNELS: 'email',
    });
    assert(replay.status === 0, 'second provider-independent pass completes');
    assertEqual(
      delivery(ids.delivery2).state,
      'sent',
      'retried Telegram delivery completes when its channel succeeds',
    );
    assertEqual(
      delivery(ids.delivery2).locale,
      'de',
      'completed retry retains the originally captured locale',
    );
    assertEqual(
      delivery(ids.delivery1).state,
      'sent',
      'the successful SMTP delivery is not overwritten by the retry',
    );
  }

  // Destination changes while a claim is live: never redirect to the new
  // verified destination.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery11}'`,
    );
    const before = channelBinding(
      'email',
      '22222222-2222-4222-8222-222222222222',
    );
    const { result } = runFixture('rebind-claim', 'email');
    assert(result.status === 0, 'destination-change pass completes');
    assertEqual(
      delivery(ids.delivery11).state,
      'dead_letter',
      'live-claim destination change dead-lettered',
    );
    assertEqual(
      delivery(ids.delivery11).last_error_code,
      'binding_changed',
      'destination-change reason recorded',
    );
    const after = channelBinding(
      'email',
      '22222222-2222-4222-8222-222222222222',
    );
    assert(before !== after, 'fixture actually rotated the binding');
    // Restore the seeded binding so the later independent competition test
    // still sees a valid bound job instead of a dead-letter eligibility case.
    sqlValue(
      `UPDATE public.notification_channels SET binding_id='${before}',verified_at=clock_timestamp(),version=1 WHERE workspace_id='11111111-1111-4111-8111-111111111111' AND principal_id='22222222-2222-4222-8222-222222222222' AND channel='email'`,
    );
  }

  // Two workers compete for one job; exactly one lease wins.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery12}'`,
    );
    const [first, second] = await Promise.all([
      spawnFixture('once', 'email'),
      spawnFixture('once', 'email'),
    ]);
    assert(
      first.status === 0 && second.status === 0,
      'both competing workers finish',
    );
    const outcomes = [parseOutcome(first.stdout), parseOutcome(second.stdout)];
    const sent = outcomes.reduce((total, outcome) => total + outcome.sent, 0);
    const claimed = outcomes.reduce(
      (total, outcome) => total + outcome.claimed,
      0,
    );
    assertEqual(sent, 1, 'only one lease winner sends');
    assertEqual(claimed, 1, 'only one lease winner claims');
    assertEqual(
      delivery(ids.delivery12).state,
      'sent',
      'competing job delivered exactly once',
    );
  }

  // A lease expiring during a bounded provider call must not let a second
  // worker dispatch the same delivery. The dispatch renews the lease before
  // the provider call, so the in-flight call stays covered.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id='${ids.delivery12}'`,
    );
    const slowEnv = {
      ARKEBRAID_FIXTURE_LEASE_MS: '300',
      ARKEBRAID_FIXTURE_DISPATCH_LEASE_MS: '10000',
      ARKEBRAID_FIXTURE_SLOW_SEND_MS: '1200',
    };
    const first = spawnFixture('once', 'email', slowEnv);
    // Wait until the first worker holds the lease, then let the original
    // 300ms lease lapse while the slow provider call is still in flight.
    const deadline = Date.now() + 10_000;
    while (delivery(ids.delivery12).state !== 'processing') {
      if (Date.now() > deadline)
        throw new Error('first worker did not claim the slow delivery');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    const second = spawnFixture('once', 'email', slowEnv);
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert(
      firstResult.status === 0 && secondResult.status === 0,
      'slow-call and post-expiry workers finish',
    );
    const accepted = [firstResult.stdout, secondResult.stdout]
      .flatMap((stdout) => (stdout ?? '').split('\n'))
      .filter((line) => line.includes('"kind":"accepted"')).length;
    assertEqual(
      accepted,
      1,
      'renewed dispatch lease prevents duplicate provider call',
    );
    assertEqual(
      delivery(ids.delivery12).state,
      'sent',
      'slow delivery completed exactly once',
    );
  }

  // A claimed batch whose lease expires while earlier deliveries are in
  // flight must still dispatch the remaining jobs. Their attempt is spent on
  // a real provider call, not on a stale skip.
  {
    sqlValue(
      `UPDATE public.notification_deliveries SET state='pending',attempts=0,next_attempt_at=NULL,last_error_code=NULL,lease_token=NULL,lease_owner=NULL,lease_until=NULL,sent_at=NULL WHERE id IN ('${ids.delivery10}','${ids.delivery11}')`,
    );
    const { result, outcome } = runFixture('once', 'email', {
      ARKEBRAID_FIXTURE_LEASE_MS: '300',
      ARKEBRAID_FIXTURE_DISPATCH_LEASE_MS: '10000',
      ARKEBRAID_FIXTURE_SLOW_SEND_MS: '800',
      ARKEBRAID_FIXTURE_MAX_ATTEMPTS: '1',
    });
    assert(result.status === 0, 'short-lease batch pass completes');
    const accepted = (result.stdout ?? '')
      .split('\n')
      .filter((line) => line.includes('"kind":"accepted"')).length;
    assertEqual(accepted, 2, 'expired batch lease still dispatches every job');
    if (outcome) {
      assertEqual(outcome.sent, 2, 'both batch deliveries completed');
      assertEqual(outcome.stale, 0, 'no batch delivery skipped as stale');
    }
    for (const id of [ids.delivery10, ids.delivery11]) {
      assertEqual(
        delivery(id).state,
        'sent',
        `${id} dispatched after its claim lease expired`,
      );
      assertEqual(delivery(id).attempts, 1, `${id} consumed one attempt`);
    }
  }

  // Snapshot delivery regression: real notification-writer transactions feed
  // a real nodemailer rendering path with an injected in-process SMTP double.
  // The fixture also inserts one legacy null-payload delivery for fallback.
  {
    const projectId = '55555555-5555-4555-8555-555555555555';
    const taskId = '66666666-9999-4999-8999-000000000099';
    const questionId = '99999999-9999-4999-8999-999999999999';
    const legacyId = 'eeeeeeee-0000-4000-8000-000000000001';
    const { result, outcome } = runFixture('email-delivery', 'email');
    assert(result.status === 0, 'snapshot email-delivery rehearsal completes');
    if (outcome) {
      assertEqual(outcome.sent, 3, 'three snapshot emails are delivered');
    }

    const events = (result.stdout ?? '')
      .split('\n')
      .filter((line) => line.includes('{'))
      .map((line) => JSON.parse(line.slice(line.indexOf('{'))));
    const production = events.find(
      (event) => event.kind === 'email-production',
    );
    const captured = events.filter((event) => event.kind === 'smtp-sent');
    assert(
      production !== undefined &&
        Array.isArray(production.deliveries) &&
        production.deliveries.length === 4,
      'fixture reports four produced deliveries (two events, two channels)',
    );
    const producedEmails =
      production?.deliveries.filter((entry) => entry.channel === 'email') ?? [];
    const taskDelivery = producedEmails.find(
      (entry) => entry.event === 'task_assigned',
    );
    const questionDelivery = producedEmails.find(
      (entry) => entry.event === 'question_created',
    );
    const taskCapture = captured.find(
      (message) => message.delivery_id === taskDelivery?.id,
    );
    const questionCapture = captured.find(
      (message) => message.delivery_id === questionDelivery?.id,
    );
    const legacyCapture = captured.find(
      (message) => message.delivery_id === legacyId,
    );
    assert(taskDelivery !== undefined, 'task assignment delivery produced');
    assert(questionDelivery !== undefined, 'question event delivery produced');
    assert(taskCapture !== undefined, 'task assignment email captured');
    assert(questionCapture !== undefined, 'question email captured');
    assert(legacyCapture !== undefined, 'legacy null-payload email captured');

    const taskPayload = payloadOf(taskDelivery?.id ?? '');
    assertEqual(
      taskPayload.projectName,
      'Outbox Fixture',
      'task payload project snapshot captured',
    );
    assertEqual(
      taskPayload.actorName,
      'Actor Person',
      'task payload actor snapshot captured',
    );
    assertEqual(taskPayload.taskId, taskId, 'task payload task id captured');
    assertEqual(
      taskPayload.taskNumber,
      99,
      'task payload task number captured',
    );
    assertEqual(
      taskPayload.taskTitle,
      'Snapshot assignment',
      'task payload task title captured',
    );
    assertEqual(
      taskPayload.questionId,
      null,
      'task payload has no question reference',
    );

    const questionPayload = payloadOf(questionDelivery?.id ?? '');
    assertEqual(
      questionPayload.projectName,
      'Outbox Fixture',
      'question payload project snapshot captured',
    );
    assertEqual(
      questionPayload.actorName,
      'Actor Person',
      'question payload actor snapshot captured',
    );
    assertEqual(
      questionPayload.questionId,
      questionId,
      'question payload question id captured',
    );
    assertEqual(
      questionPayload.taskId,
      taskId,
      'question payload keeps its linked task id',
    );
    assertEqual(
      questionPayload.taskNumber,
      99,
      'question payload task number captured',
    );
    assertEqual(
      questionPayload.taskTitle,
      'Snapshot assignment',
      'question payload task title captured',
    );

    assert(
      taskCapture?.text.includes('Project: Outbox Fixture') ?? false,
      'task email renders captured project name',
    );
    assert(
      taskCapture?.text.includes('From: Actor Person') ?? false,
      'task email renders captured actor name',
    );
    assert(
      taskCapture?.text.includes('Task #99 Snapshot assignment') ?? false,
      'task email renders captured task snapshot',
    );
    assert(
      taskCapture?.text.includes(`#projects/${projectId}/tasks/${taskId}`) ??
        false,
      'task assignment links to its task',
    );
    assert(
      questionCapture?.text.includes('Task #99 Snapshot assignment') ?? false,
      'question email still shows its linked task context',
    );
    assert(
      questionCapture?.text.includes(
        `#projects/${projectId}/questions/${questionId}`,
      ) ?? false,
      'question event links directly to the question',
    );
    assert(
      !questionCapture?.text.includes(`#projects/${projectId}/tasks/${taskId}`),
      'question event does not demote to the linked task route',
    );
    assert(
      legacyCapture?.text.includes('#inbox') ?? false,
      'legacy null-payload email falls back to inbox',
    );
    assert(
      !(legacyCapture?.text.includes('undefined') ?? false),
      'legacy null-payload email has no undefined interpolation',
    );

    for (const [id, label, locale] of [
      [taskDelivery?.id, 'task assignment', 'en'],
      [questionDelivery?.id, 'question event', 'en'],
      [legacyId, 'legacy fallback', 'de'],
    ]) {
      assertEqual(delivery(id).state, 'sent', `${label} email marked sent`);
      assertEqual(delivery(id).attempts, 1, `${label} email completed once`);
      assertEqual(
        delivery(id).locale,
        locale,
        `${label} email uses captured locale`,
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(`${failures.length} P5.2 outbox assertion(s) failed`);
  }
  console.log('PASS: P5.2 outbox worker/retry integration rehearsal');
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  compose(['down', '-v', '--remove-orphans']);
}
