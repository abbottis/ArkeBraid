import {
  evidenceArtifactSnapshotSchema,
  idempotencyKeySchema,
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceListResponseSchema,
  taskEvidenceSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
  taskSubmissionListResponseSchema,
  taskSubmissionSchema,
  type TaskEvidence,
  type TaskEvidenceCreate,
  type TaskEvidenceListQuery,
  type TaskEvidenceListResponse,
  type TaskEvidenceVerificationCreate,
  type TaskSubmission,
  type TaskSubmissionCreate,
  type TaskSubmissionListResponse,
} from '@arkebraid/contracts';
import { DomainError, currentProof, type Actor, type Pool } from './context.js';
import {
  asTask,
  audit,
  idempotent,
  parsed,
  purgeExpired,
  type WriteResult,
} from './core.js';
import { liveTask } from './task-command.js';

const EVIDENCE_COLUMNS = `id, workspace_id, project_id, task_id, provenance, author_id, subject_id, evidence_id, submission_id, progress_id, task_version, artifact_provider, artifact_kind, artifact_repo_owner, artifact_repo_name, artifact_external_ref, artifact_url, artifact_revision, artifact_commit, artifact_observed_state, criterion_ref, criterion_version, criterion_digest, verdict, created_at`;

const SUBMISSION_COLUMNS = `id, workspace_id, project_id, task_id, task_version, submitter_id, criterion_ref, criterion_version, criterion_digest, result, created_at`;

type SubmissionRow = Omit<TaskSubmission, 'created_at'> & {
  created_at: Date | string;
};

type EvidenceRow = Omit<TaskEvidence, 'created_at' | 'artifact'> & {
  artifact_provider: string | null;
  artifact_kind: string | null;
  artifact_repo_owner: string | null;
  artifact_repo_name: string | null;
  artifact_external_ref: string | null;
  artifact_url: string | null;
  artifact_revision: string | null;
  artifact_commit: string | null;
  artifact_observed_state: string | null;
  created_at: Date | string;
};

function submission(row: SubmissionRow): TaskSubmission {
  return taskSubmissionSchema.parse({
    ...row,
    created_at: new Date(row.created_at).toISOString(),
  });
}

function evidence(row: EvidenceRow): TaskEvidence {
  const artifact =
    row.artifact_provider === null ||
    row.artifact_kind === null ||
    row.artifact_url === null
      ? null
      : taskEvidenceArtifact(row);
  return taskEvidenceSchema.parse({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    task_id: row.task_id,
    provenance: row.provenance,
    author_id: row.author_id,
    subject_id: row.subject_id,
    evidence_id: row.evidence_id,
    submission_id: row.submission_id,
    progress_id: row.progress_id,
    task_version: row.task_version,
    artifact,
    criterion_ref: row.criterion_ref,
    criterion_version: row.criterion_version,
    criterion_digest: row.criterion_digest,
    verdict: row.verdict,
    created_at: new Date(row.created_at).toISOString(),
  });
}

function taskEvidenceArtifact(row: EvidenceRow): TaskEvidence['artifact'] {
  return evidenceArtifactSnapshotSchema.parse({
    provider: row.artifact_provider,
    kind: row.artifact_kind,
    repo_owner: row.artifact_repo_owner,
    repo_name: row.artifact_repo_name,
    external_ref: row.artifact_external_ref,
    url: row.artifact_url,
    revision: row.artifact_revision,
    commit: row.artifact_commit,
    observed_state: row.artifact_observed_state,
  });
}

/**
 * Record a minimal, independent, immutable submission snapshot for a task.
 *
 * The server attributes the submitter and the actual task version. This never
 * mutates `task_completions` or the task lifecycle: it is a pre-completion
 * snapshot consumed later by WP09.
 */
export async function recordSubmission(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedKey: string,
  suppliedInput: TaskSubmissionCreate,
): Promise<WriteResult<TaskSubmission>> {
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed<TaskSubmissionCreate>(
    taskSubmissionCreateSchema,
    suppliedInput,
  );
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'evidence.submit',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.evidence_submit',
        key,
        { task_id: previous.id, ...input },
        201,
        taskSubmissionSchema,
        async () => {
          liveTask(project, previous);
          await currentProof(client, current);
          const inserted = await client.query<SubmissionRow>(
            `INSERT INTO public.task_submissions
            (workspace_id,project_id,task_id,task_version,submitter_id,criterion_ref,criterion_version,criterion_digest,result)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
            RETURNING ${SUBMISSION_COLUMNS}`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              previous.version,
              current.principalId,
              input.criterion_ref,
              input.criterion_version,
              input.criterion_digest,
              input.result,
            ],
          );
          const saved = inserted.rows[0];
          if (saved === undefined) throw new DomainError('service_unavailable');
          await audit(
            client,
            current,
            'task_submission_recorded',
            previous.id,
            {
              project_id: project.id,
              submission_id: saved.id,
              task_version: saved.task_version,
              criterion_ref: saved.criterion_ref,
              criterion_version: saved.criterion_version,
              criterion_digest: saved.criterion_digest,
            },
          );
          return submission(saved);
        },
      ),
  );
}

