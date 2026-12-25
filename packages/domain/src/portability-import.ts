import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  githubRepoNameSchema,
  githubRepoOwnerSchema,
  idempotencyKeySchema,
  normalizeGitHubArtifactLinkInput,
  normalizeHttpsArtifactUrl,
  projectImportCreateRequestSchema,
  projectImportMergeRequestSchema,
  projectImportResponseSchema,
  projectImportV2ResponseSchema,
  projectImportV3ResponseSchema,
  projectImportV4ResponseSchema,
  validateProjectExportBundle,
  type ProjectExport,
  type ProjectExportBundle,
  type ProjectExportV3,
  type ProjectImportCounts,
  type ProjectImportCreateRequest,
  type ProjectImportMergeRequest,
  type ProjectImportResponseVersioned,
  type ProjectImportV2Counts,
  type ProjectImportV3Counts,
  type ProjectImportV4Counts,
  type ExportTaskEvidence,
  type ExportTaskSubmission,
} from '@arkebraid/contracts';
import {
  actorInput,
  asActor,
  authorizedProject,
  currentProof,
  DomainError,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import {
  audit,
  idempotent,
  parsed,
  purgeExpired,
  writable,
  type WriteResult,
} from './core.js';
import {
  EVIDENCE_SELECT_COLUMNS,
  SUBMISSION_SELECT_COLUMNS,
  type EvidenceRow,
  type SubmissionRow,
} from './evidence.js';
import {
  exportTaskEvidence,
  exportTaskSubmission,
} from './portability-export.js';
import {
  canonicalInstant,
  loadExistingDecisions,
  writeImportedDecisions,
  type DecisionImportTargets,
} from './portability-decisions.js';

const WARNING_LIMIT = 200;

const ARTIFACT_INSERT = `INSERT INTO public.task_external_links
 (id, workspace_id, project_id, task_id, progress_id, provider, kind,
  repo_owner, repo_name, external_ref, url, title, label, source, revision,
  commit, version, cached_state, cached_synced_at, created_by_id, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`;

/**
 * Deterministic UUIDv4-shaped identifier derived from a stable seed. The same
 * project id, entity kind and source id always produce the same target id, so
 * repeated imports are idempotent while distinct projects never share primary
 * keys.
 */
export function deterministicUuid(seed: string): string {
  const bytes = createHash('sha256').update(seed).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Stable breadth-first ordering: every root first, then each generation of
 * children whose parent is already placed. Parents therefore precede children
 * within the original bundle order.
 */
export function sortTasksTopologically(
  tasks: ProjectExport['tasks'],
): ProjectExport['tasks'] {
  const children = new Map<string | null, ProjectExport['tasks']>();
  for (const task of tasks) {
    const siblings = children.get(task.parent_id);
    if (siblings === undefined) children.set(task.parent_id, [task]);
    else siblings.push(task);
  }
  const sorted: ProjectExport['tasks'] = [];
  const placed = new Set<string>();
  let level = children.get(null) ?? [];
  while (level.length > 0) {
    const next: ProjectExport['tasks'] = [];
    for (const task of level) {
      if (placed.has(task.id)) continue;
      placed.add(task.id);
      sorted.push(task);
      const kids = children.get(task.id);
      if (kids !== undefined) next.push(...kids);
    }
    level = next;
  }
  // A validated bundle is acyclic; keep the ordering total as a safety net.
  for (const task of tasks) {
    if (placed.has(task.id)) continue;
    placed.add(task.id);
    sorted.push(task);
  }
  return sorted;
}

export function emptyImportCounts(): ProjectImportCounts {
  return {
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
  };
}

function emptyImportV2Counts(): ProjectImportV2Counts {
  return {
    ...emptyImportCounts(),
    decisions: 0,
    decision_revisions: 0,
    decision_revision_links: 0,
    decision_events: 0,
  };
}

function emptyImportV3Counts(): ProjectImportV3Counts {
  return { ...emptyImportV2Counts(), artifact_references: 0 };
}

function emptyImportV4Counts(): ProjectImportV4Counts {
  return {
    ...emptyImportV3Counts(),
    task_submissions: 0,
    task_evidence: 0,
  };
}

/** The V3 report shape is frozen: evidence counters are V4-only. */
function v3Counts(counts: ProjectImportV4Counts): ProjectImportV3Counts {
  return {
    ...v2Counts(counts),
    artifact_references: counts.artifact_references,
  };
}

function v1Counts(counts: ProjectImportV2Counts): ProjectImportCounts {
  return {
    labels: counts.labels,
    ideas: counts.ideas,
    tasks: counts.tasks,
    dependencies: counts.dependencies,
    manual_blockers: counts.manual_blockers,
    task_completions: counts.task_completions,
    questions: counts.questions,
    answer_revisions: counts.answer_revisions,
    question_events: counts.question_events,
    task_progress: counts.task_progress,
    comments: counts.comments,
    external_links: counts.external_links,
  };
}

function v2Counts(counts: ProjectImportV3Counts): ProjectImportV2Counts {
  return {
    labels: counts.labels,
    ideas: counts.ideas,
    tasks: counts.tasks,
    dependencies: counts.dependencies,
    manual_blockers: counts.manual_blockers,
    task_completions: counts.task_completions,
    questions: counts.questions,
    answer_revisions: counts.answer_revisions,
    question_events: counts.question_events,
    task_progress: counts.task_progress,
    comments: counts.comments,
    external_links: counts.external_links,
    decisions: counts.decisions,
    decision_revisions: counts.decision_revisions,
    decision_revision_links: counts.decision_revision_links,
    decision_events: counts.decision_events,
  };
}

/** The V1 report shape is frozen: decision counters are V2-only. */
function v1Appended(history: AppendedHistory): {
  answer_revisions: number;
  question_events: number;
  task_progress: number;
  comments: number;
} {
  return {
    answer_revisions: history.answer_revisions,
    question_events: history.question_events,
    task_progress: history.task_progress,
    comments: history.comments,
  };
}

interface AppendedHistory {
  answer_revisions: number;
  question_events: number;
  task_progress: number;
  comments: number;
  decision_revisions: number;
  decision_events: number;
}

function emptyAppendedHistory(): AppendedHistory {
  return {
    answer_revisions: 0,
    question_events: 0,
    task_progress: 0,
    comments: 0,
    decision_revisions: 0,
    decision_events: 0,
  };
}

/**
 * Decision edges must resolve to an exact target id. A missing entry is a
 * validation failure, never a silent remap by task number or revision.
 */
const exactId = (map: Map<string, string>) => {
  return (oldId: string): string => {
    const id = map.get(oldId);
    if (id === undefined) throw new DomainError('validation_failed');
    return id;
  };
};

function bundleCounts(bundle: ProjectExportBundle): ProjectImportV4Counts {
  const counts: ProjectImportV4Counts = {
    ...emptyImportV3Counts(),
    labels: bundle.labels.length,
    ideas: bundle.ideas.length,
    tasks: bundle.tasks.length,
    dependencies: bundle.dependencies.length,
    manual_blockers: bundle.manual_blockers.length,
    task_completions: bundle.task_completions.length,
    questions: bundle.questions.length,
    answer_revisions: bundle.answer_revisions.length,
    question_events: bundle.question_events.length,
    task_progress: bundle.task_progress.length,
    comments: bundle.comments.length,
    external_links: 0,
    artifact_references: 0,
    task_submissions: 0,
    task_evidence: 0,
  };
  if (bundle.schema_version === 1 || bundle.schema_version === 2) {
    counts.external_links = bundle.external_links.length;
  } else {
    counts.artifact_references = bundle.artifact_references.length;
  }
  if (bundle.schema_version === 4) {
    counts.task_submissions = bundle.task_submissions.length;
    counts.task_evidence = bundle.task_evidence.length;
  }
  return counts;
}

/**
 * Canonical artifact identity used for exact-id and deterministic-key
 * matching. V3 keys include the URL so HTTPS references with distinct targets
 * never collapse into one another.
 */
function artifactReferenceKey(
  taskId: string,
  link: {
    provider: string;
    kind: string;
    repo_owner: string | null;
    repo_name: string | null;
    external_ref: string | null;
    url: string;
  },
): string {
  /**
   * Storage identity, not URL identity: GitHub uniqueness is
   * (task, provider, kind, repo, ref) and HTTPS uniqueness is
   * (task, kind, url). A JSON tuple avoids delimiter collisions between
   * fields that may themselves contain a separator.
   */
  if (link.provider === 'github') {
    return JSON.stringify([
      'github',
      taskId,
      link.kind,
      link.repo_owner ?? '',
      link.repo_name ?? '',
      link.external_ref ?? '',
    ]);
  }
  return JSON.stringify(['https', taskId, link.kind, link.url]);
}

function warn(warnings: Set<string>, message: string): void {
  if (warnings.size < WARNING_LIMIT) warnings.add(message);
}

interface ProgressMapping {
  id: string;
  task_id: string;
}

interface NormalizedReference {
  provider: 'github' | 'https';
  kind: string;
  repo_owner: string | null;
  repo_name: string | null;
  external_ref: string | null;
  url: string;
}

/**
 * V3 references are normalized and validated before persistence. New typed
 * references (CI runs and every HTTPS kind) must already be in canonical
 * form. Legacy pull requests and commits keep the exact URL stored under the
 * legacy rules, including ordinary query formatting, so a same-project self
 * merge of the repo's own export does not drift. Legacy V1/V2 rows keep their
 * historical shapes and are never passed through these checks.
 */
function normalizeImportedV3Reference(
  reference: ProjectExportV3['artifact_references'][number],
  projectRepoUrl: string | null,
): NormalizedReference {
  if (reference.provider === 'github') {
    if (reference.kind === 'ci_run') {
      const normalized = normalizeGitHubArtifactLinkInput(
        reference.url,
        projectRepoUrl,
      );
      if (normalized === null) throw new DomainError('validation_failed');
      if (
        normalized.kind !== reference.kind ||
        normalized.repo_owner !== reference.repo_owner ||
        normalized.repo_name !== reference.repo_name ||
        normalized.external_ref !== reference.external_ref
      ) {
        throw new DomainError('validation_failed');
      }
      return {
        provider: 'github',
        kind: reference.kind,
        repo_owner: reference.repo_owner,
        repo_name: reference.repo_name,
        external_ref: reference.external_ref,
        url: normalized.url,
      };
    }
    const legacy = preserveLegacyGitHubReference(reference);
    if (legacy === null) throw new DomainError('validation_failed');
    return legacy;
  }
  const normalized = normalizeHttpsArtifactUrl(reference.url);
  if (normalized === null || normalized !== reference.url) {
    throw new DomainError('validation_failed');
  }
  return {
    provider: 'https',
    kind: reference.kind,
    repo_owner: null,
    repo_name: null,
    external_ref: null,
    url: reference.url,
  };
}

/**
 * Validate a legacy GitHub pull request or commit URL without re-normalizing
 * it. The stored URL is preserved exactly (including query formatting) while
 * the safe scheme/provider and the repository/ref identity are still checked.
 */
function preserveLegacyGitHubReference(
  reference: ProjectExportV3['artifact_references'][number],
): NormalizedReference | null {
  if (reference.kind !== 'pull_request' && reference.kind !== 'commit') {
    return null;
  }
  if (
    reference.repo_owner === null ||
    reference.repo_name === null ||
    reference.external_ref === null
  ) {
    return null;
  }
  const url = reference.url;
  if (url === '' || url.trim() !== url) return null;
  if (/\s/u.test(url) || /\p{Cc}/u.test(url)) return null;
  /**
   * The persisted `task_external_links_url_valid` CHECK requires the literal
   * lower-case `https://github.com/` prefix for GitHub rows. URL parsing would
   * silently lower-case an upper-case host, so accept only the exact prefix
   * here to keep create preview and write in parity.
   */
  if (!url.startsWith('https://github.com/')) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.hostname.toLowerCase() !== 'github.com') return null;
  const segments = parsed.pathname.split('/').filter((part) => part !== '');
  if (segments.length < 2) return null;
  if (segments.some((part) => part === '.' || part === '..')) return null;
  const owner = segments[0]!;
  const rawName = segments[1]!;
  const name = rawName.endsWith('.git')
    ? rawName.slice(0, -'.git'.length)
    : rawName;
  if (!githubRepoOwnerSchema.safeParse(owner).success) return null;
  if (!githubRepoNameSchema.safeParse(name).success) return null;
  if (name === '.' || name === '..') return null;
  /**
   * GitHub repository owner and name are case-insensitive, but legacy stored
   * URLs keep their original capitalization. Compare case-insensitively while
   * returning the literal typed values unchanged, so a self-merge of a
   * historical export round-trips without drift.
   */
  if (
    owner.toLowerCase() !== reference.repo_owner.toLowerCase() ||
    name.toLowerCase() !== reference.repo_name.toLowerCase()
  ) {
    return null;
  }
  if (reference.kind === 'pull_request') {
    if (segments.length < 4 || segments[2] !== 'pull') return null;
    const number = segments[3]!;
    if (
      !/^\d+$/u.test(number) ||
      Number(number) <= 0 ||
      number !== reference.external_ref
    ) {
      return null;
    }
  } else {
    if (segments.length !== 4 || segments[2] !== 'commit') return null;
    const sha = segments[3]!;
    if (
      !/^[0-9a-f]{7,40}$/iu.test(sha) ||
      sha.toLowerCase() !== reference.external_ref
    ) {
      return null;
    }
  }
  return {
    provider: 'github',
    kind: reference.kind,
    repo_owner: reference.repo_owner,
    repo_name: reference.repo_name,
    external_ref: reference.external_ref,
    url,
  };
}

/**
 * A linked progress must resolve to a native or planned id for the same
 * mapped task. An unresolved or cross-task progress is a validation failure.
 */
function resolveImportedProgressId(
  progressTaskOf: Map<string, ProgressMapping>,
  sourceProgressId: string | null,
  taskId: string,
  existingProgressTaskOf?: Map<string, string>,
): string | null {
  if (sourceProgressId === null) return null;
  const mapping = progressTaskOf.get(sourceProgressId);
  if (mapping === undefined || mapping.task_id !== taskId) {
    throw new DomainError('validation_failed');
  }
  /**
   * A resolved target that already exists natively must belong to the mapped
   * task; the bundle's own entry.task_id alone does not establish that
   * relation. Check the resolved target (native or deterministic), not the
   * source id.
   */
  if (existingProgressTaskOf?.has(mapping.id) === true) {
    if (existingProgressTaskOf.get(mapping.id) !== taskId) {
      throw new DomainError('validation_failed');
    }
  }
  return mapping.id;
}

/**
 * Immutable reference meaning used to distinguish a true duplicate from a
 * semantic drift. Mutable sync-cache fields are deliberately excluded.
 */
function immutableReferenceKey(parts: {
  provider: string;
  kind: string;
  repo_owner: string | null;
  repo_name: string | null;
  external_ref: string | null;
  url: string;
  title: string;
  label: string | null;
  source: string | null;
  revision: string | null;
  commit: string | null;
  version: string | null;
  progress_source: string | null;
  created_by: string | null;
  created_at: string;
}): string {
  return JSON.stringify([
    parts.provider,
    parts.kind,
    parts.repo_owner ?? '',
    parts.repo_name ?? '',
    parts.external_ref ?? '',
    parts.url,
    parts.title,
    parts.label ?? '',
    parts.source ?? '',
    parts.revision ?? '',
    parts.commit ?? '',
    parts.version ?? '',
    parts.progress_source ?? '',
    parts.created_by ?? '',
    canonicalInstant(parts.created_at),
  ]);
}

function boundedWarnings(warnings: Set<string>): string[] {
  return [...warnings].slice(0, WARNING_LIMIT);
}

interface PrincipalMap {
  required: (id: string) => string;
  optional: (id: string | null) => string | null;
}

/**
 * Resolve exported participant references against the target workspace.
 * Unknown authors are attributed to the importing principal; unknown
 * assignees are cleared. Every distinct problem is reported once.
 */
async function principalMap(
  client: PoolClient,
  actor: Actor,
  warnings: Set<string>,
): Promise<PrincipalMap> {
  const members = await client.query<{ principal_id: string }>(
    'SELECT principal_id FROM public.memberships WHERE workspace_id=$1',
    [actor.workspaceId],
  );
  const known = new Set(members.rows.map((row) => row.principal_id));
  return {
    required(id: string): string {
      if (known.has(id)) return id;
      warn(
        warnings,
        `Unmapped participant ${id} attributed to importing principal.`,
      );
      return actor.principalId;
    },
    optional(id: string | null): string | null {
      if (id === null) return null;
      if (known.has(id)) return id;
      warn(warnings, `Unmapped assignee ${id} cleared during import.`);
      return null;
    },
  };
}

/** Report every exported reference the target workspace cannot resolve. */
function previewPrincipalWarnings(
  bundle: ProjectExportBundle,
  map: PrincipalMap,
  warnings: Set<string>,
): void {
  for (const idea of bundle.ideas) {
    map.required(idea.created_by_id);
    if (idea.converted_at !== null) map.required(idea.converted_by_id!);
    if (idea.trashed_at !== null) map.required(idea.trashed_by_id!);
  }
  for (const task of bundle.tasks) {
    map.required(task.created_by_id);
    map.optional(task.assignee_id);
    if (task.trashed_at !== null) map.required(task.trashed_by_id!);
  }
  for (const dependency of bundle.dependencies) {
    map.required(dependency.created_by_id);
  }
  for (const blocker of bundle.manual_blockers) {
    map.required(blocker.set_by_id);
    if (blocker.cleared_at !== null) map.required(blocker.cleared_by_id!);
  }
  for (const completion of bundle.task_completions) {
    map.required(completion.author_id);
  }
  for (const question of bundle.questions) {
    map.required(question.requester_id);
    map.required(question.addressee_id);
  }
  for (const revision of bundle.answer_revisions) {
    map.required(revision.author_id);
  }
  for (const event of bundle.question_events) {
    map.required(event.author_id);
    map.required(event.addressee_id);
  }
  for (const progress of bundle.task_progress) {
    map.required(progress.author_id);
  }
  for (const comment of bundle.comments) {
    map.required(comment.author_id);
  }
  if (bundle.schema_version === 3 || bundle.schema_version === 4) {
    for (const reference of bundle.artifact_references) {
      map.required(reference.created_by_id);
    }
  } else {
    for (const link of bundle.external_links) {
      map.required(link.created_by_id);
    }
  }
  if (bundle.schema_version !== 1) {
    for (const decision of bundle.decisions)
      map.required(decision.created_by_id);
    for (const revision of bundle.decision_revisions)
      map.required(revision.author_id);
    for (const event of bundle.decision_events) map.required(event.actor_id);
  }
  for (const dependency of bundle.external_dependencies) {
    warn(
      warnings,
      `External dependency on task ${dependency.local_task_id} was not linked during project-scoped import.`,
    );
  }
}

interface PlannedEvidenceRow {
  entry: ExportTaskEvidence;
  targetId: string;
  verification: boolean;
  /** True when the match target is a live native row, not restored history. */
  native: boolean;
  artifactId: string | null;
  sourceArtifactId: string | null;
  submissionId: string | null;
  linkedEvidenceId: string | null;
  progressId: string | null;
  authorId: string | null;
  subjectId: string | null;
}

type SubmissionExport = ReturnType<typeof exportTaskSubmission>;
type EvidenceExport = ReturnType<typeof exportTaskEvidence>;
type ExportedArtifact = EvidenceExport['artifact'];

/**
 * Existing rows are compared through their six-digit UTC projection. The
 * driver would otherwise hand back a `Date`, which erases sub-millisecond
 * precision and lets a different source instant compare as an immutable
 * native match. `canonicalInstant` also rejects unsupported precision.
 */
type StoredSubmission = SubmissionRow & {
  created_at_iso: string;
  source_created_at_iso: string | null;
};

type StoredEvidence = EvidenceRow & { created_at_iso: string };

function sameInstant(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  return canonicalInstant(left) === canonicalInstant(right);
}

function sameArtifactSnapshot(
  left: ExportedArtifact,
  right: ExportedArtifact,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.provider === right.provider &&
    left.kind === right.kind &&
    left.repo_owner === right.repo_owner &&
    left.repo_name === right.repo_name &&
    left.external_ref === right.external_ref &&
    left.url === right.url &&
    left.revision === right.revision &&
    left.commit === right.commit &&
    left.observed_commit === right.observed_commit &&
    left.observed_state === right.observed_state
  );
}

