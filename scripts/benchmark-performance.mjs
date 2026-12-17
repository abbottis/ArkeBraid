#!/usr/bin/env node
/**
 * P7.3 scale/performance sanity benchmark.
 *
 * Runs against a disposable, private PostgreSQL 18 cluster started on a
 * Unix socket in a temporary directory. All data is synthetic and generated
 * deterministically; nothing leaves the machine and no external service is
 * contacted. Loops are bounded by explicit caps.
 *
 * Usage:
 *   node scripts/benchmark-performance.mjs [--tasks N] [--out file.json]
 *
 * Requires the workspace packages and apps/server to be built (pnpm build).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createDatabase,
  runMigrations,
  bootstrapOwner,
  createAgentAccount,
} from '../packages/db/dist/index.js';
import {
  setProjectAccess,
  listReadyTasks,
  listTasks,
  getTask,
  getProjectContext,
  processOutboxOnce,
  claimTask,
  releaseTask,
  DomainError,
} from '../packages/domain/dist/index.js';

const PG_ROOT =
  process.env.ARKEBRAID_TEST_PG_ROOT ??
  `${process.env.HOME}/.local/state/arkebraid/pg-tools`;
const PG_BIN = join(PG_ROOT, 'usr/lib/postgresql/18/bin');
const PG_LIB = join(PG_ROOT, 'usr/lib/x86_64-linux-gnu');
const PG_SHARE = join(PG_ROOT, 'usr/share/postgresql/18');

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = {
    tasks: 20_000,
    questions: 4_000,
    handoffs: 2_000,
    dependencies: 2_000,
    blockers: 500,
    deliveries: 2_000,
    warmup: 10,
    iterations: 60,
    contextWarmup: 2,
    contextIterations: 20,
    concurrency: 4,
    concurrencyRounds: 5,
    out: 'docs/evidence/p7.3-results.json',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith('--')) throw new Error(`Unknown argument: ${flag}`);
    const key = flag.slice(2);
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`Missing value for --${key}`);
    if (!(key in args)) throw new Error(`Unknown option: --${key}`);
    args[key] = key === 'out' ? value : Number(value);
    i += 1;
  }
  for (const [key, value] of Object.entries(args)) {
    if (key !== 'out' && (!Number.isInteger(value) || value < 0)) {
      throw new Error(`--${key} must be a non-negative integer`);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
const nowMs = () => performance.now();
const round = (value, digits = 3) =>
  value === null || value === undefined ? null : Number(value.toFixed(digits));

// Deterministic percentile bootstrap so repeated benchmark runs report a
// comparable uncertainty interval for the reported p95.
function percentileBootstrapCi95(sorted, percentile, resamples = 2_000) {
  if (sorted.length < 2) {
    const only = round(sorted[0] ?? 0);
    return [only, only];
  }
  const at = (values, p) =>
    values[
      Math.min(
        values.length - 1,
        Math.max(0, Math.ceil((p / 100) * values.length) - 1),
      )
    ];
  let state = (0x9e37_79b9 ^ sorted.length) >>> 0;
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
  const draws = [];
  for (let index = 0; index < resamples; index += 1) {
    const sample = new Array(sorted.length);
    for (let draw = 0; draw < sorted.length; draw += 1) {
      sample[draw] = sorted[Math.floor(next() * sorted.length)];
    }
    sample.sort((a, b) => a - b);
    draws.push(at(sample, percentile));
  }
  draws.sort((a, b) => a - b);
  return [round(at(draws, 2.5)), round(at(draws, 97.5))];
}

function stats(values) {
  if (values.length === 0) {
    return {
      n: 0,
      mean: null,
      p50: null,
      p95: null,
      p95ci95: [null, null],
      p99: null,
      min: null,
      max: null,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const at = (p) =>
    sorted[
      Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
      )
    ];
  return {
    n: sorted.length,
    mean: round(sum / sorted.length),
    p50: round(at(50)),
    p95: round(at(95)),
    p95ci95: percentileBootstrapCi95(sorted, 95),
    p99: round(at(99)),
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
  };
}

const uuidFor = (label, index) => {
  const digest = createHash('sha256')
    .update(`p7.3-benchmark:${label}:${index}`)
    .digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
};

const BASE_TIME = Date.UTC(2026, 0, 1, 0, 0, 0);
const atMinute = (minutes) => new Date(BASE_TIME + minutes * 60_000);

// ---------------------------------------------------------------------------
// Disposable PostgreSQL
// ---------------------------------------------------------------------------
async function startPostgres() {
  const dir = await mkdtemp(join(tmpdir(), 'arkebraid-p73-pg.'));
  const socket = join(dir, 'socket');
  const data = join(dir, 'data');
  await mkdir(socket, { mode: 0o700 });
  const env = { ...process.env, LD_LIBRARY_PATH: PG_LIB };
  const init = spawnSync(
    `${PG_BIN}/initdb`,
    [
      '-D',
      data,
      '-L',
      PG_SHARE,
      '-A',
      'trust',
      '-U',
      'agent',
      '-N',
      '--locale=C',
    ],
    { env, encoding: 'utf8' },
  );
  if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`);
  const start = spawnSync(
    `${PG_BIN}/pg_ctl`,
    [
      '-D',
      data,
      '-l',
      join(dir, 'postgres.log'),
      '-o',
      `-h '' -k ${socket} -c unix_socket_permissions=0700 -c io_method=worker`,
      'start',
    ],
    { env, encoding: 'utf8' },
  );
  if (start.status !== 0)
    throw new Error(`pg_ctl start failed: ${start.stderr}`);
  return {
    dir,
    socket,
    stop: () =>
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', data, 'stop', '-m', 'immediate'], {
        env,
        encoding: 'utf8',
      }),
  };
}

// ---------------------------------------------------------------------------
// Instrumented pool. Counts every query issued through the pool or a client
// checked out from it. Client wrapping is idempotent because the pool reuses
// clients across transactions.
// ---------------------------------------------------------------------------
function instrumentPool(pool) {
  const state = { count: 0, totalMs: 0, queries: [] };
  const record = (entry) => {
    state.count += 1;
    state.totalMs += entry.durationMs;
    state.queries.push(entry);
  };
  const wrapClient = (client) => {
    if (client.__p73Instrumented) return client;
    client.__p73Instrumented = true;
    const original = client.query.bind(client);
    client.query = async (...callArgs) => {
      const started = nowMs();
      try {
        return await original(...callArgs);
      } finally {
        const first = callArgs[0];
        record({
          source: 'client',
          sql: typeof first === 'string' ? first : (first?.text ?? ''),
          values: callArgs[1],
          durationMs: nowMs() - started,
        });
      }
    };
    return client;
  };
  return {
    state,
    connect: async () => wrapClient(await pool.connect()),
    query: async (...callArgs) => {
      const started = nowMs();
      try {
        return await pool.query(...callArgs);
      } finally {
        const first = callArgs[0];
        record({
          source: 'pool',
          sql: typeof first === 'string' ? first : (first?.text ?? ''),
          values: callArgs[1],
          durationMs: nowMs() - started,
        });
      }
    },
    end: () => pool.end(),
  };
}

const resetState = (state) => {
  state.count = 0;
  state.totalMs = 0;
  state.queries.length = 0;
};

// ---------------------------------------------------------------------------
// Fixture seeding
// ---------------------------------------------------------------------------
async function insertBatched(pool, table, columns, rows, batchSize = 500) {
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const chunk = rows.slice(offset, offset + batchSize);
    const params = [];
    const tuples = [];
    for (const row of chunk) {
      const start = params.length + 1;
      params.push(...row);
      tuples.push(`(${row.map((_, index) => `$${start + index}`).join(',')})`);
    }
    await pool.query(
      `insert into ${table} (${columns.join(',')}) values ${tuples.join(',')}`,
      params,
    );
  }
}

async function seedTaskSegment(
  pool,
  workspaceId,
  projectId,
  ownerId,
  agentId,
  taskIds,
  start,
  end,
) {
  const rows = [];
  for (let index = start; index < end; index += 1) {
    const lifecycle =
      index % 10 === 0 ? 'done' : index % 5 === 0 ? 'in_progress' : 'open';
    const assigneeId = index % 5 === 0 ? agentId : null;
    const trashed = index % 20 === 0;
    const parentId =
      index >= 2_000 && index % 25 === 0 ? taskIds[index - 2_000] : null;
    taskIds[index] = uuidFor('task', index);
    rows.push([
      taskIds[index],
      workspaceId,
      projectId,
      parentId,
      index + 1,
      `Synthetic task ${index}`,
      `Deterministic synthetic description ${index}`,
      `Synthetic acceptance criteria ${index}`,
      lifecycle,
      assigneeId,
      index % 4 !== 0,
      ['low', 'normal', 'high', 'urgent'][index % 4],
      index * 10,
      1,
      ownerId,
      atMinute(index),
      atMinute(index),
      trashed ? atMinute(index) : null,
      trashed ? ownerId : null,
    ]);
  }
  await insertBatched(
    pool,
    'tasks',
    [
      'id',
      'workspace_id',
      'project_id',
      'parent_id',
      'number',
      'title',
      'description',
      'acceptance_criteria',
      'lifecycle',
      'assignee_id',
      'pull_enabled',
      'priority',
      'position',
      'version',
      'created_by_id',
      'created_at',
      'updated_at',
      'trashed_at',
      'trashed_by_id',
    ],
    rows,
  );
}

async function seedQuestions(
  pool,
  workspaceId,
  projectId,
  ownerId,
  agentId,
  taskIds,
  count,
) {
  const ids = Array.from({ length: count }, (_, index) =>
    uuidFor('question', index),
  );
  const rows = [];
  const answeredIndices = new Set();
  for (let index = 0; index < count; index += 1) {
    const requesterId = index % 2 === 0 ? agentId : ownerId;
    const addresseeId = index % 2 === 0 ? ownerId : agentId;
    const answered = index % 5 < 3;
    const blocking = !answered && index % 40 === 0;
    const taskId = blocking ? taskIds[index % taskIds.length] : null;
    if (answered) answeredIndices.add(index);
    rows.push([
      ids[index],
      workspaceId,
      projectId,
      taskId,
      requesterId,
      addresseeId,
      `Synthetic question ${index}`,
      '[]',
      blocking,
      answered ? 'answered' : 'open',
      answered ? 2 : 1,
      answered ? 1 : 0,
      atMinute(index),
      atMinute(index),
    ]);
  }
  await insertBatched(
    pool,
    'questions',
    [
      'id',
      'workspace_id',
      'project_id',
      'task_id',
      'requester_id',
      'addressee_id',
      'text',
      'choices',
      'blocking',
      'state',
      'version',
      'answer_revision',
      'created_at',
      'updated_at',
    ],
    rows,
  );
  const revisions = [...answeredIndices].map((index) => [
    uuidFor('answer', index),
    workspaceId,
    projectId,
    ids[index],
    1,
    2,
    index % 2 === 0 ? ownerId : agentId,
    `Synthetic answer ${index}`,
    null,
    null,
    atMinute(index),
  ]);
  await insertBatched(
    pool,
    'answer_revisions',
    [
      'id',
      'workspace_id',
      'project_id',
      'question_id',
      'revision',
      'question_version',
      'author_id',
      'answer',
      'choice',
      'choice_text',
      'created_at',
    ],
    revisions,
  );
  return ids;
}

async function seedHandoffs(
  pool,
  workspaceId,
  projectId,
  agentId,
  taskIds,
  start,
  end,
) {
  const claimRows = [];
  const progressRows = [];
  for (let index = start; index < end; index += 1) {
    const taskIndex = (index * 5) % taskIds.length;
    const taskId = taskIds[taskIndex];
    const generation = uuidFor('claim', index);
    claimRows.push([
      generation,
      workspaceId,
      projectId,
      taskId,
      agentId,
      atMinute(index),
      'released',
      atMinute(index + 1),
      agentId,
      null,
      null,
    ]);
    progressRows.push([
      uuidFor('progress', index),
      workspaceId,
      projectId,
      taskId,
      generation,
      agentId,
      'handoff',
      `Synthetic handoff ${index}`,
      null,
      true,
      atMinute(index + 1),
    ]);
  }
  await insertBatched(
    pool,
    'claims',
    [
      'generation',
      'workspace_id',
      'project_id',
      'task_id',
      'principal_id',
      'acquired_at',
      'state',
      'closed_at',
      'closed_by_id',
      'recovery_reason',
      'recovered_by_id',
    ],
    claimRows,
  );
  await insertBatched(
    pool,
    'task_progress',
    [
      'id',
      'workspace_id',
      'project_id',
      'task_id',
      'generation',
      'author_id',
      'kind',
      'note',
      'question_id',
      'released',
      'created_at',
    ],
    progressRows,
  );
}

async function seedBlockersAndDependencies(
  pool,
  workspaceId,
  projectId,
  ownerId,
  taskIds,
  blockerStart,
  blockerEnd,
  dependencyStart,
  dependencyEnd,
) {
  const blockers = [];
  for (let index = blockerStart; index < blockerEnd; index += 1) {
    blockers.push([
      uuidFor('blocker', index),
      workspaceId,
      projectId,
      taskIds[(index * 7) % taskIds.length],
      `Synthetic blocker ${index}`,
      ownerId,
      atMinute(index),
      null,
      null,
    ]);
  }
  await insertBatched(
    pool,
    'manual_blockers',
    [
      'id',
      'workspace_id',
      'project_id',
      'task_id',
      'reason',
      'set_by_id',
      'set_at',
      'cleared_by_id',
      'cleared_at',
    ],
    blockers,
  );
  const dependencies = [];
  for (let index = dependencyStart; index < dependencyEnd; index += 1) {
    dependencies.push([
      workspaceId,
      projectId,
      projectId,
      taskIds[index % taskIds.length],
      taskIds[(index + 1) % taskIds.length],
      ownerId,
      atMinute(index),
    ]);
  }
  await insertBatched(
    pool,
    'task_dependencies',
    [
      'workspace_id',
      'project_id',
      'prerequisite_project_id',
      'prerequisite_task_id',
      'dependent_task_id',
      'created_by_id',
      'created_at',
    ],
    dependencies,
  );
}

/**
 * Seed `groups` independent delivery sets. Each group uses distinct tasks so
 * notification uniqueness holds. Returns per-group delivery ids.
 */
