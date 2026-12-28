import {
  projectExportSchema,
  projectExportV2Schema,
  projectExportV3Schema,
  projectExportV4Schema,
  projectExportV5Schema,
  projectExportV6Schema,
  projectExportV7Schema,
  projectExportV8Schema,
  type ExportMilestone,
  type ExportRecurrenceOccurrence,
  type ExportRecurrenceSeries,
  type ExportRecurrenceSeriesRevision,
  type ExportTaskMilestoneLink,
  type HandoffReceipt,
  type ProjectExportBundle,
  type RecurrencePlanned,
} from '@arkebraid/contracts';
import {
  EVIDENCE_SELECT_COLUMNS,
  SUBMISSION_SELECT_COLUMNS,
} from './evidence.js';
import {
  actorInput,
  authorizedProject,
  currentProof,
  DomainError,
  fenceActor,
  project,
  readTransaction,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { satisfiedPrerequisite } from './readiness.js';
import { collectProjectDecisions } from './portability-decisions.js';

const instant = (value: Date | string): string => new Date(value).toISOString();

const instantOrNull = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/**
 * Cumulative portability format ranks. Every later format inherits every
 * earlier collection, so the `isV*` predicates inside `exportProject` derive
 * from this one table instead of naming each format once per collection.
 */
const EXPORT_FORMAT_RANK = {
  v1: 1,
  v2: 2,
  v3: 3,
  v4: 4,
  v5: 5,
  v6: 6,
  v7: 7,
  v8: 8,
} as const;

type ExportFormat = keyof typeof EXPORT_FORMAT_RANK;

// V3 reference rows are formatted as UTC microsecond text by SQL. Parsing
// that text into a JavaScript date would truncate sub-millisecond provenance,
// so reference timestamps pass through unchanged.
const instantText = (value: Date | string): string =>
  typeof value === 'string' ? value : new Date(value).toISOString();

const instantTextOrNull = (value: Date | string | null): string | null =>
  value === null
    ? null
    : typeof value === 'string'
      ? value
      : new Date(value).toISOString();

interface ExportReviewPolicyRow {
  id: string;
  mode: 'direct' | 'review';
  revision_version: number;
  actor_id: string;
  created_at_iso: string;
  restored: boolean;
  source_actor_id: string | null;
  source_created_at_iso: string | null;
}

interface ExportTaskReviewRequestRow {
  id: string;
  task_id: string;
  submission_id: string;
  mode: 'claimed' | 'quick' | 'grouping';
  request_version: number;
  task_version: number;
  expected_task_version: number;
  criterion_ref: 'acceptance_criteria';
  criterion_version: string;
  criterion_digest: string;
  criterion_text: string;
  criteria_missing: boolean;
  generation: string | null;
  requested_by_id: string;
  created_at_iso: string;
  restored: boolean;
  source_requested_by_id: string | null;
  source_created_at_iso: string | null;
}

interface ExportTaskReviewDecisionRow {
  id: string;
  request_id: string;
  decision: 'accepted' | 'changes_requested';
  reviewer_id: string;
  reason: string;
  created_at_iso: string;
  restored: boolean;
  source_reviewer_id: string | null;
  source_created_at_iso: string | null;
}

export interface ExportMilestoneRow {
  id: string;
  name: string;
  description: string;
  target_date: string | null;
  state: 'active' | 'archived';
  version: number;
  created_by_id: string;
  created_at_iso: string;
  archived_by_id: string | null;
  archived_at_iso: string | null;
}

export interface ExportTaskMilestoneLinkRow {
  milestone_id: string;
  task_id: string;
  created_by_id: string;
  created_at_iso: string;
}

export interface ExportRecurrenceSeriesRow {
  id: string;
  state: 'active' | 'paused' | 'ended';
  current_revision: number;
  next_local_date: string | null;
  skipped_through_local_date: string | null;
  created_at_iso: string;
  restored: boolean;
  source_state: 'active' | 'paused' | 'ended' | null;
  source_created_at_iso: string | null;
}

export interface ExportRecurrenceSeriesRevisionRow {
  series_id: string;
  template_revision: number;
  cadence: 'daily' | 'weekly' | 'monthly';
  interval: number;
  weekday: number | null;
  month_day: number | null;
  start_local_date: string;
  end_local_date: string | null;
  timezone: string;
  due_date_offset_days: number;
  planned: RecurrencePlanned;
  created_by_id: string;
  created_at_iso: string;
  restored: boolean;
  source_created_by_id: string | null;
  source_created_at_iso: string | null;
}

export interface ExportRecurrenceOccurrenceRow {
  series_id: string;
  local_date: string;
  series_revision: number;
  task_id: string;
  created_at_iso: string;
}

interface ExportTaskSubmissionRow {
  id: string;
  task_id: string;
  task_version: number;
  submitter_id: string;
  criterion_ref: string;
  criterion_version: string;
  criterion_digest: string;
  criterion_text: string;
  criteria_missing: boolean;
  result: string;
  restored: boolean;
  source_author_id: string | null;
  source_created_at: Date | string | null;
  /** Six-digit UTC projection of `source_created_at`, null when absent. */
  source_created_at_iso: string | null;
  /** Six-digit UTC projection of `created_at`; never truncated to milliseconds. */
  created_at_iso: string;
}

interface ExportTaskEvidenceRow {
  id: string;
  task_id: string;
  provenance: string;
  artifact_id: string | null;
  author_id: string | null;
  subject_id: string | null;
  evidence_id: string | null;
  submission_id: string | null;
  progress_id: string | null;
  task_version: number;
  artifact_provider: string | null;
  artifact_kind: string | null;
  artifact_repo_owner: string | null;
  artifact_repo_name: string | null;
  artifact_external_ref: string | null;
  artifact_url: string | null;
  artifact_revision: string | null;
  artifact_commit: string | null;
  artifact_observed_commit: string | null;
  artifact_observed_state: string | null;
  criterion_ref: string | null;
  criterion_version: string | null;
  criterion_digest: string | null;
  criterion_text: string | null;
  criteria_missing: boolean | null;
  verdict: string;
  restored: boolean;
  source_provenance: string | null;
  source_author_id: string | null;
  source_subject_id: string | null;
  source_artifact_id: string | null;
  source_created_at: Date | string | null;
  /** Six-digit UTC projection of `created_at`; never truncated to milliseconds. */
  created_at_iso: string;
}

interface ExportLabelRow {
  id: string;
  name: string;
  color: string;
  description: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ExportIdeaRow {
  id: string;
  title: string;
  description: string;
  created_by_id: string;
  created_at: Date | string;
  updated_at: Date | string;
  converted_at: Date | string | null;
  converted_by_id: string | null;
  trashed_at: Date | string | null;
  trashed_by_id: string | null;
  label_ids: string[];
}

interface ExportTaskRow {
  id: string;
  number: number;
  title: string;
  description: string;
  acceptance_criteria: string;
  lifecycle: 'open' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  position: number;
  due_date: string | null;
  pull_enabled: boolean;
  parent_id: string | null;
  origin_idea_id: string | null;
  assignee_id: string | null;
  created_by_id: string;
  trashed_at: Date | string | null;
  trashed_by_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  label_ids: string[];
  estimate_minutes: number | null;
}

interface ExportDependencyRow {
  prerequisite_task_id: string;
  dependent_task_id: string;
  prerequisite_project_id: string;
  created_by_id: string;
  created_at: Date | string;
  satisfied: boolean;
}

interface ExportManualBlockerRow {
  id: string;
  task_id: string;
  reason: string;
  set_by_id: string;
  set_at: Date | string;
  cleared_by_id: string | null;
  cleared_at: Date | string | null;
}

interface ExportTaskCompletionRow {
  id: string;
  task_id: string;
  author_id: string;
  result: string;
  created_at: Date | string;
}

interface ExportQuestionRow {
  id: string;
  task_id: string | null;
  requester_id: string;
  addressee_id: string;
  text: string;
  choices: string[];
  blocking: boolean;
  state: 'open' | 'answered' | 'withdrawn';
  version: number;
  answer_revision: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ExportAnswerRevisionRow {
  id: string;
  question_id: string;
  revision: number;
  question_version: number;
  author_id: string;
  answer: string;
  choice: number | null;
  choice_text: string | null;
  created_at: Date | string;
}

interface ExportQuestionEventRow {
  id: string;
  question_id: string;
  question_version: number;
  event:
    | 'created'
    | 'answered'
    | 'revised'
    | 'withdrawn'
    | 'reopened'
    | 'reassigned';
  author_id: string;
  reason: string;
  state: 'open' | 'answered' | 'withdrawn';
  addressee_id: string;
  created_at: Date | string;
}

interface ExportTaskProgressRow {
  id: string;
  task_id: string;
  generation: string;
  author_id: string;
  kind: 'result' | 'handoff';
  note: string;
  question_id: string | null;
  released: boolean;
  handoff_receipt: HandoffReceipt | null;
  created_at: Date | string;
}

interface ExportCommentRow {
  id: string;
  task_id: string | null;
  question_id: string | null;
  author_id: string;
  text: string;
  created_at: Date | string;
}

interface ExportExternalLinkRow {
  id: string;
  task_id: string;
  progress_id: string | null;
  provider: 'github';
  kind: 'pull_request' | 'commit';
  repo_owner: string;
  repo_name: string;
  external_ref: string;
  url: string;
  title: string;
  cached_state: 'open' | 'draft' | 'merged' | 'closed' | null;
  cached_synced_at: Date | string | null;
  created_by_id: string;
  created_at: Date | string;
}

interface ExportArtifactReferenceRow {
  id: string;
  task_id: string;
  progress_id: string | null;
  provider: 'github' | 'https';
  kind:
    | 'pull_request'
    | 'commit'
    | 'ci_run'
    | 'document_url'
    | 'report_url'
    | 'generic_reference';
  repo_owner: string | null;
  repo_name: string | null;
  external_ref: string | null;
  url: string;
  title: string;
  label: string | null;
  source: string;
  revision: string | null;
  commit: string | null;
  version: string | null;
  cached_state: 'open' | 'draft' | 'merged' | 'closed' | null;
  cached_synced_at: Date | string | null;
  created_by_id: string;
  created_at: Date | string;
}

interface ExportParticipantRow {
  id: string;
  kind: 'human' | 'agent';
  display_name: string;
}

function exportLabel(row: ExportLabelRow) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    description: row.description,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
  };
}

function exportIdea(row: ExportIdeaRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    created_by_id: row.created_by_id,
    label_ids: row.label_ids,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
    converted_at: instantOrNull(row.converted_at),
    converted_by_id: row.converted_by_id,
    trashed_at: instantOrNull(row.trashed_at),
    trashed_by_id: row.trashed_by_id,
  };
}

