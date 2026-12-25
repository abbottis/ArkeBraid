import type { Pool, PoolClient } from 'pg';
import {
  type TaskEvidenceCreate,
  type TaskEvidenceVerificationCreate,
  type TaskSubmissionCreate,
} from '@arkebraid/contracts';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import {
  listTaskEvidence,
  listTaskSubmissions,
  recordEvidence,
  recordSubmission,
  verifyEvidence,
} from './evidence.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const otherId = '00000000-0000-4000-8000-000000000099';
const projectId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';
const evidenceId = '00000000-0000-4000-8000-000000000010';
const submissionId = '00000000-0000-4000-8000-000000000011';
const progressId = '00000000-0000-4000-8000-000000000007';
const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const tokenId = '00000000-0000-4000-8000-000000000020';
const instant = '2026-12-16T00:00:00.000Z';
const digest = 'a'.repeat(64);
const repoUrl = 'https://github.com/abbottis/ArkeBraid';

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

function makeProjectRow(): Record<string, unknown> {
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
    acceptance_criteria: '',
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
    criterion_ref: 'acceptance-1',
    criterion_version: '1',
    criterion_digest: digest,
    result: 'done',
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
    author_id: ownerId,
    subject_id: null,
    evidence_id: null,
    submission_id: null,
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
    artifact_observed_state: null,
    criterion_ref: 'acceptance-1',
    criterion_version: '1',
    criterion_digest: digest,
    verdict: 'satisfied',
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

  if (sql.includes('SELECT id FROM public.task_submissions')) {
    const found = state.submissions.some(
      (row) =>
        row.id === params[3] &&
        row.task_id === params[2] &&
        row.workspace_id === params[0] &&
        row.project_id === params[1],
    );
    return found ? { rows: [{ id: params[3] }], rowCount: 1 } : empty;
  }

  if (sql.includes('SELECT submitter_id FROM public.task_submissions')) {
    const found = state.submissions.find(
      (row) =>
        row.id === params[3] &&
        row.task_id === params[2] &&
        row.workspace_id === params[0] &&
        row.project_id === params[1],
    );
    return found === undefined
      ? empty
      : { rows: [{ submitter_id: found.submitter_id }], rowCount: 1 };
  }

  if (
    sql.includes('FROM public.task_evidence') &&
    sql.includes("provenance <> 'verified'")
  ) {
    const found = state.evidence.find(
      (row) =>
        row.id === params[3] &&
        row.task_id === params[2] &&
        row.workspace_id === params[0] &&
        row.project_id === params[1] &&
        row.provenance !== 'verified',
    );
    return found === undefined ? empty : { rows: [found], rowCount: 1 };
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
      result: params[8],
    });
    state.submissions = [...state.submissions, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes("'self_report'")) {
    const row = makeEvidenceRow({
      id: '00000000-0000-4000-8000-000000000102',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      author_id: params[3],
      submission_id: params[4],
      progress_id: params[5],
      task_version: params[6],
      artifact_provider: params[7],
      artifact_kind: params[8],
      artifact_repo_owner: params[9],
      artifact_repo_name: params[10],
      artifact_external_ref: params[11],
      artifact_url: params[12],
      artifact_revision: params[13],
      artifact_commit: params[14],
      artifact_observed_state: params[15],
      criterion_ref: params[16],
      criterion_version: params[17],
      criterion_digest: params[18],
      verdict: params[19],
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
      criterion_ref: null,
      criterion_version: null,
      criterion_digest: null,
      verdict: params[8],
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

const submissionCreate: TaskSubmissionCreate = {
  criterion_ref: 'acceptance-1',
  criterion_version: '1',
  criterion_digest: digest,
  result: 'done',
};

const evidenceCreate: TaskEvidenceCreate = {
  artifact: {
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '7',
    url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    revision: null,
    commit: null,
    observed_state: null,
  },
  progress_id: null,
  submission_id: null,
  criterion_ref: 'acceptance-1',
  criterion_version: '1',
  criterion_digest: digest,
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
  it('snapshots the actual task version and server-attributed submitter', async () => {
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
      result: 'done',
    });
    const insert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.task_submissions'),
    );
    expect(insert?.params[3]).toBe(5);
    expect(insert?.params[4]).toBe(ownerId);
    expect(
      state.queries.some((query) =>
        query.sql.startsWith('UPDATE public.tasks'),
      ),
    ).toBe(false);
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
  it('snapshots the artifact inline and links an optional submission', async () => {
    const state = seedState();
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
      author_id: ownerId,
      submission_id: submissionId,
      task_version: 5,
      verdict: 'satisfied',
      artifact: {
        provider: 'github',
        kind: 'pull_request',
        url: 'https://github.com/abbottis/ArkeBraid/pull/7',
      },
    });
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
      author_id: ownerId,
      subject_id: otherId,
      evidence_id: evidenceId,
      submission_id: submissionId,
      task_version: 5,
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

  it('rejects evidence or a submission on another task', async () => {
    const state = seedState();
    state.submissions = [makeSubmissionRow({ task_id: otherId })];
    state.evidence = [makeEvidenceRow()];
    await expect(
      verifyEvidence(
        evidencePool(state),
        owner,
        taskId,
        'verify-6',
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
        'verify-7',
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
      'verify-8',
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
        'verify-8',
        verification,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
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
        'verify-9',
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
});
