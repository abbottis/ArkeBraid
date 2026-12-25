import { z } from 'zod';
import {
  artifactReferenceKindSchema,
  artifactReferenceProviderSchema,
  isArtifactReferenceGitHubKind,
  isArtifactReferenceHttpsKind,
  normalizeHttpsArtifactUrl,
} from './artifacts.js';
import { taskExternalLinkStateSchema } from './links.js';

/**
 * WP08 slice 1: immutable submission and evidence core contracts.
 *
 * These schemas describe two append-only records:
 *
 * - `task_submissions` is a minimal, independent, immutable snapshot of a task
 *   result captured before completion (used later by WP09). It records the
 *   actual task version, the bounded immutable criterion and result, and the
 *   server-attributed submitter. It is deliberately separate from
 *   `task_completions`, which keeps its existing completion semantics.
 *
 * - `task_evidence` is an append-only observation or attestation about a task.
 *   `self_report` rows resolve an existing scoped task reference by its exact
 *   artifact id and snapshot the reference's canonical identity/source inline;
 *   caller-supplied source fields and imported or cached provider state are
 *   never accepted as a local observation. `verified` rows are local
 *   attestations that bind an immutable evidence row and another principal's
 *   submission on the same task, against the immutable submitted revision.
 *   `external_observation` is a bounded, server-attributed observation of an
 *   already supported GitHub pull request or commit source, fetched through the
 *   existing GitHub status primitive. It never comes from a caller-supplied URL
 *   or from imported or cached provider state, and it attaches no acceptance
 *   criterion: GitHub status alone never proves acceptance criteria.
 *
 * Contradictory observations are preserved: the verdict is part of the
 * natural shape of a row rather than a deduplication key, and nothing here
 * collapses observations by content.
 */

const unpairedSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

const supportedText = (value: string): boolean =>
  !value.includes('\0') && !unpairedSurrogate.test(value);

const text = (limit: number) =>
  z
    .string()
    .refine((value) => Array.from(value).length <= limit)
    .refine(supportedText);

const nonblankText = (limit: number) =>
  text(limit).refine((value) => value.trim().length > 0);

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

const commitShape = /^[0-9a-f]{7,40}$/iu;

export const criterionDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * Evidence provenance classes.
 *
 * `restored_verified` is a historical attestation that arrived through a V4
 * project restore. It is deliberately distinct from the local `verified`
 * class: a restored attestation is preserved as data and never grants local
 * verification authority, so it can never be re-verified or escalated.
 */
export const evidenceProvenanceSchema = z.enum([
  'self_report',
  'external_observation',
  'verified',
  'restored_verified',
]);

/**
 * The provenance a restored row carried at its source. It excludes
 * `restored_verified` because a restore preserves the original class rather
 * than nesting restores.
 */
export const evidenceSourceProvenanceSchema = z.enum([
  'self_report',
  'external_observation',
  'verified',
]);

export const evidenceVerdictSchema = z.enum([
  'satisfied',
  'not_satisfied',
  'unknown',
]);

/**
 * Snapshot URLs reuse the canonical HTTPS reference validation, so a literal
 * at-sign in the path stays legal while raw userinfo is still rejected.
 */
const artifactUrlShape = (value: string): boolean =>
  normalizeHttpsArtifactUrl(value) !== null;

/** A provider-confirmed revision is only ever a full commit identifier. */
const fullCommitShape = /^[0-9a-f]{40}$/iu;

/**
 * An immutable snapshot of the artifact a submission or observation refers to.
 * Identity and source are captured at write time so later edits or deletions of
 * the underlying task reference cannot mutate or orphan the evidence history.
 */
export const evidenceArtifactSnapshotSchema = z
  .strictObject({
    provider: artifactReferenceProviderSchema,
    kind: artifactReferenceKindSchema,
    repo_owner: nonblankText(39).nullable(),
    repo_name: nonblankText(100).nullable(),
    external_ref: text(64).nullable(),
    url: text(2048).refine(artifactUrlShape),
    revision: text(64).nullable(),
    commit: text(40).regex(commitShape).nullable(),
    /**
     * The full revision the provider returned for this exact source, captured
     * only when the response confirmed the canonical source. It is deliberately
     * distinct from `commit`, which is authored reference metadata and is never
     * relabelled as provider-confirmed.
     */
    observed_commit: text(40).regex(fullCommitShape).nullable().default(null),
    observed_state: taskExternalLinkStateSchema.nullable(),
  })
  .superRefine((value, context) => {
    const github = isArtifactReferenceGitHubKind(value.kind);
    const https = isArtifactReferenceHttpsKind(value.kind);
    if (!github && !https) {
      context.addIssue({
        code: 'custom',
        message: 'An artifact snapshot kind is not supported.',
        path: ['kind'],
      });
      return;
    }
    if (github) {
      if (value.provider !== 'github') {
        context.addIssue({
          code: 'custom',
          message: 'A GitHub artifact snapshot must use the github provider.',
          path: ['provider'],
        });
      }
      if (
        value.repo_owner === null ||
        value.repo_name === null ||
        value.external_ref === null
      ) {
        context.addIssue({
          code: 'custom',
          message: 'A GitHub artifact snapshot requires owner, name and ref.',
          path: ['external_ref'],
        });
      }
      if (!value.url.startsWith('https://github.com/')) {
        context.addIssue({
          code: 'custom',
          message: 'A GitHub artifact snapshot URL must be on github.com.',
          path: ['url'],
        });
      }
      return;
    }
    if (value.provider !== 'https') {
      context.addIssue({
        code: 'custom',
        message: 'A generic artifact snapshot must use the https provider.',
        path: ['provider'],
      });
    }
    if (
      value.repo_owner !== null ||
      value.repo_name !== null ||
      value.external_ref !== null ||
      value.commit !== null ||
      value.observed_commit !== null
    ) {
      context.addIssue({
        code: 'custom',
        message: 'A generic artifact snapshot cannot carry GitHub fields.',
        path: ['provider'],
      });
    }
  });

