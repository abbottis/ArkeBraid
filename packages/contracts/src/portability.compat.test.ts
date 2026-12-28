import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  portabilityExportRequestSchema,
  projectExportSchema,
  projectExportV8Schema,
  validateProjectExportBundle,
} from './index.js';

/**
 * Frozen v0.3.0 client-facing transfer subset.
 *
 * `fixtures/v030-project-export.v1.json` is the default (V1) project export
 * shape taken from the published `v0.3.0` source at tag
 * `96084a2cebba82901d7e505b30958ea7292db044`; its `makeBundle` fixture there is
 * byte-identical to the V1 builder still used in this repository. The fixture
 * is read from disk as a literal so these expectations are never derived from
 * the current schema. This is the interoperability regression: a recorded
 * old-client payload must keep parsing, keep its exact shape and keep the
 * frozen `v1` default, while the newer collections stay additive opt-ins.
 */
const frozen = JSON.parse(
  readFileSync(
    new URL('./fixtures/v030-project-export.v1.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;

// Frozen from the v0.3.0 source, not read from the current schema.
const frozenV1Keys = [
  'format',
  'schema_version',
  'exported_at',
  'project',
  'participants',
  'labels',
  'ideas',
  'tasks',
  'dependencies',
  'external_dependencies',
  'manual_blockers',
  'task_completions',
  'questions',
  'answer_revisions',
  'question_events',
  'task_progress',
  'comments',
  'external_links',
] as const;

const newerCollections = [
  'decisions',
  'decision_revisions',
  'decision_revision_links',
  'decision_events',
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
] as const;

describe('frozen v0.3.0 default export compatibility', () => {
  it('parses the published V1 default bundle without changing its shape', () => {
    const parsed = projectExportSchema.parse(frozen);
    expect(parsed).toEqual(frozen);
    expect(parsed.schema_version).toBe(1);
    expect(validateProjectExportBundle(parsed)).toEqual({ ok: true });
  });

  it('keeps the export request default on the frozen V1 format', () => {
    expect(portabilityExportRequestSchema.parse({}).format).toBe('v1');
    expect(portabilityExportRequestSchema.parse({ format: 'v1' }).format).toBe(
      'v1',
    );
  });

  it('carries only the frozen V1 collections', () => {
    expect(Object.keys(frozen).sort()).toEqual([...frozenV1Keys].sort());
    for (const collection of newerCollections) {
      expect(frozen).not.toHaveProperty(collection);
    }
  });

  it('is not a newer opt-in format', () => {
    expect(projectExportV8Schema.safeParse(frozen).success).toBe(false);
  });
});
