import { describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import type {
  ProjectExport,
  ProjectExportV2,
  ProjectExportV3,
  ProjectExportV4,
  ProjectExportV5,
  ProjectExportV6,
  ProjectExportV7,
  ProjectExportV8,
  ProjectImportV4Counts,
  ProjectImportV5Counts,
  ProjectImportV6Counts,
  ProjectImportV7Counts,
  ExportMilestone,
  ExportRecurrenceSeries,
  ExportRecurrenceSeriesRevision,
  ExportRecurrenceOccurrence,
  ExportTaskMilestoneLink,
} from '@arkebraid/contracts';
import {
  deterministicUuid,
  emptyImportCounts,
  importProjectCreate,
  importProjectMerge,
  sortTasksTopologically,
} from './portability-import.js';
import { exportProject } from './portability-export.js';
import { type Actor } from './context.js';

const instant = '2026-11-16T17:00:00.000Z';
/** Canonical six-digit projection the database returns for `instant`. */
const instantMicro = '2026-11-16T17:00:00.000000Z';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const agentId = '00000000-0000-4000-8000-000000000003';
const projectId = '00000000-0000-4000-8000-000000000004';
const tokenId = '00000000-0000-4000-8000-000000000005';
const participantId = '00000000-0000-4000-8000-000000000006';
const labelId = '00000000-0000-4000-8000-000000000007';
const rootTaskId = '00000000-0000-4000-8000-000000000008';
const childTaskId = '00000000-0000-4000-8000-000000000009';
const questionId = '00000000-0000-4000-8000-00000000000a';
const commentId = '00000000-0000-4000-8000-00000000000b';
const existingLabelId = '00000000-0000-4000-8000-00000000000c';
const existingTaskId = '00000000-0000-4000-8000-00000000000d';
const mergeTaskId = '00000000-0000-4000-8000-00000000000e';
const mergeQuestionId = '00000000-0000-4000-8000-00000000000f';
const mergeCommentId = '00000000-0000-4000-8000-000000000010';
const artifactReferenceId = '00000000-0000-4000-8000-000000000030';
const originalArtifactReferenceId = '00000000-0000-4000-8000-000000000031';
const nativeProgressId = '00000000-0000-4000-8000-000000000031';
const linkedArtifactReferenceId = '00000000-0000-4000-8000-000000000033';
const addedArtifactReferenceId = '00000000-0000-4000-8000-000000000034';
const otherTaskId = '00000000-0000-4000-8000-000000000035';
const sourceProgressId = '00000000-0000-4000-8000-000000000050';
const ciRunUrl = 'https://github.com/abbottis/ArkeBraid/actions/runs/99';
const addedCiRunUrl = 'https://github.com/abbottis/ArkeBraid/actions/runs/100';
const topoRootId = '00000000-0000-4000-8000-000000000020';
const topoChildId = '00000000-0000-4000-8000-000000000021';
const topoSiblingId = '00000000-0000-4000-8000-000000000022';
const topoGrandchildId = '00000000-0000-4000-8000-000000000023';
const reviewPolicyId = '00000000-0000-4000-8000-000000000060';
const reviewRequestId = '00000000-0000-4000-8000-000000000061';
const reviewDecisionId = '00000000-0000-4000-8000-000000000062';
const reviewGenerationId = '00000000-0000-4000-8000-000000000063';
const otherReviewPolicyId = '00000000-0000-4000-8000-000000000064';
const recurrenceSeriesId = '00000000-0000-4000-8000-000000000070';
const recurrenceStart = '2026-11-16';
const milestoneId = '00000000-0000-4000-8000-000000000080';
const otherMilestoneId = '00000000-0000-4000-8000-000000000081';

const sessionHash = 'a'.repeat(64);
const tokenHash = 'b'.repeat(64);
const key = 'import-key-0001';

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
  principalId: agentId,
  proof: { kind: 'api_token', tokenId, tokenHash },
};

type Task = ProjectExport['tasks'][number];

function makeTask(id: string, parentId: string | null, number: number): Task {
  return {
    id,
    number,
    title: `Task ${number}`,
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    priority: 'normal',
    position: 0,
    due_date: null,
    pull_enabled: false,
    parent_id: parentId,
    origin_idea_id: null,
    assignee_id: null,
    created_by_id: participantId,
    label_ids: [],
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
  };
}

function makeQuestion(
  id: string,
  taskId: string,
): ProjectExport['questions'][number] {
  return {
    id,
    task_id: taskId,
    requester_id: participantId,
    addressee_id: participantId,
    text: 'Is the scope final?',
    choices: ['yes', 'no'],
    blocking: false,
    state: 'open',
    version: 1,
    answer_revision: 0,
    created_at: instant,
    updated_at: instant,
  };
}

function makeComment(
  id: string,
  taskId: string,
): ProjectExport['comments'][number] {
  return {
    id,
    task_id: taskId,
    question_id: null,
    author_id: participantId,
    text: 'A comment',
    created_at: instant,
  };
}

function makeBundle(): ProjectExport {
  return {
    format: 'arkebraid.project.export',
    schema_version: 1,
    exported_at: instant,
    project: {
      id: projectId,
      name: 'Exported project',
      description: 'description',
      objective: 'objective',
      working_rules: 'rules',
      status: 'active',
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      created_at: instant,
      updated_at: instant,
    },
    participants: [{ id: participantId, kind: 'human', display_name: 'Ada' }],
    labels: [
      {
        id: labelId,
        name: 'bug',
        color: 'red',
        description: '',
        created_at: instant,
        updated_at: instant,
      },
    ],
    ideas: [],
    tasks: [
      makeTask(rootTaskId, null, 1),
      makeTask(childTaskId, rootTaskId, 2),
    ],
    dependencies: [
      {
        prerequisite_task_id: rootTaskId,
        dependent_task_id: childTaskId,
        created_by_id: participantId,
        created_at: instant,
      },
    ],
    external_dependencies: [
      {
        direction: 'prerequisite',
        local_task_id: rootTaskId,
        external_project_ref: null,
        external_task_ref: null,
        satisfied: false,
      },
    ],
    manual_blockers: [],
    task_completions: [],
    questions: [makeQuestion(questionId, childTaskId)],
    answer_revisions: [],
    question_events: [],
    task_progress: [],
    comments: [makeComment(commentId, childTaskId)],
    external_links: [],
  };
}

function makeMergeBundle(): ProjectExport {
  return {
    ...makeBundle(),
    tasks: [makeTask(mergeTaskId, null, 7)],
    dependencies: [],
    external_dependencies: [],
    questions: [makeQuestion(mergeQuestionId, mergeTaskId)],
    comments: [makeComment(mergeCommentId, mergeTaskId)],
  };
}

function cyclicBundle(): ProjectExport {
  const bundle = makeBundle();
  const root = bundle.tasks[0];
  const child = bundle.tasks[1];
  if (root === undefined || child === undefined) throw new Error('fixture');
  return {
    ...bundle,
    tasks: [
      { ...root, parent_id: child.id },
      { ...child, parent_id: root.id },
    ],
  };
}

function makeArtifactReferenceRow(taskId: string): Record<string, unknown> {
  return {
    id: artifactReferenceId,
    task_id: taskId,
    progress_id: null,
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '99',
    url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: participantId,
    created_at: instant,
  };
}

function makeV3Bundle(): ProjectExport {
  const base = makeBundle() as unknown as Record<string, unknown>;
  delete base.external_links;
  return {
    ...base,
    schema_version: 3,
    decisions: [],
    decision_revisions: [],
    decision_revision_links: [],
    decision_events: [],
    artifact_references: [makeArtifactReferenceRow(rootTaskId)],
  } as unknown as ProjectExport;
}

function makeLinkedArtifactReference(
  id: string,
  taskId: string,
  progressId: string | null,
  url: string,
  externalRef = '99',
  createdById = participantId,
): ProjectExportV3['artifact_references'][number] {
  return {
    id,
    task_id: taskId,
    progress_id: progressId,
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: externalRef,
    url,
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: createdById,
    created_at: instant,
  };
}

function makeExistingReferenceRow(
  id: string,
  taskId: string,
  progressId: string | null,
  url: string,
  createdById = participantId,
): FakeState['externalLinks'][number] {
  return {
    id,
    task_id: taskId,
    progress_id: progressId,
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '99',
    url,
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: createdById,
    created_at: instant,
  };
}

function makeV3MergeBundle(
  taskId: string,
  references: ProjectExportV3['artifact_references'],
  progressId = nativeProgressId,
): ProjectExportV3 {
  const base = makeBundle() as unknown as Record<string, unknown>;
  delete base.external_links;
  return {
    ...base,
    schema_version: 3,
    tasks: [makeTask(taskId, null, 7)],
    dependencies: [],
    external_dependencies: [],
    questions: [makeQuestion(mergeQuestionId, taskId)],
    comments: [makeComment(mergeCommentId, taskId)],
    task_progress: [
      {
        id: progressId,
        task_id: taskId,
        generation: '00000000-0000-4000-8000-000000000040',
        author_id: participantId,
        kind: 'result',
        note: 'Linked progress',
        question_id: null,
        released: false,
        handoff_receipt: null,
        created_at: instant,
      },
    ],
    decisions: [],
    decision_revisions: [],
    decision_revision_links: [],
    decision_events: [],
    artifact_references: references,
  } as unknown as ProjectExportV3;
}

const submissionId = '00000000-0000-4000-8000-000000000060';
const evidenceId = '00000000-0000-4000-8000-000000000061';
const verificationId = '00000000-0000-4000-8000-000000000062';
const verifierId = '00000000-0000-4000-8000-000000000063';
const criterionDigest = 'a'.repeat(64);

function makeSubmission(
  taskId: string,
  id = submissionId,
): ProjectExportV4['task_submissions'][number] {
  return {
    id,
    task_id: taskId,
    task_version: 3,
    submitter_id: participantId,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    result: 'done',
    created_at: instant,
    restored: false,
  };
}

function makeEvidenceRow(
  taskId: string,
  overrides: Record<string, unknown> = {},
  id = evidenceId,
): ProjectExportV4['task_evidence'][number] {
  return {
    id,
    task_id: taskId,
    provenance: 'self_report',
    artifact_id: artifactReferenceId,
    source_artifact_id: null,
    author_id: participantId,
    subject_id: null,
    evidence_id: null,
    submission_id: null,
    progress_id: null,
    task_version: 3,
    artifact: {
      provider: 'github',
      kind: 'ci_run',
      repo_owner: 'abbottis',
      repo_name: 'ArkeBraid',
      external_ref: '99',
      url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
      revision: null,
      commit: null,
      observed_commit: null,
      observed_state: null,
    },
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    verdict: 'satisfied',
    created_at: instant,
    restored: false,
    ...overrides,
  };
}

function makeStoredSubmission(
  taskId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: submissionId,
    task_id: taskId,
    task_version: 3,
    submitter_id: ownerId,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    result: 'done',
    restored: true,
    source_author_id: participantId,
    source_created_at: instant,
    source_created_at_iso: instantMicro,
    created_at: instant,
    created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeStoredEvidenceRow(
  taskId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: evidenceId,
    task_id: taskId,
    provenance: 'self_report',
    artifact_id: deterministicUuid(
      `${projectId}:artifactReference:${artifactReferenceId}`,
    ),
    source_artifact_id: artifactReferenceId,
    author_id: ownerId,
    subject_id: null,
    evidence_id: null,
    submission_id: null,
    progress_id: null,
    task_version: 3,
    artifact_provider: 'github',
    artifact_kind: 'ci_run',
    artifact_repo_owner: 'abbottis',
    artifact_repo_name: 'ArkeBraid',
    artifact_external_ref: '99',
    artifact_url: ciRunUrl,
    artifact_revision: null,
    artifact_commit: null,
    artifact_observed_commit: null,
    artifact_observed_state: null,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    verdict: 'satisfied',
    restored: true,
    source_provenance: 'self_report',
    source_author_id: participantId,
    source_subject_id: null,
    source_created_at: instant,
    source_created_at_iso: instantMicro,
    created_at: instant,
    created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeV4Bundle(): ProjectExportV4 {
  const base = makeV3Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 4,
    task_submissions: [makeSubmission(rootTaskId)],
    task_evidence: [makeEvidenceRow(rootTaskId)],
  } as unknown as ProjectExportV4;
}

function makeV4MergeBundle(
  submissions: ReturnType<typeof makeSubmission>[],
  evidence: ReturnType<typeof makeEvidenceRow>[],
): ProjectExportV4 {
  const base = makeV3MergeBundle(mergeTaskId, []) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...base,
    schema_version: 4,
    task_submissions: submissions,
    task_evidence: evidence,
  } as unknown as ProjectExportV4;
}

type ReviewPolicyEntry = ProjectExportV5['review_policies'][number];
type ReviewRequestEntry = ProjectExportV5['review_requests'][number];
type ReviewDecisionEntry = ProjectExportV5['review_decisions'][number];

function makeReviewPolicy(
  overrides: Record<string, unknown> = {},
): ReviewPolicyEntry {
  return {
    id: reviewPolicyId,
    mode: 'review',
    revision_version: 1,
    actor_id: participantId,
    created_at: instant,
    restored: false,
    ...overrides,
  } as ReviewPolicyEntry;
}

function makeReviewRequest(
  taskId: string,
  overrides: Record<string, unknown> = {},
): ReviewRequestEntry {
  return {
    id: reviewRequestId,
    task_id: taskId,
    submission_id: submissionId,
    mode: 'claimed',
    request_version: 1,
    task_version: 3,
    expected_task_version: 3,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    generation: reviewGenerationId,
    requested_by_id: participantId,
    requested_at: instant,
    restored: false,
    ...overrides,
  } as ReviewRequestEntry;
}

function makeReviewDecision(
  overrides: Record<string, unknown> = {},
): ReviewDecisionEntry {
  return {
    id: reviewDecisionId,
    request_id: reviewRequestId,
    decision: 'accepted',
    reviewer_id: agentId,
    reason: '',
    decided_at: instant,
    restored: false,
    ...overrides,
  } as ReviewDecisionEntry;
}

function makeV5Bundle(
  policies: ReviewPolicyEntry[] = [makeReviewPolicy()],
  requests: ReviewRequestEntry[] = [makeReviewRequest(rootTaskId)],
  decisions: ReviewDecisionEntry[] = [makeReviewDecision()],
): ProjectExportV5 {
  const base = makeV4Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 5,
    review_policies: policies,
    review_requests: requests,
    review_decisions: decisions,
  } as unknown as ProjectExportV5;
}

function makeV5MergeBundle(
  taskId: string,
  policies: ReviewPolicyEntry[] = [makeReviewPolicy()],
  requests: ReviewRequestEntry[] = [makeReviewRequest(taskId)],
  decisions: ReviewDecisionEntry[] = [makeReviewDecision()],
): ProjectExportV5 {
  const base = makeV4MergeBundle(
    [makeSubmission(taskId)],
    [makeEvidenceRow(taskId)],
  ) as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 5,
    review_policies: policies,
    review_requests: requests,
    review_decisions: decisions,
  } as unknown as ProjectExportV5;
}