export type EvidenceArtifactSnapshot = z.infer<
  typeof evidenceArtifactSnapshotSchema
>;

export const taskSubmissionSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  task_id: z.uuid(),
  task_version: positiveInteger,
  submitter_id: z.uuid(),
  criterion_ref: nonblankText(120),
  criterion_version: nonblankText(64),
  criterion_digest: criterionDigestSchema,
  criterion_text: text(20000),
  criteria_missing: z.boolean(),
  result: text(20000),
  /**
   * Read-only projection: this submission arrived through a V4 restore and is
   * historical, so it must never be offered as the subject of a new local
   * verification. It is never accepted from a caller.
   */
  restored: z.boolean(),
  created_at: z.iso.datetime(),
});

/**
 * A submission only carries the reporter's own result annotation. The criterion
 * identity, version, digest, text and missing marker are derived server-side
 * from the locked task's authoritative acceptance criteria, never from input.
 */
export const taskSubmissionCreateSchema = z.strictObject({
  result: text(20000),
});

export const taskEvidenceSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  task_id: z.uuid(),
  provenance: evidenceProvenanceSchema,
  artifact_id: z.uuid().nullable(),
  author_id: z.uuid().nullable(),
  subject_id: z.uuid().nullable(),
  evidence_id: z.uuid().nullable(),
  submission_id: z.uuid().nullable(),
  progress_id: z.uuid().nullable(),
  task_version: positiveInteger,
  artifact: evidenceArtifactSnapshotSchema.nullable(),
  criterion_ref: nonblankText(120).nullable(),
  criterion_version: nonblankText(64).nullable(),
  criterion_digest: criterionDigestSchema.nullable(),
  criterion_text: text(20000).nullable(),
  criteria_missing: z.boolean().nullable(),
  verdict: evidenceVerdictSchema,
  /**
   * Read-only projection: this row arrived through a V4 restore. A restored
   * `verified` attestation is preserved as `restored_verified` history and
   * grants no local verification authority.
   */
  restored: z.boolean(),
  created_at: z.iso.datetime(),
});

/**
 * A report resolves an existing scoped task reference by its exact artifact id;
 * the canonical identity and source are snapshotted server-side. Optional
 * progress and submission linkage is validated against the same task, and a
 * submission-linked report adopts that immutable submission's criterion.
 */
export const taskEvidenceCreateSchema = z.strictObject({
  artifact_id: z.uuid(),
  progress_id: z.uuid().nullable().default(null),
  submission_id: z.uuid().nullable().default(null),
  verdict: evidenceVerdictSchema,
});

export const taskEvidenceVerificationCreateSchema = z.strictObject({
  evidence_id: z.uuid(),
  submission_id: z.uuid(),
  verdict: evidenceVerdictSchema,
});

/**
 * A bounded, explicit observation command for an already supported GitHub pull
 * request or commit reference. The caller only selects the exact scoped
 * reference; the server fetches the canonical provider state and attributes the
 * observation itself. No URL, identity or provider field is accepted from the
 * caller, so imported or cached state cannot be forged as a local observation.
 */
export const taskEvidenceObservationCreateSchema = z.strictObject({
  reference_id: z.uuid(),
});

export const evidenceCursorSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

/**
 * Bounded project evidence page for the strictly opt-in startup context
 * projection. Task number and title are joined inside the page query so the
 * LIMIT counts complete rows and a missing task can never silently shorten a
 * page after pagination. Criterion text is omitted so the projection stays
 * small; the full immutable record remains at the task evidence route.
 */
export const taskEvidenceContextItemSchema = taskEvidenceSchema
  .omit({ criterion_text: true })
  .extend({ task_number: positiveInteger, task_title: text(200) });

export const taskEvidenceContextPageSchema = z.strictObject({
  evidence: z.array(taskEvidenceContextItemSchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: evidenceCursorSchema.nullable(),
});

export const taskEvidenceListQuerySchema = z.strictObject({
  limit: z
    .union([
      z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/),
      z.number().int().min(1).max(100),
    ])
    .transform((value) => (typeof value === 'string' ? Number(value) : value))
    .default(20),
});

export const taskEvidenceListResponseSchema = z.strictObject({
  evidence: z.array(taskEvidenceSchema).max(100),
});

export const taskSubmissionListResponseSchema = z.strictObject({
  submissions: z.array(taskSubmissionSchema).max(100),
});

export type TaskSubmission = z.infer<typeof taskSubmissionSchema>;
export type TaskSubmissionCreate = z.input<typeof taskSubmissionCreateSchema>;
export type TaskEvidence = z.infer<typeof taskEvidenceSchema>;
export type TaskEvidenceCreate = z.input<typeof taskEvidenceCreateSchema>;
export type TaskEvidenceVerificationCreate = z.input<
  typeof taskEvidenceVerificationCreateSchema
>;
export type TaskEvidenceObservationCreate = z.input<
  typeof taskEvidenceObservationCreateSchema
>;
export type TaskEvidenceContextItem = z.output<
  typeof taskEvidenceContextItemSchema
>;
export type TaskEvidenceContextPage = z.output<
  typeof taskEvidenceContextPageSchema
>;
export type TaskEvidenceListQuery = z.output<
  typeof taskEvidenceListQuerySchema
>;
export type TaskEvidenceListResponse = z.infer<
  typeof taskEvidenceListResponseSchema
>;
export type TaskSubmissionListResponse = z.infer<
  typeof taskSubmissionListResponseSchema
>;