function exportTask(row: ExportTaskRow) {
  return {
    id: row.id,
    number: row.number,
    title: row.title,
    description: row.description,
    acceptance_criteria: row.acceptance_criteria,
    lifecycle: row.lifecycle,
    priority: row.priority,
    position: row.position,
    due_date: row.due_date,
    pull_enabled: row.pull_enabled,
    parent_id: row.parent_id,
    origin_idea_id: row.origin_idea_id,
    assignee_id: row.assignee_id,
    created_by_id: row.created_by_id,
    label_ids: row.label_ids,
    trashed_at: instantOrNull(row.trashed_at),
    trashed_by_id: row.trashed_by_id,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
  };
}

/**
 * V8 only: the frozen V1 task projection plus the authored estimate. Kept
 * separate from `exportTask` so every V1–V7 bundle keeps its exact existing
 * task keys and strict parse.
 */
function exportTaskV8(row: ExportTaskRow) {
  return {
    ...exportTask(row),
    estimate_minutes: row.estimate_minutes,
  };
}

function exportDependency(row: ExportDependencyRow) {
  return {
    prerequisite_task_id: row.prerequisite_task_id,
    dependent_task_id: row.dependent_task_id,
    created_by_id: row.created_by_id,
    created_at: instant(row.created_at),
  };
}