function makeStoredReviewPolicy(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: reviewPolicyId,
    mode: 'review',
    revision_version: 1,
    actor_id: ownerId,
    restored: true,
    source_actor_id: participantId,
    created_at_iso: instantMicro,
    source_created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeStoredReviewRequest(
  taskId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: reviewRequestId,
    task_id: taskId,
    submission_id: submissionId,
    mode: 'claimed',
    request_version: 1,
    task_version: 3,
    expected_task_version: 3,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    generation: reviewGenerationId,
    requested_by_id: ownerId,
    restored: true,
    source_requested_by_id: participantId,
    created_at_iso: instantMicro,
    source_created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeStoredReviewDecision(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: reviewDecisionId,
    request_id: reviewRequestId,
    decision: 'accepted',
    reviewer_id: agentId,
    reason: '',
    restored: true,
    source_reviewer_id: agentId,
    created_at_iso: instantMicro,
    source_created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeV2Bundle(): ProjectExportV2 {
  const base = makeBundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 2,
    decisions: [],
    decision_revisions: [],
    decision_revision_links: [],
    decision_events: [],
  } as unknown as ProjectExportV2;
}

interface FakeState {
  members: string[];
  principals: { id: string; kind: 'human' | 'agent'; status: string }[];
  memberships: { principalId: string; role: 'owner' | 'member' }[];
  credentials: {
    id: string;
    principalId: string;
    kind: 'password' | 'api_token';
    version: number;
    secretHash: string | null;
  }[];
  sessions: {
    sessionHash: string;
    principalId: string;
    credentialVersion: number;
    generation: string;
  }[];
  project: Record<string, unknown>;
  labels: Record<string, unknown>[];
  ideas: { id: string }[];
  tasks: Record<string, unknown>[];
  dependencies: { prerequisite: string; dependent: string }[];
  blockers: { id: string; task_id: string; active: boolean }[];
  completions: { id: string }[];
  questions: { id: string }[];
  revisions: { id: string; question_id: string; revision: number }[];
  events: { id: string; question_id: string; question_version: number }[];
  progress: { id: string; task_id: string }[];
  comments: { id: string }[];
  submissions: Record<string, unknown>[];
  evidence: Record<string, unknown>[];
  reviewPolicies: Record<string, unknown>[];
  reviewRequests: Record<string, unknown>[];
  reviewDecisions: Record<string, unknown>[];
  pendingReviews: Record<string, unknown>[];
  series: Record<string, unknown>[];
  seriesRevisions: Record<string, unknown>[];
  occurrences: Record<string, unknown>[];
  milestones: Record<string, unknown>[];
  milestoneLinks: Record<string, unknown>[];
  externalLinks: {
    id: string;
    task_id: string;
    progress_id: string | null;
    provider: string;
    kind: string;
    repo_owner: string | null;
    repo_name: string | null;
    external_ref: string | null;
    url?: string;
    title?: string;
    label?: string | null;
    source?: string | null;
    revision?: string | null;
    commit?: string | null;
    version?: string | null;
    cached_state?: string | null;
    cached_synced_at?: string | null;
    created_by_id?: string;
    created_at?: string;
  }[];
  nextTaskNumber: number;
  audits: {
    event: string;
    subjectId?: unknown;
    metadata: Record<string, unknown>;
  }[];
  inserts: { sql: string; params: readonly unknown[] }[];
  queries: string[];
}

interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}

function projectRow(): Record<string, unknown> {
  return {
    id: projectId,
    workspace_id: workspaceId,
    name: 'Target project',
    description: '',
    objective: '',
    working_rules: '',
    repo_url: null,
    repo_default_branch: null,
    repo_monorepo_dir: null,
    status: 'active',
    version: 1,
    created_at: new Date(instant),
    updated_at: new Date(instant),
  };
}

function seedState(): FakeState {
  return {
    members: [ownerId, agentId],
    principals: [
      { id: ownerId, kind: 'human', status: 'active' },
      { id: agentId, kind: 'agent', status: 'active' },
    ],
    memberships: [
      { principalId: ownerId, role: 'owner' },
      { principalId: agentId, role: 'member' },
    ],
    credentials: [
      {
        id: ownerId,
        principalId: ownerId,
        kind: 'password',
        version: 1,
        secretHash: null,
      },
      {
        id: tokenId,
        principalId: agentId,
        kind: 'api_token',
        version: 1,
        secretHash: tokenHash,
      },
    ],
    sessions: [
      {
        sessionHash,
        principalId: ownerId,
        credentialVersion: 1,
        generation: '1',
      },
    ],
    project: projectRow(),
    labels: [{ id: existingLabelId, name_key: 'bug' }],
    ideas: [],
    tasks: [{ id: existingTaskId, number: 7 }],
    dependencies: [],
    blockers: [],
    completions: [],
    questions: [{ id: mergeQuestionId }],
    revisions: [],
    events: [],
    progress: [],
    comments: [],
    submissions: [],
    evidence: [],
    reviewPolicies: [],
    reviewRequests: [],
    reviewDecisions: [],
    pendingReviews: [],
    series: [],
    seriesRevisions: [],
    occurrences: [],
    milestones: [],
    milestoneLinks: [],
    externalLinks: [],
    nextTaskNumber: 100,
    audits: [],
    inserts: [],
    queries: [],
  };
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function result(rows: Record<string, unknown>[]): QueryResult {
  return { rows, rowCount: rows.length };
}

function route(
  state: FakeState,
  sql: string,
  params: readonly unknown[],
): QueryResult {
  state.queries.push(sql);
  const empty: QueryResult = { rows: [], rowCount: 0 };
  if (
    sql.startsWith('BEGIN') ||
    sql === 'COMMIT' ||
    sql === 'ROLLBACK' ||
    sql.startsWith('SET LOCAL')
  )
    return empty;
  if (sql.includes('pg_advisory_xact_lock')) return empty;
  if (sql.includes('INSERT INTO public.activity_log')) {
    // Two shapes share this table: the audit helper passes the actor and five
    // placeholders, while the recurrence park writes a system-attributed row
    // with a literal NULL actor and four placeholders.
    const systemAttributed = params.length === 4;
    const offset = systemAttributed ? -1 : 0;
    state.audits.push({
      event: String(params[2 + offset]),
      subjectId: params[3 + offset],
      metadata: JSON.parse(String(params[4 + offset])) as Record<
        string,
        unknown
      >,
    });
    return empty;
  }
  if (sql.includes('FROM public.activity_log')) {
    const [, projectId, seriesId, revision] = params;
    const parked = state.audits.some(
      (entry) =>
        entry.event === 'recurrence_authority_lost' &&
        entry.metadata.project_id === projectId &&
        entry.subjectId === seriesId &&
        String(entry.metadata.series_revision) === String(revision),
    );
    return parked ? result([{ parked: '1' }]) : empty;
  }
  if (sql.includes('public.idempotency_records')) return empty;
  if (sql.includes('SELECT now()') || sql.includes('clock_timestamp() AS now'))
    return result([{ now: new Date(instant).toISOString() }]);

  if (
    sql.includes(
      "kind = 'password' AND version = $3 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.principalId === params[1] &&
        entry.kind === 'password' &&
        entry.version === params[2],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes(
      "kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL FOR SHARE",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes(
      "kind = 'api_token' AND secret_hash = $4 AND revoked_at IS NULL AND expires_at > clock_timestamp()",
    )
  ) {
    const row = state.credentials.find(
      (entry) =>
        entry.id === params[0] &&
        entry.principalId === params[2] &&
        entry.kind === 'api_token' &&
        entry.secretHash === params[3],
    );
    return row === undefined ? empty : result([{ id: row.id }]);
  }
  if (
    sql.includes('FROM public.auth_accounts AS a JOIN public.sessions AS s')
  ) {
    const row = state.sessions.find(
      (entry) =>
        entry.sessionHash === params[3] &&
        entry.principalId === params[1] &&
        entry.credentialVersion === params[2] &&
        entry.generation === params[4],
    );
    return row === undefined ? empty : result([{ id: row.sessionHash }]);
  }
  if (sql.includes('SELECT kind, status FROM public.principals')) {
    const row = state.principals.find((entry) => entry.id === params[1]);
    return row === undefined
      ? empty
      : result([{ kind: row.kind, status: row.status }]);
  }
  if (sql.includes('FROM public.principals')) return empty;
  if (sql.includes('SELECT role FROM public.memberships')) {
    const row = state.memberships.find(
      (entry) => entry.principalId === params[1],
    );
    return row === undefined ? empty : result([{ role: row.role }]);
  }
  if (sql.includes('FROM public.sessions WHERE session_hash = $1')) {
    const row = state.sessions.find((entry) => entry.sessionHash === params[0]);
    return row === undefined
      ? empty
      : result([{ session_hash: row.sessionHash }]);
  }
  if (sql.includes('FROM public.projects AS p')) {
    return result([state.project]);
  }
  if (sql.includes('SELECT principal_id FROM public.memberships')) {
    return result(state.members.map((id) => ({ principal_id: id })));
  }
  if (sql.includes('FROM public.projects WHERE workspace_id=$1 AND id=$2')) {
    return result([{ next_task_number: state.nextTaskNumber }]);
  }
  if (sql.includes('FROM public.project_labels')) return result(state.labels);
  if (sql.includes('FROM public.ideas')) return result(state.ideas);
  if (sql.includes('FROM public.task_dependencies'))
    return result(state.dependencies);
  if (sql.includes('FROM public.manual_blockers'))
    return result(state.blockers);
  if (sql.includes('FROM public.task_completions'))
    return result(state.completions);
  if (sql.includes('FROM public.questions')) return result(state.questions);
  if (sql.includes('FROM public.answer_revisions'))
    return result(state.revisions);
  if (sql.includes('FROM public.question_events')) return result(state.events);
  if (sql.includes('FROM public.task_progress')) return result(state.progress);
  if (sql.includes('FROM public.comments')) return result(state.comments);
  if (sql.includes('FROM public.task_submissions'))
    return result(state.submissions);
  if (sql.includes('FROM public.task_evidence')) return result(state.evidence);
  if (sql.includes('FROM public.task_review_pending'))
    return result(state.pendingReviews);
  if (sql.includes('FROM public.task_series_revisions'))
    return result(state.seriesRevisions);
  if (sql.includes('FROM public.task_series')) return result(state.series);
  if (sql.includes('FROM public.recurrence_occurrences'))
    return result(state.occurrences);
  if (sql.includes('FROM public.project_milestones'))
    return result(
      state.milestones.filter((row) => row.project_id === params[1]),
    );
  if (sql.includes('FROM public.task_milestone_links'))
    return result(
      state.milestoneLinks.filter((row) => row.project_id === params[1]),
    );
  if (sql.includes('FROM public.project_review_policies'))
    return result(state.reviewPolicies);
  if (sql.includes('FROM public.task_review_decisions AS d'))
    return result(state.reviewDecisions);
  if (sql.includes('FROM public.task_reviews'))
    return result(state.reviewRequests);
  if (sql.includes('FROM public.task_external_links')) {
    const legacyOnly =
      sql.includes("provider='github'") &&
      sql.includes("kind IN ('pull_request','commit')");
    return result(
      legacyOnly
        ? state.externalLinks.filter(
            (row) =>
              row.provider === 'github' &&
              (row.kind === 'pull_request' || row.kind === 'commit'),
          )
        : state.externalLinks,
    );
  }
  if (sql.includes('FROM public.decisions')) return empty;
  if (sql.includes('FROM public.decision_revisions')) return empty;
  if (sql.includes('FROM public.decision_revision_links')) return empty;
  if (sql.includes('FROM public.decision_events')) return empty;
  if (sql.includes('SELECT version FROM public.tasks'))
    return result(state.tasks.filter((row) => row.id === params[2]));
  if (sql.includes('UPDATE public.tasks SET version = version + 1')) {
    const task = state.tasks.find((row) => row.id === params[2]);
    if (task === undefined) return empty;
    task.version = Number(task.version) + 1;
    return { rows: [], rowCount: 1 };
  }
  if (sql.includes('FROM public.tasks')) return result(state.tasks);
  if (/^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+public\./iu.test(sql)) {
    if (/^\s*INSERT\s+INTO\s+public\./iu.test(sql)) {
      state.inserts.push({ sql, params });
      // Apply the two V7 tables so a repeated import can observe them.
      if (sql.includes('INSERT INTO public.project_milestones'))
        state.milestones.push({
          id: params[0],
          project_id: params[2],
          name: params[3],
          description: params[4],
          target_date: params[5],
          state: params[6],
          version: 1,
          created_by_id: params[7],
          created_at_iso: params[8],
          archived_at_iso: params[9],
          archived_by_id: params[10],
        });
      if (sql.includes('INSERT INTO public.task_milestone_links'))
        state.milestoneLinks.push({
          milestone_id: params[3],
          project_id: params[1],
          task_id: params[2],
          created_by_id: params[4],
          created_at_iso: params[5],
        });
    }
    return empty;
  }
  throw new Error(`Unrouted SQL: ${sql}`);
}

class FakeClient {
  private snapshot: { inserts: number; audits: number } | null = null;

  constructor(private readonly state: FakeState) {}

  async query(sql: string, params?: readonly unknown[]): Promise<QueryResult> {
    const normalized = normalize(sql);
    // A rejected import rolls the whole transaction back, so a negative apply
    // test can assert that no row or audit change survives.
    if (normalized.startsWith('BEGIN'))
      this.snapshot = {
        inserts: this.state.inserts.length,
        audits: this.state.audits.length,
      };
    const result = await route(this.state, normalized, params ?? []);
    if (normalized === 'ROLLBACK' && this.snapshot !== null) {
      this.state.inserts.length = this.snapshot.inserts;
      this.state.audits.length = this.snapshot.audits;
    }
    return result;
  }

  on(): void {}
  off(): void {}
  release(): void {}
}

function fakePool(state: FakeState): Pool {
  return {
    connect: async () => new FakeClient(state) as unknown as PoolClient,
    query: async (sql: string, params?: readonly unknown[]) =>
      route(state, normalize(sql), params ?? []),
  } as unknown as Pool;
}

function writes(state: FakeState): string[] {
  return state.queries.filter((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql));
}

/** Writes that change project content, ignoring idempotency bookkeeping. */
function domainWrites(state: FakeState): string[] {
  return writes(state).filter((sql) => !/idempotency_records/i.test(sql));
}

describe('deterministicUuid', () => {
  it('derives the identical RFC-4122 v4 UUID for the same seed', () => {
    const first = deterministicUuid('project:task:1');
    const second = deterministicUuid('project:task:1');
    expect(first).toBe(second);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('derives distinct UUIDs for distinct seeds', () => {
    const ids = new Set([
      deterministicUuid('seed-a'),
      deterministicUuid('seed-b'),
      deterministicUuid('seed-c'),
    ]);
    expect(ids.size).toBe(3);
  });
});

describe('sortTasksTopologically', () => {
  it('places children after their parents while keeping sibling order', () => {
    const root = makeTask(topoRootId, null, 1);
    const child = makeTask(topoChildId, topoRootId, 2);
    const sibling = makeTask(topoSiblingId, topoRootId, 3);
    const grandchild = makeTask(topoGrandchildId, topoChildId, 4);
    const sorted = sortTasksTopologically([grandchild, sibling, child, root]);
    expect(sorted.map((task) => task.id)).toEqual([
      topoRootId,
      topoSiblingId,
      topoChildId,
      topoGrandchildId,
    ]);
  });
});

describe('emptyImportCounts', () => {
  it('starts every one of the twelve counters at zero', () => {
    const counts = emptyImportCounts();
    expect(Object.keys(counts)).toHaveLength(12);
    expect(counts).toEqual({
      labels: 0,
      ideas: 0,
      tasks: 0,
      dependencies: 0,
      manual_blockers: 0,
      task_completions: 0,
      questions: 0,
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 0,
      external_links: 0,
    });
  });
});

describe('importProjectCreate', () => {
  it('rejects a cyclic bundle before opening a database connection', async () => {
    let connected = false;
    const pool = {
      connect: async () => {
        connected = true;
        throw new Error('connect must not be called');
      },
      query: async () => {
        connected = true;
        throw new Error('query must not be called');
      },
    } as unknown as Pool;

    await expect(
      importProjectCreate(pool, owner, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: cyclicBundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'validation_failed' });
    expect(connected).toBe(false);
  });

  it('rejects a non-owner agent API-token actor with forbidden', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), agent, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: makeBundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'forbidden' });
  });

  it('previews create_new without any write query', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      bundle: makeBundle(),
    });

    expect(outcome.replayed).toBe(false);
    expect(outcome.value.strategy).toBe('create_new');
    expect(outcome.value.dry_run).toBe(true);
    expect(outcome.value.project_id).toBeNull();
    expect(outcome.value.created).toEqual({
      labels: 1,
      ideas: 0,
      tasks: 2,
      dependencies: 1,
      manual_blockers: 0,
      task_completions: 0,
      questions: 1,
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 1,
      external_links: 0,
    });
    expect(outcome.value.skipped).toEqual(emptyImportCounts());
    expect(outcome.value.appended_history).toEqual({
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 0,
    });
    expect(outcome.value.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unmapped participant'),
        expect.stringContaining('External dependency'),
      ]),
    );
    expect(writes(state)).toEqual([]);
  });

  it('imports a V3 bundle with artifact references only, no legacy link collection', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      restore_decisions: true,
      bundle: makeV3Bundle(),
    });

    const value = outcome.value as Extract<
      typeof outcome.value,
      { schema_version: 3 }
    >;
    expect(value.schema_version).toBe(3);
    expect(value.created.external_links).toBe(0);
    expect(value.created.artifact_references).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('counts an identical duplicate V3 create reference as skipped on preview and write', async () => {
    const duplicateBundle = (): ProjectExportV3 => {
      const bundle = makeV3Bundle();
      (
        bundle as unknown as { artifact_references: unknown[] }
      ).artifact_references = [
        makeArtifactReferenceRow(rootTaskId),
        makeLinkedArtifactReference(
          linkedArtifactReferenceId,
          rootTaskId,
          null,
          ciRunUrl,
        ),
      ];
      return bundle as unknown as ProjectExportV3;
    };

    const previewState = seedState();
    const preview = await importProjectCreate(
      fakePool(previewState),
      owner,
      key,
      {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle: duplicateBundle(),
      },
    );
    const previewValue = preview.value as Extract<
      typeof preview.value,
      { schema_version: 3 }
    >;
    expect(previewValue.created.artifact_references).toBe(1);
    expect(previewValue.skipped.artifact_references).toBe(1);
    expect(previewValue.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Duplicate artifact reference identity'),
      ]),
    );
    expect(writes(previewState)).toEqual([]);

    const appliedState = seedState();
    const applied = await importProjectCreate(
      fakePool(appliedState),
      owner,
      key,
      {
        strategy: 'create_new',
        dry_run: false,
        restore_decisions: true,
        bundle: duplicateBundle(),
      },
    );
    const appliedValue = applied.value as Extract<
      typeof applied.value,
      { schema_version: 3 }
    >;
    expect(appliedValue.created.artifact_references).toBe(
      previewValue.created.artifact_references,
    );
    expect(appliedValue.skipped.artifact_references).toBe(
      previewValue.skipped.artifact_references,
    );
    expect(
      writes(appliedState).some((sql) =>
        sql.includes('INSERT INTO public.task_external_links'),
      ),
    ).toBe(true);
    const record = appliedState.audits.find(
      (entry) => entry.event === 'project_imported',
    );
    expect(record).toBeDefined();
    expect(record?.metadata['created']).toMatchObject({
      artifact_references: previewValue.created.artifact_references,
    });
    expect(record?.metadata['skipped']).toMatchObject({
      artifact_references: previewValue.skipped.artifact_references,
    });
  });

  it('round-trips a legacy GitHub URL whose repository case differs from the typed identity', async () => {
    const legacyUrl =
      'https://github.com/Abbottis/ArkeBraid/pull/123?diff=split';
    const bundle = makeV3Bundle();
    (
      bundle as unknown as {
        artifact_references: ProjectExportV3['artifact_references'];
      }
    ).artifact_references = [
      {
        ...makeLinkedArtifactReference(
          artifactReferenceId,
          rootTaskId,
          null,
          legacyUrl,
          '123',
        ),
        kind: 'pull_request' as const,
      },
    ];
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      bundle,
    });
    const value = outcome.value as Extract<
      typeof outcome.value,
      { schema_version: 3 }
    >;
    expect(value.created.artifact_references).toBe(1);
    expect(value.skipped.artifact_references).toBe(0);
    /**
     * The typed repository identity is compared case-insensitively but the
     * historical URL and the literal typed values are stored unchanged.
     */
    const insert = state.inserts.find((entry) =>
      entry.sql.includes('INSERT INTO public.task_external_links'),
    );
    expect(insert).toBeDefined();
    expect(insert?.params[7]).toBe('abbottis');
    expect(insert?.params[8]).toBe('ArkeBraid');
    expect(insert?.params[10]).toBe(legacyUrl);
  });

  it('rejects a legacy GitHub URL with an upper-case host in preview and write', async () => {
    /**
     * URL parsing lower-cases the host, so without the exact persisted prefix
     * check this would pass preview and only fail the database CHECK on write.
     */
    const uppercaseHostUrl = 'https://GitHub.com/Abbottis/ArkeBraid/pull/123';
    const bundle = makeV3Bundle();
    (
      bundle as unknown as {
        artifact_references: ProjectExportV3['artifact_references'];
      }
    ).artifact_references = [
      {
        ...makeLinkedArtifactReference(
          artifactReferenceId,
          rootTaskId,
          null,
          uppercaseHostUrl,
          '123',
        ),
        kind: 'pull_request' as const,
      },
    ];
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'validation_failed' });
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: false,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects a V3 create bundle whose references share an identity with different meaning', async () => {
    const state = seedState();
    const bundle = makeV3Bundle();
    (
      bundle as unknown as { artifact_references: unknown[] }
    ).artifact_references = [
      makeArtifactReferenceRow(rootTaskId),
      {
        ...makeLinkedArtifactReference(
          linkedArtifactReferenceId,
          rootTaskId,
          null,
          ciRunUrl,
        ),
        title: 'conflicting meaning',
      },
    ];
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('requires restore_decisions for a V3 bundle', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: makeV3Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('rejects a non-owner agent API-token actor for V3 with forbidden', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), agent, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle: makeV3Bundle(),
      }),
    ).rejects.toMatchObject({ name: 'DomainError', code: 'forbidden' });
  });
});