interface CriterionFields {
  criterion_ref: string | null;
  criterion_version: string | null;
  criterion_digest: string | null;
  criterion_text: string | null;
  criteria_missing: boolean | null;
}

function sameCriterion(left: CriterionFields, right: CriterionFields): boolean {
  return (
    left.criterion_ref === right.criterion_ref &&
    left.criterion_version === right.criterion_version &&
    left.criterion_digest === right.criterion_digest &&
    left.criterion_text === right.criterion_text &&
    left.criteria_missing === right.criteria_missing
  );
}

function sameSubmissionExport(
  left: SubmissionExport,
  right: ExportTaskSubmission,
): boolean {
  return (
    left.id === right.id &&
    left.task_id === right.task_id &&
    left.task_version === right.task_version &&
    left.submitter_id === right.submitter_id &&
    left.restored === right.restored &&
    sameCriterion(left, right) &&
    left.result === right.result &&
    sameInstant(left.created_at, right.created_at)
  );
}

function sameEvidenceExport(
  left: EvidenceExport,
  right: ExportTaskEvidence,
): boolean {
  return (
    left.id === right.id &&
    left.task_id === right.task_id &&
    left.provenance === right.provenance &&
    left.artifact_id === right.artifact_id &&
    left.source_artifact_id === right.source_artifact_id &&
    left.author_id === right.author_id &&
    left.subject_id === right.subject_id &&
    left.evidence_id === right.evidence_id &&
    left.submission_id === right.submission_id &&
    left.progress_id === right.progress_id &&
    left.task_version === right.task_version &&
    left.restored === right.restored &&
    sameArtifactSnapshot(left.artifact, right.artifact) &&
    sameCriterion(left, right) &&
    left.verdict === right.verdict &&
    sameInstant(left.created_at, right.created_at)
  );
}

