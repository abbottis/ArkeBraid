import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { Actor } from './context.js';
import {
  acceptTaskReview,
  claimTask,
  completeTask,
  currentContextPolicy,
  getClaimContext,
  getTaskReviewHistory,
  getTaskReviewStatus,
  recoverTask,
  reopenTask,
  requestReviewChanges,
  setContextPolicy,
  setProjectReviewPolicy,
  setTaskManualBlocker,
  submitTaskForReview,
  transitionProject,
  updateTask,
} from './index.js';
import { insertTask } from './core.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const reviewerId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const taskId = '00000000-0000-4000-8000-000000000005';
const policyId = '00000000-0000-4000-8000-000000000006';
const requestId = '00000000-0000-4000-8000-000000000007';
const submissionId = '00000000-0000-4000-8000-000000000008';
const generation = '00000000-0000-4000-8000-000000000009';
const tokenId = '00000000-0000-4000-8000-000000000010';
const instant = '2026-12-16T00:00:00.000Z';
const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const criteria = 'It works';
const parentId = '00000000-0000-4000-8000-000000000015';
const blockerId = '00000000-0000-4000-8000-000000000016';
const restoredPolicyId = '00000000-0000-4000-8000-000000000017';
const restoredRequestId = '00000000-0000-4000-8000-000000000018';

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

const reviewer: Actor = {
  workspaceId,
  principalId: reviewerId,
  proof: {
    kind: 'session',
    credentialVersion: 1,
    sessionHash,
    generation: '1',
  },
};

const agent: Actor = {
  workspaceId,
  principalId: reviewerId,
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

interface ReviewState {
  memberRole: 'owner' | 'member';
  principalKind: 'human' | 'agent';
  project: Record<string, unknown>;
  projectAccess: {
    level: string;
    role: string | null;
    pull_enabled: boolean;
    preset: string | null;
  } | null;
  task: Record<string, unknown>;
  policy: Record<string, unknown> | null;
  /** Every revision row, including restored history. */
  policies?: Record<string, unknown>[];
  request: Record<string, unknown> | null;
  /** A restored (historical) request, never a live pointer. */
  restoredRequest?: Record<string, unknown> | null;
  history?: Record<string, unknown>[];
  submission: Record<string, unknown> | null;
  pending: { request_id: string; expected_task_version: number } | null;
  pendingTaskId?: string;
  claimPin: {
    review_required: boolean;
    review_policy_revision_id: string | null;
  } | null;
  claim: {
    principal_id: string;
    review_required: boolean;
    state: string;
  } | null;
  contextPolicy: Record<string, unknown> | null;
  contextSnapshot: Record<string, unknown> | null;
  contextSnapshotText: Record<string, unknown> | null;
  claimRow: { principal_id: string } | null;
  decisions: Record<string, unknown>[];
  idempotency: Map<string, Record<string, unknown>>;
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
    repo_url: null,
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
    description: 'Do the thing',
    acceptance_criteria: criteria,
    lifecycle: 'open',
    assignee_id: null,
    assignee_name: null,
    assignee_kind: null,
    pull_enabled: false,
    priority: 'normal',
    position: 7,
    parent_id: null,
    origin_idea_id: null,
    due_date: null,
    version: 1,
    created_by_id: ownerId,
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    cursor_created_at: instant,
    claim_generation: null,
    claim_principal_id: null,
    claim_acquired_at: null,
    claim_principal_name: null,
    claim_principal_kind: null,
    claim_last_progress_at: null,
    claim_acknowledged_handoff_id: null,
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

function makeRequestRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: requestId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    submission_id: submissionId,
    mode: 'claimed',
    request_version: 1,
    task_version: 1,
    expected_task_version: 2,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '1',
    criterion_digest: sha(criteria),
    criterion_text: criteria,
    criteria_missing: false,
    generation,
    requested_by_id: ownerId,
    created_at: instant,
    restored: false,
    ...overrides,
  };
}

function makeSubmissionRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: submissionId,
    submitter_id: ownerId,
    task_version: 1,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '1',
    criterion_digest: sha(criteria),
    result: 'done',
    created_at: instant,
    ...overrides,
  };
}