describe('importProjectMerge', () => {
  it('previews merge_append_only without writes, skipping matches and appending the new comment', async () => {
    const state = seedState();
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        bundle: makeMergeBundle(),
      },
    );

    expect(outcome.replayed).toBe(false);
    expect(outcome.value.strategy).toBe('merge_append_only');
    expect(outcome.value.dry_run).toBe(true);
    expect(outcome.value.project_id).toBe(projectId);
    expect(outcome.value.created).toEqual(emptyImportCounts());
    expect(outcome.value.skipped).toEqual({
      ...emptyImportCounts(),
      labels: 1,
      tasks: 1,
      questions: 1,
    });
    expect(outcome.value.appended_history).toEqual({
      answer_revisions: 0,
      question_events: 0,
      task_progress: 0,
      comments: 1,
    });
    expect(writes(state)).toEqual([]);
  });

  it('skips an unchanged V3 self-merge reference linked to native progress', async () => {
    const state = seedState();
    state.progress = [{ id: nativeProgressId, task_id: existingTaskId }];
    state.externalLinks = [
      makeExistingReferenceRow(
        linkedArtifactReferenceId,
        existingTaskId,
        nativeProgressId,
        ciRunUrl,
        ownerId,
      ),
    ];
    const bundle = makeV3MergeBundle(existingTaskId, [
      makeLinkedArtifactReference(
        linkedArtifactReferenceId,
        existingTaskId,
        nativeProgressId,
        ciRunUrl,
        '99',
        ownerId,
      ),
    ]);
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      },
    );
    const value = outcome.value as Extract<
      typeof outcome.value,
      { schema_version: 3 }
    >;
    expect(value.created.artifact_references).toBe(0);
    expect(value.skipped.artifact_references).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('preserves a legacy pull request URL with query formatting through a V3 self-merge', async () => {
    const legacyUrl =
      'https://github.com/abbottis/ArkeBraid/pull/123?diff=split';
    const state = seedState();
    state.progress = [{ id: nativeProgressId, task_id: existingTaskId }];
    state.externalLinks = [
      {
        ...makeExistingReferenceRow(
          linkedArtifactReferenceId,
          existingTaskId,
          nativeProgressId,
          legacyUrl,
          ownerId,
        ),
        kind: 'pull_request',
        external_ref: '123',
      },
    ];
    const bundle = makeV3MergeBundle(existingTaskId, [
      {
        ...makeLinkedArtifactReference(
          linkedArtifactReferenceId,
          existingTaskId,
          nativeProgressId,
          legacyUrl,
          '123',
          ownerId,
        ),
        kind: 'pull_request' as const,
        created_at: '2026-11-16T17:00:00Z',
      },
    ]);
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      },
    );
    const value = outcome.value as Extract<
      typeof outcome.value,
      { schema_version: 3 }
    >;
    expect(value.created.artifact_references).toBe(0);
    expect(value.skipped.artifact_references).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('previews and applies a new V3 reference linked to existing native progress', async () => {
    const state = seedState();
    state.progress = [{ id: nativeProgressId, task_id: existingTaskId }];
    const bundle = makeV3MergeBundle(existingTaskId, [
      makeLinkedArtifactReference(
        addedArtifactReferenceId,
        existingTaskId,
        nativeProgressId,
        addedCiRunUrl,
        '100',
      ),
    ]);
    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      },
    );
    const previewValue = preview.value as Extract<
      typeof preview.value,
      { schema_version: 3 }
    >;
    expect(previewValue.created.artifact_references).toBe(1);
    expect(previewValue.skipped.artifact_references).toBe(0);
    expect(writes(state)).toEqual([]);

    const applied = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      },
    );
    const appliedValue = applied.value as Extract<
      typeof applied.value,
      { schema_version: 3 }
    >;
    expect(appliedValue.created.artifact_references).toBe(1);
    expect(
      writes(state).some((sql) =>
        sql.includes('INSERT INTO public.task_external_links'),
      ),
    ).toBe(true);
  });

  it('records V2 merge audit counters without the V3 artifact reference shape', async () => {
    const state = seedState();
    await importProjectMerge(fakePool(state), owner, projectId, key, {
      strategy: 'merge_append_only',
      dry_run: false,
      restore_decisions: true,
      bundle: makeV2Bundle(),
    });
    const record = state.audits.find(
      (entry) => entry.event === 'project_imported',
    );
    expect(record).toBeDefined();
    expect(record?.metadata['created']).not.toHaveProperty(
      'artifact_references',
    );
    expect(record?.metadata['skipped']).not.toHaveProperty(
      'artifact_references',
    );
  });

  it('rejects a V3 reference whose deterministic progress target belongs to another task', async () => {
    const state = seedState();
    state.tasks.push({ id: otherTaskId, number: 8 });
    const deterministicProgressId = deterministicUuid(
      `${projectId}:progress:${sourceProgressId}`,
    );
    state.progress = [{ id: deterministicProgressId, task_id: existingTaskId }];
    const bundle = makeV3MergeBundle(
      otherTaskId,
      [
        makeLinkedArtifactReference(
          addedArtifactReferenceId,
          otherTaskId,
          sourceProgressId,
          addedCiRunUrl,
          '100',
        ),
      ],
      sourceProgressId,
    );
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

describe('exportProject artifact reference projection', () => {
  it('exports only legacy GitHub links for V1/V2 and only artifact references for V3', async () => {
    const state = seedState();
    state.labels = [
      {
        id: existingLabelId,
        name: 'bug',
        color: 'blue',
        description: '',
        created_at: instant,
        updated_at: instant,
      },
    ];
    state.tasks = [
      {
        id: existingTaskId,
        number: 7,
        title: 'Exported task',
        description: '',
        acceptance_criteria: '',
        lifecycle: 'open',
        priority: 'normal',
        position: 1,
        due_date: null,
        pull_enabled: false,
        parent_id: null,
        origin_idea_id: null,
        assignee_id: null,
        created_by_id: ownerId,
        label_ids: [],
        trashed_at: null,
        trashed_by_id: null,
        created_at: instant,
        updated_at: instant,
      },
    ];
    state.questions = [];
    state.externalLinks = [
      {
        id: '00000000-0000-4000-8000-000000000060',
        task_id: existingTaskId,
        progress_id: null,
        provider: 'github',
        kind: 'pull_request',
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '7',
        url: 'https://github.com/abbottis/ArkeBraid/pull/7',
        title: 'Legacy link',
        label: null,
        source: 'user',
        revision: null,
        commit: null,
        version: null,
        cached_state: null,
        cached_synced_at: null,
        created_by_id: ownerId,
        created_at: instant,
      },
      {
        id: '00000000-0000-4000-8000-000000000061',
        task_id: existingTaskId,
        progress_id: null,
        provider: 'https',
        kind: 'document_url',
        repo_owner: null,
        repo_name: null,
        external_ref: null,
        url: 'https://example.test/spec',
        title: '',
        label: null,
        source: 'user',
        revision: null,
        commit: null,
        version: null,
        cached_state: null,
        cached_synced_at: null,
        created_by_id: ownerId,
        created_at: instant,
      },
    ];

    const v1 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
    )) as ProjectExport;
    expect(v1.schema_version).toBe(1);
    expect(v1.external_links.map((link) => link.id)).toEqual([
      '00000000-0000-4000-8000-000000000060',
    ]);
    expect('artifact_references' in v1).toBe(false);

    const v2 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
      'v2',
    )) as ProjectExportV2;
    expect(v2.schema_version).toBe(2);
    expect(v2.external_links.map((link) => link.id)).toEqual([
      '00000000-0000-4000-8000-000000000060',
    ]);
    expect('artifact_references' in v2).toBe(false);

    const v3 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
      'v3',
    )) as ProjectExportV3;
    expect(v3.schema_version).toBe(3);
    expect(v3.artifact_references.map((reference) => reference.id)).toEqual([
      '00000000-0000-4000-8000-000000000060',
      '00000000-0000-4000-8000-000000000061',
    ]);
    expect('external_links' in v3).toBe(false);
    expect(v3.decisions).toEqual([]);
    expect(v3.decision_revisions).toEqual([]);
    expect(v3.decision_revision_links).toEqual([]);
    expect(v3.decision_events).toEqual([]);
  });
});