/**
 * Record a `self_report` observation about a task. The artifact identity and
 * source are snapshotted inline so later reference edits or deletions cannot
 * mutate or orphan the evidence history. Optional progress and submission
 * linkage is validated against the same task. Contradictory observations are
 * preserved: nothing is deduplicated by content.
 */
export async function recordEvidence(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedKey: string,
  suppliedInput: TaskEvidenceCreate,
): Promise<WriteResult<TaskEvidence>> {
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed<TaskEvidenceCreate>(
    taskEvidenceCreateSchema,
    suppliedInput,
  );
  const progressId = input.progress_id ?? null;
  const submissionId = input.submission_id ?? null;
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'write',
    'evidence.record',
    async (client, current, project, previous) =>
      idempotent(
        client,
        current,
        project.id,
        'task.evidence_record',
        key,
        {
          task_id: previous.id,
          ...input,
          progress_id: progressId,
          submission_id: submissionId,
        },
        201,
        taskEvidenceSchema,
        async () => {
          liveTask(project, previous);
          if (progressId !== null) {
            const progress = await client.query<{ id: string }>(
              `SELECT id FROM public.task_progress
              WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4`,
              [current.workspaceId, project.id, previous.id, progressId],
            );
            if (progress.rows[0] === undefined)
              throw new DomainError('not_found');
          }
          if (submissionId !== null) {
            const linked = await client.query<{ id: string }>(
              `SELECT id FROM public.task_submissions
              WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4`,
              [current.workspaceId, project.id, previous.id, submissionId],
            );
            if (linked.rows[0] === undefined)
              throw new DomainError('not_found');
          }
          await currentProof(client, current);
          const inserted = await client.query<EvidenceRow>(
            `INSERT INTO public.task_evidence
            (workspace_id,project_id,task_id,provenance,author_id,submission_id,progress_id,task_version,artifact_provider,artifact_kind,artifact_repo_owner,artifact_repo_name,artifact_external_ref,artifact_url,artifact_revision,artifact_commit,artifact_observed_state,criterion_ref,criterion_version,criterion_digest,verdict)
            VALUES($1,$2,$3,'self_report',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
            RETURNING ${EVIDENCE_COLUMNS}`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              current.principalId,
              submissionId,
              progressId,
              previous.version,
              input.artifact.provider,
              input.artifact.kind,
              input.artifact.repo_owner,
              input.artifact.repo_name,
              input.artifact.external_ref,
              input.artifact.url,
              input.artifact.revision,
              input.artifact.commit,
              input.artifact.observed_state,
              input.criterion_ref,
              input.criterion_version,
              input.criterion_digest,
              input.verdict,
            ],
          );
          const saved = inserted.rows[0];
          if (saved === undefined) throw new DomainError('service_unavailable');
          await audit(client, current, 'task_evidence_recorded', previous.id, {
            project_id: project.id,
            evidence_id: saved.id,
            provenance: saved.provenance,
            task_version: saved.task_version,
            verdict: saved.verdict,
            artifact_provider: saved.artifact_provider,
            artifact_kind: saved.artifact_kind,
            criterion_digest: saved.criterion_digest,
            submission_id: saved.submission_id,
            progress_id: saved.progress_id,
          });
          return evidence(saved);
        },
      ),
  );
}

/**
 * Record a local `verified` attestation (Option A).
 *
 * The attestation binds an immutable evidence row and another principal's
 * submission on the target task. The active authenticated human session, the
 * workspace owner or project maintainer role, the distinct submitter/verifier
 * principals and the scoped subject are all rechecked under the canonical
 * project lock inside the same transaction, on every call including replays.
 * Agents, self-reports and external/imported observations never grant local
 * authority here, and the attestation has no lifecycle, claim or approval
 * effect.
 */