/**
 * A native or deterministic id match is only a no-op when the stored row has
 * the same immutable meaning and the same scoped links. Anything else is a
 * changed record and must be rejected before any write.
 */
function submissionMatches(
  stored: StoredSubmission,
  entry: ExportTaskSubmission,
  taskId: string,
  submitterId: string,
): boolean {
  if (!stored.restored) {
    /**
     * The stored row is live, so the bundle must be this project's own
     * canonical export of that row. Comparing against the exported identity
     * keeps an already-deleted artifact history and the live attribution
     * intact instead of forcing restored persistence onto a native match.
     */
    return (
      stored.task_id === taskId &&
      entry.task_id === stored.task_id &&
      sameSubmissionExport(exportTaskSubmission(stored), entry)
    );
  }
  return (
    stored.task_id === taskId &&
    stored.task_version === entry.task_version &&
    stored.submitter_id === submitterId &&
    stored.criterion_ref === entry.criterion_ref &&
    stored.criterion_version === entry.criterion_version &&
    stored.criterion_digest === entry.criterion_digest &&
    stored.criterion_text === entry.criterion_text &&
    stored.criteria_missing === entry.criteria_missing &&
    stored.result === entry.result &&
    stored.source_author_id === entry.submitter_id &&
    sameInstant(
      stored.source_created_at_iso ?? stored.created_at_iso,
      entry.created_at,
    )
  );
}

function evidenceMatches(
  stored: StoredEvidence,
  planned: PlannedEvidenceRow,
  taskId: string,
): boolean {
  const { entry } = planned;
  if (!stored.restored) {
    /**
     * A live stored row matches only its own canonical export, including the
     * exact scoped links (a deleted reference keeps its stored id here) and
     * the original source attribution.
     */
    return (
      planned.native &&
      stored.task_id === taskId &&
      entry.task_id === stored.task_id &&
      sameEvidenceExport(exportTaskEvidence(stored), entry)
    );
  }
  const artifact = entry.artifact;
  const artifactMatches =
    artifact === null
      ? stored.artifact_provider === null
      : stored.artifact_provider === artifact.provider &&
        stored.artifact_kind === artifact.kind &&
        stored.artifact_repo_owner === artifact.repo_owner &&
        stored.artifact_repo_name === artifact.repo_name &&
        stored.artifact_external_ref === artifact.external_ref &&
        stored.artifact_url === artifact.url &&
        stored.artifact_revision === artifact.revision &&
        stored.artifact_commit === artifact.commit &&
        stored.artifact_observed_commit === artifact.observed_commit &&
        stored.artifact_observed_state === artifact.observed_state;
  return (
    stored.task_id === taskId &&
    stored.provenance ===
      (planned.verification ? 'restored_verified' : entry.provenance) &&
    stored.source_provenance === entry.provenance &&
    stored.artifact_id === planned.artifactId &&
    stored.source_artifact_id === planned.sourceArtifactId &&
    stored.author_id === planned.authorId &&
    stored.subject_id === planned.subjectId &&
    stored.evidence_id === planned.linkedEvidenceId &&
    stored.submission_id === planned.submissionId &&
    stored.progress_id === planned.progressId &&
    stored.task_version === entry.task_version &&
    artifactMatches &&
    stored.criterion_ref === entry.criterion_ref &&
    stored.criterion_version === entry.criterion_version &&
    stored.criterion_digest === entry.criterion_digest &&
    stored.criterion_text === entry.criterion_text &&
    stored.criteria_missing === entry.criteria_missing &&
    stored.verdict === entry.verdict &&
    sameInstant(stored.created_at_iso, entry.created_at)
  );
}

interface EvidenceGraphArgs {
  client: PoolClient;
  workspaceId: string;
  projectId: string;
  bundle: Extract<ProjectExportBundle, { schema_version: 4 }>;
  write: boolean;
  map: PrincipalMap;
  taskIdOf: Map<string, string>;
  numberMappedTaskIds: Set<string>;
  progressTaskOf: Map<string, ProgressMapping>;
  existingProgressTaskOf?: Map<string, string>;
  referenceIdBySourceId: Map<string, string>;
  detId: (kind: string, oldId: string) => string;
  created: ProjectImportV4Counts;
  skipped: ProjectImportV4Counts;
}

/**
 * V4 evidence graph: immutable submissions and evidence rows.
 *
 * Local attribution is remapped into the target workspace, while the
 * original source principal, time and provenance class are preserved in the
 * `source_*` columns. A restored verification is never a local verified
 * attestation: it is stored as `restored_verified` with no local author or
 * subject binding, so remapping an imported principal can never produce new
 * local verification authority.
 */