function seedState(): ReviewState {
  return {
    memberRole: 'member',
    principalKind: 'human',
    project: makeProjectRow(),
    projectAccess: {
      level: 'write',
      role: 'maintainer',
      pull_enabled: false,
      preset: null,
    },
    task: makeTaskRow(),
    policy: null,
    request: null,
    submission: null,
    pending: null,
    claimPin: null,
    claim: null,
    contextPolicy: null,
    contextSnapshot: null,
    contextSnapshotText: null,
    claimRow: null,
    decisions: [],
    idempotency: new Map(),
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function route(
  state: ReviewState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push({ sql, params });
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql === 'BEGIN' ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('WITH expired AS')) return empty;

  // The review writers notify inside the same transaction. This double has no
  // human reviewers, so the audience query and the per-recipient eligibility
  // check both resolve to no rows and no notification is written.
  if (sql.startsWith('SELECT p.id FROM public.principals')) return empty;
  if (sql.includes("COALESCE(f.locale,'en')")) return empty;

  if (
    sql ===
    'SELECT project_id FROM public.tasks WHERE workspace_id=$1 AND id=$2'
  )
    return { rows: [{ project_id: projectId }], rowCount: 1 };

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  )
    return { rows: [{ id: ownerId }], rowCount: 1 };

  if (sql.includes("kind = 'api_token' AND secret_hash = $4"))
    return { rows: [{ id: tokenId }], rowCount: 1 };

  if (sql.includes('SELECT kind, status FROM public.principals'))
    return {
      rows: [{ kind: state.principalKind, status: 'active' }],
      rowCount: 1,
    };

  if (sql.includes('SELECT role FROM public.memberships'))
    return { rows: [{ role: state.memberRole }], rowCount: 1 };

  if (sql.includes('SELECT session_hash FROM public.sessions'))
    return { rows: [{ session_hash: sessionHash }], rowCount: 1 };

  if (sql.includes('SELECT a.id FROM public.auth_accounts AS a'))
    return { rows: [{ id: ownerId }], rowCount: 1 };

  // The task projection also contains `FROM public.projects AS p`, so it must
  // be routed before the project selector.
  if (sql.includes('FROM public.tasks AS t JOIN public.projects AS p'))
    return { rows: [state.task], rowCount: 1 };

  if (sql.includes('FROM public.projects AS p'))
    return { rows: [state.project], rowCount: 1 };

  if (sql.includes('FROM public.project_access'))
    return state.projectAccess === null
      ? empty
      : { rows: [state.projectAccess], rowCount: 1 };

  if (sql.includes('INSERT INTO public.project_context_policies')) {
    const row = {
      id: policyId,
      mode: params[2],
      revision_version: params[3],
      actor_id: params[4],
      created_at: instant,
    };
    state.contextPolicy = row;
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM public.project_context_policies'))
    return state.contextPolicy === null
      ? empty
      : { rows: [state.contextPolicy], rowCount: 1 };

  if (sql.includes('LEFT JOIN public.context_snapshots s')) {
    if (state.claimRow === null) return empty;
    return {
      rows: [
        {
          snapshot_id: state.contextSnapshot?.id ?? null,
          schema_version: 1,
          captured_at: new Date(instant),
          author_id: ownerId,
          project_version: 4,
          task_version: 7,
          metadata: {
            decisions: [],
            dependencies: [],
            handoffs: [],
            artifacts: [],
            evidence: [],
            redacted_cross_project: false,
            truncated_sections: [],
            missing_sections: [],
          },
          claim_principal_id: state.claimRow.principal_id,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes('FROM public.context_snapshot_texts'))
    return state.contextSnapshotText === null
      ? empty
      : { rows: [state.contextSnapshotText], rowCount: 1 };

  if (sql.includes('DELETE FROM public.task_review_pending')) {
    state.pending = null;
    return empty;
  }

  if (sql.includes('FROM public.task_review_pending'))
    return state.pending === null ||
      (state.pendingTaskId !== undefined &&
        String(params[1]) !== state.pendingTaskId)
      ? empty
      : { rows: [state.pending], rowCount: 1 };

  if (sql.includes('INSERT INTO public.project_review_policies')) {
    const row = {
      id: policyId,
      mode: params[2],
      revision_version: params[3],
      actor_id: params[4],
      created_at: instant,
    };
    state.policy = row;
    state.policies = [...(state.policies ?? []), row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM public.project_review_policies')) {
    if (sql.includes('restored = false'))
      return state.policy === null
        ? empty
        : { rows: [state.policy], rowCount: 1 };
    const rows =
      state.policies ?? (state.policy === null ? [] : [state.policy]);
    return { rows, rowCount: rows.length };
  }

  // The status read joins the decisions to the newest request of the task.
  if (
    sql.includes(
      'JOIN public.task_review_decisions AS d ON d.request_id = r.id',
    )
  )
    return state.decisions.length === 0
      ? empty
      : { rows: state.decisions, rowCount: state.decisions.length };

  if (sql.includes('FROM public.task_reviews AS r')) return empty;

  if (sql.includes('FROM public.task_review_decisions')) {
    const wanted = String(params[1]);
    const rows = state.decisions.filter((row) => row.request_id === wanted);
    return { rows, rowCount: rows.length };
  }

  if (
    sql.includes('SELECT principal_id,review_required,state FROM public.claims')
  )
    return state.claim === null ? empty : { rows: [state.claim], rowCount: 1 };

  if (sql.includes('SELECT review_required,review_policy_revision_id'))
    return state.claimPin === null
      ? empty
      : { rows: [state.claimPin], rowCount: 1 };

  if (sql.includes('SELECT COALESCE(max(request_version),0)+1 AS next'))
    return { rows: [{ next: 1 }], rowCount: 1 };

  if (sql.includes('AS cursor_at')) {
    const rows =
      state.history ?? (state.request === null ? [] : [state.request]);
    return { rows, rowCount: rows.length };
  }

  if (sql.includes('FROM public.task_reviews') && sql.includes('AND id=$4')) {
    const wanted = String(params[3]);
    const rows = [state.request, state.restoredRequest ?? null].filter(
      (row): row is Record<string, unknown> =>
        row !== null && row.id === wanted,
    );
    return { rows, rowCount: rows.length };
  }

  if (
    sql.includes('FROM public.task_reviews') &&
    sql.includes('restored = false')
  )
    return state.request === null
      ? empty
      : { rows: [state.request], rowCount: 1 };

  if (
    sql.includes('FROM public.task_reviews') &&
    sql.includes('restored = true')
  ) {
    const row = state.restoredRequest ?? null;
    return row === null ? empty : { rows: [row], rowCount: 1 };
  }

  if (sql.includes('FROM public.task_reviews'))
    return state.request === null
      ? empty
      : { rows: [state.request], rowCount: 1 };

  if (sql.includes('FROM public.task_submissions'))
    return state.submission === null
      ? empty
      : { rows: [state.submission], rowCount: 1 };

  if (sql.includes('INSERT INTO public.claims')) {
    state.claimPin = {
      review_required: params[8] === true,
      review_policy_revision_id: params[9] === null ? null : String(params[9]),
    };
    state.task = {
      ...state.task,
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: String(params[0]),
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    };
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.task_reviews')) {
    state.request = makeRequestRow({
      generation: params[13],
      requested_by_id: params[14],
      task_version: params[6],
      expected_task_version: params[7],
      mode: params[4],
    });
    return { rows: [state.request], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.task_review_pending')) {
    state.pending = {
      request_id: String(params[3]),
      expected_task_version: Number(params[4]),
    };
    return { rows: [], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.task_review_decisions')) {
    const row = {
      id: '00000000-0000-4000-8000-000000000011',
      workspace_id: params[0],
      project_id: params[1],
      task_id: params[2],
      request_id: params[3],
      decision: params[4],
      reviewer_id: params[5],
      reason: params[6],
      created_at: instant,
    };
    state.decisions = [...state.decisions, row];
    return { rows: [row], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.task_completions'))
    return {
      rows: [{ id: '00000000-0000-4000-8000-000000000012' }],
      rowCount: 1,
    };

  if (sql.includes('UPDATE public.tasks SET lifecycle=')) {
    state.task = {
      ...state.task,
      lifecycle: params[3],
      assignee_id: params[4],
      version: Number(state.task.version) + 1,
    };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  // WP09 slice 2: pause/resume bump every task ETag under the project lock.
  if (sql.startsWith('WITH locked AS MATERIALIZED')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return {
      rows: [{ versions_available: true, changed: '1' }],
      rowCount: 1,
    };
  }

  if (sql.includes('UPDATE public.projects AS p SET status=')) {
    state.project = {
      ...state.project,
      status: params[2],
      version: Number(state.project.version) + 1,
    };
    return { rows: [state.project], rowCount: 1 };
  }

  if (sql.includes('UPDATE public.claims SET state='))
    return { rows: [{ generation: params[3] }], rowCount: 1 };

  if (sql.includes('FROM public.task_dependencies')) return empty;

  if (sql.includes('UPDATE public.tasks SET version=version+1')) {
    state.task = { ...state.task, version: Number(state.task.version) + 1 };
    return { rows: [{ id: taskId }], rowCount: 1 };
  }

  if (sql.includes('FROM public.webhook_endpoints')) return empty;

  if (sql.includes('INSERT INTO public.webhook_deliveries'))
    return {
      rows: [{ id: '00000000-0000-4000-8000-000000000013' }],
      rowCount: 1,
    };

  if (sql.includes('INSERT INTO public.activity_log')) return empty;

  if (sql.includes('DELETE FROM public.idempotency_records')) return empty;

  if (sql.includes('FROM public.idempotency_records')) {
    const key = String(params[3]);
    const stored = state.idempotency.get(key);
    return stored === undefined ? empty : { rows: [stored], rowCount: 1 };
  }

  if (sql.includes('INSERT INTO public.idempotency_records')) {
    state.idempotency.set(String(params[3]), {
      request_hash: params[4],
      // The real jsonb column returns a parsed object, not a JSON string.
      response: JSON.parse(String(params[8])),
      project_id: params[5],
      resource_id: params[6],
      response_status: params[7],
    });
    return empty;
  }

  // WP14 context-snapshot capture reads the exact claim this fixture acquired
  // and observes empty bounded sections with no cross-project edge.
  if (sql.includes('SELECT acknowledged_handoff_id FROM public.claims'))
    return {
      rows: [{ acknowledged_handoff_id: null }],
      rowCount: 1,
    };
  if (sql.startsWith('SELECT EXISTS ('))
    return { rows: [{ present: false }], rowCount: 1 };
  if (sql.startsWith('SELECT id, revision FROM public.decisions')) return empty;
  if (sql.startsWith('SELECT id FROM public.task_external_links')) return empty;
  if (sql.startsWith('SELECT id FROM public.task_evidence')) return empty;
  if (sql.startsWith('INSERT INTO public.context_snapshots'))
    return { rows: [], rowCount: 1 };

  throw new Error(`Unrouted review SQL: ${sql}`);
}

class FakeReviewClient {
  constructor(private readonly state: ReviewState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    return route(this.state, normalize(sql), params ?? []);
  }

  release(): void {}
  on(): void {}
  off(): void {}
}

function reviewPool(state: ReviewState): Pool {
  return {
    connect: async () => new FakeReviewClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

function seedReviewMode(state: ReviewState): void {
  state.policy = {
    id: policyId,
    mode: 'review',
    revision_version: 1,
    actor_id: ownerId,
    created_at: instant,
  };
}

function seedPending(state: ReviewState): void {
  state.request = makeRequestRow();
  state.submission = makeSubmissionRow();
  state.pending = { request_id: requestId, expected_task_version: 2 };
  state.claim = {
    principal_id: ownerId,
    review_required: true,
    state: 'released',
  };
  state.task = makeTaskRow({
    lifecycle: 'in_progress',
    assignee_id: ownerId,
    assignee_name: 'Owner',
    assignee_kind: 'human',
    version: 2,
  });
}

describe('claim review pin', () => {
  it('pins a claim acquired in review mode and refuses completion after the policy is disabled', async () => {
    const state = seedState();
    seedReviewMode(state);

    const claimed = await claimTask(
      reviewPool(state),
      owner,
      taskId,
      1,
      'claim-review-1',
      {},
    );
    const claimGeneration = claimed.value.active_claim?.generation;
    if (claimGeneration === undefined) throw new Error('missing generation');
    const claimsInsert = state.queries.find((query) =>
      query.sql.startsWith('INSERT INTO public.claims'),
    );
    expect(claimsInsert?.params[8]).toBe(true);
    expect(claimsInsert?.params[9]).toBe(policyId);

    // The owner disables review while the claim is live: the pin still binds.
    state.policy = {
      id: '00000000-0000-4000-8000-000000000014',
      mode: 'direct',
      revision_version: 2,
      actor_id: ownerId,
      created_at: instant,
    };
    await expect(
      completeTask(reviewPool(state), owner, taskId, 2, 'complete-review-1', {
        mode: 'claimed',
        generation: claimGeneration,
        result: 'done',
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
  });

  it('keeps a direct claim direct after the policy flips to review', async () => {
    const state = seedState();
    state.task = makeTaskRow({
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: generation,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    });
    state.claimPin = {
      review_required: false,
      review_policy_revision_id: null,
    };
    seedReviewMode(state);

    const result = await completeTask(
      reviewPool(state),
      owner,
      taskId,
      1,
      'complete-direct-1',
      { mode: 'claimed', generation, result: 'done' },
    );
    expect(result.value.lifecycle).toBe('done');
  });
});

describe('pending review fences', () => {
  it('refuses a new claim, a quick completion and an owner takeover while a review is pending, even after the policy is disabled', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    seedPending(state);
    state.policy = {
      id: '00000000-0000-4000-8000-000000000014',
      mode: 'direct',
      revision_version: 2,
      actor_id: ownerId,
      created_at: instant,
    };

    await expect(
      claimTask(reviewPool(state), owner, taskId, 2, 'claim-pending-1', {}),
    ).rejects.toMatchObject({ code: 'review_required' });
    await expect(
      completeTask(reviewPool(state), owner, taskId, 2, 'quick-pending-1', {
        mode: 'quick',
        result: 'done',
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
    await expect(
      recoverTask(reviewPool(state), owner, taskId, 2, 'recover-pending-1', {
        action: 'start',
        generation: null,
        reason: 'take over',
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
  });

  it('refuses recover-complete on review-bound work but keeps owner release', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    seedReviewMode(state);
    state.task = makeTaskRow({
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: generation,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    });
    state.claimPin = {
      review_required: true,
      review_policy_revision_id: policyId,
    };

    await expect(
      recoverTask(reviewPool(state), owner, taskId, 1, 'recover-complete-1', {
        action: 'complete',
        generation,
        reason: 'stuck',
        result: 'done',
      }),
    ).rejects.toMatchObject({ code: 'review_required' });

    const released = await recoverTask(
      reviewPool(state),
      owner,
      taskId,
      1,
      'recover-release-1',
      { action: 'release', generation, reason: 'stuck' },
    );
    expect(released.value.lifecycle).toBe('in_progress');
  });
});

describe('review decisions', () => {
  it('refuses a submission on direct work', async () => {
    const state = seedState();
    state.task = makeTaskRow({
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: generation,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    });
    state.claimPin = {
      review_required: false,
      review_policy_revision_id: null,
    };

    await expect(
      submitTaskForReview(
        reviewPool(state),
        owner,
        taskId,
        1,
        'submit-direct-1',
        { mode: 'claimed', generation, result: 'done' },
      ),
    ).rejects.toMatchObject({ code: 'review_not_required' });
  });

  it('refuses self-review, an agent decision and a stale version, then accepts and replays', async () => {
    const state = seedState();
    seedPending(state);

    await expect(
      acceptTaskReview(reviewPool(state), owner, taskId, 2, 'accept-self-1', {
        request_id: requestId,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });

    state.principalKind = 'agent';
    await expect(
      acceptTaskReview(reviewPool(state), agent, taskId, 2, 'accept-agent-1', {
        request_id: requestId,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    state.principalKind = 'human';

    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        1,
        'accept-stale-1',
        { request_id: requestId },
      ),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });

    const accepted = await acceptTaskReview(
      reviewPool(state),
      reviewer,
      taskId,
      2,
      'accept-1',
      { request_id: requestId, reason: 'looks good' },
    );
    expect(accepted.replayed).toBe(false);
    expect(accepted.value.status).toBe('accepted');
    expect(accepted.value.decision?.reviewer_id).toBe(reviewerId);
    expect(state.task.lifecycle).toBe('done');

    const replayed = await acceptTaskReview(
      reviewPool(state),
      reviewer,
      taskId,
      2,
      'accept-1',
      { request_id: requestId, reason: 'looks good' },
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.value.decision?.id).toBe(accepted.value.decision?.id);
  });

  it('refuses a request whose generation is not the submitter claim', async () => {
    const state = seedState();
    seedPending(state);
    state.claim = {
      principal_id: reviewerId,
      review_required: true,
      state: 'released',
    };

    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'accept-foreign-1',
        { request_id: requestId },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses a request whose claim is still active or not review-pinned', async () => {
    const state = seedState();
    seedPending(state);
    state.claim = {
      principal_id: ownerId,
      review_required: true,
      state: 'active',
    };
    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'accept-active-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    const unpinned = seedState();
    seedPending(unpinned);
    unpinned.claim = {
      principal_id: ownerId,
      review_required: false,
      state: 'released',
    };
    await expect(
      acceptTaskReview(
        reviewPool(unpinned),
        reviewer,
        taskId,
        2,
        'accept-unpinned-1',
        { request_id: requestId },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses a decision when the pending task is no longer in progress', async () => {
    const state = seedState();
    seedPending(state);
    state.task = { ...state.task, lifecycle: 'open' };

    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'accept-open-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('rejects a second decision once the request is decided', async () => {
    const state = seedState();
    seedPending(state);
    await acceptTaskReview(reviewPool(state), reviewer, taskId, 2, 'accept-1', {
      request_id: requestId,
    });

    await expect(
      requestReviewChanges(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'change-after-accept-1',
        { request_id: requestId, reason: 'actually no' },
      ),
    ).rejects.toMatchObject({ code: 'review_not_pending' });
  });

  it('requires a nonblank reason for a change request', async () => {
    const state = seedState();
    seedPending(state);
    await expect(
      requestReviewChanges(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'change-blank-1',
        { request_id: requestId, reason: '   ' },
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('returns the task to a claimable open state on a change request', async () => {
    const state = seedState();
    seedPending(state);
    const changed = await requestReviewChanges(
      reviewPool(state),
      reviewer,
      taskId,
      2,
      'change-1',
      { request_id: requestId, reason: 'add a test' },
    );
    expect(changed.value.status).toBe('changes_requested');
    expect(state.task.lifecycle).toBe('open');
    expect(state.pending).toBeNull();
    expect(state.decisions).toHaveLength(1);
  });
});

describe('sibling transition fences', () => {
  it('refuses a PATCH, a manual blocker and a reopen of a child while the parent review is pending', async () => {
    const pending = seedState();
    seedPending(pending);
    await expect(
      updateTask(reviewPool(pending), owner, taskId, 2, { title: 'edited' }),
    ).rejects.toMatchObject({ code: 'review_required' });
    await expect(
      setTaskManualBlocker(reviewPool(pending), owner, taskId, 2, 'blocker-1', {
        reason: 'waiting on a dependency',
      }),
    ).rejects.toMatchObject({ code: 'review_required' });

    // A finished child may not be reopened while its parent's grouping review
    // is being decided: the decision re-checks unfinished children.
    const child = seedState();
    seedPending(child);
    child.pendingTaskId = parentId;
    child.task = makeTaskRow({
      parent_id: parentId,
      lifecycle: 'done',
      version: 1,
    });
    await expect(
      reopenTask(reviewPool(child), owner, taskId, 1, 'reopen-child-1'),
    ).rejects.toMatchObject({ code: 'review_required' });
  });

  it('refuses creating or attaching a child under a pending grouping parent', async () => {
    const state = seedState();
    seedPending(state);
    state.pendingTaskId = parentId;
    state.task = makeTaskRow({
      id: parentId,
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      child_count: 1,
      open_child_count: 1,
      version: 2,
    });
    await expect(
      insertTask(
        new FakeReviewClient(state) as unknown as PoolClient,
        owner,
        state.project as never,
        { parent_id: parentId } as never,
      ),
    ).rejects.toMatchObject({ code: 'review_required' });
  });
});

describe('decision immutability and ETag churn', () => {
  it('accepts after a no-op revision bump but refuses a changed criterion', async () => {
    const churned = seedState();
    seedPending(churned);
    // A no-op revision bump (for example an unrelated edit) raises the task
    // ETag; the frozen submission stays legitimate and the decision is made
    // with the fresh ETag instead of being stranded on the old one.
    churned.task = { ...churned.task, version: 3 };
    const accepted = await acceptTaskReview(
      reviewPool(churned),
      reviewer,
      taskId,
      3,
      'accept-churn-1',
      { request_id: requestId },
    );
    expect(accepted.value.status).toBe('accepted');

    const changed = seedState();
    seedPending(changed);
    changed.task = { ...changed.task, acceptance_criteria: 'Different text' };
    await expect(
      acceptTaskReview(
        reviewPool(changed),
        reviewer,
        taskId,
        2,
        'accept-changed-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'review_stale_criterion' });
  });

  it('refuses a decision on a paused project or a newly blocked task', async () => {
    const paused = seedState();
    seedPending(paused);
    paused.project = { ...paused.project, status: 'paused' };
    await expect(
      acceptTaskReview(
        reviewPool(paused),
        reviewer,
        taskId,
        2,
        'accept-paused-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'project_paused' });

    const blocked = seedState();
    seedPending(blocked);
    blocked.task = {
      ...blocked.task,
      manual_blocker_id: blockerId,
      manual_blocker_reason: 'waiting',
      manual_blocker_author_id: ownerId,
      manual_blocker_set_at: instant,
    };
    await expect(
      acceptTaskReview(
        reviewPool(blocked),
        reviewer,
        taskId,
        2,
        'accept-blocked-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'blocked_manual' });
  });

  it('re-checks grouping eligibility under the lock', async () => {
    const state = seedState();
    seedPending(state);
    state.request = { ...state.request, mode: 'grouping', generation: null };
    state.task = { ...state.task, child_count: 1, open_child_count: 1 };
    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'accept-group-1',
        {
          request_id: requestId,
        },
      ),
    ).rejects.toMatchObject({ code: 'conflict_open_children' });
  });

  it('keeps pause and resume usable with a fresh If-Match for the decision', async () => {
    const state = seedState();
    seedPending(state);
    state.memberRole = 'owner';
    const paused = await transitionProject(
      reviewPool(state),
      owner,
      projectId,
      1,
      { action: 'pause' },
    );
    expect(paused.status).toBe('paused');
    // Pause bumped the task ETag without invalidating the submission.
    expect(state.task.version).toBe(3);
    const resumed = await transitionProject(
      reviewPool(state),
      owner,
      projectId,
      2,
      { action: 'resume' },
    );
    expect(resumed.status).toBe('active');
    expect(state.task.version).toBe(4);
    await expect(
      acceptTaskReview(
        reviewPool(state),
        reviewer,
        taskId,
        2,
        'accept-after-pause-old',
        { request_id: requestId },
      ),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });

    const accepted = await acceptTaskReview(
      reviewPool(state),
      reviewer,
      taskId,
      4,
      'accept-after-pause',
      { request_id: requestId },
    );
    expect(accepted.value.status).toBe('accepted');
  });
});

describe('project context policy', () => {
  it('refuses a non-owner activation and a stale revision', async () => {
    const state = seedState();
    await expect(
      setContextPolicy(
        reviewPool(state),
        reviewer,
        projectId,
        null,
        'context-forbidden-1',
        { mode: 'enabled' },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    state.memberRole = 'owner';
    state.contextPolicy = {
      id: policyId,
      mode: 'enabled',
      revision_version: 1,
      actor_id: ownerId,
      created_at: instant,
    };
    await expect(
      setContextPolicy(
        reviewPool(state),
        owner,
        projectId,
        null,
        'context-stale-1',
        { mode: 'disabled' },
      ),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
  });

  it('defaults to disabled and appends one revision, then replays', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    const initial = await currentContextPolicy(
      reviewPool(state),
      owner,
      projectId,
    );
    expect(initial.mode).toBe('disabled');
    expect(initial.revision_version).toBeNull();

    const first = await setContextPolicy(
      reviewPool(state),
      owner,
      projectId,
      null,
      'context-1',
      { mode: 'enabled' },
    );
    expect(first.replayed).toBe(false);
    expect(first.value.mode).toBe('enabled');
    expect(first.value.revision_version).toBe(1);
    const audit = state.queries.find((query) =>
      query.sql.includes('INSERT INTO public.activity_log'),
    );
    expect(audit?.params[2]).toBe('project_context_policy_changed');
    expect(JSON.parse(String(audit?.params[4])).mode).toBe('enabled');

    const replayed = await setContextPolicy(
      reviewPool(state),
      owner,
      projectId,
      null,
      'context-1',
      { mode: 'enabled' },
    );
    expect(replayed.replayed).toBe(true);
  });
});

describe('claim context read', () => {
  it('reports a real claim without a snapshot as legacy', async () => {
    const state = seedState();
    state.claimRow = { principal_id: ownerId };
    const read = await getClaimContext(
      reviewPool(state),
      owner,
      taskId,
      generation,
    );
    expect(read.state).toBe('legacy');
    if (read.state === 'legacy') expect(read.generation).toBe(generation);
  });

  it('returns captured metadata with text to the claimant', async () => {
    const state = seedState();
    state.claimRow = { principal_id: ownerId };
    state.contextSnapshot = { id: policyId };
    state.contextSnapshotText = {
      state: 'captured',
      working_rules: 'Ship it.',
      acceptance_criteria: 'Tests pass.',
    };
    const read = await getClaimContext(
      reviewPool(state),
      owner,
      taskId,
      generation,
    );
    expect(read.state).toBe('captured');
    if (read.state === 'captured') {
      expect(read.text.state).toBe('captured');
      if (read.text.state === 'captured') {
        expect(read.text.working_rules).toBe('Ship it.');
        expect(read.text.acceptance_criteria).toBe('Tests pass.');
      }
      expect(read.project_version).toBe(4);
      expect(read.task_version).toBe(7);
    }
    // The claimant is entitled, so the text columns are selected.
    expect(
      state.queries.some((query) =>
        query.sql.includes('FROM public.context_snapshot_texts'),
      ),
    ).toBe(true);
  });

  it('withholds text from a different reader without selecting it', async () => {
    const state = seedState();
    state.memberRole = 'member';
    state.principalKind = 'agent';
    state.claimRow = { principal_id: ownerId };
    state.contextSnapshot = { id: policyId };
    state.contextSnapshotText = {
      state: 'captured',
      working_rules: 'Ship it.',
      acceptance_criteria: 'Tests pass.',
    };
    const read = await getClaimContext(
      reviewPool(state),
      agent,
      taskId,
      generation,
    );
    expect(read.state).toBe('captured');
    if (read.state === 'captured')
      expect(read.text).toEqual({ state: 'restricted' });
    expect(
      state.queries.some((query) =>
        query.sql.includes('FROM public.context_snapshot_texts'),
      ),
    ).toBe(false);
  });

  it('reports capacity when the marker row is present', async () => {
    const state = seedState();
    state.claimRow = { principal_id: ownerId };
    state.contextSnapshot = { id: policyId };
    state.contextSnapshotText = { state: 'capacity' };
    const read = await getClaimContext(
      reviewPool(state),
      owner,
      taskId,
      generation,
    );
    expect(read.state).toBe('captured');
    if (read.state === 'captured')
      expect(read.text).toEqual({ state: 'capacity' });
  });

  it('treats a generation that is not a claim as not found', async () => {
    const state = seedState();
    state.claimRow = null;
    await expect(
      getClaimContext(reviewPool(state), owner, taskId, generation),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('project review policy', () => {
  it('refuses a non-owner activation and a stale revision', async () => {
    const state = seedState();
    await expect(
      setProjectReviewPolicy(
        reviewPool(state),
        reviewer,
        projectId,
        null,
        'policy-forbidden-1',
        { mode: 'review' },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    state.memberRole = 'owner';
    state.policy = {
      id: policyId,
      mode: 'review',
      revision_version: 1,
      actor_id: ownerId,
      created_at: instant,
    };
    await expect(
      setProjectReviewPolicy(
        reviewPool(state),
        owner,
        projectId,
        null,
        'policy-stale-1',
        { mode: 'direct' },
      ),
    ).rejects.toMatchObject({ code: 'conflict_stale_version' });
  });

  it('appends a revision and replays the same activation', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    const first = await setProjectReviewPolicy(
      reviewPool(state),
      owner,
      projectId,
      null,
      'policy-1',
      { mode: 'review' },
    );
    expect(first.replayed).toBe(false);
    expect(first.value.mode).toBe('review');
    expect(first.value.revision_version).toBe(1);

    const replayed = await setProjectReviewPolicy(
      reviewPool(state),
      owner,
      projectId,
      null,
      'policy-1',
      { mode: 'review' },
    );
    expect(replayed.replayed).toBe(true);
  });

  it('allocates the first free ordinal after restored review history', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    // An imported revision keeps its source ordinal; the live head is still
    // the direct default because a restored row is never the current policy.
    state.policies = [
      {
        id: restoredPolicyId,
        mode: 'review',
        revision_version: 1,
        actor_id: ownerId,
        created_at: instant,
      },
    ];

    const activated = await setProjectReviewPolicy(
      reviewPool(state),
      owner,
      projectId,
      null,
      'policy-restored-1',
      { mode: 'review' },
    );
    expect(activated.replayed).toBe(false);
    // Ordinal 1 is held by the restored row, so activation takes 2.
    expect(activated.value.revision_version).toBe(2);
    expect(activated.value.mode).toBe('review');
    const inserted = state.queries.find((query) =>
      query.sql.includes('INSERT INTO public.project_review_policies'),
    );
    expect(inserted?.params[3]).toBe(2);
    // The default direct mode is preserved until a real owner activates.
    expect(state.policies?.some((row) => row.revision_version === 1)).toBe(
      true,
    );
  });
});

describe('restored review history reads', () => {
  it('prefers the scoped pending pointer over a newer restored request', async () => {
    const state = seedState();
    seedPending(state);
    state.restoredRequest = makeRequestRow({
      id: restoredRequestId,
      request_version: 5,
      restored: true,
    });

    const view = await getTaskReviewStatus(reviewPool(state), reviewer, taskId);
    expect(view.request?.id).toBe(requestId);
    expect(view.request?.restored).toBe(false);
    expect(view.status).toBe('pending');
    // History never becomes authority: a restored record grants nothing.
    expect(view.eligibility.can_submit).toBe(false);
  });

  it('reports a restored unresolved request as history without pending authority', async () => {
    const state = seedState();
    state.request = null;
    state.submission = makeSubmissionRow();
    state.restoredRequest = makeRequestRow({
      id: restoredRequestId,
      request_version: 5,
      restored: true,
    });

    const view = await getTaskReviewStatus(reviewPool(state), reviewer, taskId);
    expect(view.request?.id).toBe(restoredRequestId);
    expect(view.request?.restored).toBe(true);
    expect(view.status).toBeNull();
    expect(view.decision).toBeNull();
    expect(view.eligibility.binding).toBe('direct');
    expect(view.eligibility.can_submit).toBe(false);
    expect(view.eligibility.can_decide).toBe(false);
    expect(view.eligibility.decision_blocked_reason).toBe('not_pending');
  });

  it('labels an unresolved restored request as history in the frozen list', async () => {
    const state = seedState();
    state.request = null;
    state.restoredRequest = makeRequestRow({
      id: restoredRequestId,
      request_version: 5,
      restored: true,
    });
    state.history = [
      makeRequestRow({
        id: restoredRequestId,
        request_version: 5,
        restored: true,
        cursor_at: instant,
      }),
    ];

    const history = await getTaskReviewHistory(
      reviewPool(state),
      reviewer,
      taskId,
      { limit: 20 },
    );
    expect(history.items).toHaveLength(1);
    expect(history.items[0]?.request.restored).toBe(true);
    expect(history.items[0]?.decision).toBeNull();
    // No live decision means no pending authority in the frozen projection.
    expect(history.items[0]?.status).toBeNull();
  });
});

describe('task review status', () => {
  async function statusOf(
    state: ReviewState,
    actor: Actor = reviewer,
  ): Promise<
    ReturnType<typeof getTaskReviewStatus> extends Promise<infer T> ? T : never
  > {
    return getTaskReviewStatus(reviewPool(state), actor, taskId);
  }

  it('reports a pending request as review-bound even when the live claim pin is direct', async () => {
    const state = seedState();
    seedPending(state);
    state.claimPin = {
      review_required: false,
      review_policy_revision_id: null,
    };

    const view = await statusOf(state);
    expect(view.status).toBe('pending');
    expect(view.eligibility.binding).toBe('review');
    expect(view.eligibility.pinned).toBe(false);
    expect(view.eligibility.can_submit).toBe(false);
    expect(view.eligibility.can_decide).toBe(true);
    expect(view.eligibility.decision_blocked_reason).toBeNull();
    expect(view.request?.result).toBe('done');
    expect(view.request?.submitter_id).toBe(ownerId);
  });

  it('keeps an active direct claim direct after the policy is switched on', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    state.task = makeTaskRow({
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: generation,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    });
    state.claimPin = {
      review_required: false,
      review_policy_revision_id: null,
    };
    seedReviewMode(state);

    const view = await statusOf(state, owner);
    expect(view.eligibility.binding).toBe('direct');
    expect(view.eligibility.pinned).toBe(false);
    expect(view.eligibility.can_submit).toBe(false);
  });

  it('keeps an active review claim review-bound after the policy is switched off', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    state.task = makeTaskRow({
      lifecycle: 'in_progress',
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
      claim_generation: generation,
      claim_principal_id: ownerId,
      claim_acquired_at: instant,
      claim_principal_name: 'Owner',
      claim_principal_kind: 'human',
    });
    state.claimPin = {
      review_required: true,
      review_policy_revision_id: policyId,
    };

    const view = await statusOf(state, owner);
    expect(view.eligibility.binding).toBe('review');
    expect(view.eligibility.pinned).toBe(true);
    expect(view.eligibility.review_policy_revision_id).toBeNull();
    expect(view.eligibility.can_submit).toBe(true);
  });

  it('keeps claim-free rework bound after the policy is switched off', async () => {
    const state = seedState();
    state.memberRole = 'owner';
    state.request = makeRequestRow({ mode: 'claimed' });
    state.submission = makeSubmissionRow();
    state.decisions = [
      {
        id: '00000000-0000-4000-8000-000000000011',
        workspace_id: workspaceId,
        project_id: projectId,
        task_id: taskId,
        request_id: requestId,
        decision: 'changes_requested',
        reviewer_id: reviewerId,
        reason: 'Not yet',
        created_at: instant,
      },
    ];

    const view = await statusOf(state, owner);
    expect(view.status).toBe('changes_requested');
    expect(view.eligibility.binding).toBe('review');
    expect(view.eligibility.pinned).toBe(false);
    expect(view.eligibility.can_submit).toBe(true);
    expect(view.decision?.reason).toBe('Not yet');
  });

  it('refuses submission for a viewer and for a foreign assignment', async () => {
    const state = seedState();
    state.projectAccess = {
      level: 'read',
      role: 'viewer',
      pull_enabled: false,
      preset: null,
    };
    seedReviewMode(state);
    const viewer = await statusOf(state);
    expect(viewer.eligibility.binding).toBe('review');
    expect(viewer.eligibility.can_submit).toBe(false);
    expect(viewer.eligibility.project_role).toBeNull();

    const foreign = seedState();
    seedReviewMode(foreign);
    foreign.task = makeTaskRow({
      assignee_id: ownerId,
      assignee_name: 'Owner',
      assignee_kind: 'human',
    });
    const assigned = await statusOf(foreign);
    expect(assigned.eligibility.can_submit).toBe(false);
  });

  it('suppresses the decision affordance on a paused project, a trashed task or a blocked task', async () => {
    const paused = seedState();
    seedPending(paused);
    paused.project = makeProjectRow({ status: 'paused' });
    const pausedView = await statusOf(paused);
    expect(pausedView.eligibility.can_decide).toBe(false);
    expect(pausedView.eligibility.decision_blocked_reason).toBe('unavailable');
    expect(pausedView.request).not.toBeNull();

    const trashed = seedState();
    seedPending(trashed);
    trashed.task = { ...trashed.task, trashed_at: instant };
    const trashedView = await statusOf(trashed);
    expect(trashedView.eligibility.can_decide).toBe(false);
    expect(trashedView.eligibility.decision_blocked_reason).toBe('unavailable');

    const blocked = seedState();
    seedPending(blocked);
    blocked.task = {
      ...blocked.task,
      manual_blocker_id: blockerId,
      manual_blocker_reason: 'Waiting',
      manual_blocker_author_id: ownerId,
      manual_blocker_set_at: instant,
    };
    const blockedView = await statusOf(blocked);
    expect(blockedView.eligibility.can_decide).toBe(false);
    expect(blockedView.eligibility.decision_blocked_reason).toBe('unavailable');
  });
});