function exportManualBlocker(row: ExportManualBlockerRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    reason: row.reason,
    set_by_id: row.set_by_id,
    set_at: instant(row.set_at),
    cleared_by_id: row.cleared_by_id,
    cleared_at: instantOrNull(row.cleared_at),
  };
}

function exportTaskCompletion(row: ExportTaskCompletionRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    author_id: row.author_id,
    result: row.result,
    created_at: instant(row.created_at),
  };
}

function exportQuestion(row: ExportQuestionRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    requester_id: row.requester_id,
    addressee_id: row.addressee_id,
    text: row.text,
    choices: row.choices,
    blocking: row.blocking,
    state: row.state,
    version: row.version,
    answer_revision: row.answer_revision,
    created_at: instant(row.created_at),
    updated_at: instant(row.updated_at),
  };
}

function exportAnswerRevision(row: ExportAnswerRevisionRow) {
  return {
    id: row.id,
    question_id: row.question_id,
    revision: row.revision,
    question_version: row.question_version,
    author_id: row.author_id,
    answer: row.answer,
    choice: row.choice,
    choice_text: row.choice_text,
    created_at: instant(row.created_at),
  };
}

function exportQuestionEvent(row: ExportQuestionEventRow) {
  return {
    id: row.id,
    question_id: row.question_id,
    question_version: row.question_version,
    event: row.event,
    author_id: row.author_id,
    reason: row.reason,
    state: row.state,
    addressee_id: row.addressee_id,
    created_at: instant(row.created_at),
  };
}

function exportTaskProgress(row: ExportTaskProgressRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    generation: row.generation,
    author_id: row.author_id,
    kind: row.kind,
    note: row.note,
    question_id: row.question_id,
    released: row.released,
    handoff_receipt: row.handoff_receipt ?? null,
    created_at: instant(row.created_at),
  };
}

function exportComment(row: ExportCommentRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    question_id: row.question_id,
    author_id: row.author_id,
    text: row.text,
    created_at: instant(row.created_at),
  };
}

function exportExternalLink(row: ExportExternalLinkRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    progress_id: row.progress_id,
    provider: row.provider,
    kind: row.kind,
    repo_owner: row.repo_owner,
    repo_name: row.repo_name,
    external_ref: row.external_ref,
    url: row.url,
    title: row.title,
    cached_state: row.cached_state,
    cached_synced_at: instantOrNull(row.cached_synced_at),
    created_by_id: row.created_by_id,
    created_at: instant(row.created_at),
  };
}

function exportArtifactReference(row: ExportArtifactReferenceRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    progress_id: row.progress_id,
    provider: row.provider,
    kind: row.kind,
    repo_owner: row.repo_owner,
    repo_name: row.repo_name,
    external_ref: row.external_ref,
    url: row.url,
    title: row.title,
    label: row.label,
    source: row.source,
    revision: row.revision,
    commit: row.commit,
    version: row.version,
    cached_state: row.cached_state,
    cached_synced_at: instantTextOrNull(row.cached_synced_at),
    created_by_id: row.created_by_id,
    created_at: instantText(row.created_at),
  };
}

/**
 * Review rows are exported with their two-hop source attribution: a restored
 * row names the principal and instant of its original source, never the local
 * importer, so a re-export of imported history stays faithful.
 */