describe('exportProject version selection', () => {
  it('returns the exact V5 envelope and a nonempty V6 recurrence graph', async () => {
    const state = seedState();
    // The default seed label/task/question are bare keys; export needs the
    // full projected columns.
    state.labels = [];
    state.tasks = [];
    state.questions = [];
    state.series = [
      {
        id: recurrenceSeriesId,
        state: 'active',
        current_revision: 1,
        next_local_date: null,
        skipped_through_local_date: null,
        created_at_iso: instantMicro,
        restored: false,
        source_state: null,
        source_created_at_iso: null,
      },
    ];
    state.seriesRevisions = [
      {
        series_id: recurrenceSeriesId,
        template_revision: 1,
        cadence: 'daily',
        interval: 1,
        weekday: null,
        month_day: null,
        start_local_date: recurrenceStart,
        end_local_date: null,
        timezone: 'UTC',
        due_date_offset_days: 0,
        planned: {
          title: 'Daily standup',
          description: '',
          acceptance_criteria: '',
          priority: 'normal',
          assignee_id: participantId,
          pull_enabled: false,
        },
        created_by_id: ownerId,
        created_at_iso: '2026-12-27T09:00:00.000000Z',
        restored: true,
        source_created_by_id: participantId,
        source_created_at_iso: instantMicro,
      },
    ];
    state.occurrences = [
      {
        series_id: recurrenceSeriesId,
        local_date: '2026-11-20',
        series_revision: 1,
        task_id: rootTaskId,
        created_at_iso: instantMicro,
      },
    ];

    const v5 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
      'v5',
    )) as ProjectExportV5;
    expect(v5.schema_version).toBe(5);
    expect('recurrence_series' in v5).toBe(false);
    expect('recurrence_occurrences' in v5).toBe(false);

    const v6 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
      'v6',
    )) as ProjectExportV6;
    expect(v6.schema_version).toBe(6);
    expect(v6.recurrence_series.map((series) => series.id)).toEqual([
      recurrenceSeriesId,
    ]);
    expect(v6.recurrence_series[0]).toMatchObject({
      state: 'active',
      current_revision: 1,
      restored: false,
    });
    expect(v6.recurrence_series_revisions[0]).toMatchObject({
      series_id: recurrenceSeriesId,
      template_revision: 1,
      cadence: 'daily',
      start_local_date: recurrenceStart,
      restored: true,
      created_by_id: participantId,
      created_at: instantMicro,
    });
    expect(v6.recurrence_occurrences[0]).toMatchObject({
      series_id: recurrenceSeriesId,
      local_date: '2026-11-20',
      series_revision: 1,
      task_id: rootTaskId,
    });
  });
});

describe('V4 evidence graph', () => {
  it('requires explicit decision consent and previews a V4 create without writes', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        bundle: makeV4Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    const preview = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      restore_decisions: true,
      bundle: makeV4Bundle(),
    });
    expect((preview.value as { schema_version?: number }).schema_version).toBe(
      4,
    );
    const previewCounts = preview.value.created as ProjectImportV4Counts;
    expect(previewCounts.task_submissions).toBe(1);
    expect(previewCounts.task_evidence).toBe(1);
    expect(previewCounts.artifact_references).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('restores V4 submissions and evidence with source attribution kept apart from local attribution', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      bundle: makeV4Bundle(),
    });

    expect((outcome.value as { schema_version?: number }).schema_version).toBe(
      4,
    );
    const createdCounts = outcome.value.created as ProjectImportV4Counts;
    expect(createdCounts.task_submissions).toBe(1);
    expect(createdCounts.task_evidence).toBe(1);

    const submission = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_submissions'),
    );
    expect(submission).toBeDefined();
    // Local submitter is remapped to the importing principal...
    expect(submission!.params[5]).toBe(ownerId);
    // ...while the original submitter and timestamp are preserved as provenance.
    expect(submission!.params[12]).toBe(true);
    expect(submission!.params[13]).toBe(participantId);
    expect(submission!.params[14]).toBe(instant);

    const evidence = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_evidence'),
    );
    expect(evidence).toBeDefined();
    expect(evidence!.params[4]).toBe('self_report');
    expect(evidence!.params[6]).toBe(ownerId);
    expect(evidence!.params[28]).toBe(true);
    expect(evidence!.params[29]).toBe('self_report');
    expect(evidence!.params[30]).toBe(participantId);
    expect(evidence!.params[33]).toBe(instant);
  });

  it('keeps a V4 self-merge idempotent with no new records, writes or audit', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    const bundle = makeV4MergeBundle(
      [makeSubmission(mergeTaskId)],
      [makeEvidenceRow(mergeTaskId)],
    );
    // Keep the bundle otherwise identical to the stored project so the only
    // possible effects are the evidence graph, which is fully matched.
    const noOp: ProjectExportV4 = {
      ...bundle,
      questions: [],
      comments: [],
      task_progress: [],
    };

    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle: noOp,
      },
    );
    const previewCreated = preview.value.created as ProjectImportV4Counts;
    const previewSkipped = preview.value.skipped as ProjectImportV4Counts;
    expect(previewCreated.task_submissions).toBe(0);
    expect(previewCreated.task_evidence).toBe(0);
    expect(previewSkipped.task_submissions).toBe(1);
    expect(previewSkipped.task_evidence).toBe(1);
    expect(writes(state)).toEqual([]);

    const applied = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle: noOp,
      },
    );
    expect(applied.replayed).toBe(false);
    const appliedCreated = applied.value.created as ProjectImportV4Counts;
    const appliedSkipped = applied.value.skipped as ProjectImportV4Counts;
    expect(appliedCreated.task_submissions).toBe(0);
    expect(appliedCreated.task_evidence).toBe(0);
    expect(appliedSkipped.task_submissions).toBe(1);
    expect(appliedSkipped.task_evidence).toBe(1);
    const evidenceWrites = writes(state).filter(
      (sql) =>
        sql.includes('public.task_submissions') ||
        sql.includes('public.task_evidence'),
    );
    expect(evidenceWrites).toEqual([]);
    expect(
      state.queries.some((sql) =>
        sql.includes('INSERT INTO public.activity_log'),
      ),
    ).toBe(false);
  });

  it('rejects a changed native-id row before any write', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [
      makeStoredSubmission(mergeTaskId, { criterion_digest: 'b'.repeat(64) }),
    ];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    const bundle = makeV4MergeBundle(
      [makeSubmission(mergeTaskId)],
      [makeEvidenceRow(mergeTaskId)],
    );

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    // The mismatch is rejected while planning, before any evidence INSERT.
    expect(
      writes(state).filter(
        (sql) =>
          sql.includes('public.task_submissions') ||
          sql.includes('public.task_evidence'),
      ),
    ).toEqual([]);
  });

  it('restores a source verification as restored_verified without local authority', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, verifierId];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    const bundle = makeV4MergeBundle(
      [makeSubmission(mergeTaskId)],
      [
        makeEvidenceRow(mergeTaskId),
        makeEvidenceRow(
          mergeTaskId,
          {
            provenance: 'verified',
            artifact_id: null,
            artifact: null,
            author_id: verifierId,
            subject_id: participantId,
            evidence_id: evidenceId,
            submission_id: submissionId,
            verdict: 'satisfied',
          },
          verificationId,
        ),
      ],
    );

    await importProjectMerge(fakePool(state), owner, projectId, key, {
      strategy: 'merge_append_only',
      dry_run: false,
      restore_decisions: true,
      bundle,
    });

    const verification = state.inserts.find(
      (insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence') &&
        insert.params[4] === 'restored_verified',
    );
    expect(verification).toBeDefined();
    // No local authority: the imported attestation has no live author/subject.
    expect(verification!.params[5]).toBeNull();
    expect(verification!.params[6]).toBeNull();
    expect(verification!.params[7]).toBeNull();
    expect(verification!.params[8]).toBe(evidenceId);
    expect(verification!.params[9]).toBe(submissionId);
    expect(verification!.params[29]).toBe('verified');
    expect(verification!.params[30]).toBe(verifierId);
    expect(verification!.params[31]).toBe(participantId);
    expect(verification!.params[32]).toBeNull();
  });

  it('restores a historical second-hop pair as restored_verified without local authority', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, verifierId];
    // This bundle is the re-export of a restored project: the attestation, the
    // report it attests and the original submission are all restored history.
    const bundle = makeV4MergeBundle(
      [{ ...makeSubmission(mergeTaskId), restored: true }],
      [
        { ...makeEvidenceRow(mergeTaskId), restored: true },
        makeEvidenceRow(
          mergeTaskId,
          {
            provenance: 'verified',
            artifact_id: null,
            artifact: null,
            author_id: verifierId,
            subject_id: participantId,
            evidence_id: evidenceId,
            submission_id: submissionId,
            verdict: 'satisfied',
            restored: true,
          },
          verificationId,
        ),
      ],
    );

    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      },
    );
    const created = outcome.value.created as ProjectImportV4Counts;
    expect(created.task_submissions).toBe(1);
    expect(created.task_evidence).toBe(2);

    const submission = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_submissions'),
    );
    expect(submission!.params[5]).toBe(ownerId);
    expect(submission!.params[12]).toBe(true);
    expect(submission!.params[13]).toBe(participantId);

    const verification = state.inserts.find(
      (insert) =>
        insert.sql.includes('INSERT INTO public.task_evidence') &&
        insert.params[4] === 'restored_verified',
    );
    expect(verification).toBeDefined();
    // The second hop stays historical: still no local author or subject.
    expect(verification!.params[5]).toBeNull();
    expect(verification!.params[6]).toBeNull();
    expect(verification!.params[7]).toBeNull();
    expect(verification!.params[29]).toBe('verified');
    expect(verification!.params[30]).toBe(verifierId);
    expect(verification!.params[31]).toBe(participantId);
    expect(verification!.params[32]).toBeNull();
  });

  it('restores a criterion-free external observation with its source facts intact', async () => {
    const state = seedState();
    const observation = makeEvidenceRow(rootTaskId, {
      provenance: 'external_observation',
      author_id: participantId,
      subject_id: null,
      evidence_id: null,
      submission_id: null,
      criterion_ref: null,
      criterion_version: null,
      criterion_digest: null,
      criterion_text: null,
      criteria_missing: null,
      verdict: 'unknown',
      source_artifact_id: artifactReferenceId,
    });
    const bundle: ProjectExportV4 = {
      ...makeV4Bundle(),
      task_evidence: [observation],
    };

    await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      bundle,
    });

    const inserted = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_evidence'),
    );
    expect(inserted).toBeDefined();
    expect(inserted!.params[4]).toBe('external_observation');
    // The live target id is planned; the original source id is kept separately.
    expect(typeof inserted!.params[5]).toBe('string');
    expect(inserted!.params[5]).not.toBe(artifactReferenceId);
    expect(inserted!.params[6]).toBe(ownerId);
    expect(inserted!.params[7]).toBeNull();
    expect(inserted!.params[11]).toBe(3);
    expect(inserted!.params[22]).toBeNull();
    expect(inserted!.params[27]).toBe('unknown');
    expect(inserted!.params[28]).toBe(true);
    expect(inserted!.params[29]).toBe('external_observation');
    expect(inserted!.params[30]).toBe(participantId);
    expect(inserted!.params[32]).toBe(artifactReferenceId);
  });

  it('rejects a cross-task submission link before any write', async () => {
    const bundle = makeV4Bundle();
    const malformed: ProjectExportV4 = {
      ...bundle,
      task_submissions: [makeSubmission(rootTaskId)],
      task_evidence: [
        makeEvidenceRow(childTaskId, { submission_id: submissionId }),
      ],
    };

    let connected = false;
    const pool = {
      connect: async () => {
        connected = true;
        throw new Error('connect must not be called');
      },
      query: async () => {
        connected = true;
        throw new Error('query must not be called');
      },
    } as unknown as Pool;

    await expect(
      importProjectCreate(pool, owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle: malformed,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(connected).toBe(false);
  });

  it('exports the V4 evidence graph with source attribution preserved', async () => {
    const state = seedState();
    state.tasks = [
      {
        id: existingTaskId,
        number: 7,
        title: 'Exported task',
        description: '',
        acceptance_criteria: '',
        lifecycle: 'open',
        priority: 'normal',
        position: 1,
        due_date: null,
        pull_enabled: false,
        parent_id: null,
        origin_idea_id: null,
        assignee_id: null,
        created_by_id: ownerId,
        label_ids: [],
        trashed_at: null,
        trashed_by_id: null,
        created_at: instant,
        updated_at: instant,
      },
    ];
    state.questions = [];
    state.labels = [];
    state.submissions = [
      {
        id: submissionId,
        task_id: existingTaskId,
        task_version: 3,
        submitter_id: participantId,
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        result: 'done',
        restored: false,
        source_author_id: null,
        source_created_at: null,
        source_created_at_iso: null,
        created_at: instant,
        created_at_iso: instantMicro,
      },
    ];
    state.evidence = [
      {
        id: evidenceId,
        task_id: existingTaskId,
        provenance: 'external_observation',
        artifact_id: artifactReferenceId,
        author_id: participantId,
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact_provider: 'github',
        artifact_kind: 'ci_run',
        artifact_repo_owner: 'abbottis',
        artifact_repo_name: 'ArkeBraid',
        artifact_external_ref: '99',
        artifact_url: ciRunUrl,
        artifact_revision: null,
        artifact_commit: null,
        artifact_observed_commit: null,
        artifact_observed_state: 'open',
        criterion_ref: null,
        criterion_version: null,
        criterion_digest: null,
        criterion_text: null,
        criteria_missing: null,
        verdict: 'unknown',
        restored: true,
        source_provenance: 'external_observation',
        source_author_id: participantId,
        source_subject_id: null,
        source_artifact_id: originalArtifactReferenceId,
        source_created_at: instant,
        source_created_at_iso: instantMicro,
        created_at: instant,
        created_at_iso: instantMicro,
      },
    ];

    const v4 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
      'v4',
    )) as ProjectExportV4;
    expect(v4.schema_version).toBe(4);
    expect(v4.task_submissions).toHaveLength(1);
    expect(v4.task_submissions[0]!.submitter_id).toBe(participantId);
    expect(v4.task_submissions[0]!.restored).toBe(false);
    expect(v4.task_evidence).toHaveLength(1);
    expect(v4.task_evidence[0]!.provenance).toBe('external_observation');
    expect(v4.task_evidence[0]!.author_id).toBe(participantId);
    expect(v4.task_evidence[0]!.artifact?.observed_state).toBe('open');
    expect(v4.task_evidence[0]!.verdict).toBe('unknown');
    // The live exported id and the original source id stay separate.
    expect(v4.task_evidence[0]!.artifact_id).toBe(artifactReferenceId);
    expect(v4.task_evidence[0]!.source_artifact_id).toBe(
      originalArtifactReferenceId,
    );

    const v1 = (await exportProject(
      fakePool(state),
      owner,
      projectId,
    )) as ProjectExport;
    expect('task_submissions' in v1).toBe(false);
    expect('task_evidence' in v1).toBe(false);
  });
});