async function importEvidenceGraph(args: EvidenceGraphArgs): Promise<void> {
  const {
    client,
    workspaceId,
    projectId,
    bundle,
    write,
    map,
    taskIdOf,
    numberMappedTaskIds,
    progressTaskOf,
    existingProgressTaskOf,
    referenceIdBySourceId,
    detId,
    created,
    skipped,
  } = args;

  /**
   * Every row is planned and compared before the first write so a changed
   * native id, an inconsistent link or a cross-task reference cannot leave a
   * partial evidence graph behind.
   */
  const existingSubmissions = await client.query<StoredSubmission>(
    `SELECT ${SUBMISSION_SELECT_COLUMNS},
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
            to_char(source_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso
     FROM public.task_submissions
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingEvidence = await client.query<StoredEvidence>(
    `SELECT ${EVIDENCE_SELECT_COLUMNS},
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
     FROM public.task_evidence
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const submissionById = new Map(
    existingSubmissions.rows.map((row) => [row.id, row] as const),
  );
  const evidenceById = new Map(
    existingEvidence.rows.map((row) => [row.id, row] as const),
  );

  interface PlannedSubmission {
    entry: ExportTaskSubmission;
    targetId: string;
    submitterId: string;
    fresh: boolean;
  }
  const plannedSubmissions: PlannedSubmission[] = [];
  const submissionIdOf = new Map<string, string>();
  const reservedSubmissionIds = new Set<string>();

  for (const entry of bundle.task_submissions) {
    if (numberMappedTaskIds.has(entry.task_id)) {
      throw new DomainError('validation_failed');
    }
    const taskId = taskIdOf.get(entry.task_id);
    if (taskId === undefined) throw new DomainError('validation_failed');
    const candidate = detId('taskSubmission', entry.id);
    if (reservedSubmissionIds.has(candidate)) {
      throw new DomainError('validation_failed');
    }
    const matched = submissionById.has(entry.id)
      ? entry.id
      : submissionById.has(candidate)
        ? candidate
        : null;
    if (matched !== null) {
      /**
       * Two bundle rows claiming one target is an ambiguous alias; reject it
       * before skipping either row so a collision cannot silently drop data.
       */
      if (reservedSubmissionIds.has(matched)) {
        throw new DomainError('validation_failed');
      }
      const stored = submissionById.get(matched)!;
      /**
       * A native self-comparison never depends on the submitter still being a
       * member, so only the restored branch needs the local remap.
       */
      const expectedSubmitter = stored.restored
        ? map.required(entry.submitter_id)
        : '';
      if (!submissionMatches(stored, entry, taskId, expectedSubmitter)) {
        throw new DomainError('validation_failed');
      }
      reservedSubmissionIds.add(matched);
      skipped.task_submissions++;
      submissionIdOf.set(entry.id, matched);
      continue;
    }
    const submitterId = map.required(entry.submitter_id);
    reservedSubmissionIds.add(candidate);
    plannedSubmissions.push({
      entry,
      targetId: candidate,
      submitterId,
      fresh: true,
    });
    submissionIdOf.set(entry.id, candidate);
  }

  /**
   * Non-verification rows are planned first so a verification can link the
   * evidence and submission it attests to even when the source exported them
   * out of order. A verification that cannot resolve its links is rejected
   * rather than stored as an unattested claim.
   */
  const ordered = [
    ...bundle.task_evidence.filter((row) => row.provenance !== 'verified'),
    ...bundle.task_evidence.filter((row) => row.provenance === 'verified'),
  ];
  const plannedEvidence: PlannedEvidenceRow[] = [];
  const evidenceIdOf = new Map<string, string>();
  const reservedEvidenceIds = new Set<string>();

  for (const entry of ordered) {
    if (numberMappedTaskIds.has(entry.task_id)) {
      throw new DomainError('validation_failed');
    }
    const taskId = taskIdOf.get(entry.task_id);
    if (taskId === undefined) throw new DomainError('validation_failed');
    const verification = entry.provenance === 'verified';
    if (
      !verification &&
      (entry.author_id === null || entry.artifact === null)
    ) {
      throw new DomainError('validation_failed');
    }
    let submissionId: string | null = null;
    if (entry.submission_id !== null) {
      const mapped = submissionIdOf.get(entry.submission_id);
      if (mapped === undefined) throw new DomainError('validation_failed');
      submissionId = mapped;
    }
    let linkedEvidenceId: string | null = null;
    if (entry.evidence_id !== null) {
      const mapped = evidenceIdOf.get(entry.evidence_id);
      if (mapped === undefined) throw new DomainError('validation_failed');
      linkedEvidenceId = mapped;
    }
    const progressId = resolveImportedProgressId(
      progressTaskOf,
      entry.progress_id,
      taskId,
      existingProgressTaskOf,
    );
    /**
     * A live reference keeps its canonical matched id; a deleted reference
     * keeps a deterministic id whose immutable snapshot lives on this row.
     * The original source id stays separate so provenance survives a re-export.
     */
    const artifactId =
      entry.artifact_id === null
        ? null
        : (referenceIdBySourceId.get(entry.artifact_id) ??
          detId('artifactReference', entry.artifact_id));
    const sourceArtifactId =
      entry.artifact_id === null
        ? null
        : (entry.source_artifact_id ?? entry.artifact_id);
    /**
     * Local attribution is only resolved for rows that actually persist, so a
     * native self-comparison never depends on a member still being present.
     */
    const plan = (targetId: string, native: boolean): PlannedEvidenceRow => ({
      entry,
      targetId,
      verification,
      native,
      artifactId,
      sourceArtifactId,
      submissionId,
      linkedEvidenceId,
      progressId,
      authorId: native || verification ? null : map.required(entry.author_id!),
      subjectId: native || verification ? null : map.optional(entry.subject_id),
    });

    const candidate = detId('taskEvidence', entry.id);
    if (reservedEvidenceIds.has(candidate)) {
      throw new DomainError('validation_failed');
    }
    const matched = evidenceById.has(entry.id)
      ? entry.id
      : evidenceById.has(candidate)
        ? candidate
        : null;
    if (matched !== null) {
      if (reservedEvidenceIds.has(matched)) {
        throw new DomainError('validation_failed');
      }
      const stored = evidenceById.get(matched)!;
      if (!evidenceMatches(stored, plan(matched, !stored.restored), taskId)) {
        throw new DomainError('validation_failed');
      }
      reservedEvidenceIds.add(matched);
      skipped.task_evidence++;
      evidenceIdOf.set(entry.id, matched);
      continue;
    }
    reservedEvidenceIds.add(candidate);
    plannedEvidence.push(plan(candidate, false));
    evidenceIdOf.set(entry.id, candidate);
  }

  created.task_submissions += plannedSubmissions.length;
  created.task_evidence += plannedEvidence.length;
  if (!write) return;

  for (const planned of plannedSubmissions) {
    const { entry } = planned;
    const taskId = taskIdOf.get(entry.task_id)!;
    await client.query(
      `INSERT INTO public.task_submissions
       (id, workspace_id, project_id, task_id, task_version, submitter_id,
        criterion_ref, criterion_version, criterion_digest, criterion_text,
        criteria_missing, result, restored, source_author_id,
        source_created_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        planned.targetId,
        workspaceId,
        projectId,
        taskId,
        entry.task_version,
        planned.submitterId,
        entry.criterion_ref,
        entry.criterion_version,
        entry.criterion_digest,
        entry.criterion_text,
        entry.criteria_missing,
        entry.result,
        true,
        entry.submitter_id,
        entry.created_at,
        entry.created_at,
      ],
    );
  }

  for (const planned of plannedEvidence) {
    const { entry } = planned;
    const taskId = taskIdOf.get(entry.task_id)!;
    const verification = planned.verification;
    await client.query(
      `INSERT INTO public.task_evidence
       (id, workspace_id, project_id, task_id, provenance, artifact_id,
        author_id, subject_id, evidence_id, submission_id, progress_id,
        task_version, artifact_provider, artifact_kind, artifact_repo_owner,
        artifact_repo_name, artifact_external_ref, artifact_url,
        artifact_revision, artifact_commit, artifact_observed_commit,
        artifact_observed_state, criterion_ref, criterion_version,
        criterion_digest, criterion_text, criteria_missing, verdict,
        restored, source_provenance, source_author_id, source_subject_id,
        source_artifact_id, source_created_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
               $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
               $31,$32,$33,$34,$35)`,
      [
        planned.targetId,
        workspaceId,
        projectId,
        taskId,
        verification ? 'restored_verified' : entry.provenance,
        verification ? null : planned.artifactId,
        planned.authorId,
        planned.subjectId,
        planned.linkedEvidenceId,
        planned.submissionId,
        planned.progressId,
        entry.task_version,
        verification ? null : entry.artifact!.provider,
        verification ? null : entry.artifact!.kind,
        verification ? null : entry.artifact!.repo_owner,
        verification ? null : entry.artifact!.repo_name,
        verification ? null : entry.artifact!.external_ref,
        verification ? null : entry.artifact!.url,
        verification ? null : entry.artifact!.revision,
        verification ? null : entry.artifact!.commit,
        verification ? null : entry.artifact!.observed_commit,
        verification ? null : entry.artifact!.observed_state,
        entry.criterion_ref,
        entry.criterion_version,
        entry.criterion_digest,
        entry.criterion_text,
        entry.criteria_missing,
        entry.verdict,
        true,
        entry.provenance,
        entry.author_id,
        entry.subject_id,
        planned.sourceArtifactId,
        entry.created_at,
        entry.created_at,
      ],
    );
  }
}

/** Create-new import plan; writes only when `write` is true. */
async function createImport(
  client: PoolClient,
  current: Actor,
  input: ProjectImportCreateRequest,
  write: boolean,
): Promise<ProjectImportResponseVersioned> {
  const bundle = input.bundle;
  const newProjectId = randomUUID();
  const warnings = new Set<string>();
  const map = await principalMap(client, current, warnings);
  previewPrincipalWarnings(bundle, map, warnings);

  const created = bundleCounts(bundle);
  /**
   * Evidence counts start at zero because `importEvidenceGraph` increments
   * them per created row; the other collections keep the bundle totals and
   * are adjusted downward when a row is skipped.
   */
  created.task_submissions = 0;
  created.task_evidence = 0;
  const skipped = emptyImportV4Counts();
  /** Source artifact id -> resolved live target id, for V4 evidence linkage. */
  const referenceIdBySourceId = new Map<string, string>();
  const appended = emptyAppendedHistory();
  const isV2 = bundle.schema_version === 2;
  const isV3 = bundle.schema_version === 3;
  const isV4 = bundle.schema_version === 4;

  if (write) {
    const nextTaskNumber =
      Math.max(0, ...bundle.tasks.map((task) => task.number)) + 1;
    await client.query(
      `INSERT INTO public.projects
      (id, workspace_id, name, description, objective, working_rules, status,
       next_task_number, repo_url, repo_default_branch, repo_monorepo_dir)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        newProjectId,
        current.workspaceId,
        input.project_name ?? bundle.project.name,
        bundle.project.description,
        bundle.project.objective,
        bundle.project.working_rules,
        bundle.project.status,
        nextTaskNumber,
        bundle.project.repo_url,
        bundle.project.repo_default_branch,
        bundle.project.repo_monorepo_dir,
      ],
    );
  }

  const idOf = (kind: string, oldId: string): string =>
    deterministicUuid(`${newProjectId}:${kind}:${oldId}`);

  const labelIdOf = new Map<string, string>();
  const ideaIdOf = new Map<string, string>();
  const taskIdOf = new Map<string, string>();
  const questionIdOf = new Map<string, string>();

  for (const label of bundle.labels) {
    const id = idOf('label', label.id);
    labelIdOf.set(label.id, id);
    if (!write) continue;
    await client.query(
      `INSERT INTO public.project_labels
      (id, workspace_id, project_id, name, color, description, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        current.workspaceId,
        newProjectId,
        label.name,
        label.color,
        label.description,
        label.created_at,
        label.updated_at,
      ],
    );
  }

  for (const idea of bundle.ideas) {
    const id = idOf('idea', idea.id);
    ideaIdOf.set(idea.id, id);
    if (!write) continue;
    await client.query(
      `INSERT INTO public.ideas
      (id, workspace_id, project_id, title, description, created_by_id,
       created_at, updated_at, converted_at, converted_by_id, trashed_at, trashed_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id,
        current.workspaceId,
        newProjectId,
        idea.title,
        idea.description,
        map.required(idea.created_by_id),
        idea.created_at,
        idea.updated_at,
        idea.converted_at,
        idea.converted_at === null ? null : map.required(idea.converted_by_id!),
        idea.trashed_at,
        idea.trashed_at === null ? null : map.required(idea.trashed_by_id!),
      ],
    );
    for (const oldLabelId of idea.label_ids) {
      const labelId = labelIdOf.get(oldLabelId);
      if (labelId === undefined) throw new DomainError('service_unavailable');
      await client.query(
        `INSERT INTO public.idea_labels
        (workspace_id, project_id, idea_id, label_id) VALUES ($1,$2,$3,$4)`,
        [current.workspaceId, newProjectId, id, labelId],
      );
    }
  }

  for (const task of sortTasksTopologically(bundle.tasks)) {
    const id = idOf('task', task.id);
    taskIdOf.set(task.id, id);
    if (!write) continue;
    await client.query(
      `INSERT INTO public.tasks
      (id, workspace_id, project_id, parent_id, origin_idea_id, number, title,
       description, acceptance_criteria, lifecycle, assignee_id, pull_enabled,
       priority, position, due_date, created_by_id, trashed_at, trashed_by_id,
       created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date,$16,$17,$18,$19,$20)`,
      [
        id,
        current.workspaceId,
        newProjectId,
        task.parent_id === null ? null : taskIdOf.get(task.parent_id)!,
        task.origin_idea_id === null
          ? null
          : ideaIdOf.get(task.origin_idea_id)!,
        task.number,
        task.title,
        task.description,
        task.acceptance_criteria,
        task.lifecycle,
        map.optional(task.assignee_id),
        task.pull_enabled,
        task.priority,
        task.position,
        task.due_date,
        map.required(task.created_by_id),
        task.trashed_at,
        task.trashed_at === null ? null : map.required(task.trashed_by_id!),
        task.created_at,
        task.updated_at,
      ],
    );
    for (const oldLabelId of task.label_ids) {
      const labelId = labelIdOf.get(oldLabelId);
      if (labelId === undefined) throw new DomainError('service_unavailable');
      await client.query(
        `INSERT INTO public.task_labels
        (workspace_id, project_id, task_id, label_id) VALUES ($1,$2,$3,$4)`,
        [current.workspaceId, newProjectId, id, labelId],
      );
    }
  }

  for (const dependency of bundle.dependencies) {
    const prerequisite = taskIdOf.get(dependency.prerequisite_task_id);
    const dependent = taskIdOf.get(dependency.dependent_task_id);
    if (prerequisite === undefined || dependent === undefined)
      throw new DomainError('service_unavailable');
    if (!write) continue;
    await client.query(
      `INSERT INTO public.task_dependencies
      (workspace_id, project_id, prerequisite_project_id, prerequisite_task_id, dependent_task_id, created_by_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        current.workspaceId,
        newProjectId,
        newProjectId,
        prerequisite,
        dependent,
        map.required(dependency.created_by_id),
        dependency.created_at,
      ],
    );
  }

  for (const blocker of bundle.manual_blockers) {
    const taskId = taskIdOf.get(blocker.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    if (!write) continue;
    await client.query(
      `INSERT INTO public.manual_blockers
      (id, workspace_id, project_id, task_id, reason, set_by_id, set_at, cleared_by_id, cleared_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        idOf('blocker', blocker.id),
        current.workspaceId,
        newProjectId,
        taskId,
        blocker.reason,
        map.required(blocker.set_by_id),
        blocker.set_at,
        blocker.cleared_at === null
          ? null
          : map.required(blocker.cleared_by_id!),
        blocker.cleared_at,
      ],
    );
  }

  for (const completion of bundle.task_completions) {
    const taskId = taskIdOf.get(completion.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    if (!write) continue;
    await client.query(
      `INSERT INTO public.task_completions
      (id, workspace_id, project_id, task_id, generation, author_id, result, created_at)
       VALUES ($1,$2,$3,$4,NULL,$5,$6,$7)`,
      [
        idOf('completion', completion.id),
        current.workspaceId,
        newProjectId,
        taskId,
        map.required(completion.author_id),
        completion.result,
        completion.created_at,
      ],
    );
  }

  for (const question of bundle.questions) {
    const id = idOf('question', question.id);
    questionIdOf.set(question.id, id);
    if (!write) continue;
    await client.query(
      `INSERT INTO public.questions
      (id, workspace_id, project_id, task_id, requester_id, addressee_id, text,
       choices, blocking, state, version, answer_revision, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14)`,
      [
        id,
        current.workspaceId,
        newProjectId,
        question.task_id === null ? null : taskIdOf.get(question.task_id)!,
        map.required(question.requester_id),
        map.required(question.addressee_id),
        question.text,
        JSON.stringify(question.choices),
        question.blocking,
        question.state,
        question.version,
        question.answer_revision,
        question.created_at,
        question.updated_at,
      ],
    );
  }

  for (const revision of bundle.answer_revisions) {
    const questionId = questionIdOf.get(revision.question_id);
    if (questionId === undefined) throw new DomainError('service_unavailable');
    if (!write) continue;
    await client.query(
      `INSERT INTO public.answer_revisions
      (id, workspace_id, project_id, question_id, revision, question_version,
       author_id, answer, choice, choice_text, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        idOf('answerRevision', revision.id),
        current.workspaceId,
        newProjectId,
        questionId,
        revision.revision,
        revision.question_version,
        map.required(revision.author_id),
        revision.answer,
        revision.choice,
        revision.choice_text,
        revision.created_at,
      ],
    );
  }

  for (const event of bundle.question_events) {
    const questionId = questionIdOf.get(event.question_id);
    if (questionId === undefined) throw new DomainError('service_unavailable');
    if (!write) continue;
    await client.query(
      `INSERT INTO public.question_events
      (id, workspace_id, project_id, question_id, question_version, event,
       author_id, reason, state, addressee_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        idOf('questionEvent', event.id),
        current.workspaceId,
        newProjectId,
        questionId,
        event.question_version,
        event.event,
        map.required(event.author_id),
        event.reason,
        event.state,
        map.required(event.addressee_id),
        event.created_at,
      ],
    );
  }

  const claimGenerations = new Set<string>();
  for (const progress of bundle.task_progress) {
    const taskId = taskIdOf.get(progress.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    const generationId = idOf('claimGeneration', progress.generation);
    if (claimGenerations.has(generationId)) continue;
    claimGenerations.add(generationId);
    if (!write) continue;
    await client.query(
      `INSERT INTO public.claims
      (generation, workspace_id, project_id, task_id, principal_id, acquired_at, state, closed_at, closed_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,'released',clock_timestamp(),$7)
       ON CONFLICT (generation) DO NOTHING`,
      [
        generationId,
        current.workspaceId,
        newProjectId,
        taskId,
        current.principalId,
        progress.created_at,
        current.principalId,
      ],
    );
  }

  const progressTaskOf = new Map<string, ProgressMapping>();
  for (const progress of bundle.task_progress) {
    const taskId = taskIdOf.get(progress.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    progressTaskOf.set(progress.id, {
      id: idOf('progress', progress.id),
      task_id: taskId,
    });
    if (!write) continue;
    await client.query(
      `INSERT INTO public.task_progress
      (id, workspace_id, project_id, task_id, generation, author_id, kind,
       note, question_id, released, handoff_receipt, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
      [
        idOf('progress', progress.id),
        current.workspaceId,
        newProjectId,
        taskId,
        idOf('claimGeneration', progress.generation),
        map.required(progress.author_id),
        progress.kind,
        progress.note,
        progress.question_id === null
          ? null
          : questionIdOf.get(progress.question_id)!,
        progress.released,
        progress.handoff_receipt === null
          ? null
          : JSON.stringify(progress.handoff_receipt),
        progress.created_at,
      ],
    );
  }

  for (const comment of bundle.comments) {
    if (!write) continue;
    await client.query(
      `INSERT INTO public.comments
      (id, workspace_id, project_id, task_id, question_id, author_id, text, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        idOf('comment', comment.id),
        current.workspaceId,
        newProjectId,
        comment.task_id === null ? null : taskIdOf.get(comment.task_id)!,
        comment.question_id === null
          ? null
          : questionIdOf.get(comment.question_id)!,
        map.required(comment.author_id),
        comment.text,
        comment.created_at,
      ],
    );
  }

  if (bundle.schema_version === 3 || bundle.schema_version === 4) {
    const plannedMeanings = new Map<string, string>();
    /** Storage identity -> planned target id, so collapsed duplicates agree. */
    const plannedIdByKey = new Map<string, string>();
    for (const reference of bundle.artifact_references) {
      const taskId = taskIdOf.get(reference.task_id);
      if (taskId === undefined) throw new DomainError('service_unavailable');
      const normalized = normalizeImportedV3Reference(
        reference,
        bundle.project.repo_url,
      );
      const progressId = resolveImportedProgressId(
        progressTaskOf,
        reference.progress_id,
        taskId,
      );
      const candidate = idOf('artifactReference', reference.id);
      /**
       * Two distinct source ids can share one storage identity. Detect the
       * collision before any write so preview and apply agree: identical
       * meaning keeps a single record, conflicting meaning is rejected.
       */
      const key = artifactReferenceKey(taskId, normalized);
      const meaning = immutableReferenceKey({
        provider: normalized.provider,
        kind: normalized.kind,
        repo_owner: normalized.repo_owner,
        repo_name: normalized.repo_name,
        external_ref: normalized.external_ref,
        url: normalized.url,
        title: reference.title,
        label: reference.label,
        source: reference.source,
        revision: reference.revision,
        commit: reference.commit,
        version: reference.version,
        progress_source: progressId,
        created_by: map.required(reference.created_by_id),
        created_at: reference.created_at,
      });
      const previousMeaning = plannedMeanings.get(key);
      if (previousMeaning !== undefined) {
        if (previousMeaning !== meaning) {
          throw new DomainError('validation_failed');
        }
        referenceIdBySourceId.set(reference.id, plannedIdByKey.get(key)!);
        created.artifact_references -= 1;
        skipped.artifact_references++;
        warn(warnings, 'Duplicate artifact reference identity');
        continue;
      }
      plannedMeanings.set(key, meaning);
      plannedIdByKey.set(key, candidate);
      referenceIdBySourceId.set(reference.id, candidate);
      if (!write) continue;
      const clash = await client.query<{ id: string }>(
        'SELECT id FROM public.task_external_links WHERE workspace_id=$1 AND id=$2',
        [current.workspaceId, candidate],
      );
      if (clash.rows[0] !== undefined)
        throw new DomainError('conflict_link_exists');
      await client.query(ARTIFACT_INSERT, [
        candidate,
        current.workspaceId,
        newProjectId,
        taskId,
        progressId,
        normalized.provider,
        normalized.kind,
        normalized.repo_owner,
        normalized.repo_name,
        normalized.external_ref,
        normalized.url,
        reference.title,
        reference.label,
        reference.source,
        reference.revision,
        reference.commit,
        reference.version,
        reference.cached_state,
        reference.cached_synced_at,
        map.required(reference.created_by_id),
        reference.created_at,
      ]);
    }
  } else {
    for (const link of bundle.external_links) {
      const taskId = taskIdOf.get(link.task_id);
      if (taskId === undefined) throw new DomainError('service_unavailable');
      if (!write) continue;
      await client.query(
        `INSERT INTO public.task_external_links
        (id, workspace_id, project_id, task_id, progress_id, provider, kind,
         repo_owner, repo_name, external_ref, url, title, cached_state,
         cached_synced_at, created_by_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          idOf('externalLink', link.id),
          current.workspaceId,
          newProjectId,
          taskId,
          link.progress_id === null ? null : idOf('progress', link.progress_id),
          link.provider,
          link.kind,
          link.repo_owner,
          link.repo_name,
          link.external_ref,
          link.url,
          link.title,
          link.cached_state,
          link.cached_synced_at,
          map.required(link.created_by_id),
          link.created_at,
        ],
      );
    }
  }

  if (isV4) {
    await importEvidenceGraph({
      client,
      workspaceId: current.workspaceId,
      projectId: newProjectId,
      bundle,
      write,
      map,
      taskIdOf,
      numberMappedTaskIds: new Set(),
      progressTaskOf,
      referenceIdBySourceId,
      detId: idOf,
      created,
      skipped,
    });
  }

  if (write) await currentProof(client, current);

  const decisionTargets: DecisionImportTargets = {
    plannedTaskIds: new Set(taskIdOf.values()),
    numberMappedTaskIds: new Set(),
    existingTaskIds: new Set(),
    existingAnswerRowIds: new Map(),
    plannedAnswerPairs: new Set(
      bundle.answer_revisions.map(
        (revision) =>
          `${exactId(questionIdOf)(revision.question_id)}:${revision.revision}`,
      ),
    ),
  };
  const decisionWrite = await writeImportedDecisions(
    client,
    current,
    newProjectId,
    bundle,
    {
      idOf,
      taskIdOf: exactId(taskIdOf),
      questionIdOf: exactId(questionIdOf),
      actorOf: (id) => map.required(id),
    },
    write,
    undefined,
    decisionTargets,
  );
  created.decisions += decisionWrite.created;
  skipped.decisions += decisionWrite.skipped;
  created.decision_revision_links += decisionWrite.appendedLinks;
  appended.decision_revisions += decisionWrite.appendedRevisions;
  appended.decision_events += decisionWrite.appendedEvents;

  if (write) {
    await audit(
      client,
      current,
      'project_imported',
      newProjectId,
      isV4
        ? {
            strategy: 'create_new',
            created,
            skipped,
            appended_history: appended,
            warning_count: warnings.size,
          }
        : isV3
          ? {
              strategy: 'create_new',
              created: v3Counts(created),
              skipped: v3Counts(skipped),
              appended_history: appended,
              warning_count: warnings.size,
            }
          : isV2
            ? {
                strategy: 'create_new',
                created: v2Counts(created),
                skipped: v2Counts(skipped),
                appended_history: appended,
                warning_count: warnings.size,
              }
            : {
                strategy: 'create_new',
                created: v1Counts(created),
                skipped: v1Counts(skipped),
                warning_count: warnings.size,
              },
    );
  }

  const report = {
    strategy: 'create_new' as const,
    dry_run: !write,
    project_id: write ? newProjectId : null,
    created,
    skipped,
    appended_history: appended,
    warnings: boundedWarnings(warnings),
  };
  if (isV4) {
    return projectImportV4ResponseSchema.parse({
      ...report,
      schema_version: 4 as const,
      created,
      skipped,
      appended_history: {
        ...appended,
        decision_revisions: appended.decision_revisions,
        decision_events: appended.decision_events,
      },
    });
  }
  if (isV3) {
    return projectImportV3ResponseSchema.parse({
      ...report,
      schema_version: 3 as const,
      created: v3Counts(created),
      skipped: v3Counts(skipped),
      appended_history: {
        ...appended,
        decision_revisions: appended.decision_revisions,
        decision_events: appended.decision_events,
      },
    });
  }
  return isV2
    ? projectImportV2ResponseSchema.parse({
        ...report,
        schema_version: 2 as const,
        created: v2Counts(created),
        skipped: v2Counts(skipped),
        appended_history: {
          ...appended,
          decision_revisions: appended.decision_revisions,
          decision_events: appended.decision_events,
        },
      })
    : projectImportResponseSchema.parse({
        ...report,
        created: v1Counts(created),
        skipped: v1Counts(skipped),
        appended_history: v1Appended(appended),
      });
}

/** Conservative append-only merge plan; writes only when `write` is true. */
async function mergeImport(
  client: PoolClient,
  current: Actor,
  projectId: string,
  bundle: ProjectExportBundle,
  write: boolean,
): Promise<ProjectImportResponseVersioned> {
  const workspaceId = current.workspaceId;
  const warnings = new Set<string>();
  const map = await principalMap(client, current, warnings);
  previewPrincipalWarnings(bundle, map, warnings);

  const created = emptyImportV4Counts();
  const skipped = emptyImportV4Counts();
  const appended = emptyAppendedHistory();
  const isV2 = bundle.schema_version === 2;
  const isV3 = bundle.schema_version === 3;
  const isV4 = bundle.schema_version === 4;
  const existingDecisions =
    isV2 || isV3 || isV4
      ? await loadExistingDecisions(client, workspaceId, projectId)
      : undefined;

  const existingLabels = await client.query<{ id: string; name_key: string }>(
    `SELECT id, lower(name) AS name_key FROM public.project_labels
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingIdeas = await client.query<{ id: string }>(
    'SELECT id FROM public.ideas WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingTasks = await client.query<{ id: string; number: number }>(
    'SELECT id, number FROM public.tasks WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingDependencies = await client.query<{
    prerequisite: string;
    dependent: string;
  }>(
    `SELECT prerequisite_task_id AS prerequisite, dependent_task_id AS dependent
     FROM public.task_dependencies WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingBlockers = await client.query<{
    id: string;
    task_id: string;
    active: boolean;
  }>(
    `SELECT id, task_id, (cleared_at IS NULL) AS active FROM public.manual_blockers
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingCompletions = await client.query<{ id: string }>(
    'SELECT id FROM public.task_completions WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingQuestions = await client.query<{ id: string }>(
    'SELECT id FROM public.questions WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingRevisions = await client.query<{
    id: string;
    question_id: string;
    revision: number;
  }>(
    `SELECT id, question_id, revision FROM public.answer_revisions
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingEvents = await client.query<{
    id: string;
    question_id: string;
    question_version: number;
  }>(
    `SELECT id, question_id, question_version FROM public.question_events
     WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const existingProgress = await client.query<{ id: string; task_id: string }>(
    'SELECT id, task_id FROM public.task_progress WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingComments = await client.query<{ id: string }>(
    'SELECT id FROM public.comments WHERE workspace_id=$1 AND project_id=$2',
    [workspaceId, projectId],
  );
  const existingExternalLinks = await client.query<{
    id: string;
    task_id: string;
    provider: string;
    kind: string;
    repo_owner: string;
    repo_name: string;
    external_ref: string;
  }>(
    `SELECT id, task_id, provider, kind, repo_owner, repo_name, external_ref
     FROM public.task_external_links
     WHERE workspace_id=$1 AND project_id=$2
       AND provider='github' AND kind IN ('pull_request','commit')`,
    [workspaceId, projectId],
  );
  const existingArtifactReferences = await client.query<{
    id: string;
    task_id: string;
    provider: string;
    kind: string;
    repo_owner: string | null;
    repo_name: string | null;
    external_ref: string | null;
    url: string;
    title: string;
    label: string | null;
    source: string | null;
    revision: string | null;
    commit: string | null;
    version: string | null;
    progress_id: string | null;
    created_by_id: string;
    created_at: string;
  }>(
    `SELECT id, task_id, provider, kind, repo_owner, repo_name, external_ref, url,
            title, label, source, revision, commit, version, progress_id,
            created_by_id,
            to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
     FROM public.task_external_links WHERE workspace_id=$1 AND project_id=$2`,
    [workspaceId, projectId],
  );
  const targetRepoRow = await client.query<{ repo_url: string | null }>(
    'SELECT repo_url FROM public.projects WHERE workspace_id=$1 AND id=$2',
    [workspaceId, projectId],
  );
  const targetRepoUrl = targetRepoRow.rows[0]?.repo_url ?? null;
  const nextRow = await client.query<{ next_task_number: number }>(
    'SELECT next_task_number FROM public.projects WHERE workspace_id=$1 AND id=$2',
    [workspaceId, projectId],
  );

  const labelIds = new Set(existingLabels.rows.map((row) => row.id));
  const labelNames = new Map(
    existingLabels.rows.map((row) => [row.name_key, row.id]),
  );
  const ideaIds = new Set(existingIdeas.rows.map((row) => row.id));
  const taskIds = new Set(existingTasks.rows.map((row) => row.id));
  const taskNumbers = new Map(
    existingTasks.rows.map((row) => [row.number, row.id]),
  );
  const usedNumbers = new Set(existingTasks.rows.map((row) => row.number));
  const currentNext = nextRow.rows[0]?.next_task_number ?? 1;
  let nextNumber = currentNext;
  const dependencyPairs = new Set(
    existingDependencies.rows.map(
      (row) => `${row.prerequisite}->${row.dependent}`,
    ),
  );
  const blockerIds = new Set(existingBlockers.rows.map((row) => row.id));
  const activeBlockerTaskIds = new Set(
    existingBlockers.rows.filter((row) => row.active).map((row) => row.task_id),
  );
  const completionIds = new Set(existingCompletions.rows.map((row) => row.id));
  const questionIds = new Set(existingQuestions.rows.map((row) => row.id));
  const revisionIds = new Set(existingRevisions.rows.map((row) => row.id));
  const revisionKeys = new Set(
    existingRevisions.rows.map((row) => `${row.question_id}:${row.revision}`),
  );
  const eventIds = new Set(existingEvents.rows.map((row) => row.id));
  const eventKeys = new Set(
    existingEvents.rows.map(
      (row) => `${row.question_id}:${row.question_version}`,
    ),
  );
  const progressIds = new Set(existingProgress.rows.map((row) => row.id));
  const existingProgressTaskOf = new Map(
    existingProgress.rows.map((row) => [row.id, row.task_id]),
  );
  const commentIds = new Set(existingComments.rows.map((row) => row.id));
  const externalLinkIds = new Set(
    existingExternalLinks.rows.map((row) => row.id),
  );
  const externalLinkKeys = new Set(
    existingExternalLinks.rows.map(
      (row) =>
        `${row.task_id}:${row.provider}:${row.kind}:${row.repo_owner}:${row.repo_name}:${row.external_ref}`,
    ),
  );
  const progressTaskOf = new Map<string, ProgressMapping>();
  const referenceKeyById = new Map<string, string>();
  const referenceMeaningById = new Map<string, string>();
  const referenceMeaningByKey = new Map<string, string>();
  /** Canonical key -> resolved live target id (existing rows and planned creates). */
  const referenceIdByKey = new Map<string, string>();
  const existingReferenceIds = new Set<string>();
  /** Source artifact id -> resolved live target id, for V4 evidence linkage. */
  const referenceIdBySourceId = new Map<string, string>();
  for (const row of existingArtifactReferences.rows) {
    const key = artifactReferenceKey(row.task_id, row);
    const meaning = immutableReferenceKey({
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
      progress_source: row.progress_id,
      created_by: row.created_by_id,
      created_at: row.created_at,
    });
    referenceKeyById.set(row.id, key);
    referenceMeaningById.set(row.id, meaning);
    referenceMeaningByKey.set(key, meaning);
    referenceIdByKey.set(key, row.id);
    existingReferenceIds.add(row.id);
  }

  const labelIdOf = new Map<string, string>();
  const ideaIdOf = new Map<string, string>();
  const taskIdOf = new Map<string, string>();
  const questionIdOf = new Map<string, string>();
  /**
   * Decision edges may only use an exact task mapping. The legacy
   * task-number fallback stays available to the other V1 collections, but a
   * link that relies on it is rejected instead of matching an unrelated task.
   */
  const numberMappedTaskIds = new Set<string>();
  const plannedTaskIds = new Set<string>();
  const existingAnswerRowIds = new Map(
    existingRevisions.rows.map(
      (row) => [`${row.question_id}:${row.revision}`, row.id] as const,
    ),
  );
  const plannedAnswerPairs = new Set<string>();
  const detId = (kind: string, oldId: string): string =>
    deterministicUuid(`${projectId}:${kind}:${oldId}`);

  for (const label of bundle.labels) {
    const candidate = detId('label', label.id);
    const matched = labelIds.has(label.id)
      ? label.id
      : labelIds.has(candidate)
        ? candidate
        : (labelNames.get(label.name.toLowerCase()) ?? null);
    if (matched !== null) {
      skipped.labels++;
      labelIdOf.set(label.id, matched);
      continue;
    }
    labelIdOf.set(label.id, candidate);
    created.labels++;
    if (write) {
      await client.query(
        `INSERT INTO public.project_labels
        (id, workspace_id, project_id, name, color, description, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          candidate,
          workspaceId,
          projectId,
          label.name,
          label.color,
          label.description,
          label.created_at,
          label.updated_at,
        ],
      );
    }
  }

  for (const idea of bundle.ideas) {
    const candidate = detId('idea', idea.id);
    const matched = ideaIds.has(idea.id)
      ? idea.id
      : ideaIds.has(candidate)
        ? candidate
        : null;
    const targetId = matched ?? candidate;
    ideaIdOf.set(idea.id, targetId);
    if (matched !== null) {
      skipped.ideas++;
      continue;
    }
    created.ideas++;
    if (write) {
      await client.query(
        `INSERT INTO public.ideas
        (id, workspace_id, project_id, title, description, created_by_id,
         created_at, updated_at, converted_at, converted_by_id, trashed_at, trashed_by_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          candidate,
          workspaceId,
          projectId,
          idea.title,
          idea.description,
          map.required(idea.created_by_id),
          idea.created_at,
          idea.updated_at,
          idea.converted_at,
          idea.converted_at === null
            ? null
            : map.required(idea.converted_by_id!),
          idea.trashed_at,
          idea.trashed_at === null ? null : map.required(idea.trashed_by_id!),
        ],
      );
      for (const oldLabelId of idea.label_ids) {
        const labelId = labelIdOf.get(oldLabelId);
        if (labelId === undefined) throw new DomainError('service_unavailable');
        await client.query(
          `INSERT INTO public.idea_labels
          (workspace_id, project_id, idea_id, label_id) VALUES ($1,$2,$3,$4)`,
          [workspaceId, projectId, targetId, labelId],
        );
      }
    }
  }

  for (const task of sortTasksTopologically(bundle.tasks)) {
    const candidate = detId('task', task.id);
    let matched: string | null = null;
    if (taskIds.has(task.id)) matched = task.id;
    else if (taskIds.has(candidate)) matched = candidate;
    else {
      const byNumber = taskNumbers.get(task.number);
      if (byNumber !== undefined) {
        matched = byNumber;
        numberMappedTaskIds.add(task.id);
      }
    }
    if (matched !== null) {
      skipped.tasks++;
      taskIdOf.set(task.id, matched);
      continue;
    }
    let number = task.number;
    if (usedNumbers.has(number)) {
      while (usedNumbers.has(nextNumber)) nextNumber++;
      number = nextNumber;
    }
    usedNumbers.add(number);
    nextNumber = Math.max(nextNumber, number + 1);
    taskIdOf.set(task.id, candidate);
    plannedTaskIds.add(candidate);
    created.tasks++;
    if (write) {
      await client.query(
        `INSERT INTO public.tasks
        (id, workspace_id, project_id, parent_id, origin_idea_id, number, title,
         description, acceptance_criteria, lifecycle, assignee_id, pull_enabled,
         priority, position, due_date, created_by_id, trashed_at, trashed_by_id,
         created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date,$16,$17,$18,$19,$20)`,
        [
          candidate,
          workspaceId,
          projectId,
          task.parent_id === null ? null : taskIdOf.get(task.parent_id)!,
          task.origin_idea_id === null
            ? null
            : ideaIdOf.get(task.origin_idea_id)!,
          number,
          task.title,
          task.description,
          task.acceptance_criteria,
          task.lifecycle,
          map.optional(task.assignee_id),
          task.pull_enabled,
          task.priority,
          task.position,
          task.due_date,
          map.required(task.created_by_id),
          task.trashed_at,
          task.trashed_at === null ? null : map.required(task.trashed_by_id!),
          task.created_at,
          task.updated_at,
        ],
      );
      for (const oldLabelId of task.label_ids) {
        const labelId = labelIdOf.get(oldLabelId);
        if (labelId === undefined) throw new DomainError('service_unavailable');
        await client.query(
          `INSERT INTO public.task_labels
          (workspace_id, project_id, task_id, label_id) VALUES ($1,$2,$3,$4)`,
          [workspaceId, projectId, candidate, labelId],
        );
      }
    }
  }

  for (const dependency of bundle.dependencies) {
    const prerequisite = taskIdOf.get(dependency.prerequisite_task_id);
    const dependent = taskIdOf.get(dependency.dependent_task_id);
    if (prerequisite === undefined || dependent === undefined)
      throw new DomainError('service_unavailable');
    const key = `${prerequisite}->${dependent}`;
    if (dependencyPairs.has(key)) {
      skipped.dependencies++;
      continue;
    }
    dependencyPairs.add(key);
    created.dependencies++;
    if (write) {
      await client.query(
        `INSERT INTO public.task_dependencies
        (workspace_id, project_id, prerequisite_project_id, prerequisite_task_id, dependent_task_id, created_by_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          workspaceId,
          projectId,
          projectId,
          prerequisite,
          dependent,
          map.required(dependency.created_by_id),
          dependency.created_at,
        ],
      );
    }
  }

  for (const blocker of bundle.manual_blockers) {
    const taskId = taskIdOf.get(blocker.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    const candidate = detId('blocker', blocker.id);
    const matched = blockerIds.has(blocker.id)
      ? blocker.id
      : blockerIds.has(candidate)
        ? candidate
        : null;
    if (matched !== null) {
      skipped.manual_blockers++;
      continue;
    }
    if (blocker.cleared_at === null && activeBlockerTaskIds.has(taskId)) {
      skipped.manual_blockers++;
      continue;
    }
    if (blocker.cleared_at === null) activeBlockerTaskIds.add(taskId);
    created.manual_blockers++;
    if (write) {
      await client.query(
        `INSERT INTO public.manual_blockers
        (id, workspace_id, project_id, task_id, reason, set_by_id, set_at, cleared_by_id, cleared_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          candidate,
          workspaceId,
          projectId,
          taskId,
          blocker.reason,
          map.required(blocker.set_by_id),
          blocker.set_at,
          blocker.cleared_at === null
            ? null
            : map.required(blocker.cleared_by_id!),
          blocker.cleared_at,
        ],
      );
    }
  }

  for (const completion of bundle.task_completions) {
    const taskId = taskIdOf.get(completion.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    const candidate = detId('completion', completion.id);
    const matched = completionIds.has(completion.id)
      ? completion.id
      : completionIds.has(candidate)
        ? candidate
        : null;
    if (matched !== null) {
      skipped.task_completions++;
      continue;
    }
    created.task_completions++;
    if (write) {
      await client.query(
        `INSERT INTO public.task_completions
        (id, workspace_id, project_id, task_id, generation, author_id, result, created_at)
         VALUES ($1,$2,$3,$4,NULL,$5,$6,$7)`,
        [
          candidate,
          workspaceId,
          projectId,
          taskId,
          map.required(completion.author_id),
          completion.result,
          completion.created_at,
        ],
      );
    }
  }

  for (const question of bundle.questions) {
    const candidate = detId('question', question.id);
    const matched = questionIds.has(question.id)
      ? question.id
      : questionIds.has(candidate)
        ? candidate
        : null;
    const targetId = matched ?? candidate;
    questionIdOf.set(question.id, targetId);
    if (matched !== null) {
      skipped.questions++;
      continue;
    }
    created.questions++;
    if (write) {
      await client.query(
        `INSERT INTO public.questions
        (id, workspace_id, project_id, task_id, requester_id, addressee_id, text,
         choices, blocking, state, version, answer_revision, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14)`,
        [
          candidate,
          workspaceId,
          projectId,
          question.task_id === null ? null : taskIdOf.get(question.task_id)!,
          map.required(question.requester_id),
          map.required(question.addressee_id),
          question.text,
          JSON.stringify(question.choices),
          question.blocking,
          question.state,
          question.version,
          question.answer_revision,
          question.created_at,
          question.updated_at,
        ],
      );
    }
  }

  for (const revision of bundle.answer_revisions) {
    const questionId = questionIdOf.get(revision.question_id);
    if (questionId === undefined) throw new DomainError('service_unavailable');
    const candidate = detId('answerRevision', revision.id);
    const key = `${questionId}:${revision.revision}`;
    const matched =
      revisionIds.has(revision.id) ||
      revisionIds.has(candidate) ||
      revisionKeys.has(key);
    if (matched) {
      skipped.answer_revisions++;
      continue;
    }
    revisionIds.add(candidate);
    revisionKeys.add(key);
    plannedAnswerPairs.add(key);
    appended.answer_revisions++;
    if (write) {
      await client.query(
        `INSERT INTO public.answer_revisions
        (id, workspace_id, project_id, question_id, revision, question_version,
         author_id, answer, choice, choice_text, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          candidate,
          workspaceId,
          projectId,
          questionId,
          revision.revision,
          revision.question_version,
          map.required(revision.author_id),
          revision.answer,
          revision.choice,
          revision.choice_text,
          revision.created_at,
        ],
      );
    }
  }

  for (const event of bundle.question_events) {
    const questionId = questionIdOf.get(event.question_id);
    if (questionId === undefined) throw new DomainError('service_unavailable');
    const candidate = detId('questionEvent', event.id);
    const key = `${questionId}:${event.question_version}`;
    const matched =
      eventIds.has(event.id) || eventIds.has(candidate) || eventKeys.has(key);
    if (matched) {
      skipped.question_events++;
      continue;
    }
    eventIds.add(candidate);
    eventKeys.add(key);
    appended.question_events++;
    if (write) {
      await client.query(
        `INSERT INTO public.question_events
        (id, workspace_id, project_id, question_id, question_version, event,
         author_id, reason, state, addressee_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          candidate,
          workspaceId,
          projectId,
          questionId,
          event.question_version,
          event.event,
          map.required(event.author_id),
          event.reason,
          event.state,
          map.required(event.addressee_id),
          event.created_at,
        ],
      );
    }
  }

  const claimGenerations = new Set<string>();
  for (const entry of bundle.task_progress) {
    const taskId = taskIdOf.get(entry.task_id);
    if (taskId === undefined) throw new DomainError('service_unavailable');
    const candidate = detId('progress', entry.id);
    const matched = progressIds.has(entry.id)
      ? entry.id
      : progressIds.has(candidate)
        ? candidate
        : null;
    const resolvedProgressId = matched ?? candidate;
    progressTaskOf.set(entry.id, { id: resolvedProgressId, task_id: taskId });
    if (matched !== null) {
      skipped.task_progress++;
      continue;
    }
    progressIds.add(candidate);
    appended.task_progress++;
    const generationId = detId('claimGeneration', entry.generation);
    if (!claimGenerations.has(generationId)) {
      claimGenerations.add(generationId);
      if (write) {
        await client.query(
          `INSERT INTO public.claims
          (generation, workspace_id, project_id, task_id, principal_id, acquired_at, state, closed_at, closed_by_id)
           VALUES ($1,$2,$3,$4,$5,$6,'released',clock_timestamp(),$7)
           ON CONFLICT (generation) DO NOTHING`,
          [
            generationId,
            workspaceId,
            projectId,
            taskId,
            current.principalId,
            entry.created_at,
            current.principalId,
          ],
        );
      }
    }
    if (write) {
      await client.query(
        `INSERT INTO public.task_progress
        (id, workspace_id, project_id, task_id, generation, author_id, kind,
         note, question_id, released, handoff_receipt, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
        [
          candidate,
          workspaceId,
          projectId,
          taskId,
          generationId,
          map.required(entry.author_id),
          entry.kind,
          entry.note,
          entry.question_id === null
            ? null
            : questionIdOf.get(entry.question_id)!,
          entry.released,
          entry.handoff_receipt === null
            ? null
            : JSON.stringify(entry.handoff_receipt),
          entry.created_at,
        ],
      );
    }
  }

  for (const comment of bundle.comments) {
    const candidate = detId('comment', comment.id);
    const matched = commentIds.has(comment.id)
      ? comment.id
      : commentIds.has(candidate)
        ? candidate
        : null;
    if (matched !== null) {
      skipped.comments++;
      continue;
    }
    commentIds.add(candidate);
    appended.comments++;
    if (write) {
      await client.query(
        `INSERT INTO public.comments
        (id, workspace_id, project_id, task_id, question_id, author_id, text, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          candidate,
          workspaceId,
          projectId,
          comment.task_id === null ? null : taskIdOf.get(comment.task_id)!,
          comment.question_id === null
            ? null
            : questionIdOf.get(comment.question_id)!,
          map.required(comment.author_id),
          comment.text,
          comment.created_at,
        ],
      );
    }
  }

  /**
   * Unified duplicate identity: exact/deterministic id first, then the
   * canonical artifact key. A match is only a duplicate when the immutable
   * meaning (including resolved progress and metadata) is unchanged.
   */
  const matchOrPlanReference = (args: {
    sourceId: string;
    candidate: string;
    taskId: string;
    progressTarget: string | null;
    compareMeaning: boolean;
    incoming: {
      provider: string;
      kind: string;
      repo_owner: string | null;
      repo_name: string | null;
      external_ref: string | null;
      url: string;
      title: string;
      label: string | null;
      source: string | null;
      revision: string | null;
      commit: string | null;
      version: string | null;
      progress_id: string | null;
      created_by_id: string;
      created_at: string;
    };
  }): { outcome: 'duplicate' | 'create'; id: string } => {
    const key = artifactReferenceKey(args.taskId, args.incoming);
    const incomingMeaning = immutableReferenceKey({
      provider: args.incoming.provider,
      kind: args.incoming.kind,
      repo_owner: args.incoming.repo_owner,
      repo_name: args.incoming.repo_name,
      external_ref: args.incoming.external_ref,
      url: args.incoming.url,
      title: args.incoming.title,
      label: args.incoming.label,
      source: args.incoming.source,
      revision: args.incoming.revision,
      commit: args.incoming.commit,
      version: args.incoming.version,
      progress_source: args.progressTarget,
      created_by: map.required(args.incoming.created_by_id),
      created_at: args.incoming.created_at,
    });
    const exactKey =
      referenceKeyById.get(args.sourceId) ??
      referenceKeyById.get(args.candidate);
    if (exactKey !== undefined && exactKey !== key) {
      throw new DomainError('validation_failed');
    }
    const exactMeaning =
      referenceMeaningById.get(args.sourceId) ??
      referenceMeaningById.get(args.candidate);
    const canonicalMeaning = referenceMeaningByKey.get(key);
    const existingMeaning = exactMeaning ?? canonicalMeaning;
    if (existingMeaning !== undefined) {
      if (args.compareMeaning && existingMeaning !== incomingMeaning) {
        throw new DomainError('validation_failed');
      }
      const resolved = existingReferenceIds.has(args.sourceId)
        ? args.sourceId
        : existingReferenceIds.has(args.candidate)
          ? args.candidate
          : (referenceIdByKey.get(key) ?? args.candidate);
      return { outcome: 'duplicate', id: resolved };
    }
    referenceKeyById.set(args.candidate, key);
    referenceMeaningById.set(args.candidate, incomingMeaning);
    referenceMeaningByKey.set(key, incomingMeaning);
    referenceIdByKey.set(key, args.candidate);
    return { outcome: 'create', id: args.candidate };
  };

  if (bundle.schema_version === 3 || bundle.schema_version === 4) {
    for (const reference of bundle.artifact_references) {
      if (numberMappedTaskIds.has(reference.task_id)) {
        throw new DomainError('validation_failed');
      }
      const taskId = taskIdOf.get(reference.task_id);
      if (taskId === undefined) throw new DomainError('service_unavailable');
      const normalized = normalizeImportedV3Reference(reference, targetRepoUrl);
      const progressId = resolveImportedProgressId(
        progressTaskOf,
        reference.progress_id,
        taskId,
        existingProgressTaskOf,
      );
      const candidate = detId('artifactReference', reference.id);
      const resolved = matchOrPlanReference({
        sourceId: reference.id,
        candidate,
        taskId,
        progressTarget: progressId,
        compareMeaning: true,
        incoming: {
          provider: normalized.provider,
          kind: normalized.kind,
          repo_owner: normalized.repo_owner,
          repo_name: normalized.repo_name,
          external_ref: normalized.external_ref,
          url: normalized.url,
          title: reference.title,
          label: reference.label,
          source: reference.source,
          revision: reference.revision,
          commit: reference.commit,
          version: reference.version,
          progress_id: reference.progress_id,
          created_by_id: reference.created_by_id,
          created_at: reference.created_at,
        },
      });
      referenceIdBySourceId.set(reference.id, resolved.id);
      if (resolved.outcome === 'duplicate') {
        skipped.artifact_references++;
        continue;
      }
      created.artifact_references++;
      if (write) {
        await client.query(ARTIFACT_INSERT, [
          candidate,
          workspaceId,
          projectId,
          taskId,
          progressId,
          normalized.provider,
          normalized.kind,
          normalized.repo_owner,
          normalized.repo_name,
          normalized.external_ref,
          normalized.url,
          reference.title,
          reference.label,
          reference.source,
          reference.revision,
          reference.commit,
          reference.version,
          reference.cached_state,
          reference.cached_synced_at,
          map.required(reference.created_by_id),
          reference.created_at,
        ]);
      }
    }
  } else {
    for (const link of bundle.external_links) {
      const taskId = taskIdOf.get(link.task_id);
      if (taskId === undefined) throw new DomainError('service_unavailable');
      const candidate = detId('externalLink', link.id);
      const key = `${taskId}:${link.provider}:${link.kind}:${link.repo_owner}:${link.repo_name}:${link.external_ref}`;
      const matched =
        externalLinkIds.has(link.id) ||
        externalLinkIds.has(candidate) ||
        externalLinkKeys.has(key);
      if (matched) {
        skipped.external_links++;
        continue;
      }
      externalLinkIds.add(candidate);
      externalLinkKeys.add(key);
      created.external_links++;
      if (write) {
        await client.query(
          `INSERT INTO public.task_external_links
          (id, workspace_id, project_id, task_id, progress_id, provider, kind,
           repo_owner, repo_name, external_ref, url, title, cached_state,
           cached_synced_at, created_by_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            candidate,
            workspaceId,
            projectId,
            taskId,
            link.progress_id === null
              ? null
              : detId('progress', link.progress_id),
            link.provider,
            link.kind,
            link.repo_owner,
            link.repo_name,
            link.external_ref,
            link.url,
            link.title,
            link.cached_state,
            link.cached_synced_at,
            map.required(link.created_by_id),
            link.created_at,
          ],
        );
      }
    }
  }

  const decisionWrite = await writeImportedDecisions(
    client,
    current,
    projectId,
    bundle,
    {
      idOf: detId,
      taskIdOf: exactId(taskIdOf),
      questionIdOf: exactId(questionIdOf),
      actorOf: (id) => map.required(id),
    },
    write,
    existingDecisions,
    {
      plannedTaskIds,
      numberMappedTaskIds,
      existingTaskIds: taskIds,
      existingAnswerRowIds,
      plannedAnswerPairs,
    },
  );
  created.decisions += decisionWrite.created;
  skipped.decisions += decisionWrite.skipped;
  created.decision_revision_links += decisionWrite.appendedLinks;
  appended.decision_revisions += decisionWrite.appendedRevisions;
  appended.decision_events += decisionWrite.appendedEvents;

  if (isV4) {
    await importEvidenceGraph({
      client,
      workspaceId,
      projectId,
      bundle,
      write,
      map,
      taskIdOf,
      numberMappedTaskIds,
      progressTaskOf,
      existingProgressTaskOf,
      referenceIdBySourceId,
      detId,
      created,
      skipped,
    });
  }

  /**
   * A V2 operation with no actual effect must not touch the project or append
   * a `project_imported` audit event. Skipped duplicates are not effects; only
   * rows that were created or appended are. V1 keeps its historical update and
   * audit behaviour.
   */
  const hasEffects =
    Object.values(created).some((value) => value > 0) ||
    Object.values(appended).some((value) => value > 0);
  if (write && (!isV2 && !isV3 && !isV4 ? true : hasEffects)) {
    let maxUsed = 0;
    for (const number of usedNumbers) maxUsed = Math.max(maxUsed, number);
    const newNext = Math.max(currentNext, maxUsed + 1);
    await client.query(
      `UPDATE public.projects SET next_task_number=$1
       WHERE workspace_id=$2 AND id=$3`,
      [newNext, workspaceId, projectId],
    );
    await currentProof(client, current);
    await audit(
      client,
      current,
      'project_imported',
      projectId,
      isV4
        ? {
            strategy: 'merge_append_only',
            created,
            skipped,
            appended_history: appended,
            warning_count: warnings.size,
          }
        : isV3
          ? {
              strategy: 'merge_append_only',
              created: v3Counts(created),
              skipped: v3Counts(skipped),
              appended_history: appended,
              warning_count: warnings.size,
            }
          : isV2
            ? {
                strategy: 'merge_append_only',
                created: v2Counts(created),
                skipped: v2Counts(skipped),
                appended_history: appended,
                warning_count: warnings.size,
              }
            : {
                strategy: 'merge_append_only',
                created: v1Counts(created),
                skipped: v1Counts(skipped),
                appended_history: v1Appended(appended),
                warning_count: warnings.size,
              },
    );
  }

  const report = {
    strategy: 'merge_append_only' as const,
    dry_run: !write,
    project_id: projectId,
    created,
    skipped,
    appended_history: appended,
    warnings: boundedWarnings(warnings),
  };
  if (isV4) {
    return projectImportV4ResponseSchema.parse({
      ...report,
      schema_version: 4 as const,
      created,
      skipped,
      appended_history: {
        ...appended,
        decision_revisions: appended.decision_revisions,
        decision_events: appended.decision_events,
      },
    });
  }
  if (isV3) {
    return projectImportV3ResponseSchema.parse({
      ...report,
      schema_version: 3 as const,
      created: v3Counts(created),
      skipped: v3Counts(skipped),
      appended_history: {
        ...appended,
        decision_revisions: appended.decision_revisions,
        decision_events: appended.decision_events,
      },
    });
  }
  return isV2
    ? projectImportV2ResponseSchema.parse({
        ...report,
        schema_version: 2 as const,
        created: v2Counts(created),
        skipped: v2Counts(skipped),
        appended_history: {
          ...appended,
          decision_revisions: appended.decision_revisions,
          decision_events: appended.decision_events,
        },
      })
    : projectImportResponseSchema.parse({
        ...report,
        created: v1Counts(created),
        skipped: v1Counts(skipped),
        appended_history: v1Appended(appended),
      });
}

export async function importProjectCreate(
  pool: Pool,
  suppliedActor: Actor,
  suppliedKey: string,
  suppliedInput: ProjectImportCreateRequest,
): Promise<WriteResult<ProjectImportResponseVersioned>> {
  const actor = actorInput(suppliedActor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectImportCreateRequestSchema, suppliedInput);
  const valid = validateProjectExportBundle(input.bundle);
  if (!valid.ok) throw new DomainError('validation_failed');
  const isV2 = input.bundle.schema_version === 2;
  const isV3 = input.bundle.schema_version === 3;
  const isV4 = input.bundle.schema_version === 4;
  if ((isV2 || isV3 || isV4) && !input.restore_decisions)
    throw new DomainError('validation_failed');
  const responseSchema = isV4
    ? projectImportV4ResponseSchema
    : isV3
      ? projectImportV3ResponseSchema
      : isV2
        ? projectImportV2ResponseSchema
        : projectImportResponseSchema;

  if (input.dry_run) {
    return asActor(pool, actor, undefined, async (client, current, owner) => {
      if (!owner) throw new DomainError('forbidden');
      if ((isV2 || isV3 || isV4) && current.proof.kind !== 'session')
        throw new DomainError('forbidden');
      const value = await createImport(client, current, input, false);
      return { value, replayed: false };
    });
  }

  await purgeExpired(pool);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    if ((isV2 || isV3 || isV4) && current.proof.kind !== 'session')
      throw new DomainError('forbidden');
    return idempotent(
      client,
      current,
      null,
      'project.import_create',
      key,
      input,
      200,
      responseSchema,
      () => createImport(client, current, input, true),
      (res) => res.project_id!,
    );
  });
}

export async function importProjectMerge(
  pool: Pool,
  suppliedActor: Actor,
  suppliedProjectId: string,
  suppliedKey: string,
  suppliedInput: ProjectImportMergeRequest,
): Promise<WriteResult<ProjectImportResponseVersioned>> {
  const actor = actorInput(suppliedActor);
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(projectImportMergeRequestSchema, suppliedInput);
  const valid = validateProjectExportBundle(input.bundle);
  if (!valid.ok) throw new DomainError('validation_failed');
  const isV2 = input.bundle.schema_version === 2;
  const isV3 = input.bundle.schema_version === 3;
  const isV4 = input.bundle.schema_version === 4;
  if ((isV2 || isV3 || isV4) && !input.restore_decisions)
    throw new DomainError('validation_failed');
  const responseSchema = isV4
    ? projectImportV4ResponseSchema
    : isV3
      ? projectImportV3ResponseSchema
      : isV2
        ? projectImportV2ResponseSchema
        : projectImportResponseSchema;
  const projectId = uuid(suppliedProjectId);

  if (!input.dry_run) await purgeExpired(pool);
  return asActor(pool, actor, projectId, async (client, current, owner) => {
    if (!owner) throw new DomainError('forbidden');
    if ((isV2 || isV3 || isV4) && current.proof.kind !== 'session')
      throw new DomainError('forbidden');
    const targetProject = await authorizedProject(
      client,
      current,
      owner,
      projectId,
      'write',
      false,
      'import',
    );
    writable(targetProject);
    if (input.dry_run) {
      const value = await mergeImport(
        client,
        current,
        projectId,
        input.bundle,
        false,
      );
      return { value, replayed: false };
    }
    return idempotent(
      client,
      current,
      projectId,
      'project.import_merge',
      key,
      input,
      200,
      responseSchema,
      () => mergeImport(client, current, projectId, input.bundle, true),
      (res) => res.project_id!,
    );
  });
}
