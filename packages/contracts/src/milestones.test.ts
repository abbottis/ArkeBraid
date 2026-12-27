import { describe, expect, it } from 'vitest';
import {
  milestoneArchiveInputSchema,
  milestoneMembershipInputSchema,
  milestoneMembershipSchema,
  milestoneCreateInputSchema,
  milestoneListQuerySchema,
  milestoneListResponseSchema,
  milestonePatchInputSchema,
  milestoneProgressSchema,
  milestoneRecordSchema,
  milestoneSummarySchema,
  milestoneTargetDateSchema,
  type MilestoneProgress,
} from './milestones.js';

const instant = '2026-11-16T17:00:00.000Z';
const projectId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const milestoneId = '00000000-0000-4000-8000-000000000003';
const taskId = '00000000-0000-4000-8000-000000000004';

const summary = {
  id: milestoneId,
  project_id: projectId,
  state: 'active',
  name: 'Release 1.0',
  description: 'Ship the first stable release',
  target_date: '2026-12-31',
  version: 1,
  created_by_id: principalId,
  created_at: instant,
  updated_at: instant,
  archived_at: null,
  archived_by_id: null,
};

describe('milestoneTargetDateSchema', () => {
  it.each(['0001-01-01', '9999-12-31', '2028-02-29', '2026-12-31'])(
    'keeps valid calendar day %s unchanged',
    (value) => {
      expect(milestoneTargetDateSchema.parse(value)).toBe(value);
    },
  );

  it.each([
    '0000-01-01',
    '2027-02-29',
    '2026-04-31',
    '2026-2-01',
    '2026-12-31T00:00:00Z',
    '15/12/2026',
    'infinity',
    '-infinity',
    '0001-01-01 BC',
    '10000-01-01',
    '',
  ])('rejects a non-calendar or out-of-range target %j', (value) => {
    expect(milestoneTargetDateSchema.safeParse(value).success).toBe(false);
  });
});

describe('milestoneCreateInputSchema', () => {
  it('defaults description and target and keeps an authored Unicode name', () => {
    const created = milestoneCreateInputSchema.parse({ name: 'Café 😀' });
    expect(created).toEqual({
      name: 'Café 😀',
      description: '',
      target_date: null,
    });
  });

  it.each([
    { name: '' },
    { name: '   ' },
    { name: 'a'.repeat(201) },
    { name: 'ok', description: 'a'.repeat(2001) },
    { name: 'ok', target_date: '0000-01-01' },
    { name: 'ok', extra: true },
    { name: `ok\u0000` },
    { name: `${'a'.repeat(200)}\uD800` },
  ])('rejects a malformed create payload %j', (value) => {
    expect(milestoneCreateInputSchema.safeParse(value).success).toBe(false);
  });

  it('accepts a null target explicitly', () => {
    expect(
      milestoneCreateInputSchema.parse({ name: 'No date', target_date: null })
        .target_date,
    ).toBeNull();
  });

  it('counts authored limits in Unicode code points, not UTF-16 units', () => {
    const emoji = '😀';
    // 200 astral code points are 400 UTF-16 units and still accepted.
    expect(
      milestoneCreateInputSchema.parse({ name: emoji.repeat(200) }).name,
    ).toHaveLength(400);
    expect(
      milestoneCreateInputSchema.safeParse({ name: emoji.repeat(201) }).success,
    ).toBe(false);
    expect(
      milestoneCreateInputSchema.parse({
        name: 'ok',
        description: emoji.repeat(2_000),
      }).description,
    ).toHaveLength(4_000);
    expect(
      milestoneCreateInputSchema.safeParse({
        name: 'ok',
        description: emoji.repeat(2_001),
      }).success,
    ).toBe(false);
    // 360 UTF-16 units pass the doubled ceiling but are 210 code points, so
    // only the code-point limit can reject them.
    expect(
      milestoneCreateInputSchema.safeParse({
        name: `${emoji.repeat(150)}${'a'.repeat(60)}`,
      }).success,
    ).toBe(false);
    expect(
      milestoneCreateInputSchema.safeParse({
        name: 'ok',
        description: `${emoji.repeat(1_500)}${'a'.repeat(600)}`,
      }).success,
    ).toBe(false);
  });

  it('keeps the shared unsupported-encoding rejection for astral text', () => {
    expect(
      milestoneCreateInputSchema.safeParse({ name: '😀\u0000' }).success,
    ).toBe(false);
    expect(
      milestoneCreateInputSchema.safeParse({ name: '😀\uD800' }).success,
    ).toBe(false);
    expect(
      milestoneCreateInputSchema.safeParse({ name: '\uDC00😀' }).success,
    ).toBe(false);
  });
});