const nativeReportId = '00000000-0000-4000-8000-0000000000d0';
const nativeObservationRefId = '00000000-0000-4000-8000-0000000000d1';
const nativeSubmissionId = '00000000-0000-4000-8000-0000000000d2';
const nativeReportEvidenceId = '00000000-0000-4000-8000-0000000000d3';
const nativeObservationId = '00000000-0000-4000-8000-0000000000d4';
const nativeVerificationId = '00000000-0000-4000-8000-0000000000d5';
const nativeVerifierId = '00000000-0000-4000-8000-0000000000d6';
const precisionSubmissionId = '00000000-0000-4000-8000-0000000000d7';

function makeNativeSubmission(): Record<string, unknown> {
  return {
    id: nativeSubmissionId,
    task_id: mergeTaskId,
    task_version: 3,
    submitter_id: ownerId,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    result: 'done',
    restored: false,
    source_author_id: null,
    source_created_at: null,
    source_created_at_iso: null,
    created_at: instant,
    created_at_iso: instantMicro,
  };
}

function makeNativeReportEvidence(): Record<string, unknown> {
  return {
    id: nativeReportEvidenceId,
    task_id: mergeTaskId,
    provenance: 'self_report',
    // The referenced artifact was deleted; only its immutable snapshot stays.
    artifact_id: nativeReportId,
    source_artifact_id: null,
    author_id: ownerId,
    subject_id: null,
    evidence_id: null,
    submission_id: null,
    progress_id: null,
    task_version: 3,
    artifact_provider: 'github',
    artifact_kind: 'ci_run',
    artifact_repo_owner: 'abbottis',
    artifact_repo_name: 'ArkeBraid',
    artifact_external_ref: '99',
    artifact_url: ciRunUrl,
    artifact_revision: null,
    artifact_commit: null,
    artifact_observed_commit: null,
    artifact_observed_state: null,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    verdict: 'satisfied',
    restored: false,
    source_provenance: null,
    source_author_id: null,
    source_subject_id: null,
    source_created_at: null,
    source_created_at_iso: null,
    created_at: instant,
    created_at_iso: instantMicro,
  };
}

function makeNativeObservationEvidence(): Record<string, unknown> {
  return {
    ...makeNativeReportEvidence(),
    id: nativeObservationId,
    provenance: 'external_observation',
    artifact_id: nativeObservationRefId,
    artifact_kind: 'pull_request',
    artifact_url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    artifact_external_ref: '7',
    artifact_observed_commit: 'abcdefabcdefabcdefabcdefabcdefabcdefabcd',
    artifact_observed_state: 'open',
    criterion_ref: null,
    criterion_version: null,
    criterion_digest: null,
    criterion_text: null,
    criteria_missing: null,
    verdict: 'unknown',
  };
}

function makeNativeVerification(): Record<string, unknown> {
  return {
    ...makeNativeReportEvidence(),
    id: nativeVerificationId,
    provenance: 'verified',
    artifact_id: null,
    artifact_provider: null,
    artifact_kind: null,
    artifact_repo_owner: null,
    artifact_repo_name: null,
    artifact_external_ref: null,
    artifact_url: null,
    artifact_observed_commit: null,
    artifact_observed_state: null,
    author_id: nativeVerifierId,
    subject_id: ownerId,
    evidence_id: nativeReportEvidenceId,
    submission_id: nativeSubmissionId,
  };
}

function makeNativeBundle(): ProjectExportV4 {
  const base = makeV3MergeBundle(mergeTaskId, []) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...base,
    schema_version: 4,
    task_submissions: [
      {
        id: nativeSubmissionId,
        task_id: mergeTaskId,
        task_version: 3,
        submitter_id: ownerId,
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        result: 'done',
        created_at: instant,
        restored: false,
      },
    ],
    task_evidence: [
      {
        id: nativeReportEvidenceId,
        task_id: mergeTaskId,
        provenance: 'self_report',
        artifact_id: nativeReportId,
        source_artifact_id: null,
        author_id: ownerId,
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact: {
          provider: 'github',
          kind: 'ci_run',
          repo_owner: 'abbottis',
          repo_name: 'ArkeBraid',
          external_ref: '99',
          url: ciRunUrl,
          revision: null,
          commit: null,
          observed_commit: null,
          observed_state: null,
        },
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        verdict: 'satisfied',
        created_at: instant,
        restored: false,
      },
      {
        id: nativeObservationId,
        task_id: mergeTaskId,
        provenance: 'external_observation',
        artifact_id: nativeObservationRefId,
        source_artifact_id: null,
        author_id: ownerId,
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact: {
          provider: 'github',
          kind: 'pull_request',
          repo_owner: 'abbottis',
          repo_name: 'ArkeBraid',
          external_ref: '7',
          url: 'https://github.com/abbottis/ArkeBraid/pull/7',
          revision: null,
          commit: null,
          observed_commit: 'abcdefabcdefabcdefabcdefabcdefabcdefabcd',
          observed_state: 'open',
        },
        criterion_ref: null,
        criterion_version: null,
        criterion_digest: null,
        criterion_text: null,
        criteria_missing: null,
        verdict: 'unknown',
        created_at: instant,
        restored: false,
      },
      {
        id: nativeVerificationId,
        task_id: mergeTaskId,
        provenance: 'verified',
        artifact_id: null,
        source_artifact_id: null,
        author_id: nativeVerifierId,
        subject_id: ownerId,
        evidence_id: nativeReportEvidenceId,
        submission_id: nativeSubmissionId,
        progress_id: null,
        task_version: 3,
        artifact: null,
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        verdict: 'satisfied',
        created_at: instant,
        restored: false,
      },
    ],
  } as unknown as ProjectExportV4;
}

describe('V4 native self-merge', () => {
  it('merges a project own live export into itself without a write', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, nativeVerifierId];
    state.submissions = [makeNativeSubmission()];
    state.evidence = [
      makeNativeReportEvidence(),
      makeNativeObservationEvidence(),
      makeNativeVerification(),
    ];
    const bundle: ProjectExportV4 = {
      ...makeNativeBundle(),
      questions: [],
      comments: [],
      task_progress: [],
    };

    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      },
    );
    const previewCreated = preview.value.created as ProjectImportV4Counts;
    const previewSkipped = preview.value.skipped as ProjectImportV4Counts;
    expect(previewCreated.task_submissions).toBe(0);
    expect(previewCreated.task_evidence).toBe(0);
    expect(previewSkipped.task_submissions).toBe(1);
    expect(previewSkipped.task_evidence).toBe(3);
    expect(writes(state)).toEqual([]);

    await importProjectMerge(fakePool(state), owner, projectId, key, {
      strategy: 'merge_append_only',
      dry_run: false,
      restore_decisions: true,
      bundle,
    });
    const evidenceWrites = writes(state).filter(
      (sql) =>
        sql.includes('public.task_submissions') ||
        sql.includes('public.task_evidence'),
    );
    expect(evidenceWrites).toEqual([]);
    expect(
      state.queries.some((sql) =>
        sql.includes('INSERT INTO public.activity_log'),
      ),
    ).toBe(false);
  });

  it('rejects a changed native identity before any write', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, nativeVerifierId];
    state.submissions = [makeNativeSubmission()];
    state.evidence = [
      makeNativeReportEvidence(),
      makeNativeObservationEvidence(),
      makeNativeVerification(),
    ];
    const bundle = makeNativeBundle();
    bundle.task_submissions = [
      { ...bundle.task_submissions[0]!, result: 'tampered' },
    ];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      writes(state).filter(
        (sql) =>
          sql.includes('public.task_submissions') ||
          sql.includes('public.task_evidence'),
      ),
    ).toEqual([]);
  });

  it('rejects two bundle rows that claim one target identity', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    // The stored row already carries the deterministic id of the source row.
    const sourceId = nativeSubmissionId;
    const storedId = deterministicUuid(
      `${projectId}:taskSubmission:${sourceId}`,
    );
    state.submissions = [makeStoredSubmission(mergeTaskId, { id: storedId })];
    const bundle = makeV4MergeBundle(
      [
        makeSubmission(mergeTaskId, sourceId),
        makeSubmission(mergeTaskId, storedId),
      ],
      [],
    );

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      writes(state).filter(
        (sql) =>
          sql.includes('public.task_submissions') ||
          sql.includes('public.task_evidence'),
      ),
    ).toEqual([]);
  });

  it('compares immutable source time at full microseconds', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, nativeVerifierId];
    // A live row whose stored instant carries microseconds.
    const micro = '2026-11-16T17:00:00.123456Z';
    state.submissions = [
      makeNativeSubmission(),
      {
        ...makeNativeSubmission(),
        id: precisionSubmissionId,
        created_at_iso: micro,
      },
    ];
    state.evidence = [
      makeNativeReportEvidence(),
      makeNativeObservationEvidence(),
      makeNativeVerification(),
    ];
    const bundle: ProjectExportV4 = {
      ...makeNativeBundle(),
      questions: [],
      comments: [],
      task_progress: [],
      task_submissions: [
        ...makeNativeBundle().task_submissions,
        {
          ...makeNativeBundle().task_submissions[0]!,
          id: precisionSubmissionId,
          created_at: micro,
        },
      ],
    };

    // The exact microsecond is an immutable native match and stays a no-op.
    const exact = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      },
    );
    const exactSkipped = exact.value.skipped as ProjectImportV4Counts;
    expect(exactSkipped.task_submissions).toBe(2);
    expect(writes(state)).toEqual([]);

    // A different source instant inside the same millisecond is not a match:
    // Date conversion would erase the difference and wrongly accept it.
    const changed = {
      ...bundle,
      task_submissions: bundle.task_submissions.map((row) =>
        row.id === precisionSubmissionId
          ? { ...row, created_at: '2026-11-16T17:00:00.123457Z' }
          : row,
      ),
    };
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle: changed,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('rejects a restored entry claiming a live native row', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.members = [ownerId, agentId, nativeVerifierId];
    state.submissions = [makeNativeSubmission()];
    state.evidence = [
      makeNativeReportEvidence(),
      makeNativeObservationEvidence(),
      makeNativeVerification(),
    ];
    const bundle = makeNativeBundle();
    bundle.task_submissions = [
      { ...bundle.task_submissions[0]!, restored: true },
    ];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

describe('import fence for a local pending review', () => {
  function pendingState(): FakeState {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    state.pendingReviews = [{ task_id: mergeTaskId }];
    return state;
  }

  it('refuses a new child under a task awaiting review, also in a dry run', async () => {
    const state = pendingState();
    const bundle = makeV3MergeBundle(mergeTaskId, []);
    bundle.tasks = [...bundle.tasks, makeTask(childTaskId, mergeTaskId, 8)];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
    expect(domainWrites(state)).toEqual([]);
  });

  it('refuses a new prerequisite on a dependent that awaits review', async () => {
    const state = pendingState();
    const bundle = makeV3MergeBundle(mergeTaskId, []);
    bundle.tasks = [...bundle.tasks, makeTask(childTaskId, null, 8)];
    bundle.dependencies = [
      {
        prerequisite_task_id: childTaskId,
        dependent_task_id: mergeTaskId,
        created_by_id: participantId,
        created_at: instant,
      },
    ];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
    expect(writes(state)).toEqual([]);
  });

  it('refuses a new active blocker on a task awaiting review', async () => {
    const state = pendingState();
    const bundle = makeV3MergeBundle(mergeTaskId, []);
    bundle.manual_blockers = [
      {
        id: '00000000-0000-4000-8000-000000000019',
        task_id: mergeTaskId,
        reason: 'Waiting on an external decision',
        set_by_id: participantId,
        set_at: instant,
        cleared_by_id: null,
        cleared_at: null,
      },
    ];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'review_required' });
    expect(domainWrites(state)).toEqual([]);
  });

  it('leaves an unchanged native self-merge and an ungated project alone', async () => {
    const state = pendingState();
    const unchanged = makeV3MergeBundle(mergeTaskId, []);
    unchanged.questions = [];
    unchanged.comments = [];
    unchanged.task_progress = [];

    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        bundle: unchanged,
      },
    );
    expect(preview.value.created.tasks).toBe(0);
    expect(writes(state)).toEqual([]);

    // The same child is accepted once the local task is no longer pending.
    const free = seedState();
    free.tasks = [{ id: mergeTaskId, number: 7 }];
    const bundle = makeV3MergeBundle(mergeTaskId, []);
    bundle.tasks = [...bundle.tasks, makeTask(childTaskId, mergeTaskId, 8)];
    const applied = await importProjectMerge(
      fakePool(free),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        bundle,
      },
    );
    expect(applied.value.created.tasks).toBe(1);
  });
});