export function exportReviewPolicy(row: ExportReviewPolicyRow) {
  return {
    id: row.id,
    mode: row.mode,
    revision_version: row.revision_version,
    actor_id: row.source_actor_id ?? row.actor_id,
    created_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
  };
}

export function exportTaskReviewRequest(row: ExportTaskReviewRequestRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    submission_id: row.submission_id,
    mode: row.mode,
    request_version: row.request_version,
    task_version: row.task_version,
    expected_task_version: row.expected_task_version,
    criterion_ref: row.criterion_ref,
    criterion_version: row.criterion_version,
    criterion_digest: row.criterion_digest,
    criterion_text: row.criterion_text,
    criteria_missing: row.criteria_missing,
    generation: row.generation,
    requested_by_id: row.source_requested_by_id ?? row.requested_by_id,
    requested_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
  };
}

export function exportTaskReviewDecision(row: ExportTaskReviewDecisionRow) {
  return {
    id: row.id,
    request_id: row.request_id,
    decision: row.decision,
    reviewer_id: row.source_reviewer_id ?? row.reviewer_id,
    reason: row.reason,
    decided_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
  };
}

export function exportMilestone(row: ExportMilestoneRow): ExportMilestone {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    target_date: row.target_date,
    state: row.state,
    version: row.version,
    created_by_id: row.created_by_id,
    created_at: row.created_at_iso,
    archived_by_id: row.archived_by_id,
    archived_at: row.archived_at_iso,
  };
}

export function exportTaskMilestoneLink(
  row: ExportTaskMilestoneLinkRow,
): ExportTaskMilestoneLink {
  return {
    milestone_id: row.milestone_id,
    task_id: row.task_id,
    created_by_id: row.created_by_id,
    created_at: row.created_at_iso,
  };
}

export function exportRecurrenceSeries(
  row: ExportRecurrenceSeriesRow,
): ExportRecurrenceSeries {
  return {
    id: row.id,
    state: row.state,
    current_revision: row.current_revision,
    next_local_date: row.next_local_date,
    skipped_through_local_date: row.skipped_through_local_date,
    created_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
    source_state: row.source_state,
    source_created_at: row.source_created_at_iso,
  };
}

export function exportRecurrenceSeriesRevision(
  row: ExportRecurrenceSeriesRevisionRow,
): ExportRecurrenceSeriesRevision {
  return {
    series_id: row.series_id,
    template_revision: row.template_revision,
    cadence: row.cadence,
    interval: row.interval,
    weekday: row.weekday,
    month_day: row.month_day,
    start_local_date: row.start_local_date,
    end_local_date: row.end_local_date,
    timezone: row.timezone,
    due_date_offset_days: row.due_date_offset_days,
    planned: row.planned,
    created_by_id: row.source_created_by_id ?? row.created_by_id,
    created_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
  };
}

export function exportRecurrenceOccurrence(
  row: ExportRecurrenceOccurrenceRow,
): ExportRecurrenceOccurrence {
  return {
    series_id: row.series_id,
    local_date: row.local_date,
    series_revision: row.series_revision,
    task_id: row.task_id,
    created_at: row.created_at_iso,
  };
}

export function exportTaskSubmission(row: ExportTaskSubmissionRow) {
  return {
    id: row.id,
    task_id: row.task_id,
    task_version: row.task_version,
    submitter_id: row.source_author_id ?? row.submitter_id,
    criterion_ref: row.criterion_ref,
    criterion_version: row.criterion_version,
    criterion_digest: row.criterion_digest,
    criterion_text: row.criterion_text,
    criteria_missing: row.criteria_missing,
    result: row.result,
    created_at: row.source_created_at_iso ?? row.created_at_iso,
    restored: row.restored,
  };
}

export function exportTaskEvidence(row: ExportTaskEvidenceRow) {
  const artifact =
    row.artifact_provider === null ||
    row.artifact_kind === null ||
    row.artifact_url === null
      ? null
      : {
          provider: row.artifact_provider,
          kind: row.artifact_kind,
          repo_owner: row.artifact_repo_owner,
          repo_name: row.artifact_repo_name,
          external_ref: row.artifact_external_ref,
          url: row.artifact_url,
          revision: row.artifact_revision,
          commit: row.artifact_commit,
          observed_commit: row.artifact_observed_commit,
          observed_state: row.artifact_observed_state,
        };
  return {
    id: row.id,
    task_id: row.task_id,
    provenance: row.source_provenance ?? row.provenance,
    artifact_id: row.artifact_id,
    source_artifact_id: row.source_artifact_id,
    author_id: row.source_author_id ?? row.author_id,
    subject_id: row.source_subject_id ?? row.subject_id,
    evidence_id: row.evidence_id,
    submission_id: row.submission_id,
    progress_id: row.progress_id,
    task_version: row.task_version,
    artifact,
    criterion_ref: row.criterion_ref,
    criterion_version: row.criterion_version,
    criterion_digest: row.criterion_digest,
    criterion_text: row.criterion_text,
    criteria_missing: row.criteria_missing,
    verdict: row.verdict,
    created_at: row.created_at_iso,
    restored: row.restored,
  };
}

