import { z } from 'zod';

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