export async function verifyEvidence(
  pool: Pool,
  actor: Actor,
  taskId: string,
  suppliedKey: string,
  suppliedInput: TaskEvidenceVerificationCreate,
): Promise<WriteResult<TaskEvidence>> {
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed<TaskEvidenceVerificationCreate>(
    taskEvidenceVerificationCreateSchema,
    suppliedInput,
  );
  await purgeExpired(pool);
  return asTask(
    pool,
    actor,
    taskId,
    'maintain',
    'evidence.verify',
    async (client, current, project, previous) => {
      const evidenceRow = await client.query<EvidenceRow>(
        `SELECT ${EVIDENCE_COLUMNS} FROM public.task_evidence
        WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4 AND provenance <> 'verified'`,
        [current.workspaceId, project.id, previous.id, input.evidence_id],
      );
      const source = evidenceRow.rows[0];
      if (source === undefined) throw new DomainError('not_found');
      const submissionRow = await client.query<{ submitter_id: string }>(
        `SELECT submitter_id FROM public.task_submissions
        WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND id=$4`,
        [current.workspaceId, project.id, previous.id, input.submission_id],
      );
      const target = submissionRow.rows[0];
      if (target === undefined) throw new DomainError('not_found');
      if (target.submitter_id === current.principalId)
        throw new DomainError('forbidden');
      return idempotent(
        client,
        current,
        project.id,
        'task.evidence_verify',
        key,
        {
          task_id: previous.id,
          evidence_id: input.evidence_id,
          submission_id: input.submission_id,
          verdict: input.verdict,
        },
        200,
        taskEvidenceSchema,
        async () => {
          await currentProof(client, current);
          const inserted = await client.query<EvidenceRow>(
            `INSERT INTO public.task_evidence
            (workspace_id,project_id,task_id,provenance,author_id,subject_id,evidence_id,submission_id,task_version,verdict)
            VALUES($1,$2,$3,'verified',$4,$5,$6,$7,$8,$9)
            RETURNING ${EVIDENCE_COLUMNS}`,
            [
              current.workspaceId,
              project.id,
              previous.id,
              current.principalId,
              target.submitter_id,
              input.evidence_id,
              input.submission_id,
              previous.version,
              input.verdict,
            ],
          );
          const saved = inserted.rows[0];
          if (saved === undefined) throw new DomainError('service_unavailable');
          await audit(client, current, 'task_evidence_verified', previous.id, {
            project_id: project.id,
            verification_id: saved.id,
            evidence_id: input.evidence_id,
            submission_id: input.submission_id,
            subject_id: target.submitter_id,
            verdict: saved.verdict,
            task_version: saved.task_version,
          });
          return evidence(saved);
        },
      );
    },
  );
}

async function listEvidence(
  client: import('pg').PoolClient,
  workspaceId: string,
  projectId: string,
  taskId: string,
  limit: number,
): Promise<TaskEvidenceListResponse> {
  const result = await client.query<EvidenceRow>(
    `SELECT ${EVIDENCE_COLUMNS} FROM public.task_evidence
    WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
    ORDER BY created_at DESC, id DESC
    LIMIT $4`,
    [workspaceId, projectId, taskId, limit],
  );
  return taskEvidenceListResponseSchema.parse({
    evidence: result.rows.map(evidence),
  });
}

export async function listTaskEvidence(
  pool: Pool,
  actor: Actor,
  taskId: string,
  query: TaskEvidenceListQuery = { limit: 20 },
): Promise<TaskEvidenceListResponse> {
  const parsedQuery = parsed<TaskEvidenceListQuery>(
    taskEvidenceListQuerySchema,
    query,
  );
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) =>
      listEvidence(
        client,
        current.workspaceId,
        project.id,
        previous.id,
        parsedQuery.limit,
      ),
  );
}

export async function listTaskSubmissions(
  pool: Pool,
  actor: Actor,
  taskId: string,
): Promise<TaskSubmissionListResponse> {
  return asTask(
    pool,
    actor,
    taskId,
    'read',
    'read',
    async (client, current, project, previous) => {
      const result = await client.query<SubmissionRow>(
        `SELECT ${SUBMISSION_COLUMNS} FROM public.task_submissions
        WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
        ORDER BY created_at DESC, id DESC
        LIMIT 100`,
        [current.workspaceId, project.id, previous.id],
      );
      return taskSubmissionListResponseSchema.parse({
        submissions: result.rows.map(submission),
      });
    },
  );
}
