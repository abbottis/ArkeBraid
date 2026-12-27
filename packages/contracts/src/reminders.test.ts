import { describe, expect, it } from 'vitest';
import {
  reminderKindSchema,
  reminderPreferencesPatchSchema,
  reminderPreferencesResponseSchema,
  reminderPreferencesSchema,
} from './index.js';

const allKinds = [
  'due_tasks',
  'unanswered_questions',
  'review_pending',
  'stale_progress',
] as const;

describe('WP10 reminder kind contract', () => {
  it('accepts exactly the four bounded reminder kinds', () => {
    expect(reminderKindSchema.options).toEqual([...allKinds]);
    for (const kind of allKinds) {
      expect(reminderKindSchema.parse(kind)).toBe(kind);
    }
    expect(reminderKindSchema.safeParse('task_assigned').success).toBe(false);
  });
});

describe('WP10 silent reminder opt-in contract', () => {
  it('accepts a fully specified all-false preference', () => {
    expect(
      reminderPreferencesSchema.parse({
        due_tasks: false,
        unanswered_questions: false,
        review_pending: false,
        stale_progress: false,
      }),
    ).toEqual({
      due_tasks: false,
      unanswered_questions: false,
      review_pending: false,
      stale_progress: false,
    });
  });

  it('rejects an unknown or mistyped preference field', () => {
    const valid = {
      due_tasks: true,
      unanswered_questions: false,
      review_pending: false,
      stale_progress: false,
    };
    expect(
      reminderPreferencesSchema.safeParse({ ...valid, daily: true }).success,
    ).toBe(false);
    expect(
      reminderPreferencesSchema.safeParse({ ...valid, due_tasks: 'yes' })
        .success,
    ).toBe(false);
    expect(reminderPreferencesSchema.safeParse({}).success).toBe(false);
  });
});

describe('WP10 reminder opt-in response contract', () => {
  it('reads an absent row as the all-false version zero', () => {
    expect(
      reminderPreferencesResponseSchema.parse({
        reminders: {
          due_tasks: false,
          unanswered_questions: false,
          review_pending: false,
          stale_progress: false,
        },
        version: 0,
      }).version,
    ).toBe(0);
  });

  it('accepts the stored version one and rejects a negative version', () => {
    const reminders = {
      due_tasks: true,
      unanswered_questions: true,
      review_pending: false,
      stale_progress: false,
    };
    expect(
      reminderPreferencesResponseSchema.parse({ reminders, version: 1 })
        .reminders,
    ).toEqual(reminders);
    expect(
      reminderPreferencesResponseSchema.safeParse({ reminders, version: -1 })
        .success,
    ).toBe(false);
  });
});

describe('WP10 reminder opt-in patch contract', () => {
  it('accepts a single-kind update without inventing defaults', () => {
    expect(reminderPreferencesPatchSchema.parse({ due_tasks: true })).toEqual({
      due_tasks: true,
    });
    expect(
      reminderPreferencesPatchSchema.parse({ stale_progress: false }),
    ).toEqual({ stale_progress: false });
  });

  it('requires at least one kind to change', () => {
    expect(reminderPreferencesPatchSchema.safeParse({}).success).toBe(false);
  });

  it('rejects an unknown kind so a typo can never enable a reminder', () => {
    expect(
      reminderPreferencesPatchSchema.safeParse({ daily: true }).success,
    ).toBe(false);
    expect(
      reminderPreferencesPatchSchema.safeParse({
        due_tasks: true,
        daily: true,
      }).success,
    ).toBe(false);
  });
});