describe('V5 review history transfer', () => {
  it('requires both restore_decisions and restore_reviews, and rejects the scope elsewhere', async () => {
    const state = seedState();
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        bundle: makeV5Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_reviews: true,
        bundle: makeV5Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    // An older bundle has no review scope, so the new flag is unknown there.
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV4Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_reviews: true,
        bundle: makeBundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('previews a V5 create without writes and counts the review graph', async () => {
    const state = seedState();
    const preview = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      restore_decisions: true,
      restore_reviews: true,
      bundle: makeV5Bundle(),
    });
    expect((preview.value as { schema_version?: number }).schema_version).toBe(
      5,
    );
    const created = preview.value.created as ProjectImportV5Counts;
    expect(created.review_policies).toBe(1);
    expect(created.review_requests).toBe(1);
    expect(created.review_decisions).toBe(1);
    expect(created.task_submissions).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('restores review history as history with source actor, time and ordinal, and no live pointer', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      restore_reviews: true,
      bundle: makeV5Bundle(),
    });
    const created = outcome.value.created as ProjectImportV5Counts;
    expect(created.review_policies).toBe(1);
    expect(created.review_requests).toBe(1);
    expect(created.review_decisions).toBe(1);

    const policy = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.project_review_policies'),
    );
    expect(policy).toBeDefined();
    // The restored revision keeps its source ordinal and source actor, while
    // the local attribution is the importing principal.
    expect(policy!.sql).toContain('true');
    expect(policy!.params[4]).toBe(1);
    expect(policy!.params[5]).toBe(ownerId);
    expect(policy!.params[7]).toBe(participantId);
    expect(policy!.params[6]).toBe(instant);

    const request = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_reviews'),
    );
    expect(request).toBeDefined();
    expect(request!.sql).toContain('true');
    expect(request!.params[6]).toBe(1);
    expect(request!.params[15]).toBe(ownerId);
    expect(request!.params[17]).toBe(participantId);

    const decision = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_review_decisions'),
    );
    expect(decision).toBeDefined();
    expect(decision!.sql).toContain('true');
    expect(decision!.params[9]).toBe(agentId);

    // History only: no live pending pointer and no review-bound claim.
    expect(
      writes(state).filter((sql) => sql.includes('task_review_pending')),
    ).toEqual([]);
    expect(
      writes(state).filter(
        (sql) =>
          sql.includes('INSERT INTO public.claims') &&
          sql.toLowerCase().includes('true'),
      ),
    ).toEqual([]);
  });

  it('keeps a V5 native self-merge idempotent with no review writes or audit', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    state.reviewPolicies = [makeStoredReviewPolicy()];
    state.reviewRequests = [makeStoredReviewRequest(mergeTaskId)];
    state.reviewDecisions = [makeStoredReviewDecision()];
    // A project that already holds restored history exports `restored: true`,
    // so the second hop compares against those exact rows.
    const noOp: ProjectExportV5 = {
      ...makeV5MergeBundle(
        mergeTaskId,
        [makeReviewPolicy({ restored: true })],
        [makeReviewRequest(mergeTaskId, { restored: true })],
        [makeReviewDecision({ restored: true })],
      ),
      questions: [],
      comments: [],
      task_progress: [],
    };

    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: noOp,
      },
    );
    const previewCreated = preview.value.created as ProjectImportV5Counts;
    const previewSkipped = preview.value.skipped as ProjectImportV5Counts;
    expect(previewCreated.review_policies).toBe(0);
    expect(previewSkipped.review_policies).toBe(1);
    expect(previewSkipped.review_requests).toBe(1);
    expect(previewSkipped.review_decisions).toBe(1);
    expect(writes(state)).toEqual([]);

    const applied = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        restore_reviews: true,
        bundle: noOp,
      },
    );
    expect(applied.replayed).toBe(false);
    expect(
      writes(state).filter(
        (sql) =>
          sql.includes('public.review') || sql.includes('public.task_review'),
      ),
    ).toEqual([]);
    expect(
      state.queries.some((sql) =>
        sql.includes('INSERT INTO public.activity_log'),
      ),
    ).toBe(false);
  });

  it('merges the original bundle back into a restored target without cloning', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    // A first restore already stored the original rows under this project's
    // own deterministic ids, with the resolved task and submission pointers
    // and the target's local attribution. The original bundle must then merge
    // back as an exact duplicate, not as a changed or novel row.
    const restoredPolicyId = deterministicUuid(
      `${projectId}:reviewPolicy:${reviewPolicyId}`,
    );
    const restoredRequestId = deterministicUuid(
      `${projectId}:taskReview:${reviewRequestId}`,
    );
    const restoredDecisionId = deterministicUuid(
      `${projectId}:taskReviewDecision:${reviewDecisionId}`,
    );
    state.reviewPolicies = [makeStoredReviewPolicy({ id: restoredPolicyId })];
    state.reviewRequests = [
      makeStoredReviewRequest(mergeTaskId, { id: restoredRequestId }),
    ];
    state.reviewDecisions = [
      makeStoredReviewDecision({
        id: restoredDecisionId,
        request_id: restoredRequestId,
      }),
    ];
    const original: ProjectExportV5 = {
      ...makeV5MergeBundle(mergeTaskId),
      questions: [],
      comments: [],
      task_progress: [],
    };

    const preview = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: original,
      },
    );
    const previewCreated = preview.value.created as ProjectImportV5Counts;
    const previewSkipped = preview.value.skipped as ProjectImportV5Counts;
    expect(previewCreated.review_policies).toBe(0);
    expect(previewCreated.review_requests).toBe(0);
    expect(previewCreated.review_decisions).toBe(0);
    expect(previewSkipped.review_policies).toBe(1);
    expect(previewSkipped.review_requests).toBe(1);
    expect(previewSkipped.review_decisions).toBe(1);
    expect(writes(state)).toEqual([]);

    const applied = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        restore_reviews: true,
        bundle: original,
      },
    );
    expect(applied.replayed).toBe(false);
    expect(
      writes(state).filter((sql) =>
        /public\.(project_review_policies|task_reviews|task_review_decisions)/.test(
          sql,
        ),
      ),
    ).toEqual([]);
    expect(
      state.queries.some((sql) =>
        sql.includes('INSERT INTO public.activity_log'),
      ),
    ).toBe(false);
  });

  it('rejects a review ordinal already held by another row before any write', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    state.reviewPolicies = [
      makeStoredReviewPolicy({
        id: otherReviewPolicyId,
        restored: false,
        source_actor_id: null,
        source_created_at_iso: null,
      }),
    ];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5MergeBundle(mergeTaskId),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(
      writes(state).filter((sql) =>
        sql.includes('public.project_review_policies'),
      ),
    ).toEqual([]);
  });

  it('rejects a review request for a task matched by number only', async () => {
    const state = seedState();
    // The bundle task id is unknown, so the merge falls back to its number.
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.submissions = [makeStoredSubmission(mergeTaskId)];
    state.evidence = [makeStoredEvidenceRow(mergeTaskId)];
    state.reviewPolicies = [makeStoredReviewPolicy()];
    const bundle = makeV5MergeBundle(otherTaskId, [], [], []);
    bundle.review_policies = [makeReviewPolicy({ revision_version: 2 })];

    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('rejects malformed review graphs before any effect', async () => {
    const cases: (bundle: ProjectExportV5, reason: string) => void = () => {};
    expect(cases).toBeDefined();

    // A request raised by someone other than the submission's submitter.
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(rootTaskId, { requested_by_id: agentId })],
          [makeReviewDecision()],
        ),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    // A decision recorded before the request it decides.
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(rootTaskId)],
          [makeReviewDecision({ decided_at: '2026-11-16T16:59:59.000Z' })],
        ),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    // A reviewer who is the submitter cannot decide their own submission.
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(rootTaskId)],
          [makeReviewDecision({ reviewer_id: participantId })],
        ),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    // A request whose immutable criterion does not match its submission.
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(rootTaskId, { criterion_version: '4' })],
          [makeReviewDecision()],
        ),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });

    // A second decision for one request.
    await expect(
      importProjectCreate(fakePool(seedState()), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(rootTaskId)],
          [
            makeReviewDecision(),
            makeReviewDecision({ id: otherReviewPolicyId }),
          ],
        ),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

function makeRecurrenceSeries(
  overrides: Record<string, unknown> = {},
): ExportRecurrenceSeries {
  return {
    id: recurrenceSeriesId,
    state: 'active',
    current_revision: 1,
    next_local_date: null,
    skipped_through_local_date: null,
    created_at: instant,
    restored: false,
    source_state: null,
    source_created_at: null,
    ...overrides,
  } as ExportRecurrenceSeries;
}

function makeRecurrenceRevision(
  overrides: Record<string, unknown> = {},
  seriesId: string = recurrenceSeriesId,
): ExportRecurrenceSeriesRevision {
  return {
    series_id: seriesId,
    template_revision: 1,
    cadence: 'daily',
    interval: 1,
    weekday: null,
    month_day: null,
    start_local_date: recurrenceStart,
    end_local_date: null,
    timezone: 'UTC',
    due_date_offset_days: 0,
    planned: {
      title: 'Daily standup',
      description: '',
      acceptance_criteria: '',
      priority: 'normal',
      assignee_id: participantId,
      pull_enabled: false,
    },
    created_by_id: participantId,
    created_at: instant,
    restored: false,
    ...overrides,
  };
}

function makeRecurrenceOccurrence(
  localDate: string,
  overrides: Record<string, unknown> = {},
): ExportRecurrenceOccurrence {
  return {
    series_id: recurrenceSeriesId,
    local_date: localDate,
    series_revision: 1,
    task_id: rootTaskId,
    created_at: instant,
    ...overrides,
  } as ExportRecurrenceOccurrence;
}

function makeV6Bundle(
  series: ExportRecurrenceSeries[] = [makeRecurrenceSeries()],
  revisions: ExportRecurrenceSeriesRevision[] = [makeRecurrenceRevision()],
  occurrences: ExportRecurrenceOccurrence[] = [
    makeRecurrenceOccurrence('2026-11-20'),
  ],
): ProjectExportV6 {
  const base = makeV5Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 6,
    recurrence_series: series,
    recurrence_series_revisions: revisions,
    recurrence_occurrences: occurrences,
  } as unknown as ProjectExportV6;
}

function makeV6MergeBundle(
  series: ExportRecurrenceSeries[] = [makeRecurrenceSeries()],
  revisions: ExportRecurrenceSeriesRevision[] = [makeRecurrenceRevision()],
  occurrences: ExportRecurrenceOccurrence[] = [
    makeRecurrenceOccurrence('2026-12-27', { task_id: mergeTaskId }),
  ],
): ProjectExportV6 {
  const base = makeV5MergeBundle(mergeTaskId) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...base,
    schema_version: 6,
    recurrence_series: series,
    recurrence_series_revisions: revisions,
    recurrence_occurrences: occurrences,
  } as unknown as ProjectExportV6;
}

const storedRecurrenceSeriesId = deterministicUuid(
  `${projectId}:recurrenceSeries:${recurrenceSeriesId}`,
);

function makeStoredRecurrenceSeries(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: storedRecurrenceSeriesId,
    state: 'paused',
    current_revision: 1,
    next_local_date: null,
    skipped_through_local_date: null,
    created_at_iso: instantMicro,
    restored: true,
    source_state: 'active',
    source_created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeStoredRecurrenceRevision(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    series_id: storedRecurrenceSeriesId,
    template_revision: 1,
    cadence: 'daily',
    interval: 1,
    weekday: null,
    month_day: null,
    start_local_date: recurrenceStart,
    end_local_date: null,
    timezone: 'UTC',
    due_date_offset_days: 0,
    planned: {
      title: 'Daily standup',
      description: '',
      acceptance_criteria: '',
      priority: 'normal',
      assignee_id: null,
      pull_enabled: false,
    },
    created_by_id: ownerId,
    created_at_iso: '2026-12-27T09:00:00.000000Z',
    restored: true,
    source_created_by_id: participantId,
    source_created_at_iso: instantMicro,
    ...overrides,
  };
}

function makeStoredRecurrenceOccurrence(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    series_id: storedRecurrenceSeriesId,
    local_date: '2026-12-27',
    series_revision: 1,
    task_id: mergeTaskId,
    created_at_iso: instantMicro,
    ...overrides,
  };
}