function exportParticipant(row: ExportParticipantRow) {
  return {
    id: row.id,
    kind: row.kind,
    display_name: row.display_name,
  };
}

/**
 * Read-only, repeatable-read project export. It never takes a project write
 * lock and copies only stable record ids plus sanitized public fields, so no
 * credential, session, token or notification binding can leave the database.
 */
export async function exportProject(
  pool: Pool,
  suppliedActor: Actor,
  suppliedProjectId: string,
  format: ExportFormat = 'v1',
): Promise<ProjectExportBundle> {
  const actor = actorInput(suppliedActor);
  const projectId = uuid(suppliedProjectId);
  return readTransaction(pool, async (client) => {
    const owner = await fenceActor(client, actor);
    const selected = await authorizedProject(
      client,
      actor,
      owner,
      projectId,
      'read',
    );
    const proj = project(selected);

    const now = await client.query<{ now: Date | string }>(
      'SELECT clock_timestamp() AS now',
    );

    const labels = await client.query<ExportLabelRow>(
      `SELECT id, name, color, description, created_at, updated_at
       FROM public.project_labels
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY lower(name) ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const ideas = await client.query<ExportIdeaRow>(
      `SELECT i.id, i.title, i.description, i.created_by_id, i.created_at, i.updated_at,
         i.converted_at, i.converted_by_id, i.trashed_at, i.trashed_by_id,
         COALESCE(il.label_ids, '{}'::uuid[]) AS label_ids
       FROM public.ideas i
       LEFT JOIN LATERAL (
         SELECT array_agg(label_id ORDER BY label_id) AS label_ids
         FROM public.idea_labels
         WHERE workspace_id=i.workspace_id AND project_id=i.project_id AND idea_id=i.id
       ) il ON TRUE
       WHERE i.workspace_id=$1 AND i.project_id=$2
       ORDER BY i.created_at ASC, i.id ASC`,
      [actor.workspaceId, projectId],
    );

    const tasks = await client.query<ExportTaskRow>(
      `SELECT t.id, t.number, t.title, t.description, t.acceptance_criteria, t.lifecycle,
         t.priority, t.position, t.due_date::text AS due_date, t.pull_enabled, t.parent_id,
         t.origin_idea_id, t.assignee_id, t.created_by_id, t.trashed_at, t.trashed_by_id,
         t.created_at, t.updated_at, t.estimate_minutes,
         COALESCE(tl.label_ids, '{}'::uuid[]) AS label_ids
       FROM public.tasks t
       LEFT JOIN LATERAL (
         SELECT array_agg(label_id ORDER BY label_id) AS label_ids
         FROM public.task_labels
         WHERE workspace_id=t.workspace_id AND project_id=t.project_id AND task_id=t.id
       ) tl ON TRUE
       WHERE t.workspace_id=$1 AND t.project_id=$2
       ORDER BY t.number ASC, t.id ASC`,
      [actor.workspaceId, projectId],
    );

    const dependencyRows = await client.query<ExportDependencyRow>(
      `SELECT d.prerequisite_task_id, d.dependent_task_id, d.prerequisite_project_id,
          d.created_by_id, d.created_at, (${satisfiedPrerequisite}) AS satisfied
       FROM public.task_dependencies d
       JOIN public.tasks p ON p.workspace_id = d.workspace_id
         AND p.project_id = d.prerequisite_project_id AND p.id = d.prerequisite_task_id
       WHERE d.workspace_id=$1 AND d.project_id=$2
       ORDER BY d.dependent_task_id ASC, d.prerequisite_task_id ASC`,
      [actor.workspaceId, projectId],
    );

    const manualBlockers = await client.query<ExportManualBlockerRow>(
      `SELECT id, task_id, reason, set_by_id, set_at, cleared_by_id, cleared_at
       FROM public.manual_blockers
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY set_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const taskCompletions = await client.query<ExportTaskCompletionRow>(
      `SELECT id, task_id, author_id, result, created_at
       FROM public.task_completions
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const questions = await client.query<ExportQuestionRow>(
      `SELECT id, task_id, requester_id, addressee_id, text, choices, blocking, state,
         version, answer_revision, created_at, updated_at
       FROM public.questions
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const answerRevisions = await client.query<ExportAnswerRevisionRow>(
      `SELECT id, question_id, revision, question_version, author_id, answer, choice,
         choice_text, created_at
       FROM public.answer_revisions
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY question_id ASC, revision ASC`,
      [actor.workspaceId, projectId],
    );

    const questionEvents = await client.query<ExportQuestionEventRow>(
      `SELECT id, question_id, question_version, event, author_id, reason, state,
         addressee_id, created_at
       FROM public.question_events
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY question_id ASC, question_version ASC`,
      [actor.workspaceId, projectId],
    );

    const taskProgress = await client.query<ExportTaskProgressRow>(
      `SELECT id, task_id, generation, author_id, kind, note, question_id, released,
         handoff_receipt, created_at
       FROM public.task_progress
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const comments = await client.query<ExportCommentRow>(
      `SELECT id, task_id, question_id, author_id, text, created_at
       FROM public.comments
       WHERE workspace_id=$1 AND project_id=$2
       ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    // V1 and V2 export the frozen GitHub-only link projection; HTTPS
    // references exist only in V3 and later.
    // Cumulative format predicates: every later format inherits every earlier
    // collection, so a new format is named once here and nowhere else.
    const formatRank = EXPORT_FORMAT_RANK[format];
    const isV3 = formatRank >= 3;
    const isV4 = formatRank >= 4;
    const isV5 = formatRank >= 5;
    const isV6 = formatRank >= 6;
    const isV7 = formatRank >= 7;
    const isV8 = formatRank >= 8;
    const externalLinks = await client.query<ExportExternalLinkRow>(
      `SELECT id, task_id, progress_id, provider, kind, repo_owner, repo_name,
          external_ref, url, title, cached_state, cached_synced_at, created_by_id,
          created_at
       FROM public.task_external_links
       WHERE workspace_id=$1 AND project_id=$2
         AND provider='github' AND kind IN ('pull_request','commit')
       ORDER BY created_at ASC, id ASC`,
      [actor.workspaceId, projectId],
    );

    const artifactReferences: ExportArtifactReferenceRow[] = isV3
      ? (
          await client.query<ExportArtifactReferenceRow>(
            `SELECT id, task_id, progress_id, provider, kind, repo_owner, repo_name,
                external_ref, url, title, label, source, revision, commit, version,
                cached_state,
                to_char(cached_synced_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cached_synced_at,
                created_by_id,
                to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
             FROM public.task_external_links
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const decisionBundle =
      format === 'v1'
        ? null
        : await collectProjectDecisions(client, actor.workspaceId, projectId);

    const taskSubmissions = isV4
      ? (
          await client.query<ExportTaskSubmissionRow>(
            `SELECT ${SUBMISSION_SELECT_COLUMNS},
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.task_submissions
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const taskEvidence = isV4
      ? (
          await client.query<ExportTaskEvidenceRow>(
            `SELECT ${EVIDENCE_SELECT_COLUMNS},
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
             FROM public.task_evidence
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    /**
     * V5 review history. Every row is exported, including rows this project
     * restored from another project, because the history is immutable and the
     * `restored` flag plus source attribution keeps the provenance explicit.
     */
    const reviewPolicies = isV5
      ? (
          await client.query<ExportReviewPolicyRow>(
            `SELECT id, mode, revision_version, actor_id,
                    created_at, restored, source_actor_id,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.project_review_policies
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY revision_version ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const reviewRequests = isV5
      ? (
          await client.query<ExportTaskReviewRequestRow>(
            `SELECT id, task_id, submission_id, mode, request_version,
                    task_version, expected_task_version, criterion_ref,
                    criterion_version, criterion_digest, criterion_text,
                    criteria_missing, generation, requested_by_id,
                    created_at, restored, source_requested_by_id,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.task_reviews
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY task_id ASC, request_version ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const reviewDecisions = isV5
      ? (
          await client.query<ExportTaskReviewDecisionRow>(
            `SELECT d.id, d.request_id, d.decision, d.reviewer_id, d.reason,
                    d.created_at, d.restored, d.source_reviewer_id,
                    to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(d.source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.task_review_decisions AS d
             JOIN public.task_reviews AS r
               ON r.workspace_id = d.workspace_id AND r.id = d.request_id
             WHERE d.workspace_id=$1 AND d.project_id=$2
             ORDER BY d.created_at ASC, d.id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    /**
     * V6 recurrence graph. Every series, immutable revision and materialised
     * occurrence is exported with its origin attribution, so a second hop
     * still names the true source rather than the latest bundle actor.
     */
    const recurrenceSeries = isV6
      ? (
          await client.query<ExportRecurrenceSeriesRow>(
            `SELECT id, state, current_revision,
                    next_local_date::text AS next_local_date,
                    skipped_through_local_date::text AS skipped_through_local_date,
                    created_at, restored, source_state, source_created_at,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.task_series
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, id ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const recurrenceRevisions = isV6
      ? (
          await client.query<ExportRecurrenceSeriesRevisionRow>(
            `SELECT series_id, template_revision, cadence, interval, weekday,
                    month_day, start_local_date::text AS start_local_date,
                    end_local_date::text AS end_local_date, timezone,
                    due_date_offset_days, planned, created_by_id, created_at,
                    restored, source_created_by_id, source_created_at,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
             FROM public.task_series_revisions
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY series_id ASC, template_revision ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    const recurrenceOccurrences = isV6
      ? (
          await client.query<ExportRecurrenceOccurrenceRow>(
            `SELECT series_id, local_date::text AS local_date, series_revision,
                    task_id, created_at,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
             FROM public.recurrence_occurrences
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY series_id ASC, local_date ASC`,
            [actor.workspaceId, projectId],
          )
        ).rows
      : [];

    // The V7 milestone collections are bounded by the export contract. Each
    // query reads one row past its declared maximum so an over-large project
    // fails with a typed error instead of emitting a partial bundle or
    // surfacing a raw schema parse failure. Older formats never run these
    // queries and keep their exact prior shape.
    const MILESTONE_EXPORT_LIMIT = 500;
    const MILESTONE_LINK_EXPORT_LIMIT = 20_000;

    const milestones = isV7
      ? (
          await client.query<ExportMilestoneRow>(
            `SELECT id, name, description, target_date::text AS target_date,
                    state, version, created_by_id, archived_by_id,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
                    to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at_iso
             FROM public.project_milestones
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, id ASC
             LIMIT $3`,
            [actor.workspaceId, projectId, MILESTONE_EXPORT_LIMIT + 1],
          )
        ).rows
      : [];
    if (milestones.length > MILESTONE_EXPORT_LIMIT)
      throw new DomainError('service_unavailable');

    const taskMilestoneLinks = isV7
      ? (
          await client.query<ExportTaskMilestoneLinkRow>(
            `SELECT milestone_id, task_id, created_by_id,
                    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
             FROM public.task_milestone_links
             WHERE workspace_id=$1 AND project_id=$2
             ORDER BY created_at ASC, task_id ASC
             LIMIT $3`,
            [actor.workspaceId, projectId, MILESTONE_LINK_EXPORT_LIMIT + 1],
          )
        ).rows
      : [];
    if (taskMilestoneLinks.length > MILESTONE_LINK_EXPORT_LIMIT)
      throw new DomainError('service_unavailable');

    const principalIds = new Set<string>();
    const reference = (value: string | null): void => {
      if (value !== null) principalIds.add(value);
    };
    for (const row of ideas.rows) {
      reference(row.created_by_id);
      reference(row.converted_by_id);
      reference(row.trashed_by_id);
    }
    for (const row of tasks.rows) {
      reference(row.created_by_id);
      reference(row.assignee_id);
      reference(row.trashed_by_id);
    }
    for (const row of dependencyRows.rows) reference(row.created_by_id);
    for (const row of manualBlockers.rows) {
      reference(row.set_by_id);
      reference(row.cleared_by_id);
    }
    for (const row of taskCompletions.rows) reference(row.author_id);
    for (const row of questions.rows) {
      reference(row.requester_id);
      reference(row.addressee_id);
    }
    for (const row of answerRevisions.rows) reference(row.author_id);
    for (const row of questionEvents.rows) {
      reference(row.author_id);
      reference(row.addressee_id);
    }
    for (const row of taskProgress.rows) reference(row.author_id);
    for (const row of comments.rows) reference(row.author_id);
    for (const row of externalLinks.rows) reference(row.created_by_id);
    if (isV3) {
      for (const row of artifactReferences) reference(row.created_by_id);
    }
    if (isV4) {
      for (const row of taskSubmissions)
        reference(row.source_author_id ?? row.submitter_id);
      for (const row of taskEvidence) {
        reference(row.source_author_id ?? row.author_id);
        reference(row.source_subject_id ?? row.subject_id);
      }
    }
    if (isV5) {
      for (const row of reviewPolicies) {
        reference(row.source_actor_id ?? row.actor_id);
      }
      for (const row of reviewRequests) {
        reference(row.source_requested_by_id ?? row.requested_by_id);
      }
      for (const row of reviewDecisions) {
        reference(row.source_reviewer_id ?? row.reviewer_id);
      }
    }
    if (isV6) {
      for (const row of recurrenceRevisions) {
        reference(row.source_created_by_id ?? row.created_by_id);
      }
    }
    if (isV7) {
      for (const row of milestones) {
        reference(row.created_by_id);
        reference(row.archived_by_id);
      }
      for (const row of taskMilestoneLinks) reference(row.created_by_id);
    }
    if (decisionBundle !== null) {
      for (const decision of decisionBundle.decisions) {
        reference(decision.created_by_id);
      }
      for (const revision of decisionBundle.decision_revisions) {
        reference(revision.author_id);
      }
      for (const event of decisionBundle.decision_events) {
        reference(event.actor_id);
      }
    }

    const participants = await client.query<ExportParticipantRow>(
      `SELECT id, kind, display_name
       FROM public.principals
       WHERE workspace_id=$1 AND id = ANY($2::uuid[])
       ORDER BY id ASC`,
      [actor.workspaceId, [...principalIds]],
    );

    await currentProof(client, actor);

    const base = {
      format: 'arkebraid.project.export' as const,
      exported_at: instant(now.rows[0]!.now),
      project: {
        id: proj.id,
        name: proj.name,
        description: proj.description,
        objective: proj.objective,
        working_rules: proj.working_rules,
        status: proj.status,
        repo_url: proj.repo_url,
        repo_default_branch: proj.repo_default_branch,
        repo_monorepo_dir: proj.repo_monorepo_dir,
        created_at: proj.created_at,
        updated_at: proj.updated_at,
      },
      participants: participants.rows.map(exportParticipant),
      labels: labels.rows.map(exportLabel),
      ideas: ideas.rows.map(exportIdea),
      tasks: tasks.rows.map(exportTask),
      dependencies: dependencyRows.rows
        .filter((row) => row.prerequisite_project_id === projectId)
        .map(exportDependency),
      external_dependencies: dependencyRows.rows
        .filter((row) => row.prerequisite_project_id !== projectId)
        .map((row) => ({
          direction: 'prerequisite' as const,
          local_task_id: row.dependent_task_id,
          external_project_ref: row.prerequisite_project_id,
          external_task_ref: row.prerequisite_task_id,
          satisfied: row.satisfied,
        })),
      manual_blockers: manualBlockers.rows.map(exportManualBlocker),
      task_completions: taskCompletions.rows.map(exportTaskCompletion),
      questions: questions.rows.map(exportQuestion),
      answer_revisions: answerRevisions.rows.map(exportAnswerRevision),
      question_events: questionEvents.rows.map(exportQuestionEvent),
      task_progress: taskProgress.rows.map(exportTaskProgress),
      comments: comments.rows.map(exportComment),
    };

    const legacyLinks = externalLinks.rows.map(exportExternalLink);
    if (format === 'v1') {
      return projectExportSchema.parse({
        ...base,
        schema_version: 1 as const,
        external_links: legacyLinks,
      });
    }

    const decisionArrays = {
      decisions: decisionBundle === null ? [] : decisionBundle.decisions,
      decision_revisions:
        decisionBundle === null ? [] : decisionBundle.decision_revisions,
      decision_revision_links:
        decisionBundle === null ? [] : decisionBundle.decision_revision_links,
      decision_events:
        decisionBundle === null ? [] : decisionBundle.decision_events,
    };

    if (format === 'v3') {
      return projectExportV3Schema.parse({
        ...base,
        schema_version: 3 as const,
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
      });
    }

    if (format === 'v4') {
      return projectExportV4Schema.parse({
        ...base,
        schema_version: 4 as const,
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
        task_submissions: taskSubmissions.map(exportTaskSubmission),
        task_evidence: taskEvidence.map(exportTaskEvidence),
      });
    }

    if (isV8) {
      return projectExportV8Schema.parse({
        ...base,
        schema_version: 8 as const,
        tasks: tasks.rows.map(exportTaskV8),
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
        task_submissions: taskSubmissions.map(exportTaskSubmission),
        task_evidence: taskEvidence.map(exportTaskEvidence),
        review_policies: reviewPolicies.map(exportReviewPolicy),
        review_requests: reviewRequests.map(exportTaskReviewRequest),
        review_decisions: reviewDecisions.map(exportTaskReviewDecision),
        recurrence_series: recurrenceSeries.map(exportRecurrenceSeries),
        recurrence_series_revisions: recurrenceRevisions.map(
          exportRecurrenceSeriesRevision,
        ),
        recurrence_occurrences: recurrenceOccurrences.map(
          exportRecurrenceOccurrence,
        ),
        milestones: milestones.map(exportMilestone),
        task_milestone_links: taskMilestoneLinks.map(exportTaskMilestoneLink),
      });
    }

    if (isV7) {
      return projectExportV7Schema.parse({
        ...base,
        schema_version: 7 as const,
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
        task_submissions: taskSubmissions.map(exportTaskSubmission),
        task_evidence: taskEvidence.map(exportTaskEvidence),
        review_policies: reviewPolicies.map(exportReviewPolicy),
        review_requests: reviewRequests.map(exportTaskReviewRequest),
        review_decisions: reviewDecisions.map(exportTaskReviewDecision),
        recurrence_series: recurrenceSeries.map(exportRecurrenceSeries),
        recurrence_series_revisions: recurrenceRevisions.map(
          exportRecurrenceSeriesRevision,
        ),
        recurrence_occurrences: recurrenceOccurrences.map(
          exportRecurrenceOccurrence,
        ),
        milestones: milestones.map(exportMilestone),
        task_milestone_links: taskMilestoneLinks.map(exportTaskMilestoneLink),
      });
    }

    if (isV6) {
      return projectExportV6Schema.parse({
        ...base,
        schema_version: 6 as const,
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
        task_submissions: taskSubmissions.map(exportTaskSubmission),
        task_evidence: taskEvidence.map(exportTaskEvidence),
        review_policies: reviewPolicies.map(exportReviewPolicy),
        review_requests: reviewRequests.map(exportTaskReviewRequest),
        review_decisions: reviewDecisions.map(exportTaskReviewDecision),
        recurrence_series: recurrenceSeries.map(exportRecurrenceSeries),
        recurrence_series_revisions: recurrenceRevisions.map(
          exportRecurrenceSeriesRevision,
        ),
        recurrence_occurrences: recurrenceOccurrences.map(
          exportRecurrenceOccurrence,
        ),
      });
    }

    if (isV5) {
      return projectExportV5Schema.parse({
        ...base,
        schema_version: 5 as const,
        artifact_references: artifactReferences.map(exportArtifactReference),
        ...decisionArrays,
        task_submissions: taskSubmissions.map(exportTaskSubmission),
        task_evidence: taskEvidence.map(exportTaskEvidence),
        review_policies: reviewPolicies.map(exportReviewPolicy),
        review_requests: reviewRequests.map(exportTaskReviewRequest),
        review_decisions: reviewDecisions.map(exportTaskReviewDecision),
      });
    }

    return projectExportV2Schema.parse({
      ...base,
      schema_version: 2 as const,
      external_links: legacyLinks,
      ...decisionArrays,
    });
  });
}
