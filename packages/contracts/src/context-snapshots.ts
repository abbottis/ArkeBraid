import { z } from 'zod';
import { authoredTextSchema } from './core.js';

/**
 * WP14: bounded, immutable context-snapshot metadata captured at a real claim.
 *
 * A snapshot is a fixed, deterministic observation of the selectors that were
 * in scope for exactly one claim: the identifiers and revisions of accepted
 * decisions, same-project dependency edges with their observed satisfied
 * state, an acknowledged handoff, same-task artifact references and same-task
 * evidence references. It never carries authored text, titles, descriptions,
 * acceptance criteria, URLs, project or peer identifiers, credentials, prompt
 * or conversation content, or audit/outbox content.
 *
 * Every bounded section has a fixed maximum and a stable order. A section that
 * exceeds the maximum is listed in `truncated_sections`; the omitted rows are
 * never continued from a live query later, so a snapshot is a point-in-time
 * record rather than a view. `missing_sections` records a section the capture
 * could not evaluate. Cross-project dependency edges are never named or
 * counted: only a boolean marker records that at least one exists.
 *
 * The metadata is intentionally absent from the default task/project wire
 * shapes and from the V1–V7 interchange bundles. A later read-only slice can
 * reuse this DTO without changing an existing contract.
 */

export const contextSnapshotSchemaVersion = 1;

/** Fixed maximum number of references retained per bounded section. */
export const contextSnapshotSectionLimit = 25;

/**
 * Database byte bound for the serialized metadata object. The migration
 * backstops it with an `octet_length(metadata::text)` CHECK so a future caller
 * cannot grow the record past the reviewed size.
 */
export const contextSnapshotMetadataByteLimit = 16_384;

export const contextSnapshotSectionSchema = z.enum([
  'decisions',
  'dependencies',
  'handoffs',
  'artifacts',
  'evidence',
]);

export type ContextSnapshotSection = z.infer<
  typeof contextSnapshotSectionSchema
>;

const sectionListSchema = z
  .array(contextSnapshotSectionSchema)
  .max(contextSnapshotSectionSchema.options.length)
  .refine(
    (value) => new Set(value).size === value.length,
    'A section is listed at most once.',
  );

export const contextSnapshotDecisionRefSchema = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().min(1),
});

export const contextSnapshotDependencyRefSchema = z.strictObject({
  prerequisite_task_id: z.uuid(),
  satisfied: z.boolean(),
});

export const contextSnapshotHandoffRefSchema = z.strictObject({
  progress_id: z.uuid(),
});

export const contextSnapshotArtifactRefSchema = z.strictObject({
  artifact_id: z.uuid(),
});

export const contextSnapshotEvidenceRefSchema = z.strictObject({
  evidence_id: z.uuid(),
});

/**
 * The strict capture payload stored in `context_snapshots.metadata`. It is a
 * capture DTO, not a response shape: no field names a project, peer, author,
 * title, URL or any authored text.
 */
export const contextSnapshotMetadataSchema = z.strictObject({
  decisions: z
    .array(contextSnapshotDecisionRefSchema)
    .max(contextSnapshotSectionLimit),
  dependencies: z
    .array(contextSnapshotDependencyRefSchema)
    .max(contextSnapshotSectionLimit),
  handoffs: z
    .array(contextSnapshotHandoffRefSchema)
    .max(contextSnapshotSectionLimit),
  artifacts: z
    .array(contextSnapshotArtifactRefSchema)
    .max(contextSnapshotSectionLimit),
  evidence: z
    .array(contextSnapshotEvidenceRefSchema)
    .max(contextSnapshotSectionLimit),
  redacted_cross_project: z.boolean(),
  truncated_sections: sectionListSchema,
  missing_sections: sectionListSchema,
});

export type ContextSnapshotMetadata = z.infer<
  typeof contextSnapshotMetadataSchema
>;

/**
 * Opt-in, per-project policy that decides whether a fresh normal claim also
 * retains the exact authored `working_rules` and `acceptance_criteria` text.
 * The policy is off by default, including for existing and imported projects.
 * Only the current active human workspace-owner session may change it; it is
 * fenced by a strong revision and appended-only, exactly like the review
 * policy it mirrors.
 */
export const contextPolicyModeSchema = z.enum(['disabled', 'enabled']);

export type ContextPolicyMode = z.infer<typeof contextPolicyModeSchema>;

export const contextPolicySchema = z.strictObject({
  project_id: z.uuid(),
  mode: contextPolicyModeSchema,
  revision_id: z.uuid().nullable(),
  revision_version: z.number().int().min(1).nullable(),
  actor_id: z.uuid().nullable(),
  changed_at: z.iso.datetime().nullable(),
});

export type ContextPolicy = z.infer<typeof contextPolicySchema>;

export const contextPolicyCommandSchema = z.strictObject({
  mode: contextPolicyModeSchema,
});

export type ContextPolicyCommand = z.infer<typeof contextPolicyCommandSchema>;

/**
 * Conservative engineering bounds for retained text. At most 256 captured
 * copies and 8 MiB of text may exist per project, and a single claim pair may
 * not exceed 160,000 bytes. The two 20,000-code-point authored contracts admit
 * any valid pair within that per-pair bound.
 */
export const contextSnapshotTextProjectLimit = 256;

export const contextSnapshotTextProjectByteLimit = 8 * 1024 * 1024;

export const contextSnapshotTextPairByteLimit = 160_000;

/**
 * Explicit per-snapshot capture state. `disabled` means the policy was off at
 * capture time, `capacity` means it was on but a bound would have been
 * exceeded, `captured` means both texts were retained, and `restricted` means
 * a reader is authorized for the metadata but not for the copied text. No
 * state implies content when none was retained.
 */
export const contextSnapshotTextStateSchema = z.enum([
  'captured',
  'disabled',
  'capacity',
  'restricted',
]);

export type ContextSnapshotTextState = z.infer<
  typeof contextSnapshotTextStateSchema
>;

export const contextSnapshotTextSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('captured'),
    working_rules: authoredTextSchema(20_000),
    acceptance_criteria: authoredTextSchema(20_000),
  }),
  z.strictObject({ state: z.literal('disabled') }),
  z.strictObject({ state: z.literal('capacity') }),
  z.strictObject({ state: z.literal('restricted') }),
]);

export type ContextSnapshotText = z.infer<typeof contextSnapshotTextSchema>;

/**
 * Read model for one exact claim generation. `legacy` is a real claim of the
 * task that predates or bypasses snapshot capture, so no metadata or text can
 * be reconstructed; `captured` carries the fixed metadata and, for an
 * entitled reader, the retained text. A generation that is not a claim of the
 * task is a normal 404, not a state.
 */
export const contextSnapshotReadSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('legacy'),
    task_id: z.uuid(),
    generation: z.uuid(),
  }),
  z.strictObject({
    state: z.literal('captured'),
    task_id: z.uuid(),
    generation: z.uuid(),
    // The stored observation identity: the client can tell a historical
    // observation from the current task/project versions. Legacy carries none
    // of these and is never filled with substituted values.
    schema_version: z.number().int().min(1),
    captured_at: z.iso.datetime(),
    author_id: z.uuid(),
    project_version: z.number().int().min(1),
    task_version: z.number().int().min(1),
    metadata: contextSnapshotMetadataSchema,
    text: contextSnapshotTextSchema,
  }),
]);

export type ContextSnapshotRead = z.infer<typeof contextSnapshotReadSchema>;