describe('milestonePatchInputSchema', () => {
  it('requires an expected version and at least one authored field', () => {
    expect(
      milestonePatchInputSchema.parse({ expected_version: 2, name: 'Renamed' }),
    ).toEqual({ expected_version: 2, name: 'Renamed' });
    expect(
      milestonePatchInputSchema.safeParse({ expected_version: 2 }).success,
    ).toBe(false);
    expect(
      milestonePatchInputSchema.safeParse({ name: 'Renamed' }).success,
    ).toBe(false);
  });

  it('permits clearing a target with an explicit null', () => {
    expect(
      milestonePatchInputSchema.parse({
        expected_version: 3,
        target_date: null,
      }).target_date,
    ).toBeNull();
  });

  it.each([
    { expected_version: 0, name: 'x' },
    { expected_version: 1.5, name: 'x' },
    { expected_version: 2, target_date: '2026-02-30' },
    { expected_version: 2, name: 'x', extra: true },
  ])('rejects a malformed patch %j', (value) => {
    expect(milestonePatchInputSchema.safeParse(value).success).toBe(false);
  });
});

describe('milestoneArchiveInputSchema', () => {
  it('requires an explicit archived flag and version', () => {
    expect(
      milestoneArchiveInputSchema.parse({
        expected_version: 1,
        archived: true,
      }),
    ).toEqual({ expected_version: 1, archived: true });
    expect(
      milestoneArchiveInputSchema.safeParse({ expected_version: 1 }).success,
    ).toBe(false);
  });
});

describe('milestoneProgressSchema', () => {
  const progress = (over: Partial<MilestoneProgress>): MilestoneProgress => ({
    total: 3,
    open: 1,
    in_progress: 1,
    done: 1,
    cancelled: 0,
    complete: false,
    ...over,
  });

  it('derives completeness only from a non-empty denominator', () => {
    expect(milestoneProgressSchema.parse(progress({}))).toEqual(progress({}));
    expect(
      milestoneProgressSchema.parse(
        progress({ open: 0, in_progress: 0, done: 3, complete: true }),
      ),
    ).toEqual(progress({ open: 0, in_progress: 0, done: 3, complete: true }));
  });

  it('keeps an empty denominator distinct from complete', () => {
    expect(
      milestoneProgressSchema.parse({
        total: 0,
        open: 0,
        in_progress: 0,
        done: 0,
        cancelled: 0,
        complete: false,
      }).complete,
    ).toBe(false);
    expect(
      milestoneProgressSchema.safeParse({
        total: 0,
        open: 0,
        in_progress: 0,
        done: 0,
        cancelled: 0,
        complete: true,
      }).success,
    ).toBe(false);
  });

  it('reports cancelled separately and outside the denominator', () => {
    expect(
      milestoneProgressSchema.parse(progress({ total: 3, cancelled: 4 })),
    ).toEqual(progress({ total: 3, cancelled: 4 }));
  });

  it.each([
    { ...progress({}), total: 4 },
    { ...progress({}), open: -1 },
    { ...progress({}), complete: 'true' },
    { ...progress({}), extra: true },
  ])('rejects an inconsistent progress projection %j', (value) => {
    expect(milestoneProgressSchema.safeParse(value).success).toBe(false);
  });
});

