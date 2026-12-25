import { describe, expect, it } from 'vitest';
import {
  activityEventSchema,
  activityListQuerySchema,
  activitySchema,
  evidenceActivityEventSchema,
} from './index.js';

const instant = '2026-12-16T00:00:00.000Z';

describe('activity event classification', () => {
  it('keeps the default event set free of the evidence projection', () => {
    expect(activityEventSchema.options).not.toContain(
      'task_submission_recorded',
    );
    expect(activityEventSchema.options).not.toContain('task_evidence_recorded');
    expect(activityEventSchema.options).not.toContain('task_evidence_observed');
    expect(activityEventSchema.options).not.toContain('task_evidence_verified');
    expect(evidenceActivityEventSchema.options).toEqual([
      'task_submission_recorded',
      'task_evidence_recorded',
      'task_evidence_observed',
      'task_evidence_verified',
    ]);
  });

  it('accepts both default and opted-in events on a single row', () => {
    const row = {
      id: '00000000-0000-4000-8000-000000000001',
      project_id: '00000000-0000-4000-8000-000000000002',
      subject_id: '00000000-0000-4000-8000-000000000003',
      subject_kind: 'task',
      actor: null,
      created_at: instant,
    };
    expect(
      activitySchema.safeParse({ ...row, event: 'task_created' }).success,
    ).toBe(true);
    expect(
      activitySchema.safeParse({ ...row, event: 'task_evidence_verified' })
        .success,
    ).toBe(true);
    expect(activitySchema.safeParse({ ...row, event: 'nope' }).success).toBe(
      false,
    );
  });
});

describe('activityListQuerySchema', () => {
  it('leaves the evidence projection absent by default', () => {
    // The released default query must keep its exact parsed shape, so the flag
    // is absent rather than coerced to `false`.
    expect(activityListQuerySchema.parse({})).toEqual({ limit: 25 });
  });

  it('accepts the boolean and HTTP string forms of the opt-in', () => {
    expect(activityListQuerySchema.parse({ evidence: true }).evidence).toBe(
      true,
    );
    expect(activityListQuerySchema.parse({ evidence: 'true' }).evidence).toBe(
      true,
    );
    expect(activityListQuerySchema.parse({ evidence: 'false' }).evidence).toBe(
      false,
    );
  });

  it('rejects an unreadable opt-in value', () => {
    expect(activityListQuerySchema.safeParse({ evidence: 'yes' }).success).toBe(
      false,
    );
    expect(activityListQuerySchema.safeParse({ evidence: 1 }).success).toBe(
      false,
    );
  });
});
