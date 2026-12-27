import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError, type Actor } from './context.js';
import { captureContextSnapshot } from './context-snapshots.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const generation = '00000000-0000-4000-8000-000000000006';
const progressId = '00000000-0000-4000-8000-000000000007';
const sessionHash = 'a'.repeat(64);

const owner: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface RecordedQuery {
  sql: string;
  params: readonly unknown[];
}

interface State {
  claim: Record<string, unknown> | null;
  decisions: Record<string, unknown>[];
  dependencies: Record<string, unknown>[];
  crossProject: boolean;
  handoffFound: boolean;
  artifacts: Record<string, unknown>[];
  evidence: Record<string, unknown>[];
  policy: Record<string, unknown> | null;
  used: Record<string, unknown>[];
  textRow: Record<string, unknown> | null;
  insertRowCount: number;
  queries: RecordedQuery[];
}

function makeState(overrides: Partial<State> = {}): State {
  return {
    claim: { acknowledged_handoff_id: null },
    decisions: [],
    dependencies: [],
    crossProject: false,
    handoffFound: false,
    artifacts: [],
    evidence: [],
    policy: null,
    used: [{ copies: 0, bytes: '0' }],
    textRow: null,
    insertRowCount: 1,
    queries: [],
    ...overrides,
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function route(state: State, sql: string): QueryResult {
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (sql.startsWith('SELECT acknowledged_handoff_id FROM public.claims'))
    return state.claim === null ? empty : { rows: [state.claim], rowCount: 1 };
  if (sql.startsWith('SELECT id, revision FROM public.decisions'))
    return { rows: state.decisions, rowCount: state.decisions.length };
  if (sql.startsWith('SELECT d.prerequisite_task_id AS prerequisite_task_id'))
    return {
      rows: state.dependencies,
      rowCount: state.dependencies.length,
    };
  if (sql.startsWith('SELECT EXISTS ('))
    return { rows: [{ present: state.crossProject }], rowCount: 1 };
  if (
    sql.includes('FROM public.task_progress') &&
    sql.includes("kind='handoff'")
  )
    return state.handoffFound
      ? { rows: [{ id: progressId }], rowCount: 1 }
      : empty;
  if (sql.startsWith('SELECT id FROM public.task_external_links'))
    return { rows: state.artifacts, rowCount: state.artifacts.length };
  if (sql.startsWith('SELECT id FROM public.task_evidence'))
    return { rows: state.evidence, rowCount: state.evidence.length };
  if (sql.startsWith('SELECT id,mode,revision_version,actor_id,created_at'))
    return state.policy === null
      ? empty
      : { rows: [state.policy], rowCount: 1 };
  if (sql.startsWith('SELECT count(*)::int AS copies,'))
    return { rows: state.used, rowCount: state.used.length };
  if (sql.startsWith('SELECT state, working_rules, acceptance_criteria'))
    return state.textRow === null
      ? empty
      : { rows: [state.textRow], rowCount: 1 };
  if (sql.startsWith('INSERT INTO public.context_snapshots'))
    return { rows: [], rowCount: state.insertRowCount };
  if (sql.startsWith('INSERT INTO public.context_snapshot_texts'))
    return { rows: [], rowCount: state.insertRowCount };
  throw new Error(`Unrouted context-snapshot SQL: ${sql}`);
}

function client(state: State): PoolClient {
  return {
    query: async (sql: string, params?: readonly unknown[]) => {
      const normalized = normalize(sql);
      state.queries.push({ sql: normalized, params: params ?? [] });
      return route(state, normalized);
    },
  } as unknown as PoolClient;
}

function scope() {
  return {
    projectId,
    projectVersion: 4,
    taskId,
    taskVersion: 7,
    generation,
    workingRules: 'Ship it.',
    acceptanceCriteria: 'Tests pass.',
  };
}

function appended(state: State): RecordedQuery | undefined {
  return state.queries.find((query) =>
    query.sql.startsWith('INSERT INTO public.context_snapshots'),
  );
}

function appendedText(state: State): RecordedQuery | undefined {
  return state.queries.find((query) =>
    query.sql.startsWith('INSERT INTO public.context_snapshot_texts'),
  );
}

function metadataOf(query: RecordedQuery) {
  return JSON.parse(String(query.params[8])) as Record<string, unknown>;
}

describe('captureContextSnapshot', () => {
  it('appends exactly one scoped record whose author and time come from the claim row', async () => {
    const state = makeState();
    await captureContextSnapshot(client(state), owner, scope());

    const appends = state.queries.filter((query) =>
      query.sql.startsWith('INSERT INTO public.context_snapshots'),
    );
    expect(appends).toHaveLength(1);
    const insert = appends[0]!;
    // Author and captured_at are selected from the scoped claim row, so
    // PostgreSQL keeps the exact claim timestamp instead of a JS Date.
    expect(insert.sql).toContain('FROM public.claims c');
    expect(insert.sql).toContain('c.principal_id');
    expect(insert.sql).toContain('c.acquired_at');
    expect(insert.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      1,
      ownerId,
      4,
      7,
      expect.any(String),
    ]);
  });

  it('binds the claim read to the exact workspace, project, task, generation and claimant', async () => {
    const state = makeState();
    await captureContextSnapshot(client(state), owner, scope());

    const read = state.queries.find((query) =>
      query.sql.startsWith('SELECT acknowledged_handoff_id FROM public.claims'),
    );
    expect(read?.sql).toContain('workspace_id=$1 AND project_id=$2');
    expect(read?.sql).toContain('task_id=$3');
    expect(read?.sql).toContain('generation=$4 AND principal_id=$5');
    expect(read?.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      ownerId,
    ]);
  });

  it('keeps at most the fixed section limit and marks the truncated section', async () => {
    const state = makeState({
      decisions: Array.from({ length: 26 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        revision: 1,
      })),
    });
    await captureContextSnapshot(client(state), owner, scope());

    const metadata = metadataOf(appended(state)!);
    expect(metadata.decisions).toHaveLength(25);
    expect(metadata.truncated_sections).toEqual(['decisions']);
    expect(metadata.missing_sections).toEqual([]);
  });

  it('retains the acknowledged handoff id when it resolves and marks it missing otherwise', async () => {
    const missing = makeState({
      claim: { acknowledged_handoff_id: progressId },
      handoffFound: false,
    });
    await captureContextSnapshot(client(missing), owner, scope());
    expect(metadataOf(appended(missing)!).missing_sections).toEqual([
      'handoffs',
    ]);

    const present = makeState({
      claim: { acknowledged_handoff_id: progressId },
      handoffFound: true,
    });
    await captureContextSnapshot(client(present), owner, scope());
    const metadata = metadataOf(appended(present)!);
    expect(metadata.handoffs).toEqual([{ progress_id: progressId }]);
    expect(metadata.missing_sections).toEqual([]);
  });

  it('retains only a boolean cross-project marker, never a count or peer id', async () => {
    const state = makeState({ crossProject: true });
    await captureContextSnapshot(client(state), owner, scope());
    const metadata = metadataOf(appended(state)!);
    expect(metadata.redacted_cross_project).toBe(true);
    expect(JSON.stringify(metadata)).not.toContain(projectId);
    expect(JSON.stringify(metadata)).not.toContain(ownerId);
  });

  it('rolls the claim back when the scoped claim row is absent', async () => {
    const state = makeState({ claim: null });
    await expect(
      captureContextSnapshot(client(state), owner, scope()),
    ).rejects.toBeInstanceOf(DomainError);
    expect(appended(state)).toBeUndefined();
  });

  it('rolls the claim back when the append is not exactly one row', async () => {
    const state = makeState({ insertRowCount: 0 });
    await expect(
      captureContextSnapshot(client(state), owner, scope()),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it('captures empty sections with no marker when nothing is in scope', async () => {
    const state = makeState();
    await captureContextSnapshot(client(state), owner, scope());
    expect(metadataOf(appended(state)!)).toEqual({
      decisions: [],
      dependencies: [],
      handoffs: [],
      artifacts: [],
      evidence: [],
      redacted_cross_project: false,
      truncated_sections: [],
      missing_sections: [],
    });
  });

  it('never retains text while the policy is disabled', async () => {
    const state = makeState({ policy: null });
    await captureContextSnapshot(client(state), owner, scope());
    expect(appended(state)).toBeDefined();
    expect(appendedText(state)).toBeUndefined();
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('SELECT count(*)::int AS copies,'),
      ),
    ).toBe(false);
  });

  it('retains the exact authored text and its real byte counts when enabled', async () => {
    const state = makeState({
      policy: { mode: 'enabled' },
    });
    await captureContextSnapshot(client(state), owner, scope());
    const insert = appendedText(state)!;
    expect(insert.sql).toContain("'captured', $5, $6, $7, $8, c.acquired_at");
    expect(insert.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      'Ship it.',
      'Tests pass.',
      8,
      11,
      ownerId,
    ]);
  });

  it('records an explicit capacity marker instead of a partial copy', async () => {
    const state = makeState({
      policy: { mode: 'enabled' },
      used: [{ copies: 256, bytes: '100' }],
    });
    await captureContextSnapshot(client(state), owner, scope());
    const insert = appendedText(state)!;
    expect(insert.sql).toContain("'capacity', c.acquired_at");
    expect(insert.sql).not.toContain('working_rules');
    expect(insert.params).toEqual([
      workspaceId,
      projectId,
      taskId,
      generation,
      ownerId,
    ]);
  });

  it('marks capacity when the single pair would exceed its byte bound', async () => {
    const state = makeState({ policy: { mode: 'enabled' } });
    await captureContextSnapshot(client(state), owner, {
      ...scope(),
      workingRules: 'x'.repeat(160_001),
      acceptanceCriteria: '',
    });
    expect(appendedText(state)!.sql).toContain("'capacity', c.acquired_at");
  });
});