async function seedDeliveries(
  pool,
  workspaceId,
  projectId,
  ownerId,
  agentId,
  taskIds,
  groups,
) {
  const channelBindingId = randomUUID();
  await pool.query(
    `insert into notification_channels
       (workspace_id, principal_id, channel, enabled, version, destination, binding_id, verified_at)
     values ($1,$2,'email',true,1,$3,$4,clock_timestamp())`,
    [workspaceId, ownerId, 'perf-owner@example.test', channelBindingId],
  );
  const result = [];
  let ordinal = 0;
  for (let group = 0; group < groups.length; group += 1) {
    const count = groups[group];
    const notificationRows = [];
    const deliveryRows = [];
    const deliveryIds = [];
    for (let index = 0; index < count; index += 1) {
      const taskIndex = ordinal % taskIds.length;
      ordinal += 1;
      const taskId = taskIds[taskIndex];
      const notificationId = uuidFor(`notification-${group}`, index);
      const deliveryId = uuidFor(`delivery-${group}`, index);
      const createdAt = atMinute(group * 1_000 + index);
      notificationRows.push([
        notificationId,
        workspaceId,
        projectId,
        null,
        taskId,
        ownerId,
        agentId,
        'task_assigned',
        null,
        1,
        'en',
        createdAt,
        null,
      ]);
      deliveryRows.push([
        deliveryId,
        workspaceId,
        projectId,
        notificationId,
        'email',
        channelBindingId,
        'pending',
        'en',
        1,
        {
          projectName: 'P7.3 Benchmark',
          actorName: 'bench-agent',
          taskId,
          taskNumber: taskIndex + 1,
          taskTitle: `Synthetic task ${taskIndex}`,
          questionId: null,
        },
        0,
        createdAt,
      ]);
      deliveryIds.push(deliveryId);
    }
    await insertBatched(
      pool,
      'notifications',
      [
        'id',
        'workspace_id',
        'project_id',
        'question_id',
        'task_id',
        'recipient_id',
        'actor_id',
        'event',
        'question_version',
        'task_version',
        'locale',
        'created_at',
        'read_at',
      ],
      notificationRows,
    );
    await insertBatched(
      pool,
      'notification_deliveries',
      [
        'id',
        'workspace_id',
        'project_id',
        'notification_id',
        'channel',
        'binding_id',
        'state',
        'locale',
        'template_version',
        'payload',
        'attempts',
        'created_at',
      ],
      deliveryRows,
    );
    result.push(deliveryIds);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Measurements
// ---------------------------------------------------------------------------
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

async function measureReady(pool, actor, projectId, options) {
  const { limit, warmup, iterations } = options;
  for (let index = 0; index < warmup; index += 1) {
    await listReadyTasks(pool, actor, { project_id: projectId, limit });
  }
  const latencies = [];
  const queryCounts = [];
  const queryTotals = new Map();
  let lastPage = null;
  let orderOk = true;
  let slowestSqlMs = 0;
  let slowestSql = null;
  for (let index = 0; index < iterations; index += 1) {
    resetState(pool.state);
    const started = nowMs();
    const page = await listReadyTasks(pool, actor, {
      project_id: projectId,
      limit,
    });
    latencies.push(nowMs() - started);
    queryCounts.push(pool.state.count);
    const slowest = pool.state.queries.reduce(
      (best, entry) => (entry.durationMs > best.durationMs ? entry : best),
      pool.state.queries[0] ?? { durationMs: 0, sql: '' },
    );
    if (slowest.durationMs > slowestSqlMs) {
      slowestSqlMs = slowest.durationMs;
      slowestSql = slowest.sql;
    }
    for (const entry of pool.state.queries) {
      const key = entry.sql.replace(/\s+/g, ' ').slice(0, 160);
      const bucket = queryTotals.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
      bucket.count += 1;
      bucket.totalMs += entry.durationMs;
      bucket.maxMs = Math.max(bucket.maxMs, entry.durationMs);
      queryTotals.set(key, bucket);
    }
    lastPage = page;
    let previousRank = -1;
    let previousPosition = -1;
    for (const task of page.tasks) {
      const rank = PRIORITY_RANK[task.priority];
      if (rank < previousRank) orderOk = false;
      if (rank === previousRank && task.position < previousPosition)
        orderOk = false;
      previousRank = rank;
      previousPosition = task.position;
    }
  }
  return {
    limit,
    latencyMs: stats(latencies),
    queriesPerCall: stats(queryCounts),
    slowestQueryMs: round(slowestSqlMs),
    slowestQuerySql: slowestSql ? slowestSql.slice(0, 240) : null,
    queryHistogram: [...queryTotals.entries()]
      .map(([sql, value]) => ({
        sql,
        count: value.count,
        totalMs: round(value.totalMs),
        maxMs: round(value.maxMs),
      }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 8),
    returned: lastPage?.returned ?? null,
    hasNextCursor: Boolean(lastPage?.next_cursor),
    orderingMonotonic: orderOk,
  };
}

async function measureReadyConcurrency(pool, actor, projectId, options) {
  const { limit, concurrency, rounds } = options;
  for (let index = 0; index < 3; index += 1) {
    await listReadyTasks(pool, actor, { project_id: projectId, limit });
  }
  const batchLatencies = [];
  const batchQueries = [];
  const errors = [];
  for (let round = 0; round < rounds; round += 1) {
    resetState(pool.state);
    const started = nowMs();
    const outcomes = await Promise.all(
      Array.from({ length: concurrency }, async () => {
        try {
          await listReadyTasks(pool, actor, { project_id: projectId, limit });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            code: error?.code ?? error?.message ?? 'unknown',
          };
        }
      }),
    );
    batchLatencies.push(nowMs() - started);
    batchQueries.push(pool.state.count);
    for (const outcome of outcomes) {
      if (!outcome.ok) errors.push(outcome.code);
    }
  }
  const perCall = batchLatencies.map((value) => value / concurrency);
  return {
    concurrency,
    rounds,
    batchLatencyMs: stats(batchLatencies),
    perCallLatencyMs: stats(perCall),
    queriesPerBatch: stats(batchQueries),
    failures: errors.length,
    failureCodes: [...new Set(errors)],
  };
}

async function walkReady(pool, actor, projectId, options) {
  const { limit, maxPages = 25, maxItems = 500 } = options;
  const latencies = [];
  const queryCounts = [];
  const ids = new Set();
  let duplicates = 0;
  let pages = 0;
  let items = 0;
  let cursor = null;
  let exhausted = false;
  while (pages < maxPages && items < maxItems) {
    resetState(pool.state);
    const started = nowMs();
    const page = await listReadyTasks(pool, actor, {
      project_id: projectId,
      limit,
      ...(cursor ? { cursor } : {}),
    });
    latencies.push(nowMs() - started);
    queryCounts.push(pool.state.count);
    pages += 1;
    for (const task of page.tasks) {
      if (ids.has(task.id)) duplicates += 1;
      ids.add(task.id);
      items += 1;
    }
    if (!page.next_cursor) {
      exhausted = true;
      break;
    }
    cursor = page.next_cursor;
  }
  return {
    limit,
    pages,
    items,
    uniqueItems: ids.size,
    duplicates,
    exhausted,
    boundedBy: exhausted
      ? 'cursor-exhausted'
      : items >= maxItems
        ? 'item-cap'
        : 'page-cap',
    latencyMs: stats(latencies),
    queriesPerPage: stats(queryCounts),
  };
}

async function walkTaskList(pool, actor, projectId, options) {
  const { limit, maxPages = 10, maxItems = 300 } = options;
  const latencies = [];
  const queryCounts = [];
  const ids = new Set();
  let duplicates = 0;
  let pages = 0;
  let items = 0;
  let cursor = null;
  let exhausted = false;
  while (pages < maxPages && items < maxItems) {
    resetState(pool.state);
    const started = nowMs();
    const page = await listTasks(pool, actor, {
      project_id: projectId,
      limit,
      trashed: false,
      ...(cursor ? { cursor } : {}),
    });
    latencies.push(nowMs() - started);
    queryCounts.push(pool.state.count);
    pages += 1;
    for (const task of page.tasks) {
      if (ids.has(task.id)) duplicates += 1;
      ids.add(task.id);
      items += 1;
    }
    if (!page.next_cursor) {
      exhausted = true;
      break;
    }
    cursor = page.next_cursor;
  }
  return {
    limit,
    pages,
    items,
    uniqueItems: ids.size,
    duplicates,
    exhausted,
    boundedBy: exhausted
      ? 'cursor-exhausted'
      : items >= maxItems
        ? 'item-cap'
        : 'page-cap',
    latencyMs: stats(latencies),
    queriesPerPage: stats(queryCounts),
  };
}

const CONTEXT_ARRAY_SECTIONS = [
  'assigned_work',
  'ready_work',
  'addressed_questions',
  'requested_questions',
  'recent_handoffs',
  'prerequisites_blockers',
];

function contextSectionSummary(context) {
  const summary = {};
  for (const section of CONTEXT_ARRAY_SECTIONS) {
    const value = context[section];
    if (!value) continue;
    summary[section] = {
      returned: value.returned ?? null,
      items: Array.isArray(value.items) ? value.items.length : null,
      total: value.total ?? null,
      truncated: value.truncated ?? null,
      hasNextCursor: Boolean(value.next_cursor),
      status: value.status ?? null,
    };
  }
  return summary;
}

function checkContextBounds(context, limit) {
  const violations = [];
  for (const section of CONTEXT_ARRAY_SECTIONS) {
    const value = context[section];
    if (!value || !Array.isArray(value.items)) continue;
    if (value.items.length > limit) {
      violations.push(
        `${section}: items ${value.items.length} > limit ${limit}`,
      );
    }
    if (value.returned !== value.items.length) {
      violations.push(
        `${section}: returned ${value.returned} != items ${value.items.length}`,
      );
    }
    if (
      value.total !== undefined &&
      value.total !== null &&
      value.total < value.returned
    ) {
      violations.push(
        `${section}: total ${value.total} < returned ${value.returned}`,
      );
    }
    if (value.total !== undefined && value.total !== null) {
      if (value.truncated !== value.total > value.returned) {
        violations.push(`${section}: truncated flag inconsistent`);
      }
    } else if (value.truncated !== Boolean(value.next_cursor)) {
      violations.push(`${section}: truncated flag inconsistent without total`);
    }
  }
  return violations;
}

async function measureContext(pool, actor, projectId, options) {
  const { limit, warmup, iterations } = options;
  for (let index = 0; index < warmup; index += 1) {
    await getProjectContext(pool, actor, projectId, { limit });
  }
  const latencies = [];
  const queryCounts = [];
  const bytes = [];
  const queryTotals = new Map();
  let slowestSqlMs = 0;
  let slowestSql = null;
  let last = null;
  for (let index = 0; index < iterations; index += 1) {
    resetState(pool.state);
    const started = nowMs();
    const context = await getProjectContext(pool, actor, projectId, { limit });
    latencies.push(nowMs() - started);
    queryCounts.push(pool.state.count);
    bytes.push(Buffer.byteLength(JSON.stringify(context)));
    const slowest = pool.state.queries.reduce(
      (best, entry) => (entry.durationMs > best.durationMs ? entry : best),
      pool.state.queries[0] ?? { durationMs: 0, sql: '' },
    );
    if (slowest.durationMs > slowestSqlMs) {
      slowestSqlMs = slowest.durationMs;
      slowestSql = slowest.sql;
    }
    for (const entry of pool.state.queries) {
      const key = entry.sql.replace(/\s+/g, ' ').slice(0, 160);
      const bucket = queryTotals.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
      bucket.count += 1;
      bucket.totalMs += entry.durationMs;
      bucket.maxMs = Math.max(bucket.maxMs, entry.durationMs);
      queryTotals.set(key, bucket);
    }
    last = context;
  }
  return {
    limit,
    latencyMs: stats(latencies),
    queriesPerCall: stats(queryCounts),
    responseBytes: stats(bytes),
    slowestQueryMs: round(slowestSqlMs),
    slowestQuerySql: slowestSql ? slowestSql.slice(0, 240) : null,
    queryHistogram: [...queryTotals.entries()]
      .map(([sql, value]) => ({
        sql,
        count: value.count,
        totalMs: round(value.totalMs),
        maxMs: round(value.maxMs),
      }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 8),
    sections: contextSectionSummary(last),
    boundsViolations: checkContextBounds(last, limit),
    freshness: {
      as_of: last.freshness.as_of,
      mode: last.freshness.mode,
      consistency: last.freshness.consistency,
      read_only: last.freshness.read_only,
      guarantees: last.freshness.guarantees.length,
      does_not_guarantee: last.freshness.does_not_guarantee.length,
    },
  };
}

async function measureContextFreshness(pool, actor, projectId, limit) {
  const before = await pool.query(
    `select
       (select count(*)::int from public.tasks) as tasks,
       (select count(*)::int from public.questions) as questions,
       (select count(*)::int from public.task_progress) as progress`,
  );
  const first = await getProjectContext(pool, actor, projectId, { limit });
  const second = await getProjectContext(pool, actor, projectId, { limit });
  const after = await pool.query(
    `select
       (select count(*)::int from public.tasks) as tasks,
       (select count(*)::int from public.questions) as questions,
       (select count(*)::int from public.task_progress) as progress`,
  );
  const stripFreshness = (context) => {
    const clone = structuredClone(context);
    delete clone.freshness;
    return clone;
  };
  return {
    sectionsStableAcrossCalls:
      JSON.stringify(stripFreshness(first)) ===
      JSON.stringify(stripFreshness(second)),
    freshnessMode: second.freshness.mode,
    consistency: second.freshness.consistency,
    readOnly: second.freshness.read_only,
    readOnlyWrites: {
      tasks: after.rows[0].tasks - before.rows[0].tasks,
      questions: after.rows[0].questions - before.rows[0].questions,
      progress: after.rows[0].progress - before.rows[0].progress,
    },
  };
}

async function measureHttpContext(app, pool, token, projectId, options) {
  const { limit, warmup, iterations } = options;
  const headers = { authorization: `Bearer ${token}` };
  const url = `/api/v1/projects/${projectId}/context?limit=${limit}`;
  for (let index = 0; index < warmup; index += 1) {
    await app.inject({ method: 'GET', url, headers });
  }
  const latencies = [];
  const payloadBytes = [];
  const queryCounts = [];
  let last = null;
  let etag = null;
  for (let index = 0; index < iterations; index += 1) {
    resetState(pool.state);
    const started = nowMs();
    const response = await app.inject({ method: 'GET', url, headers });
    latencies.push(nowMs() - started);
    payloadBytes.push(Buffer.byteLength(response.payload));
    queryCounts.push(pool.state.count);
    last = response;
    etag = response.headers.etag ?? null;
  }
  return {
    limit,
    status: last.statusCode,
    latencyMs: stats(latencies),
    payloadBytes: stats(payloadBytes),
    queriesPerCall: stats(queryCounts),
    etag,
    etagMatchesAsOf:
      last.statusCode === 200
        ? etag === JSON.stringify(last.json().freshness.as_of)
        : null,
  };
}

async function measureHttpReady(app, pool, token, projectId, options) {
  const { limit, warmup, iterations } = options;
  const headers = { authorization: `Bearer ${token}` };
  const url = `/api/v1/tasks/ready?project_id=${projectId}&limit=${limit}`;
  const unauthenticated = await app.inject({ method: 'GET', url });
  for (let index = 0; index < warmup; index += 1) {
    await app.inject({ method: 'GET', url, headers });
  }
  const latencies = [];
  const payloadBytes = [];
  const queryCounts = [];
  const returnedCounts = [];
  let last = null;
  for (let index = 0; index < iterations; index += 1) {
    resetState(pool.state);
    const started = nowMs();
    const response = await app.inject({ method: 'GET', url, headers });
    latencies.push(nowMs() - started);
    payloadBytes.push(Buffer.byteLength(response.payload));
    queryCounts.push(pool.state.count);
    if (response.statusCode === 200) {
      returnedCounts.push(response.json().returned);
      last = response;
    }
  }
  return {
    projectId,
    limit,
    status: last?.statusCode ?? null,
    unauthenticatedStatus: unauthenticated.statusCode,
    latencyMs: stats(latencies),
    payloadBytes: stats(payloadBytes),
    queriesPerCall: stats(queryCounts),
    returned: stats(returnedCounts),
    scope: last?.statusCode === 200 ? last.json().scope : null,
    selectionReasons:
      last?.statusCode === 200
        ? [...new Set(last.json().tasks.map((task) => task.selection_reason))]
        : [],
  };
}

async function explainQuery(pool, sql, values) {
  const result = await pool.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, values);
  return result.rows.map((row) => row['QUERY PLAN']).join('\n');
}

async function measureOutbox(pool, deliveryIds, options) {
  const { maxClaim, workerCount, workerRounds, transportDelayMs } = options;
  const sends = [];
  const calls = [];
  let claimedTotal = 0;
  let sentTotal = 0;

  const transport = {
    send: async (message) => {
      if (transportDelayMs > 0) await sleep(transportDelayMs);
      sends.push(message.deliveryId);
    },
  };

  const runWorker = async (workerIndex) => {
    for (let round = 0; round < workerRounds; round += 1) {
      resetState(pool.state);
      const started = nowMs();
      const outcome = await processOutboxOnce({
        database: { pool },
        transports: { email: transport },
        workerId: `bench-${workerIndex}`,
        maxClaim,
        logger: { info: () => {}, error: () => {} },
      });
      const wallMs = nowMs() - started;
      calls.push({ wallMs, queries: pool.state.count, ...outcome });
      claimedTotal += outcome.claimed;
      sentTotal += outcome.sent;
      if (outcome.claimed === 0) break;
    }
  };

  const started = nowMs();
  await Promise.all(
    Array.from({ length: workerCount }, (_, index) => runWorker(index)),
  );
  const elapsedMs = nowMs() - started;

  const duplicateSends = sends.length - new Set(sends).size;
  const final = await pool.query(
    `select state, attempts, lease_token, sent_at from public.notification_deliveries
     where id = any($1::uuid[])`,
    [deliveryIds],
  );
  const byState = {};
  let badAttempts = 0;
  let leased = 0;
  for (const row of final.rows) {
    byState[row.state] = (byState[row.state] ?? 0) + 1;
    if (row.state === 'sent' && row.attempts !== 1) badAttempts += 1;
    if (row.lease_token !== null) leased += 1;
  }
  const totalQueries = calls.reduce((sum, call) => sum + call.queries, 0);
  return {
    deliveries: deliveryIds.length,
    maxClaim,
    workerCount,
    workerRounds,
    transportDelayMs,
    elapsedMs: round(elapsedMs),
    sends: sends.length,
    duplicateSends,
    uniqueSends: new Set(sends).size,
    allDelivered:
      new Set(sends).size === deliveryIds.length && duplicateSends === 0,
    finalStates: byState,
    sentWithAttemptsNotOne: badAttempts,
    stillLeased: leased,
    throughputPerSecond: round(sends.length / (elapsedMs / 1000), 1),
    queriesPerDelivery: round(totalQueries / deliveryIds.length, 3),
    callLatencyMs: stats(calls.map((call) => call.wallMs)),
    claimedTotal,
    sentTotal,
  };
}

async function isolateDeliveries(pool, deliveryIds) {
  await pool.query(
    `update public.notification_deliveries
     set state='sent', sent_at=clock_timestamp()
     where state <> 'sent' and id <> any($1::uuid[])`,
    [deliveryIds],
  );
}

async function resetDeliveries(pool, deliveryIds) {
  await pool.query(
    `update public.notification_deliveries
     set state='pending', attempts=0, lease_token=null, lease_owner=null,
         lease_until=null, last_attempt_at=null, next_attempt_at=null,
         last_error_code=null, sent_at=null
     where id = any($1::uuid[])`,
    [deliveryIds],
  );
}

// ---------------------------------------------------------------------------
// Candidate-index experiment (disposable benchmark database only)
// ---------------------------------------------------------------------------
// These indexes are created only in the throwaway benchmark cluster. They are
// development evidence for a possible product migration; nothing here changes
// the repository schema.
// Only the task ordering index is a genuinely new access path. The dependency
// and blocker candidates duplicate existing indexes (task_dependencies_pair_pk
// and manual_blockers_one_active_per_task) and are not pursued.
const CANDIDATE_INDEXES = [
  {
    name: 'p73_candidate_tasks_ready',
    table: 'tasks',
    sql: 'public.tasks (workspace_id, project_id, lifecycle, position, created_at, id) WHERE trashed_at IS NULL',
  },
];

async function runIndexExperiment(pool, actor, projectId, options, baseline) {
  const results = [];
  // Re-measure the baseline at experiment time so cache warmth and host load
  // are comparable with the index variants.
  const freshBaseline = await measureReady(pool, actor, projectId, options);
  console.log(
    `[p7.3] ready fresh baseline p95 ${freshBaseline.latencyMs.p95} ms`,
  );
  baseline = freshBaseline;
  const measure = async (label, indexes) => {
    const created = [];
    const started = nowMs();
    for (const index of indexes) {
      await pool.query(`CREATE INDEX ${index.name} ON ${index.sql}`);
      created.push(index);
    }
    for (const index of created) {
      await pool.query(`ANALYZE public.${index.table}`);
    }
    const createMs = nowMs() - started;
    resetState(pool.state);
    await listReadyTasks(pool, actor, { project_id: projectId, limit: 20 });
    const readySql = pool.state.queries.find((entry) =>
      entry.sql.includes('c.generation IS NULL'),
    );
    const plan = readySql
      ? await explainQuery(pool, readySql.sql, readySql.values)
      : null;
    const measured = await measureReady(pool, actor, projectId, options);
    for (const index of created) {
      await pool.query(`DROP INDEX ${index.name}`);
    }
    results.push({
      label,
      indexes: created.map((index) => index.name),
      createMs: round(createMs),
      plan,
      latencyMs: measured.latencyMs,
      queriesPerCall: measured.queriesPerCall.mean,
      slowestQueryMs: measured.slowestQueryMs,
      slowestQuerySql: measured.slowestQuerySql,
      p95DeltaMs: round(measured.latencyMs.p95 - baseline.latencyMs.p95, 3),
    });
    console.log(
      `[p7.3] index ${label}: p95 ${measured.latencyMs.p95} ms (${results[results.length - 1].p95DeltaMs} ms vs baseline)`,
    );
  };

  for (const index of CANDIDATE_INDEXES) {
    await measure(index.name, [index]);
  }
  return { baseline, freshBaseline, results };
}

const MANUAL_BLOCKER_JOIN =
  /LEFT JOIN public\.manual_blockers mb ON mb\.workspace_id=t\.workspace_id AND mb\.project_id=t\.project_id\s+AND mb\.task_id=t\.id AND mb\.cleared_at IS NULL/;

const MANUAL_BLOCKER_LEGACY = `LEFT JOIN public.manual_blockers mb ON mb.workspace_id=t.workspace_id AND mb.project_id=t.project_id
    AND mb.task_id=t.id AND mb.cleared_at IS NULL`;

const MANUAL_BLOCKER_LATERAL = `LEFT JOIN LATERAL (
    SELECT id,reason,set_by_id,set_at FROM public.manual_blockers mb2
    WHERE mb2.workspace_id=t.workspace_id AND mb2.project_id=t.project_id
      AND mb2.task_id=t.id AND mb2.cleared_at IS NULL
    LIMIT 1
  ) AS mb ON TRUE`;

function manualBlockerVariants(sql) {
  const hasLegacy = MANUAL_BLOCKER_JOIN.test(sql);
  const hasLateral = sql.includes(MANUAL_BLOCKER_LATERAL);
  if (hasLateral && !hasLegacy) {
    return {
      productVariant: 'lateral',
      productSql: sql,
      legacySql: sql.replace(MANUAL_BLOCKER_LATERAL, MANUAL_BLOCKER_LEGACY),
    };
  }
  if (hasLegacy && !hasLateral) {
    return {
      productVariant: 'legacy',
      productSql: sql.replace(MANUAL_BLOCKER_JOIN, MANUAL_BLOCKER_LATERAL),
      legacySql: sql,
    };
  }
  throw new Error(
    'ready query did not contain exactly one manual_blockers join variant',
  );
}

async function captureReadyQuery(pool, actor, projectId) {
  resetState(pool.state);
  await listReadyTasks(pool, actor, { project_id: projectId, limit: 20 });
  const captured = pool.state.queries.find((entry) =>
    entry.sql.includes('c.generation IS NULL'),
  );
  if (!captured) throw new Error('ready query not captured');
  return captured;
}

async function measureSql(pool, sql, values, options) {
  const { warmup, iterations } = options;
  for (let index = 0; index < warmup; index += 1) {
    await pool.query(sql, values);
  }
  const latencies = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = nowMs();
    await pool.query(sql, values);
    latencies.push(nowMs() - started);
  }
  return { latencyMs: stats(latencies) };
}

// Compare the applied ready query with a reconstructed legacy join on the
// same parameters. The product query must keep using the lateral variant.
async function compareReadyRows(pool, actor, projectId) {
  const captured = await captureReadyQuery(pool, actor, projectId);
  const { productVariant, productSql, legacySql } = manualBlockerVariants(
    captured.sql,
  );
  if (productVariant !== 'lateral') {
    throw new Error(
      'product ready query no longer uses the manual_blockers lateral join',
    );
  }
  const productRows = (await pool.query(productSql, captured.values)).rows;
  const legacyRows = (await pool.query(legacySql, captured.values)).rows;
  return {
    productVariant,
    rowsMatch: JSON.stringify(productRows) === JSON.stringify(legacyRows),
    productRows,
    legacyRows,
  };
}

// Applied lateral experiment: the ready query's manual_blockers join is the
// only node the planner resolved with a sequential scan. The applied lateral
// lets the planner use the existing partial index. The legacy join is
// reconstructed here for comparison; both variants run in the throwaway
// database only.
async function runRewriteExperiment(pool, actor, projectId, options) {
  const captured = await captureReadyQuery(pool, actor, projectId);
  const { productVariant, productSql, legacySql } = manualBlockerVariants(
    captured.sql,
  );
  if (productVariant !== 'lateral') {
    throw new Error(
      'product ready query no longer uses the manual_blockers lateral join',
    );
  }
  const productRows = (await pool.query(productSql, captured.values)).rows;
  const legacyRows = (await pool.query(legacySql, captured.values)).rows;
  const rowsMatch = JSON.stringify(productRows) === JSON.stringify(legacyRows);
  const product = await measureSql(pool, productSql, captured.values, options);
  const legacy = await measureSql(pool, legacySql, captured.values, options);
  return {
    productVariant,
    productSql: productSql.slice(0, 240),
    productPlan: await explainQuery(pool, productSql, captured.values),
    legacySql: legacySql.slice(0, 240),
    legacyPlan: await explainQuery(pool, legacySql, captured.values),
    productLatencyMs: product.latencyMs,
    legacyLatencyMs: legacy.latencyMs,
    p95DeltaMs: round(product.latencyMs.p95 - legacy.latencyMs.p95, 3),
    rowsMatch,
    note: 'product uses the manual_blockers lateral join; the legacy join is reconstructed for comparison; verified in the disposable benchmark database only',
  };
}

// Blocker-state semantics: the lateral must return exactly the same rows as
// the legacy join for tasks with no blocker, an active blocker, only a
// cleared blocker, and both a cleared and an active blocker. The tasks live
// in a separate project so the representative fixture is untouched.
async function runBlockerSemantics(
  pool,
  workspaceId,
  ownerId,
  agentPrincipalId,
  actor,
) {
  const projectResult = await pool.query(
    `insert into projects (workspace_id,name,description,objective,working_rules)
     values ($1,$2,$3,$4,$5) returning id`,
    [
      workspaceId,
      'P7.3 Blocker Semantics',
      'synthetic',
      'synthetic objective',
      'synthetic rules',
    ],
  );
  const projectId = projectResult.rows[0].id;
  await setProjectAccess(pool, {
    projectId,
    principalId: agentPrincipalId,
    level: 'write',
    pullEnabled: true,
  });

  const specs = [
    { key: 'none', blockers: [] },
    { key: 'active', blockers: [{ cleared: false }] },
    { key: 'cleared', blockers: [{ cleared: true }] },
    {
      key: 'active_and_cleared',
      blockers: [{ cleared: true }, { cleared: false }],
    },
  ];
  const taskColumns = [
    'id',
    'workspace_id',
    'project_id',
    'parent_id',
    'number',
    'title',
    'description',
    'acceptance_criteria',
    'lifecycle',
    'assignee_id',
    'pull_enabled',
    'priority',
    'position',
    'version',
    'created_by_id',
    'created_at',
    'updated_at',
    'trashed_at',
    'trashed_by_id',
  ];
  const taskRows = [];
  const taskIds = {};
  specs.forEach((spec, index) => {
    const id = uuidFor('semantics-task', index);
    taskIds[spec.key] = id;
    taskRows.push([
      id,
      workspaceId,
      projectId,
      null,
      10_000 + index,
      `Semantics ${spec.key}`,
      'synthetic description',
      'synthetic acceptance criteria',
      'open',
      null,
      true,
      'normal',
      index,
      1,
      ownerId,
      atMinute(index),
      atMinute(index),
      null,
      null,
    ]);
  });
  await insertBatched(pool, 'tasks', taskColumns, taskRows);

  const blockerColumns = [
    'id',
    'workspace_id',
    'project_id',
    'task_id',
    'reason',
    'set_by_id',
    'set_at',
    'cleared_by_id',
    'cleared_at',
  ];
  const blockerRows = [];
  const activeBlockerIds = {};
  specs.forEach((spec, index) => {
    spec.blockers.forEach((blocker, blockerIndex) => {
      const id = uuidFor(`semantics-blocker-${spec.key}`, blockerIndex);
      blockerRows.push([
        id,
        workspaceId,
        projectId,
        taskIds[spec.key],
        `Semantics blocker ${spec.key} ${blockerIndex}`,
        ownerId,
        atMinute(index * 10 + blockerIndex),
        blocker.cleared ? ownerId : null,
        blocker.cleared ? atMinute(index * 10 + blockerIndex + 1) : null,
      ]);
      if (!blocker.cleared) activeBlockerIds[spec.key] = id;
    });
  });
  await insertBatched(pool, 'manual_blockers', blockerColumns, blockerRows);
  await pool.query('ANALYZE tasks');
  await pool.query('ANALYZE manual_blockers');

  const detail = {};
  for (const spec of specs) {
    const task = await getTask(pool, actor, taskIds[spec.key]);
    detail[spec.key] = {
      manualBlockerId: task.manual_blocker?.id ?? null,
      expectedManualBlockerId: activeBlockerIds[spec.key] ?? null,
      match:
        (task.manual_blocker?.id ?? null) ===
        (activeBlockerIds[spec.key] ?? null),
    };
  }

  const ready = await listReadyTasks(pool, actor, {
    project_id: projectId,
    limit: 20,
  });
  const readyIds = ready.tasks.map((task) => task.id).sort();
  const expectedReadyIds = [taskIds.none, taskIds.cleared].sort();
  const readyMatch =
    JSON.stringify(readyIds) === JSON.stringify(expectedReadyIds);
  const readyBlockersCleared = ready.tasks.every(
    (task) => task.manual_blocker === null,
  );

  const listed = await listTasks(pool, actor, {
    project_id: projectId,
    limit: 20,
    trashed: false,
  });
  const listedIds = listed.tasks.map((task) => task.id).sort();
  const expectedListedIds = specs.map((spec) => taskIds[spec.key]).sort();
  const listMatch =
    JSON.stringify(listedIds) === JSON.stringify(expectedListedIds);

  // Claim path: the lateral also serves taskRow(..., FOR UPDATE OF t). Verify
  // that claim/release still honour the same blocker states.
  const claimChecks = {};
  const claimAndRelease = async (key, expectedManualBlockerId) => {
    const task = await getTask(pool, actor, taskIds[key]);
    const claimed = await claimTask(
      pool,
      actor,
      taskIds[key],
      task.version,
      `p73-semantics-claim-${key}`,
      {},
    );
    const released = await releaseTask(
      pool,
      actor,
      taskIds[key],
      claimed.value.version,
      `p73-semantics-release-${key}`,
      { generation: claimed.value.active_claim.generation },
    );
    return {
      claimedLifecycle: claimed.value.lifecycle,
      claimedAssigneeId: claimed.value.assignee_id,
      claimedManualBlockerId: claimed.value.manual_blocker?.id ?? null,
      releasedLifecycle: released.value.lifecycle,
      releasedAssigneeId: released.value.assignee_id,
      releasedActiveClaim: released.value.active_claim,
      match:
        claimed.value.lifecycle === 'in_progress' &&
        claimed.value.assignee_id === actor.principalId &&
        (claimed.value.manual_blocker?.id ?? null) ===
          expectedManualBlockerId &&
        released.value.lifecycle === 'in_progress' &&
        released.value.assignee_id === actor.principalId &&
        released.value.active_claim === null,
    };
  };
  claimChecks.none = await claimAndRelease('none', null);
  claimChecks.cleared = await claimAndRelease('cleared', null);
  const expectBlocked = async (key) => {
    try {
      await claimTask(
        pool,
        actor,
        taskIds[key],
        1,
        `p73-semantics-claim-${key}`,
        {},
      );
      return { match: false, errorCode: null };
    } catch (error) {
      return {
        match: error instanceof DomainError && error.code === 'blocked_manual',
        errorCode: error.code ?? null,
      };
    }
  };
  claimChecks.active = await expectBlocked('active');
  claimChecks.active_and_cleared = await expectBlocked('active_and_cleared');

  const rows = await compareReadyRows(pool, actor, projectId);
  const semanticsMatch =
    Object.values(detail).every((entry) => entry.match) &&
    readyMatch &&
    readyBlockersCleared &&
    listMatch &&
    Object.values(claimChecks).every((entry) => entry.match) &&
    rows.rowsMatch;
  return {
    projectId,
    states: detail,
    claim: claimChecks,
    ready: {
      returnedIds: readyIds,
      expectedIds: expectedReadyIds,
      match: readyMatch,
      manualBlockersCleared: readyBlockersCleared,
      selectionReasons: ready.tasks.map((task) => task.selection_reason),
    },
    taskList: {
      returnedIds: listedIds,
      expectedIds: expectedListedIds,
      match: listMatch,
    },
    rawSelect: {
      productVariant: rows.productVariant,
      rowsMatch: rows.rowsMatch,
      productRowCount: rows.productRows.length,
      legacyRowCount: rows.legacyRows.length,
    },
    semanticsMatch,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const pg = await startPostgres();
let exitCode = 0;
let db;
try {
  const databaseUrl = `postgresql://agent@localhost/postgres?host=${pg.socket}`;
  db = await createDatabase(databaseUrl);
  await runMigrations(db.pool, { appliedBy: 'p7.3-benchmark' });
  const { createHash } = await import('node:crypto');
  const owner = await bootstrapOwner(db.pool, {
    workspaceName: 'P7.3 Benchmark Workspace',
    ownerDisplayName: 'Perf Owner',
  });
  const workspaceId = owner.workspaceId;
  const ownerId = owner.ownerId;
  const agentToken = 'ab_' + 'b'.repeat(43);
  const tokenHash = createHash('sha256').update(agentToken).digest('hex');
  const agent = await createAgentAccount(db.pool, {
    name: 'p73-bench-agent',
    label: 'p73-bench-agent',
    tokenHash,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const project = await db.pool
    .query(
      `insert into projects (workspace_id,name,description,objective,working_rules)
       values ($1,$2,$3,$4,$5) returning id`,
      [
        workspaceId,
        'P7.3 Benchmark',
        'synthetic',
        'synthetic objective',
        'synthetic rules',
      ],
    )
    .then((result) => result.rows[0]);
  await setProjectAccess(db.pool, {
    projectId: project.id,
    principalId: agent.principalId,
    level: 'write',
    pullEnabled: true,
  });

  const pool = instrumentPool(db.pool);
  const actor = {
    principalId: agent.principalId,
    workspaceId,
    proof: { kind: 'api_token', tokenId: agent.tokenId, tokenHash },
  };

  const report = {
    benchmark: 'p7.3-performance',
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: (await import('node:os')).cpus().length,
      loadAverage: (await import('node:os')).loadavg(),
      postgresDataDir: 'temporary private directory',
      postgresSocket: pg.socket,
      externalServices: 'none',
      liveProviders: 'none',
    },
    parameters: args,
    fixture: {},
    readyScale: [],
    contextScale: [],
    ready: null,
    readyConcurrency: null,
    pagination: {},
    context: null,
    contextFreshness: null,
    httpContext: null,
    httpReady: null,
    blockerSemantics: null,
    outbox: {},
    explains: {},
    candidateRewrite: null,
  };

  console.log(`[p7.3] seeded workspace ${workspaceId} project ${project.id}`);

  // --- Tasks, with ready probes at fixed scale checkpoints -----------------
  const checkpoints = [1_000, 2_500, 5_000, 10_000, 20_000].filter(
    (value) => value <= args.tasks,
  );
  if (
    checkpoints.length === 0 ||
    checkpoints[checkpoints.length - 1] !== args.tasks
  ) {
    checkpoints.push(args.tasks);
  }
  const taskIds = new Array(args.tasks);
  let seededTasks = 0;
  let seededBlockers = 0;
  let seededDependencies = 0;
  for (const checkpoint of checkpoints) {
    if (checkpoint <= seededTasks) continue;
    await seedTaskSegment(
      pool,
      workspaceId,
      project.id,
      ownerId,
      agent.principalId,
      taskIds,
      seededTasks,
      checkpoint,
    );
    seededTasks = checkpoint;
    // Keep the blocker and dependency mix proportional to the task scale so the
    // scale checkpoints measure the same data shape as the full fixture.
    const checkpointBlockers = Math.min(
      args.blockers,
      Math.round((checkpoint * args.blockers) / args.tasks),
    );
    const checkpointDependencies = Math.min(
      args.dependencies,
      Math.round((checkpoint * args.dependencies) / args.tasks),
    );
    if (
      checkpointBlockers > seededBlockers ||
      checkpointDependencies > seededDependencies
    ) {
      await seedBlockersAndDependencies(
        pool,
        workspaceId,
        project.id,
        ownerId,
        taskIds,
        seededBlockers,
        checkpointBlockers,
        seededDependencies,
        checkpointDependencies,
      );
      seededBlockers = checkpointBlockers;
      seededDependencies = checkpointDependencies;
    }
    await pool.query('ANALYZE tasks');
    await pool.query('ANALYZE manual_blockers');
    await pool.query('ANALYZE task_dependencies');
    const probe = await measureReady(pool, actor, project.id, {
      limit: 20,
      warmup: 2,
      iterations: 10,
    });
    report.readyScale.push({
      tasks: checkpoint,
      blockers: checkpointBlockers,
      dependencies: checkpointDependencies,
      ready: probe,
    });
    console.log(
      `[p7.3] ready @ ${checkpoint} tasks (${checkpointBlockers} blockers, ${checkpointDependencies} deps): p95 ${probe.latencyMs.p95} ms, queries ${probe.queriesPerCall.mean}`,
    );
  }
  report.fixture.tasks = taskIds.length;

  // --- Questions ----------------------------------------------------------
  await seedQuestions(
    pool,
    workspaceId,
    project.id,
    ownerId,
    agent.principalId,
    taskIds,
    args.questions,
  );
  await pool.query('ANALYZE questions');
  await pool.query('ANALYZE answer_revisions');
  report.fixture.questions = args.questions;

  // --- Handoffs, with context probes at two scales ------------------------
  const handoffCheckpoints = [
    ...new Set([Math.floor(args.handoffs / 2), args.handoffs]),
  ];
  let seededHandoffs = 0;
  for (const checkpoint of handoffCheckpoints) {
    if (checkpoint === 0 || checkpoint <= seededHandoffs) continue;
    await seedHandoffs(
      pool,
      workspaceId,
      project.id,
      agent.principalId,
      taskIds,
      seededHandoffs,
      checkpoint,
    );
    seededHandoffs = checkpoint;
    await pool.query('ANALYZE claims');
    await pool.query('ANALYZE task_progress');
    const probe = await measureContext(pool, actor, project.id, {
      limit: 5,
      warmup: 1,
      iterations: 5,
    });
    report.contextScale.push({ handoffs: checkpoint, context: probe });
    console.log(
      `[p7.3] context @ ${checkpoint} handoffs: p95 ${probe.latencyMs.p95} ms, queries ${probe.queriesPerCall.mean}, bytes ${probe.responseBytes.mean}`,
    );
  }
  report.fixture.handoffs = args.handoffs;

  // Blockers and dependencies were seeded proportionally inside the task
  // checkpoints, so the full fixture is already in place.
  await pool.query('ANALYZE manual_blockers');
  await pool.query('ANALYZE task_dependencies');
  report.fixture.blockers = args.blockers;
  report.fixture.dependencies = args.dependencies;

  // --- Baseline measurements ---------------------------------------------
  report.ready = await measureReady(pool, actor, project.id, {
    limit: 20,
    warmup: args.warmup,
    iterations: args.iterations,
  });
  report.ready.limit50 = (
    await measureReady(pool, actor, project.id, {
      limit: 50,
      warmup: 5,
      iterations: 30,
    })
  ).latencyMs;
  console.log(
    `[p7.3] ready baseline p95 ${report.ready.latencyMs.p95} ms queries ${report.ready.queriesPerCall.mean}`,
  );

  report.readyConcurrency = await measureReadyConcurrency(
    pool,
    actor,
    project.id,
    {
      limit: 20,
      concurrency: args.concurrency,
      rounds: args.concurrencyRounds,
    },
  );
  console.log(
    `[p7.3] ready concurrency ${args.concurrency}x: per-call p95 ${report.readyConcurrency.perCallLatencyMs.p95} ms`,
  );

  report.pagination.readyWalk = await walkReady(pool, actor, project.id, {
    limit: 20,
    maxPages: 25,
    maxItems: 500,
  });
  report.pagination.taskWalk = await walkTaskList(pool, actor, project.id, {
    limit: 50,
    maxPages: 10,
    maxItems: 300,
  });
  console.log(
    `[p7.3] ready walk ${report.pagination.readyWalk.pages} pages/${report.pagination.readyWalk.items} items, dupes ${report.pagination.readyWalk.duplicates}`,
  );

  report.context = await measureContext(pool, actor, project.id, {
    limit: 5,
    warmup: args.contextWarmup,
    iterations: args.contextIterations,
  });
  report.context.limit10 = (
    await measureContext(pool, actor, project.id, {
      limit: 10,
      warmup: 2,
      iterations: 10,
    })
  ).responseBytes;
  report.contextFreshness = await measureContextFreshness(
    pool,
    actor,
    project.id,
    5,
  );
  console.log(
    `[p7.3] context baseline p95 ${report.context.latencyMs.p95} ms queries ${report.context.queriesPerCall.mean} bytes ${report.context.responseBytes.mean}`,
  );

  // --- HTTP context -------------------------------------------------------
  const { buildApp } = await import('../apps/server/dist/app.js');
  const authConfig = {
    sessionSecret: 'p73-benchmark-session-secret-0123456789abcdef',
    cookieSecure: false,
    origin: 'http://127.0.0.1:3000',
    trustedProxies: [],
  };
  const app = buildApp({ logger: false, auth: { pool, config: authConfig } });
  await app.ready();
  report.httpContext = await measureHttpContext(
    app,
    pool,
    agentToken,
    project.id,
    {
      limit: 5,
      warmup: 3,
      iterations: 20,
    },
  );
  console.log(
    `[p7.3] http context ${report.httpContext.status} p95 ${report.httpContext.latencyMs.p95} ms bytes ${report.httpContext.payloadBytes.mean}`,
  );
  report.httpReady = await measureHttpReady(app, pool, agentToken, project.id, {
    limit: 20,
    warmup: 3,
    iterations: 20,
  });
  console.log(
    `[p7.3] http ready ${report.httpReady.status} (unauthenticated ${report.httpReady.unauthenticatedStatus}) p95 ${report.httpReady.latencyMs.p95} ms queries ${report.httpReady.queriesPerCall.mean}`,
  );
  await app.close();

  // --- EXPLAIN plans ------------------------------------------------------
  resetState(pool.state);
  await listReadyTasks(pool, actor, { project_id: project.id, limit: 20 });
  const readySql = pool.state.queries.find((entry) =>
    entry.sql.includes('c.generation IS NULL'),
  );
  if (readySql) {
    report.explains.ready = await explainQuery(
      pool,
      readySql.sql,
      readySql.values,
    );
  }
  resetState(pool.state);
  await getProjectContext(pool, actor, project.id, { limit: 5 });
  const handoffSql = pool.state.queries.find(
    (entry) =>
      entry.sql.includes('task_progress') && entry.sql.includes('handoff'),
  );
  if (handoffSql) {
    report.explains.recentHandoffs = await explainQuery(
      pool,
      handoffSql.sql,
      handoffSql.values,
    );
  }
  report.explains.repeatedAccessLookups = pool.state.queries.filter(
    (entry) =>
      entry.sql.includes('project_access') && entry.sql.includes('FOR SHARE'),
  ).length;

  // --- Outbox -------------------------------------------------------------
  const deliveryGroups = await seedDeliveries(
    pool,
    workspaceId,
    project.id,
    ownerId,
    agent.principalId,
    taskIds,
    [args.deliveries, 300, 300, 300],
  );
  const [mainDeliveries, sweep25, sweep100, sweep250] = deliveryGroups;
  report.fixture.deliveries = args.deliveries;

  // Warm up the outbox path with a throwaway group, then reset it.
  await isolateDeliveries(pool, sweep100);
  await resetDeliveries(pool, sweep100);
  await measureOutbox(pool, sweep100, {
    maxClaim: 100,
    workerCount: 1,
    workerRounds: 5,
    transportDelayMs: 0,
  });
  await resetDeliveries(pool, sweep100);

  await isolateDeliveries(pool, mainDeliveries);
  await resetDeliveries(pool, mainDeliveries);
  report.outbox.sequential = await measureOutbox(pool, mainDeliveries, {
    maxClaim: 100,
    workerCount: 1,
    workerRounds: Math.ceil(args.deliveries / 100) + 5,
    transportDelayMs: 0.05,
  });
  console.log(
    `[p7.3] outbox sequential ${report.outbox.sequential.throughputPerSecond}/s, queries/delivery ${report.outbox.sequential.queriesPerDelivery}`,
  );

  await isolateDeliveries(pool, mainDeliveries);
  await resetDeliveries(pool, mainDeliveries);
  report.outbox.concurrent = await measureOutbox(pool, mainDeliveries, {
    maxClaim: 100,
    workerCount: 4,
    workerRounds: Math.ceil(args.deliveries / 100) + 5,
    transportDelayMs: 0.05,
  });
  console.log(
    `[p7.3] outbox concurrent 4x ${report.outbox.concurrent.throughputPerSecond}/s, duplicates ${report.outbox.concurrent.duplicateSends}`,
  );

  // Claim-size sweep on isolated groups.
  const sweepSpecs = [
    [sweep25, 25],
    [sweep100, 100],
    [sweep250, 250],
  ];
  report.outbox.claimSweep = [];
  for (const [ids, maxClaim] of sweepSpecs) {
    await isolateDeliveries(pool, ids);
    await resetDeliveries(pool, ids);
    const result = await measureOutbox(pool, ids, {
      maxClaim,
      workerCount: 1,
      workerRounds: Math.ceil(ids.length / maxClaim) + 5,
      transportDelayMs: 0.05,
    });
    report.outbox.claimSweep.push(result);
    console.log(
      `[p7.3] outbox maxClaim ${maxClaim}: ${result.throughputPerSecond}/s, queries/delivery ${result.queriesPerDelivery}`,
    );
  }

  // --- Candidate-index experiment ----------------------------------------
  report.indexExperiment = await runIndexExperiment(
    pool,
    actor,
    project.id,
    { limit: 20, warmup: args.warmup, iterations: args.iterations },
    report.ready,
  );

  // --- Manual-blocker semantics across no/active/cleared states ----------
  report.blockerSemantics = await runBlockerSemantics(
    pool,
    workspaceId,
    ownerId,
    agent.principalId,
    actor,
  );
  console.log(
    `[p7.3] blocker semantics match ${report.blockerSemantics.semanticsMatch} (raw rows ${report.blockerSemantics.rawSelect.rowsMatch})`,
  );

  // --- Applied lateral vs reconstructed legacy join ----------------------
  report.candidateRewrite = await runRewriteExperiment(
    pool,
    actor,
    project.id,
    { warmup: args.warmup, iterations: args.iterations },
  );
  console.log(
    `[p7.3] product lateral p95 ${report.candidateRewrite.productLatencyMs.p95} ms vs legacy ${report.candidateRewrite.legacyLatencyMs.p95} ms, rowsMatch ${report.candidateRewrite.rowsMatch}`,
  );

  const { writeFile } = await import('node:fs/promises');
  await writeFile(args.out, JSON.stringify(report, null, 2));
  console.log(`[p7.3] wrote ${args.out}`);
} catch (error) {
  exitCode = 1;
  console.error('[p7.3] benchmark failed:', error);
} finally {
  try {
    await db?.pool.end().catch(() => {});
  } catch {
    // ignore shutdown errors
  }
  try {
    await pg.stop();
  } catch {
    // ignore shutdown errors
  }
  if (process.env.P73_KEEP) {
    console.log(`[p7.3] kept temporary directory: ${pg.dir}`);
  } else {
    await rm(pg.dir, { recursive: true, force: true }).catch(() => {});
  }
}
process.exit(exitCode);