describe('milestone summaries and associations', () => {
  it('round-trips an active summary and an archived one', () => {
    expect(milestoneSummarySchema.parse(summary)).toEqual(summary);
    const archived = {
      ...summary,
      state: 'archived',
      archived_at: instant,
      archived_by_id: principalId,
    };
    expect(milestoneSummarySchema.parse(archived)).toEqual(archived);
  });

  it('carries derived progress on a record', () => {
    const record = {
      ...summary,
      progress: {
        total: 1,
        open: 0,
        in_progress: 0,
        done: 1,
        cancelled: 0,
        complete: true,
      },
    };
    expect(milestoneRecordSchema.parse(record)).toEqual(record);
  });

  it.each([
    { ...summary, target_date: '0000-01-01' },
    { ...summary, state: 'deleted' },
    { ...summary, version: 0 },
    // The decoder mirrors the database archive-shape check.
    { ...summary, archived_at: instant },
    { ...summary, archived_by_id: principalId },
    { ...summary, state: 'archived' },
    { ...summary, state: 'archived', archived_at: instant },
    { ...summary, state: 'archived', archived_by_id: principalId },
    { ...summary, extra: true },
  ])('rejects a malformed summary %j', (value) => {
    expect(milestoneSummarySchema.safeParse(value).success).toBe(false);
  });

  it('rejects a record whose archive pair does not match its state', () => {
    const progress = {
      total: 1,
      open: 0,
      in_progress: 0,
      done: 1,
      cancelled: 0,
      complete: true,
    };
    expect(
      milestoneRecordSchema.safeParse({
        ...summary,
        state: 'archived',
        progress,
      }).success,
    ).toBe(false);
    expect(
      milestoneRecordSchema.safeParse({
        ...summary,
        archived_at: instant,
        archived_by_id: principalId,
        progress,
      }).success,
    ).toBe(false);
  });

  it('models the separate one-task membership command and read-back', () => {
    expect(
      milestoneMembershipInputSchema.parse({ milestone_id: milestoneId }),
    ).toEqual({ milestone_id: milestoneId });
    expect(
      milestoneMembershipInputSchema.parse({ milestone_id: null }),
    ).toEqual({ milestone_id: null });
    const membership = {
      task_id: taskId,
      project_id: projectId,
      milestone_id: milestoneId,
      task_version: 1,
    };
    expect(milestoneMembershipSchema.parse(membership)).toEqual(membership);
    expect(
      milestoneMembershipSchema.parse({ ...membership, milestone_id: null }),
    ).toEqual({ ...membership, milestone_id: null });
    expect(
      milestoneMembershipSchema.safeParse({
        task_id: taskId,
        project_id: projectId,
        milestone_id: milestoneId,
      }).success,
    ).toBe(false);
    expect(
      milestoneMembershipInputSchema.safeParse({ ...membership, extra: true })
        .success,
    ).toBe(false);
    expect(milestoneMembershipInputSchema.safeParse({}).success).toBe(false);
    expect(
      milestoneMembershipInputSchema.safeParse({ milestone_id: 'not-a-uuid' })
        .success,
    ).toBe(false);
  });
});

describe('milestoneListQuerySchema', () => {
  it('defaults to the first active page and treats archived as opt-in', () => {
    expect(milestoneListQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(milestoneListQuerySchema.parse({ archived: 'true' })).toEqual({
      limit: 20,
      archived: true,
    });
    expect(milestoneListQuerySchema.safeParse({ limit: '0' }).success).toBe(
      false,
    );
  });

  it('round-trips a bounded list response', () => {
    const response = { milestones: [summary], returned: 1, next_cursor: null };
    expect(milestoneListResponseSchema.parse(response)).toEqual(response);
    expect(
      milestoneListResponseSchema.safeParse({ ...response, extra: true })
        .success,
    ).toBe(false);
  });
});
