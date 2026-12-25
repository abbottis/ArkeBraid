import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  type TaskEvidenceCreate,
  type TaskEvidenceVerificationCreate,
  type TaskSubmissionCreate,
} from '@arkebraid/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import {
  listProjectEvidenceForContext,
  listTaskEvidence,
  listTaskSubmissions,
  observeEvidence,
  recordEvidence,
  recordSubmission,
  verifyEvidence,
} from './evidence.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const otherId = '00000000-0000-4000-8000-000000000099';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const artifactId = '00000000-0000-4000-8000-000000000030';
const otherArtifactId = '00000000-0000-4000-8000-000000000031';
const evidenceId = '00000000-0000-4000-8000-000000000010';
const submissionId = '00000000-0000-4000-8000-000000000011';
const progressId = '00000000-0000-4000-8000-000000000007';
const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const tokenId = '00000000-0000-4000-8000-000000000020';
const instant = '2026-12-16T00:00:00.000Z';
const repoUrl = 'https://github.com/abbottis/ArkeBraid';

function sha(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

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

const agent: Actor = {
  workspaceId,
  principalId: ownerId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

interface RecordedQuery {
  sql: string;
  params: readonly unknown[];
}

interface EvidenceState {
  principalKind: 'human' | 'agent';
  memberRole: 'owner' | 'member';
  credentialValid: boolean;
  proofValid: boolean;
  project: Record<string, unknown>;
  projectAccess: {
    level: string;
    role: string | null;
    pull_enabled: boolean;
    preset: string | null;
  } | null;
  task: Record<string, unknown>;
  references: Record<string, unknown>[];
  progressIds: string[];
  submissions: Record<string, unknown>[];
  evidence: Record<string, unknown>[];
  idempotency: Map<
    string,
    {
      request_hash: string;
      response: unknown;
      project_id: string | null;
      resource_id: string;
      response_status: number;
    }
  >;
  queries: RecordedQuery[];
}

function makeProjectRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'ArkeBraid',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: repoUrl,
    repo_default_branch: 'main',
    repo_monorepo_dir: null,
    status: 'active',
    readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    version: 1,
    created_at: instant,
    updated_at: instant,
    ...overrides,
  };
}

function makeTaskRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: taskId,
    workspace_id: workspaceId,
    project_id: projectId,
    number: 7,
    title: 'Fixture task',
    description: '',
    acceptance_criteria: 'It works',
    lifecycle: 'open',
    assignee_id: null,
    pull_enabled: false,
    priority: 'normal',
    position: 7,
    parent_id: null,
    origin_idea_id: null,
    due_date: null,
    version: 5,
    created_by_id: ownerId,
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    cursor_created_at: instant,
    assignee_name: null,
    assignee_kind: null,
    claim_generation: null,
    claim_principal_id: null,
    claim_acquired_at: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    claim_last_progress_at: null,
    project_status: 'active',
    project_readiness_policy: {
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    },
    completion_id: null,
    completion_generation: null,
    completion_author_id: null,
    completion_result: null,
    completion_created_at: null,
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    external_link_count: 0,
    manual_blocker_id: null,
    manual_blocker_reason: null,
    manual_blocker_author_id: null,
    manual_blocker_set_at: null,
    child_count: 0,
    open_child_count: 0,
    labels: [],
    ...overrides,
  };
}

function makeReferenceRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: artifactId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '7',
    url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    revision: null,
    commit: null,
    progress_id: null,
    cached_state: null,
    ...overrides,
  };
}

function makeSubmissionRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: submissionId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    task_version: 5,
    submitter_id: otherId,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '5',
    criterion_digest: sha('It works'),
    criterion_text: 'It works',
    criteria_missing: false,
    result: 'done',
    restored: false,
    source_author_id: null,
    source_created_at: null,
    created_at: instant,
    ...overrides,
  };
}

function makeEvidenceRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: evidenceId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    provenance: 'self_report',
    artifact_id: artifactId,
    author_id: ownerId,
    subject_id: null,
    evidence_id: null,
    submission_id: submissionId,
    progress_id: null,
    task_version: 5,
    artifact_provider: 'github',
    artifact_kind: 'pull_request',
    artifact_repo_owner: 'abbottis',
    artifact_repo_name: 'ArkeBraid',
    artifact_external_ref: '7',
    artifact_url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    artifact_revision: null,
    artifact_commit: null,
    artifact_observed_commit: null,
    artifact_observed_state: null,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '5',
    criterion_digest: sha('It works'),
    criterion_text: 'It works',
    criteria_missing: false,
    verdict: 'satisfied',
    restored: false,
    source_provenance: null,
    source_author_id: null,
    source_subject_id: null,
    source_artifact_id: null,
    source_created_at: null,
    created_at: instant,
    ...overrides,
  };
}

function seedState(): EvidenceState {
  return {
    principalKind: 'human',
    memberRole: 'owner',
    credentialValid: true,
    proofValid: true,
    project: makeProjectRow(),
    projectAccess: null,
    task: makeTaskRow(),
    references: [makeReferenceRow()],
    progressIds: [],
    submissions: [],
    evidence: [],
    idempotency: new Map(),
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function findScoped(
  rows: Record<string, unknown>[],
  params: readonly unknown[],
  index: number,
): Record<string, unknown> | undefined {
  return rows.find(
    (row) =>
      row.id === params[index] &&
      row.task_id === params[2] &&
      row.workspace_id === params[0] &&
      row.project_id === params[1],
  );
}

function route(
  state: EvidenceState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push({ sql, params });
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET ')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('WITH expired AS')) return empty;

  if (
    sql ===
    'SELECT project_id FROM public.tasks WHERE workspace_id=$1 AND id=$2'
  )
    return { rows: [{ project_id: projectId }], rowCount: 1 };

  if (sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s'))
    return state.proofValid ? { rows: [{ id: ownerId }], rowCount: 1 } : empty;

  if (sql.includes('FROM public.auth_accounts'))
    return state.credentialValid
      ? { rows: [{ id: ownerId }], rowCount: 1 }
      : empty;

  if (sql.includes('SELECT kind, status FROM public.principals'))
    return {
      rows: [{ kind: state.principalKind, status: 'active' }],
      rowCount: 1,
    };

  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: state.memberRole }], rowCount: 1 };

  if (sql.includes('FROM public.sessions WHERE session_hash = $1'))
    return state.proofValid
      ? { rows: [{ session_hash: sessionHash }], rowCount: 1 }
      : empty;

  if (sql.includes('FROM public.projects AS p'))
    return { rows: [state.project], rowCount: 1 };

  if (sql.includes('FROM public.project_access'))
    return state.projectAccess === null
      ? empty
      : { rows: [state.projectAccess], rowCount: 1 };

  if (sql.includes('FROM public.tasks AS t'))
    return { rows: [state.task], rowCount: 1 };

  if (
    sql.includes('DELETE FROM public.idempotency_records WHERE principal_id=$1')
  )
    return empty;

  if (
    sql.includes('FROM public.idempotency_records') &&
    sql.includes('FOR UPDATE')
  ) {
    const stored = state.idempotency.get(
      `${params[1]}:${params[2]}:${params[3]}`,
    );
    return stored === undefined
      ? empty
      : { rows: [stored as unknown as Record<string, unknown>], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.idempotency_records')) {
    const [
      ,
      principalId,
      operation,
      keyHash,
      requestHash,
      storedProjectId,
      resourceId,
      responseStatus,
      response,
    ] = params;
    state.idempotency.set(`${principalId}:${operation}:${keyHash}`, {
      request_hash: String(requestHash),
      response: JSON.parse(String(response)),
      project_id: (storedProjectId as string | null) ?? null,
      resource_id: String(resourceId),
      response_status: Number(responseStatus),
    });
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('SELECT id FROM public.task_progress')) {
    const found = state.progressIds.includes(String(params[3]));
    return found ? { rows: [{ id: params[3] }], rowCount: 1 } : empty;
  }

  if (sql.includes('FROM public.task_external_links')) {
    const found = findScoped(state.references, params, 3);
    return found === undefined ? empty : { rows: [found], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.task_submissions') &&
    sql.includes('ORDER BY')
  ) {
    return {
      rows: [...state.submissions]
        .sort((a, b) =>
          String(b.created_at).localeCompare(String(a.created_at)),
        )
        .slice(0, 100),
      rowCount: state.submissions.length,
    };
  }

  if (sql.includes('FROM public.task_submissions')) {
    const found = findScoped(state.submissions, params, 3);
    return found === undefined ? empty : { rows: [found], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.task_evidence') &&
    sql.includes("provenance in ('self_report','external_observation')")
  ) {
    const found = state.evidence.find(
      (row) =>
        row.id === params[3] &&
        row.task_id === params[2] &&
        row.workspace_id === params[0] &&
        row.project_id === params[1] &&
        row.submission_id === params[4] &&
        row.provenance !== 'verified' &&
        row.restored === false,
    );
    return found === undefined ? empty : { rows: [found], rowCount: 1 };
  }

  if (sql.includes('AS cursor_at')) {
    const hasCursor = params.length >= 5;
    const limit = Number(params[hasCursor ? 4 : 2]);
    const ordered = [...state.evidence]
      .sort(
        (a, b) =>
          String(b.created_at).localeCompare(String(a.created_at)) ||
          String(b.id).localeCompare(String(a.id)),
      )
      .map((row): Record<string, unknown> => ({
        ...row,
        task_number: 7,
        task_title: 'Wire the release checklist',
        cursor_at: String(row.created_at).replace('Z', '000Z'),
      }))
      .filter(
        (row) =>
          !hasCursor ||
          String(row.cursor_at) < String(params[2]) ||
          (String(row.cursor_at) === String(params[2]) &&
            String(row.id) < String(params[3])),
      );
    return {
      rows: ordered.slice(0, limit),
      rowCount: ordered.length,
    };
  }

  if (sql.includes('FROM public.task_evidence') && sql.includes('ORDER BY')) {
    const limit = Number(params[3]);
    return {
      rows: [...state.evidence]
        .sort((a, b) =>
          String(b.created_at).localeCompare(String(a.created_at)),
        )
        .slice(0, limit),
      rowCount: state.evidence.length,
    };
  }

  if (sql.includes('INSERT INTO public.task_submissions')) {
    const row = makeSubmissionRow({
      id: '00000000-0000-4000-8000-000000000101',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      task_version: params[3],
      submitter_id: params[4],
      criterion_ref: params[5],
      criterion_version: params[6],
      criterion_digest: params[7],
      criterion_text: params[8],
      criteria_missing: params[9],
      result: params[10],
    });
    state.submissions = [...state.submissions, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes("'external_observation'")) {
    const row = makeEvidenceRow({
      id: '00000000-0000-4000-8000-000000000104',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      provenance: 'external_observation',
      artifact_id: params[3],
      author_id: params[4],
      subject_id: null,
      evidence_id: null,
      submission_id: null,
      progress_id: null,
      task_version: params[5],
      artifact_provider: params[6],
      artifact_kind: params[7],
      artifact_repo_owner: params[8],
      artifact_repo_name: params[9],
      artifact_external_ref: params[10],
      artifact_url: params[11],
      artifact_revision: params[12],
      artifact_commit: params[13],
      artifact_observed_commit: params[14],
      artifact_observed_state: params[15],
      criterion_ref: null,
      criterion_version: null,
      criterion_digest: null,
      criterion_text: null,
      criteria_missing: null,
      verdict: 'unknown',
    });
    state.evidence = [...state.evidence, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes("'self_report'")) {
    const row = makeEvidenceRow({
      id: '00000000-0000-4000-8000-000000000102',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      artifact_id: params[3],
      author_id: params[4],
      submission_id: params[5],
      progress_id: params[6],
      task_version: params[7],
      artifact_provider: params[8],
      artifact_kind: params[9],
      artifact_repo_owner: params[10],
      artifact_repo_name: params[11],
      artifact_external_ref: params[12],
      artifact_url: params[13],
      artifact_revision: params[14],
      artifact_commit: params[15],
      artifact_observed_commit: params[16],
      artifact_observed_state: params[17],
      criterion_ref: params[18],
      criterion_version: params[19],
      criterion_digest: params[20],
      criterion_text: params[21],
      criteria_missing: params[22],
      verdict: params[23],
    });
    state.evidence = [...state.evidence, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes("'verified'")) {
    const row = makeEvidenceRow({
      id: '00000000-0000-4000-8000-000000000103',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      provenance: 'verified',
      artifact_id: null,
      author_id: params[3],
      subject_id: params[4],
      evidence_id: params[5],
      submission_id: params[6],
      task_version: params[7],
      artifact_provider: null,
      artifact_kind: null,
      artifact_repo_owner: null,
      artifact_repo_name: null,
      artifact_external_ref: null,
      artifact_url: null,
      artifact_revision: null,
      artifact_commit: null,
      artifact_observed_commit: null,
      artifact_observed_state: null,
      criterion_ref: params[8],
      criterion_version: params[9],
      criterion_digest: params[10],
      criterion_text: params[11],
      criteria_missing: params[12],
      verdict: params[13],
    });
    state.evidence = [...state.evidence, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.activity_log'))
    return { rows: [], rowCount: 1 };

  throw new Error(`Unrouted evidence SQL: ${sql}`);
}

class FakeEvidenceClient {
  constructor(private readonly state: EvidenceState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function evidencePool(state: EvidenceState): Pool {
  return {
    connect: async () => new FakeEvidenceClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

const submissionCreate: TaskSubmissionCreate = { result: 'done' };

const evidenceCreate: TaskEvidenceCreate = {
  artifact_id: artifactId,
  progress_id: null,
  submission_id: null,
  verdict: 'satisfied',
};

const verification: TaskEvidenceVerificationCreate = {
  evidence_id: evidenceId,
  submission_id: submissionId,
  verdict: 'satisfied',
};

function seedMaintainer(state: EvidenceState): void {
  state.memberRole = 'member';
  state.projectAccess = {
    level: 'write',
    role: 'maintainer',
    pull_enabled: false,
    preset: null,
  };
}

describe('recordSubmission', () => {
  it('snapshots the actual task version, authoritative criteria and submitter', async () => {
    const state = seedState();
    const result = await recordSubmission(
      evidencePool(state),
      owner,
      taskId,
      'submission-1',
      submissionCreate,
    );

    expect(result.replayed).toBe(false);
    expect(result.value).toMatchObject({
      task_id: taskId,
      task_version: 5,
      submitter_id: ownerId,
      criterion_ref: 'acceptance_criteria',
      criterion_version: '5',
      criterion_digest: sha('It works'),
      criterion_text: 'It works',
      criteria_missing: false,
      result: 'done',
    });
    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_submissions'),
    );
    expect(insert?.params[3]).toBe(5);
    expect(insert?.params[4]).toBe(ownerId);
    expect(insert?.params[5]).toBe('acceptance_criteria');
    expect(insert?.params[6]).toBe('5');
    expect(insert?.params[7]).toBe(sha('It works'));
    expect(insert?.params[8]).toBe('It works');
    expect(insert?.params[9]).toBe(false);
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.tasks'),
      ),
    ).toBe(false);
  });

  it('marks an empty criteria body explicitly missing rather than dropping it', async () => {
    const state = seedState();
    state.task = makeTaskRow({ acceptance_criteria: '   ', version: 5 });
    const result = await recordSubmission(
      evidencePool(state),
      owner,
      taskId,
      'submission-missing',
      submissionCreate,
    );

    expect(result.value.criteria_missing).toBe(true);
    expect(result.value.criterion_text).toBe('   ');
    expect(result.value.criterion_digest).toBe(sha('   '));
  });

  it('replays the same idempotency key without a second submission', async () => {
    const state = seedState();
    const first = await recordSubmission(
      evidencePool(state),
      owner,
      taskId,
      'submission-1',
      submissionCreate,
    );
    const second = await recordSubmission(
      evidencePool(state),
      owner,
      taskId,
      'submission-1',
      submissionCreate,
    );

    expect(second.replayed).toBe(true);
    expect(second.value.id).toBe(first.value.id);
    expect(state.submissions).toHaveLength(1);
  });
});

describe('recordEvidence', () => {
  it('refuses a fresh local report against a restored submission', async () => {
    const state = seedState();
    state.references = [makeReferenceRow()];
    state.submissions = [makeSubmissionRow({ restored: true })];
    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-1', {
        ...evidenceCreate,
        submission_id: submissionId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      state.queries.some((insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence'),
      ),
    ).toBe(false);
  });

  it('resolves the scoped reference and snapshots its canonical identity', async () => {
    const state = seedState();
    state.references = [
      makeReferenceRow({ cached_state: 'merged', commit: 'abcdef1' }),
    ];
    state.submissions = [makeSubmissionRow()];
    const result = await recordEvidence(
      evidencePool(state),
      owner,
      taskId,
      'evidence-1',
      { ...evidenceCreate, submission_id: submissionId },
    );

    expect(result.value).toMatchObject({
      task_id: taskId,
      provenance: 'self_report',
      artifact_id: artifactId,
      author_id: ownerId,
      submission_id: submissionId,
      task_version: 5,
      verdict: 'satisfied',
      artifact: {
        provider: 'github',
        kind: 'pull_request',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '7',
        url: 'https://github.com/abbottis/ArkeBraid/pull/7',
        commit: 'abcdef1',
        observed_state: null,
      },
    });
  });

  it('never accepts reporter-supplied source fields', async () => {
    const state = seedState();
    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-forged', {
        ...evidenceCreate,
        artifact: {
          provider: 'github',
          kind: 'pull_request',
          repo_owner: 'attacker',
          repo_name: 'fake',
          external_ref: '1',
          url: 'https://github.com/attacker/fake/pull/1',
          revision: null,
          commit: null,
          observed_state: null,
        },
      } as unknown as TaskEvidenceCreate),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(state.evidence).toHaveLength(0);
  });

  it('rejects an unknown artifact id', async () => {
    const state = seedState();
    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-missing', {
        ...evidenceCreate,
        artifact_id: otherArtifactId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('never imports cached provider state as a local observation', async () => {
    const state = seedState();
    state.references = [makeReferenceRow({ cached_state: 'closed' })];
    const result = await recordEvidence(
      evidencePool(state),
      owner,
      taskId,
      'evidence-cache',
      evidenceCreate,
    );
    expect(result.value.artifact?.observed_state).toBeNull();
  });

  it('rejects a submission or progress on another task', async () => {
    const state = seedState();
    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-2', {
        ...evidenceCreate,
        submission_id: submissionId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });

    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-3', {
        ...evidenceCreate,
        progress_id: progressId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects an incompatible pre-existing artifact/progress binding', async () => {
    const state = seedState();
    state.references = [makeReferenceRow({ progress_id: otherId })];
    state.progressIds = [progressId];
    await expect(
      recordEvidence(evidencePool(state), owner, taskId, 'evidence-bind', {
        ...evidenceCreate,
        progress_id: progressId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('adopts an immutable submission criterion over the current task criteria', async () => {
    const state = seedState();
    state.task = makeTaskRow({ acceptance_criteria: 'First criteria' });
    const first = await recordSubmission(
      evidencePool(state),
      owner,
      taskId,
      'submission-a',
      submissionCreate,
    );
    state.task = makeTaskRow({
      acceptance_criteria: 'Second criteria',
      version: 6,
    });

    const linked = await recordEvidence(
      evidencePool(state),
      owner,
      taskId,
      'evidence-linked',
      { ...evidenceCreate, submission_id: first.value.id },
    );
    const standalone = await recordEvidence(
      evidencePool(state),
      owner,
      taskId,
      'evidence-standalone',
      evidenceCreate,
    );

    expect(linked.value.criterion_text).toBe('First criteria');
    expect(linked.value.criterion_version).toBe('5');
    expect(linked.value.task_version).toBe(5);
    expect(standalone.value.criterion_text).toBe('Second criteria');
    expect(standalone.value.criterion_version).toBe('6');
    expect(standalone.value.task_version).toBe(6);
  });

  it('preserves contradictory observations without deduplication', async () => {
    const state = seedState();
    await recordEvidence(evidencePool(state), owner, taskId, 'evidence-4', {
      ...evidenceCreate,
      verdict: 'satisfied',
    });
    await recordEvidence(evidencePool(state), owner, taskId, 'evidence-5', {
      ...evidenceCreate,
      verdict: 'not_satisfied',
    });

    expect(state.evidence).toHaveLength(2);
    expect(state.evidence.map((row) => row.verdict)).toEqual([
      'satisfied',
      'not_satisfied',
    ]);
  });
});

describe('verifyEvidence', () => {
  it('refuses to verify a restored submission', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow({ restored: true })];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(evidencePool(state), owner, taskId, 'verify-1', {
        ...verification,
        submission_id: submissionId,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(
      state.queries.some((insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence'),
      ),
    ).toBe(false);
  });

  it('lets a workspace owner bind evidence and another principal submission', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    const result = await verifyEvidence(
      evidencePool(state),
      owner,
      taskId,
      'verify-1',
      verification,
    );

    expect(result.value).toMatchObject({
      provenance: 'verified',
      artifact_id: null,
      author_id: ownerId,
      subject_id: otherId,
      evidence_id: evidenceId,
      submission_id: submissionId,
      task_version: 5,
      criterion_ref: 'acceptance_criteria',
      criterion_version: '5',
      criterion_digest: sha('It works'),
      criterion_text: 'It works',
      criteria_missing: false,
    });
    expect(
      state.queries.some(
        (query) =>
          query.sql.includes('INSERT INTO public.activity_log') &&
          query.params[2] === 'task_evidence_verified',
      ),
    ).toBe(true);
  });

  it('lets a project maintainer verify', async () => {
    const state = seedState();
    seedMaintainer(state);
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    const result = await verifyEvidence(
      evidencePool(state),
      owner,
      taskId,
      'verify-2',
      verification,
    );

    expect(result.value.provenance).toBe('verified');
  });

  it('rejects a member who is not a project maintainer', async () => {
    const state = seedState();
    state.memberRole = 'member';
    state.projectAccess = {
      level: 'write',
      role: 'contributor',
      pull_enabled: false,
      preset: null,
    };
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-3',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rejects an agent credential even with write access', async () => {
    const state = seedState();
    state.principalKind = 'agent';
    state.memberRole = 'member';
    state.projectAccess = {
      level: 'write',
      role: null,
      pull_enabled: false,
      preset: 'worker',
    };
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        agent,
        taskId,
        'verify-4',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rejects self-verification of the verifier submission', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow({ submitter_id: ownerId })];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-5',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rejects a submission-linked evidence row bound to a different submission', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow()];
    state.evidence = [
      makeEvidenceRow({
        submission_id: '00000000-0000-4000-8000-0000000000aa',
      }),
    ];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-6',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects an evidence row whose criterion does not match the submission', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow()];
    state.evidence = [
      makeEvidenceRow({ criterion_version: '4', criterion_text: 'Old' }),
    ];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-7',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects evidence or a submission on another task', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow({ task_id: otherId })];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-8',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });

    const state2 = seedState();
    state2.submissions = [makeSubmissionRow()];
    state2.evidence = [makeEvidenceRow({ task_id: otherId })];
    await expect(
      verifyEvidence(
        evidencePool(state2),
        owner,
        taskId,
        'verify-9',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rechecks the role predicate before replaying a stored attestation', async () => {
    const state = seedState();
    seedMaintainer(state);
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await verifyEvidence(
      evidencePool(state),
      owner,
      taskId,
      'verify-10',
      verification,
    );

    state.projectAccess = {
      level: 'write',
      role: 'contributor',
      pull_enabled: false,
      preset: null,
    };
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-10',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses to verify against an archived project', async () => {
    const state = seedState();
    state.project = makeProjectRow({ status: 'archived' });
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(evidencePool(state), owner, taskId, 'verify-12', {
        ...verification,
        submission_id: submissionId,
      }),
    ).rejects.toMatchObject({ code: 'project_archived' });
    expect(
      state.queries.some((insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence'),
      ),
    ).toBe(false);
  });

  it('refuses to verify against a trashed task', async () => {
    const state = seedState();
    state.task = makeTaskRow({ trashed_at: instant });
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(evidencePool(state), owner, taskId, 'verify-13', {
        ...verification,
        submission_id: submissionId,
      }),
    ).rejects.toMatchObject({ code: 'task_trashed' });
    expect(
      state.queries.some((insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence'),
      ),
    ).toBe(false);
  });

  it('rejects an unauthenticated session', async () => {
    const state = seedState();
    state.proofValid = false;
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-11',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('list queries', () => {
  it('lists evidence and submissions for the task', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow()];
    state.evidence = [makeEvidenceRow()];
    const evidenceList = await listTaskEvidence(
      evidencePool(state),
      owner,
      taskId,
    );
    const submissionList = await listTaskSubmissions(
      evidencePool(state),
      owner,
      taskId,
    );

    expect(evidenceList.evidence).toHaveLength(1);
    expect(evidenceList.evidence[0]?.id).toBe(evidenceId);
    expect(submissionList.submissions).toHaveLength(1);
    expect(submissionList.submissions[0]?.id).toBe(submissionId);
  });

  it('projects the read-only restored flag on both DTOs', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow({ restored: true })];
    state.evidence = [makeEvidenceRow({ restored: true })];
    const evidenceList = await listTaskEvidence(
      evidencePool(state),
      owner,
      taskId,
    );
    const submissionList = await listTaskSubmissions(
      evidencePool(state),
      owner,
      taskId,
    );

    // A restored row is historical and must never be offered as the subject of
    // a new local verification.
    expect(evidenceList.evidence[0]?.restored).toBe(true);
    expect(submissionList.submissions[0]?.restored).toBe(true);
  });
});

describe('observeEvidence', () => {
  const providerCommit = '0123456789abcdef0123456789abcdef01234567';
  const okFetch =
    (body: unknown): typeof fetch =>
    async () =>
      ({
        ok: true,
        json: async () => body,
      }) as unknown as Response;

  it('records a bounded server-attributed observation for a scoped GitHub PR', async () => {
    const state = seedState();
    const result = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-1',
      { reference_id: artifactId },
      {
        fetchFn: okFetch({
          state: 'open',
          merged: false,
          number: 7,
          head: { sha: providerCommit },
        }),
      },
    );

    expect(result.value.provenance).toBe('external_observation');
    expect(result.value.artifact?.observed_state).toBe('open');
    expect(result.value.artifact?.repo_owner).toBe('abbottis');
    expect(result.value.criterion_ref).toBeNull();
    expect(result.value.verdict).toBe('unknown');
    expect(result.value.author_id).toBe(ownerId);
    // The provider-grounded revision is retained separately from the authored
    // reference metadata, which stays exactly as stored.
    expect(result.value.artifact?.observed_commit).toBe(providerCommit);
    expect(result.value.artifact?.commit).toBeNull();
  });

  it('keeps an unavailable provider revision unknown instead of copying the authored one', async () => {
    const state = seedState();
    state.references = [
      makeReferenceRow({ commit: 'fedcba9876543210fedcba9876543210fedcba98' }),
    ];
    const result = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-1b',
      { reference_id: artifactId },
      { fetchFn: okFetch({ state: 'open', merged: false }) },
    );

    expect(result.value.artifact?.observed_commit).toBeNull();
    expect(result.value.artifact?.commit).toBe(
      'fedcba9876543210fedcba9876543210fedcba98',
    );
  });

  it('ignores imported cached state and keeps it out of the snapshot', async () => {
    const state = seedState();
    state.references = [
      makeReferenceRow({ cached_state: 'merged', cached_synced_at: instant }),
    ];
    const result = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-2',
      { reference_id: artifactId },
      { fetchFn: okFetch({ state: 'open', merged: false }) },
    );

    expect(result.value.artifact?.observed_state).toBe('open');
  });

  it('refuses an unsupported provider or kind', async () => {
    const state = seedState();
    state.references = [makeReferenceRow({ provider: 'https' })];
    await expect(
      observeEvidence(evidencePool(state), owner, taskId, 'observe-3', {
        reference_id: artifactId,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses an unknown scoped reference', async () => {
    const state = seedState();
    await expect(
      observeEvidence(evidencePool(state), owner, taskId, 'observe-4', {
        reference_id: otherArtifactId,
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('fails closed when the provider read is unavailable', async () => {
    const state = seedState();
    const failing: typeof fetch = async () => {
      throw new Error('network down');
    };
    await expect(
      observeEvidence(
        evidencePool(state),
        owner,
        taskId,
        'observe-5',
        { reference_id: artifactId },
        { fetchFn: failing },
      ),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });

  it('replays the stored observation for the same key', async () => {
    const state = seedState();
    const first = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-6',
      { reference_id: artifactId },
      { fetchFn: okFetch({ state: 'open', merged: false }) },
    );
    const replay = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-6',
      { reference_id: artifactId },
      { fetchFn: okFetch({ state: 'merged', merged: true }) },
    );

    expect(replay.replayed).toBe(true);
    expect(replay.value.id).toBe(first.value.id);
    expect(replay.value.artifact?.observed_state).toBe('open');
  });

  it('replays an accepted observation without contacting the provider', async () => {
    const state = seedState();
    const first = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-7',
      { reference_id: artifactId },
      { fetchFn: okFetch({ state: 'open', merged: false }) },
    );
    let calls = 0;
    const unavailable: typeof fetch = async () => {
      calls += 1;
      throw new Error('provider unavailable');
    };
    const replay = await observeEvidence(
      evidencePool(state),
      owner,
      taskId,
      'observe-7',
      { reference_id: artifactId },
      { fetchFn: unavailable },
    );

    expect(calls).toBe(0);
    expect(replay.replayed).toBe(true);
    expect(replay.value.id).toBe(first.value.id);
  });

  it('fails closed when the scoped source identity changes between reads', async () => {
    const state = seedState();
    const mutating: typeof fetch = async () => {
      state.references = [makeReferenceRow({ external_ref: '8' })];
      return {
        ok: true,
        json: async () => ({
          state: 'open',
          merged: false,
          number: 8,
          head: { sha: providerCommit },
        }),
      } as unknown as Response;
    };
    await expect(
      observeEvidence(
        evidencePool(state),
        owner,
        taskId,
        'observe-8',
        { reference_id: artifactId },
        { fetchFn: mutating },
      ),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
  });
});

describe('listProjectEvidenceForContext', () => {
  it('returns a bounded page and a continuation cursor', async () => {
    const state = seedState();
    state.evidence = [
      makeEvidenceRow({ id: evidenceId, created_at: instant }),
      makeEvidenceRow({
        id: '00000000-0000-4000-8000-000000000012',
        created_at: '2026-12-15T00:00:00.000Z',
      }),
    ];
    const client = new FakeEvidenceClient(state) as unknown as PoolClient;
    const page = await listProjectEvidenceForContext(client, owner, projectId, {
      limit: 1,
    });

    expect(page.evidence).toHaveLength(1);
    expect(page.returned).toBe(1);
    expect(page.next_cursor).not.toBeNull();
  });
});