describe('V6 recurrence graph transfer', () => {
  it('requires restore_decisions, restore_reviews and restore_recurrence together', async () => {
    const state = seedState();
    const denied = [
      { restore_decisions: true, restore_reviews: true },
      { restore_decisions: true, restore_recurrence: true },
      { restore_reviews: true, restore_recurrence: true },
    ];
    for (const consent of denied) {
      await expect(
        importProjectCreate(fakePool(state), owner, key, {
          strategy: 'create_new',
          dry_run: true,
          ...consent,
          bundle: makeV6Bundle(),
        }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
    // A bundle that cannot carry the recurrence scope rejects the flag.
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle: makeV5Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle: makeV4Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        restore_recurrence: true,
        bundle: makeBundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('previews a V6 create without writes and counts the recurrence graph', async () => {
    const state = seedState();
    const preview = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      restore_decisions: true,
      restore_reviews: true,
      restore_recurrence: true,
      bundle: makeV6Bundle(),
    });
    expect((preview.value as { schema_version?: number }).schema_version).toBe(
      6,
    );
    const created = preview.value.created as ProjectImportV6Counts;
    expect(created.recurrence_series).toBe(1);
    expect(created.recurrence_series_revisions).toBe(1);
    expect(created.recurrence_occurrences).toBe(1);
    expect(created.review_policies).toBe(1);
    expect(writes(state)).toEqual([]);
  });

  it('imports a non-ended series paused and revision-bound parked, with the occurrence on the imported task', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      restore_reviews: true,
      restore_recurrence: true,
      bundle: makeV6Bundle(),
    });
    const created = outcome.value.created as ProjectImportV6Counts;
    expect(created.recurrence_series).toBe(1);

    const series = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_series'),
    );
    expect(series).toBeDefined();
    // Never schedulable from the bundle alone: paused, NULL cursor, restored,
    // and the source lifecycle preserved as provenance.
    expect(series!.params[3]).toBe('paused');
    expect(series!.params[4]).toBeNull();
    expect(series!.sql).toContain('NULL,NULL');
    expect(series!.params[5]).toBe(instant);
    expect(series!.params[6]).toBe('active');

    const revision = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_series_revisions'),
    );
    expect(revision).toBeDefined();
    expect(revision!.sql).toContain('true');
    // Local attribution is the importing principal and its own instant; the
    // source author and instant are carried verbatim as provenance.
    expect(revision!.params[13]).toBe(ownerId);
    expect(revision!.params[14]).not.toBe(instant);
    expect(revision!.params[15]).toBe(participantId);
    expect(revision!.params[16]).toBe(instant);
    // The planned assignee is resolved through the safe target participants,
    // and an unknown one is cleared rather than revived.
    expect(JSON.parse(String(revision!.params[12])).assignee_id).toBeNull();
    expect(
      (outcome.value.warnings as string[]).some((warning) =>
        warning.includes(String(participantId)),
      ),
    ).toBe(true);

    const occurrence = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.recurrence_occurrences'),
    );
    expect(occurrence).toBeDefined();
    expect(occurrence!.params[4]).toBe(1);
    expect(occurrence!.params[5]).toBe(
      deterministicUuid(
        `${(outcome.value as { project_id: string }).project_id}:task:${rootTaskId}`,
      ),
    );

    // A revision-bound park marker exists for the imported series.
    expect(
      state.audits.some((entry) => entry.event === 'recurrence_authority_lost'),
    ).toBe(true);
  });

  it('keeps an ended series ended and never parks it', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      restore_decisions: true,
      restore_reviews: true,
      restore_recurrence: true,
      bundle: makeV6Bundle([makeRecurrenceSeries({ state: 'ended' })]),
    });
    expect(
      (outcome.value.created as ProjectImportV6Counts).recurrence_series,
    ).toBe(1);
    const series = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_series'),
    );
    expect(series!.params[3]).toBe('ended');
    expect(
      state.audits.some((entry) => entry.event === 'recurrence_authority_lost'),
    ).toBe(false);
  });

  it('merges a recurrence graph and skips it unchanged on a repeat import', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.series = [makeStoredRecurrenceSeries()];
    state.seriesRevisions = [makeStoredRecurrenceRevision()];
    state.occurrences = [makeStoredRecurrenceOccurrence()];

    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle: makeV6MergeBundle(),
      },
    );
    const skipped = outcome.value.skipped as ProjectImportV6Counts;
    expect(skipped.recurrence_series).toBe(1);
    expect(skipped.recurrence_series_revisions).toBe(1);
    expect(skipped.recurrence_occurrences).toBe(1);

    expect(
      state.inserts.some((insert) =>
        insert.sql.includes('INSERT INTO public.task_series'),
      ),
    ).toBe(false);
    expect(
      state.inserts.some((insert) =>
        insert.sql.includes('INSERT INTO public.recurrence_occurrences'),
      ),
    ).toBe(false);
    // The unchanged repeat never re-parks an already parked revision.
    expect(
      state.audits.filter(
        (entry) => entry.event === 'recurrence_authority_lost',
      ),
    ).toHaveLength(0);
  });

  it('links a native target task occurrence without creating work', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle: makeV6MergeBundle(),
      },
    );
    expect(
      (outcome.value.created as ProjectImportV6Counts).recurrence_occurrences,
    ).toBe(1);
    const occurrence = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.recurrence_occurrences'),
    );
    // The occurrence points at the already-resolved target task identity.
    expect(occurrence!.params[5]).toBe(mergeTaskId);
    expect(
      state.inserts.some(
        (insert) =>
          insert.sql.includes('INSERT INTO public.task_series') &&
          insert.params[3] === 'active',
      ),
    ).toBe(false);
  });

  it('refuses an incompatible recurrence graph without partial apply', async () => {
    const state = seedState();
    const denied: ProjectExportV6[] = [
      // An occurrence bound to a task the bundle does not resolve.
      makeV6Bundle(undefined, undefined, [
        makeRecurrenceOccurrence('2026-11-20', { task_id: otherTaskId }),
      ]),
      // An occurrence that is not a slot of its addressed revision.
      makeV6Bundle(
        undefined,
        [makeRecurrenceRevision({ cadence: 'weekly', weekday: 1 })],
        [makeRecurrenceOccurrence('2026-11-21')],
      ),
      // An occurrence naming a revision the series does not carry.
      makeV6Bundle(undefined, undefined, [
        makeRecurrenceOccurrence('2026-11-20', { series_revision: 2 }),
      ]),
      // A current revision that is not the highest immutable revision.
      makeV6Bundle(
        [makeRecurrenceSeries({ current_revision: 1 })],
        [
          makeRecurrenceRevision(),
          makeRecurrenceRevision({ template_revision: 2 }),
        ],
      ),
      // A cursor pair that violates the storage invariant.
      makeV6Bundle([
        makeRecurrenceSeries({
          next_local_date: '2026-11-20',
          skipped_through_local_date: '2026-11-20',
        }),
      ]),
      // A conflicting lifecycle against an already restored target series.
      makeV6Bundle(
        [makeRecurrenceSeries({ state: 'ended' })],
        [makeRecurrenceRevision()],
        [makeRecurrenceOccurrence('2026-11-20')],
      ),
    ];
    for (const bundle of denied) {
      const conflicting = seedState();
      conflicting.tasks = [{ id: mergeTaskId, number: 7 }];
      conflicting.series = [
        makeStoredRecurrenceSeries({ source_state: 'active' }),
      ];
      conflicting.seriesRevisions = [makeStoredRecurrenceRevision()];
      conflicting.occurrences = [makeStoredRecurrenceOccurrence()];
      await expect(
        importProjectMerge(fakePool(conflicting), owner, projectId, key, {
          strategy: 'merge_append_only',
          dry_run: true,
          restore_decisions: true,
          restore_reviews: true,
          restore_recurrence: true,
          bundle,
        }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
    expect(writes(state)).toEqual([]);
  });

  it('refuses a new occurrence link under an existing local series', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7 }];
    state.series = [makeStoredRecurrenceSeries()];
    state.seriesRevisions = [makeStoredRecurrenceRevision()];
    // The target holds the matched series and its revision but none of the
    // incoming occurrence links, so an asserted future occurrence would occupy
    // a live local schedule's unique date or task point without a trusted
    // local materialisation. Only an exact existing link is compared.
    state.occurrences = [];
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle: makeV6MergeBundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });
});

function makeMilestone(
  overrides: Record<string, unknown> = {},
): ExportMilestone {
  return {
    id: milestoneId,
    name: 'Launch',
    description: 'Ship the milestone',
    target_date: '2026-12-31',
    state: 'active',
    version: 3,
    created_by_id: participantId,
    created_at: instant,
    archived_by_id: null,
    archived_at: null,
    ...overrides,
  };
}

function makeMilestoneLink(
  taskId: string,
  milestone: string = milestoneId,
): ExportTaskMilestoneLink {
  return {
    milestone_id: milestone,
    task_id: taskId,
    created_by_id: participantId,
    created_at: instant,
  };
}

function makeV7Bundle(
  milestones: ExportMilestone[] = [makeMilestone()],
  links: ExportTaskMilestoneLink[] = [makeMilestoneLink(rootTaskId)],
): ProjectExportV7 {
  const base = makeV6Bundle([], [], []) as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 7,
    milestones,
    task_milestone_links: links,
  } as unknown as ProjectExportV7;
}

function makeV7MergeBundle(
  taskId: string = mergeTaskId,
  milestones: ExportMilestone[] = [makeMilestone()],
  links: ExportTaskMilestoneLink[] = [makeMilestoneLink(taskId)],
): ProjectExportV7 {
  const base = makeV5MergeBundle(taskId) as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 7,
    recurrence_series: [],
    recurrence_series_revisions: [],
    recurrence_occurrences: [],
    milestones,
    task_milestone_links: links,
  } as unknown as ProjectExportV7;
}

/** A V7 merge bundle with every inherited graph empty except milestones. */
function makeMinimalV7MergeBundle(
  taskId: string,
  links: ExportTaskMilestoneLink[] = [makeMilestoneLink(taskId)],
): ProjectExportV7 {
  const base = makeV3MergeBundle(taskId, []) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...base,
    schema_version: 7,
    task_submissions: [],
    task_evidence: [],
    review_policies: [],
    review_requests: [],
    review_decisions: [],
    recurrence_series: [],
    recurrence_series_revisions: [],
    recurrence_occurrences: [],
    milestones: [makeMilestone()],
    task_milestone_links: links,
  } as unknown as ProjectExportV7;
}

const storedMilestoneId = deterministicUuid(
  `${projectId}:milestone:${milestoneId}`,
);

function makeStoredMilestone(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: storedMilestoneId,
    project_id: projectId,
    name: 'Launch',
    description: 'Ship the milestone',
    target_date: '2026-12-31',
    state: 'active',
    version: 3,
    created_by_id: ownerId,
    archived_by_id: null,
    created_at_iso: instantMicro,
    archived_at_iso: null,
    ...overrides,
  };
}

function makeStoredMilestoneLink(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    milestone_id: storedMilestoneId,
    project_id: projectId,
    task_id: mergeTaskId,
    created_by_id: ownerId,
    created_at_iso: instantMicro,
    ...overrides,
  };
}

const v7Consent = {
  restore_decisions: true,
  restore_reviews: true,
  restore_recurrence: true,
  restore_milestones: true,
};

describe('V7 milestone graph transfer', () => {
  it('requires restore_milestones in addition to the older consents', async () => {
    const state = seedState();
    for (const consent of [
      {
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
      },
      { ...v7Consent, restore_milestones: false },
    ]) {
      await expect(
        importProjectCreate(fakePool(state), owner, key, {
          strategy: 'create_new',
          dry_run: true,
          ...consent,
          bundle: makeV7Bundle(),
        }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
    // The flag is not accepted by an older bundle.
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        ...v7Consent,
        bundle: makeV6Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('previews a V7 create without writes and counts the milestone graph', async () => {
    const state = seedState();
    const preview = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: true,
      ...v7Consent,
      bundle: makeV7Bundle(),
    });
    expect((preview.value as { schema_version?: number }).schema_version).toBe(
      7,
    );
    const created = preview.value.created as ProjectImportV7Counts;
    expect(created.milestones).toBe(1);
    expect(created.task_milestone_links).toBe(1);
    // The inherited V6 recurrence collection is still counted.
    expect(created.recurrence_series).toBe(0);
    expect(writes(state)).toEqual([]);
  });

  it('imports authored milestone content with local actor metadata', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      ...v7Consent,
      bundle: makeV7Bundle(),
    });
    const created = outcome.value.created as ProjectImportV7Counts;
    expect(created.milestones).toBe(1);
    expect(created.task_milestone_links).toBe(1);

    const milestone = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.project_milestones'),
    );
    expect(milestone).toBeDefined();
    // Authored content crosses; the local import instant and principal do not
    // come from the bundle.
    expect(milestone!.params[3]).toBe('Launch');
    expect(milestone!.params[5]).toBe('2026-12-31');
    expect(milestone!.params[7]).toBe(ownerId);
    expect(milestone!.params[8]).not.toBe(instant);

    const link = state.inserts.find((insert) =>
      insert.sql.includes('INSERT INTO public.task_milestone_links'),
    );
    expect(link).toBeDefined();
    // The deterministic identity is scoped to the freshly created project id.
    expect(link!.params[3]).toBe(milestone!.params[0]);
    expect(link!.params[4]).toBe(ownerId);

    const audit = state.audits.find(
      (entry) => entry.event === 'project_imported',
    );
    const metadata = audit!.metadata as {
      milestone_provenance?: { milestones: unknown[] };
    };
    expect(metadata.milestone_provenance!.milestones).toHaveLength(1);
  });

  it('exports the milestone graph with source actor and time as provenance', async () => {
    const state = seedState();
    // The export walks every inherited collection, so keep the unrelated rows
    // out of the way and exercise only the V7 milestone graph.
    state.labels = [];
    state.tasks = [];
    state.questions = [];
    state.milestones = [makeStoredMilestone({ project_id: projectId })];
    state.milestoneLinks = [makeStoredMilestoneLink({ project_id: projectId })];
    const bundle = await exportProject(fakePool(state), owner, projectId, 'v7');
    expect(bundle.schema_version).toBe(7);
    if (bundle.schema_version !== 7) throw new Error('unreachable');
    expect(bundle.milestones).toHaveLength(1);
    expect(bundle.milestones[0]!.id).toBe(storedMilestoneId);
    expect(bundle.milestones[0]!.target_date).toBe('2026-12-31');
    expect(bundle.milestones[0]!.created_by_id).toBe(ownerId);
    expect(bundle.task_milestone_links).toHaveLength(1);
    expect(bundle.task_milestone_links[0]!.task_id).toBe(mergeTaskId);
  });

  it('refuses an unbounded V7 milestone or link collection', async () => {
    const milestoneState = seedState();
    milestoneState.milestones = Array.from({ length: 501 }, (_, index) =>
      makeStoredMilestone({
        id: deterministicUuid(`overflow-milestone:${index}`),
      }),
    );
    await expect(
      exportProject(fakePool(milestoneState), owner, projectId, 'v7'),
    ).rejects.toMatchObject({ code: 'service_unavailable' });

    const linkState = seedState();
    linkState.milestones = [makeStoredMilestone({ project_id: projectId })];
    linkState.milestoneLinks = Array.from({ length: 20_001 }, (_, index) =>
      makeStoredMilestoneLink({
        project_id: projectId,
        task_id: deterministicUuid(`overflow-task:${index}`),
      }),
    );
    await expect(
      exportProject(fakePool(linkState), owner, projectId, 'v7'),
    ).rejects.toMatchObject({ code: 'service_unavailable' });
  });

  it('merges a native target task and bumps its version exactly once', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v7Consent,
        bundle: makeV7MergeBundle(),
      },
    );
    const created = outcome.value.created as ProjectImportV7Counts;
    expect(created.milestones).toBe(1);
    expect(created.task_milestone_links).toBe(1);
    expect(state.tasks[0]!.version).toBe(2);
    const bumps = state.queries.filter((sql) =>
      sql.includes('UPDATE public.tasks SET version = version + 1'),
    );
    expect(bumps).toHaveLength(1);
  });

  it('does not bump a task this import inserts', async () => {
    const state = seedState();
    const bundle = makeV7Bundle();
    await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      ...v7Consent,
      bundle,
    });
    expect(
      state.queries.some((sql) =>
        sql.includes('UPDATE public.tasks SET version = version + 1'),
      ),
    ).toBe(false);
  });

  it('leaves a repeated merge as a no-effect no-bump no-op', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    const first = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v7Consent,
        bundle: makeV7MergeBundle(),
      },
    );
    expect(
      (first.value.created as ProjectImportV7Counts).task_milestone_links,
    ).toBe(1);

    const queriesBefore = state.queries.length;
    const insertsBefore = state.inserts.length;
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v7Consent,
        bundle: makeV7MergeBundle(),
      },
    );
    const skipped = outcome.value.skipped as ProjectImportV7Counts;
    expect(skipped.milestones).toBe(1);
    expect(skipped.task_milestone_links).toBe(1);
    expect(state.tasks[0]!.version).toBe(2);
    expect(
      state.queries
        .slice(queriesBefore)
        .some((sql) =>
          sql.includes('UPDATE public.tasks SET version = version + 1'),
        ),
    ).toBe(false);
    const created = outcome.value.created as ProjectImportV7Counts;
    expect(created.milestones).toBe(0);
    expect(created.task_milestone_links).toBe(0);
    expect(
      state.inserts
        .slice(insertsBefore)
        .some(
          (insert) =>
            insert.sql.includes('INSERT INTO public.project_milestones') ||
            insert.sql.includes('INSERT INTO public.task_milestone_links'),
        ),
    ).toBe(false);
  });

  it('refuses number-only linkage in preview and apply without side effects', async () => {
    const state = seedState();
    // An unrelated local task that merely shares the bundle's number.
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    const bundle = makeMinimalV7MergeBundle(otherTaskId);
    for (const dry_run of [true, false]) {
      await expect(
        importProjectMerge(fakePool(state), owner, projectId, key, {
          strategy: 'merge_append_only',
          dry_run,
          ...v7Consent,
          bundle,
        }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
    // The rejection rolls the whole transaction back, so no row survives.
    expect(state.inserts).toEqual([]);
    expect(state.audits).toHaveLength(0);
  });

  it('refuses a conflicting pre-existing assignment', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    state.milestones = [
      makeStoredMilestone(),
      makeStoredMilestone({
        id: deterministicUuid(`${projectId}:milestone:${otherMilestoneId}`),
        name: 'Other',
      }),
    ];
    state.milestoneLinks = [
      makeStoredMilestoneLink({ milestone_id: otherMilestoneId }),
    ];
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        ...v7Consent,
        bundle: makeV7MergeBundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });

  it('refuses two source tasks that resolve to one target task', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    const base = makeV3MergeBundle(mergeTaskId, []) as unknown as Record<
      string,
      unknown
    >;
    base.tasks = [
      makeTask(mergeTaskId, null, 5),
      makeTask(otherTaskId, null, 7),
    ];
    const bundle = {
      ...base,
      schema_version: 7,
      task_submissions: [],
      task_evidence: [],
      review_policies: [],
      review_requests: [],
      review_decisions: [],
      recurrence_series: [],
      recurrence_series_revisions: [],
      recurrence_occurrences: [],
      milestones: [makeMilestone()],
      task_milestone_links: [
        makeMilestoneLink(mergeTaskId),
        makeMilestoneLink(otherTaskId),
      ],
    } as unknown as ProjectExportV7;
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        ...v7Consent,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses a milestone whose target id is missing in the project', async () => {
    const state = seedState();
    state.tasks = [{ id: mergeTaskId, number: 7, version: 1 }];
    const bundle = makeV7MergeBundle(
      mergeTaskId,
      [makeMilestone()],
      [makeMilestoneLink(mergeTaskId, otherMilestoneId)],
    );
    // The link names a milestone that is not in the bundle.
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: true,
        ...v7Consent,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('does not copy review or lifecycle state onto restored links', async () => {
    const state = seedState();
    state.tasks = [
      { id: mergeTaskId, number: 7, version: 1, lifecycle: 'open' },
    ];
    await importProjectMerge(fakePool(state), owner, projectId, key, {
      strategy: 'merge_append_only',
      dry_run: false,
      ...v7Consent,
      bundle: makeV7MergeBundle(),
    });
    const taskInserts = state.inserts.filter((insert) =>
      insert.sql.includes('INSERT INTO public.tasks'),
    );
    expect(taskInserts).toHaveLength(0);
    const updates = state.queries.filter((sql) =>
      sql.includes('UPDATE public.tasks'),
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toContain('SET version = version + 1');
  });
});

const v8Consent = { ...v7Consent, restore_estimates: true };

/** A V8 create bundle whose two tasks carry the supplied estimates. */
function makeV8Bundle(
  estimates: (number | null)[] = [15, null],
): ProjectExportV8 {
  const base = makeV7Bundle() as unknown as Record<string, unknown>;
  const tasks = (base.tasks as Record<string, unknown>[]).map(
    (task, index) => ({
      ...task,
      estimate_minutes: estimates[index] ?? null,
    }),
  );
  return { ...base, schema_version: 8, tasks } as unknown as ProjectExportV8;
}

/** A V8 merge bundle with one source task carrying the supplied estimate. */
function makeV8MergeBundle(
  taskId: string = mergeTaskId,
  estimates: (number | null)[] = [15],
): ProjectExportV8 {
  const base = makeV7MergeBundle(taskId) as unknown as Record<string, unknown>;
  const tasks = (base.tasks as Record<string, unknown>[]).map(
    (task, index) => ({
      ...task,
      estimate_minutes: estimates[index] ?? null,
    }),
  );
  return { ...base, schema_version: 8, tasks } as unknown as ProjectExportV8;
}

/**
 * A V8 merge bundle that states one estimate and nothing else, so a
 * number-only match cannot be rejected by an unrelated graph edge.
 */
function makeMinimalV8MergeBundle(
  taskId: string,
  estimate: number | null,
): ProjectExportV8 {
  const base = makeMinimalV7MergeBundle(taskId) as unknown as Record<
    string,
    unknown
  >;
  return {
    ...base,
    schema_version: 8,
    tasks: [{ ...makeTask(taskId, null, 7), estimate_minutes: estimate }],
    milestones: [],
    task_milestone_links: [],
  } as unknown as ProjectExportV8;
}

function storedEstimateTask(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: rootTaskId,
    number: 1,
    title: 'Root',
    description: '',
    acceptance_criteria: '',
    lifecycle: 'open',
    priority: 'normal',
    position: 1,
    due_date: null,
    pull_enabled: false,
    parent_id: null,
    origin_idea_id: null,
    assignee_id: null,
    created_by_id: ownerId,
    label_ids: [],
    trashed_at: null,
    trashed_by_id: null,
    created_at: instant,
    updated_at: instant,
    estimate_minutes: null,
    ...overrides,
  };
}

/**
 * A state whose every inherited collection holds a real row, so a V8 export
 * parity claim cannot pass on an empty graph.
 */
function substantiveState(): FakeState {
  const state = seedState();
  state.labels = [];
  state.questions = [];
  state.comments = [];
  state.tasks = [
    storedEstimateTask(),
    storedEstimateTask({
      id: childTaskId,
      number: 2,
      parent_id: rootTaskId,
      position: 2,
      estimate_minutes: 0,
    }),
  ];
  state.externalLinks = [
    {
      id: '00000000-0000-4000-8000-000000000070',
      task_id: rootTaskId,
      progress_id: null,
      provider: 'https',
      kind: 'document_url',
      repo_owner: null,
      repo_name: null,
      external_ref: null,
      url: 'https://example.test/spec',
      title: 'Spec',
      label: null,
      source: 'user',
      revision: null,
      commit: null,
      version: null,
      cached_state: null,
      cached_synced_at: null,
      created_by_id: ownerId,
      created_at: instant,
    },
  ];
  state.submissions = [makeStoredSubmission(rootTaskId)];
  state.evidence = [makeStoredEvidenceRow(rootTaskId)];
  state.reviewPolicies = [makeStoredReviewPolicy()];
  state.reviewRequests = [makeStoredReviewRequest(rootTaskId)];
  state.reviewDecisions = [makeStoredReviewDecision()];
  state.series = [makeStoredRecurrenceSeries()];
  state.seriesRevisions = [makeStoredRecurrenceRevision()];
  state.occurrences = [makeStoredRecurrenceOccurrence({ task_id: rootTaskId })];
  state.milestones = [makeStoredMilestone({ project_id: projectId })];
  state.milestoneLinks = [
    makeStoredMilestoneLink({ project_id: projectId, task_id: rootTaskId }),
  ];
  return state;
}

describe('V8 task estimate portability', () => {
  it('carries every inherited collection and keeps unknown distinct from zero', async () => {
    const state = substantiveState();
    const v7 = await exportProject(fakePool(state), owner, projectId, 'v7');
    const v8 = await exportProject(fakePool(state), owner, projectId, 'v8');
    if (v7.schema_version !== 7 || v8.schema_version !== 8)
      throw new Error('unreachable');
    // The inherited graph must be substantive, not an empty shell.
    for (const collection of [
      'artifact_references',
      'task_submissions',
      'task_evidence',
      'review_policies',
      'review_requests',
      'review_decisions',
      'recurrence_series',
      'recurrence_series_revisions',
      'recurrence_occurrences',
      'milestones',
      'task_milestone_links',
    ] as const) {
      expect(v8[collection].length, collection).toBeGreaterThan(0);
      expect(v8[collection], collection).toEqual(v7[collection]);
    }
    expect(v8.tasks.map((task) => task.estimate_minutes)).toEqual([null, 0]);
    // V7 keeps its exact task projection: the key is not merely null there.
    expect('estimate_minutes' in v7.tasks[0]!).toBe(false);
    const withoutEstimate = (task: ProjectExportV8['tasks'][number]) =>
      Object.fromEntries(
        Object.entries(task).filter(([key]) => key !== 'estimate_minutes'),
      );
    expect(v7.tasks).toEqual(v8.tasks.map(withoutEstimate));
  });

  it('requires all five consents for a V8 bundle and none of them for a V7 bundle', async () => {
    const state = seedState();
    const denied = [
      v7Consent,
      { ...v8Consent, restore_estimates: undefined },
      { ...v8Consent, restore_milestones: undefined },
      { ...v8Consent, restore_decisions: undefined },
    ];
    for (const consent of denied) {
      await expect(
        importProjectCreate(fakePool(state), owner, key, {
          strategy: 'create_new',
          dry_run: true,
          ...consent,
          bundle: makeV8Bundle(),
        }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    }
    await expect(
      importProjectCreate(fakePool(state), owner, key, {
        strategy: 'create_new',
        dry_run: true,
        ...v8Consent,
        bundle: makeV7Bundle(),
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('attaches every non-null estimate to the new task it creates', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      ...v8Consent,
      bundle: makeV8Bundle([0, 15]),
    });
    const value = outcome.value;
    expect(value.schema_version).toBe(8);
    if (value.schema_version !== 8) throw new Error('unreachable');
    expect(value.estimates).toEqual({
      restored: 2,
      unchanged: 0,
      conflicted: 0,
      unmapped: 0,
    });
    const taskInserts = state.inserts.filter((insert) =>
      insert.sql.includes('INSERT INTO public.tasks'),
    );
    expect(taskInserts).toHaveLength(2);
    expect(taskInserts.map((insert) => insert.params[20])).toEqual([0, 15]);
  });

  it('restores nothing for an all-unknown V8 bundle', async () => {
    const state = seedState();
    const outcome = await importProjectCreate(fakePool(state), owner, key, {
      strategy: 'create_new',
      dry_run: false,
      ...v8Consent,
      bundle: makeV8Bundle([null, null]),
    });
    const value = outcome.value;
    if (value.schema_version !== 8) throw new Error('unreachable');
    expect(value.estimates.restored).toBe(0);
    const taskInserts = state.inserts.filter((insert) =>
      insert.sql.includes('INSERT INTO public.tasks'),
    );
    expect(taskInserts.map((insert) => insert.params[20])).toEqual([
      null,
      null,
    ]);
  });

  it('reports an equal value on a matched target as unchanged without writing it', async () => {
    const state = seedState();
    state.tasks = [
      { id: mergeTaskId, number: 7, version: 1, estimate_minutes: 15 },
    ];
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle: makeV8MergeBundle(mergeTaskId, [15]),
      },
    );
    const value = outcome.value;
    if (value.schema_version !== 8) throw new Error('unreachable');
    expect(value.estimates).toEqual({
      restored: 0,
      unchanged: 1,
      conflicted: 0,
      unmapped: 0,
    });
    expect(
      state.queries.some((sql) =>
        sql.includes('UPDATE public.tasks SET estimate_minutes'),
      ),
    ).toBe(false);

    // An unknown carried value equals an unknown target value, so it is a
    // no-op too: the bundle states every estimate, and `null` is one of them.
    const unknownState = seedState();
    unknownState.tasks = [
      { id: mergeTaskId, number: 7, version: 1, estimate_minutes: null },
    ];
    const unknown = await importProjectMerge(
      fakePool(unknownState),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle: makeMinimalV8MergeBundle(mergeTaskId, null),
      },
    );
    const unknownValue = unknown.value;
    if (unknownValue.schema_version !== 8) throw new Error('unreachable');
    expect(unknownValue.estimates).toEqual({
      restored: 0,
      unchanged: 1,
      conflicted: 0,
      unmapped: 0,
    });
  });

  it('keeps a differing target value and reports it as conflicted', async () => {
    const state = seedState();
    state.tasks = [
      { id: mergeTaskId, number: 7, version: 1, estimate_minutes: 5 },
    ];
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle: makeV8MergeBundle(mergeTaskId, [9]),
      },
    );
    const value = outcome.value;
    if (value.schema_version !== 8) throw new Error('unreachable');
    expect(value.estimates).toEqual({
      restored: 0,
      unchanged: 0,
      conflicted: 1,
      unmapped: 0,
    });
    expect(value.warnings).toContain(
      `Task ${mergeTaskId} already has a different estimate, so the imported value was not applied.`,
    );
    // The established local value stands; nothing overwrites it.
    expect(
      state.queries.some((sql) =>
        sql.includes('UPDATE public.tasks SET estimate_minutes'),
      ),
    ).toBe(false);
  });

  it('reports a non-null estimate matched by number only as unmapped', async () => {
    const state = seedState();
    // The stored target carries a different identity but the same task number,
    // so the bundle task can only be matched by number.
    state.tasks = [{ id: existingTaskId, number: 7, estimate_minutes: 4 }];
    const outcome = await importProjectMerge(
      fakePool(state),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle: makeMinimalV8MergeBundle(mergeTaskId, 15),
      },
    );
    const value = outcome.value;
    if (value.schema_version !== 8) throw new Error('unreachable');
    expect(value.estimates).toEqual({
      restored: 0,
      unchanged: 0,
      conflicted: 0,
      unmapped: 1,
    });
    expect(value.warnings).toContain(
      'Task 7 matched by number only, so its estimate was not restored.',
    );
    // A number-only null is a carried unknown, not a restorable value.
    const unknownState = seedState();
    unknownState.tasks = [{ id: existingTaskId, number: 7 }];
    const unknown = await importProjectMerge(
      fakePool(unknownState),
      owner,
      projectId,
      key,
      {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle: makeMinimalV8MergeBundle(mergeTaskId, null),
      },
    );
    const unknownValue = unknown.value;
    if (unknownValue.schema_version !== 8) throw new Error('unreachable');
    expect(unknownValue.estimates).toEqual({
      restored: 0,
      unchanged: 0,
      conflicted: 0,
      unmapped: 0,
    });
    expect(unknownValue.warnings).not.toContain(
      'Task 7 matched by number only, so its estimate was not restored.',
    );
  });

  it('rejects two source tasks presenting the same target estimate', async () => {
    // Source A matches the stored target natively; source B matches the very
    // same target through its deterministic id, so both state one value.
    const sourceBId = '00000000-0000-4000-8000-0000000000bb';
    const targetId = deterministicUuid(`${projectId}:task:${sourceBId}`);
    const state = seedState();
    state.tasks = [
      { id: targetId, number: 7, version: 1, estimate_minutes: 5 },
    ];
    const base = makeV8MergeBundle(targetId) as unknown as Record<
      string,
      unknown
    >;
    const bundle = {
      ...base,
      tasks: [
        { ...makeTask(targetId, null, 7), estimate_minutes: 5 },
        { ...makeTask(sourceBId, null, 8), estimate_minutes: 9 },
      ],
      task_milestone_links: [makeMilestoneLink(targetId)],
    } as unknown as ProjectExportV8;
    await expect(
      importProjectMerge(fakePool(state), owner, projectId, key, {
        strategy: 'merge_append_only',
        dry_run: false,
        ...v8Consent,
        bundle,
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(writes(state)).toEqual([]);
  });
});
