import { describe, expect, it } from 'vitest';
import {
  TIMELINE_EDGE_LIMIT,
  timelineListQuerySchema,
  timelineListResponseSchema,
} from './timeline.js';

const valid = { from_date: '2028-01-01', to_date: '2028-01-02' };
const task = {
  kind: 'task',
  id: '00000000-0000-4000-8000-000000000001',
  date: '2028-01-01',
  title: 'Write the plan',
  number: 4,
  lifecycle: 'open',
  prerequisite_ids: [],
};

describe('timeline query contract', () => {
  it('accepts two consecutive days and counts both endpoints', () => {
    expect(timelineListQuerySchema.parse(valid)).toEqual({
      from_date: '2028-01-01',
      to_date: '2028-01-02',
      limit: 50,
    });
  });

  it('accepts an entire leap year and the existing lifecycle vocabulary', () => {
    expect(
      timelineListQuerySchema.parse({
        from_date: '2028-01-01',
        to_date: '2028-12-31',
        limit: '100',
        lifecycle: 'in_progress',
      }),
    ).toMatchObject({ limit: 100, lifecycle: 'in_progress' });
  });

  it('rejects a 367-day span, a reversed range and an out-of-range span', () => {
    expect(() =>
      timelineListQuerySchema.parse({
        from_date: '2028-01-01',
        to_date: '2029-01-01',
      }),
    ).toThrow(/at most 366 days/u);
    expect(() =>
      timelineListQuerySchema.parse({
        from_date: '2028-03-05',
        to_date: '2028-03-04',
      }),
    ).toThrow(/on or after/u);
    expect(() =>
      timelineListQuerySchema.parse({
        from_date: '0001-01-01',
        to_date: '9999-12-31',
      }),
    ).toThrow(/at most 366 days/u);
  });

  it('rejects missing, malformed and out-of-range selectors', () => {
    expect(() =>
      timelineListQuerySchema.parse({ to_date: '2028-01-02' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ from_date: '2028-01-01' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({
        from_date: '2028-02-30',
        to_date: '2028-03-01',
      }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({
        from_date: '0000-01-01',
        to_date: '2028-03-01',
      }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ ...valid, limit: '0' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ ...valid, limit: '101' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ ...valid, archived: 'true' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ ...valid, cursor: 'not base64!' }),
    ).toThrow();
    expect(() =>
      timelineListQuerySchema.parse({ ...valid, lifecycle: 'blocked' }),
    ).toThrow();
  });

  it('keeps a valid long astral milestone name intact', () => {
    const name = '🚀'.repeat(200);
    const parsed = timelineListResponseSchema.parse({
      entries: [
        {
          kind: 'milestone',
          id: '00000000-0000-4000-8000-000000000001',
          date: '2028-01-01',
          title: name,
        },
      ],
      returned: 1,
      has_undated_tasks: false,
      dependencies_incomplete: false,
      next_cursor: null,
    });
    expect(parsed.entries[0]?.title).toBe(name);
    expect(() =>
      timelineListResponseSchema.parse({
        entries: [
          {
            kind: 'milestone',
            id: '00000000-0000-4000-8000-000000000001',
            date: '2028-01-01',
            title: '🚀'.repeat(201),
          },
        ],
        returned: 1,
        has_undated_tasks: false,
        dependencies_incomplete: false,
        next_cursor: null,
      }),
    ).toThrow();
  });

  it('keeps prerequisite ids bounded to the visible page', () => {
    const parsed = timelineListResponseSchema.parse({
      entries: [
        {
          ...task,
          prerequisite_ids: [
            '00000000-0000-4000-8000-000000000002',
            '00000000-0000-4000-8000-000000000003',
          ],
        },
      ],
      returned: 1,
      has_undated_tasks: true,
      dependencies_incomplete: true,
      next_cursor: null,
    });
    expect(parsed.entries[0]).toMatchObject({
      prerequisite_ids: [
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000003',
      ],
    });
    expect(() =>
      timelineListResponseSchema.parse({
        entries: [
          {
            ...task,
            prerequisite_ids: Array.from(
              { length: 101 },
              (_, index) =>
                `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
            ),
          },
        ],
        returned: 1,
        has_undated_tasks: false,
        dependencies_incomplete: false,
        next_cursor: null,
      }),
    ).toThrow();
  });

  it('keeps the response envelope strict and bounded', () => {
    expect(
      timelineListResponseSchema.parse({
        entries: [],
        returned: 0,
        has_undated_tasks: false,
        dependencies_incomplete: false,
        next_cursor: null,
      }),
    ).toEqual({
      entries: [],
      returned: 0,
      has_undated_tasks: false,
      dependencies_incomplete: false,
      next_cursor: null,
    });
    expect(() =>
      timelineListResponseSchema.parse({
        entries: [],
        returned: 0,
        has_undated_tasks: false,
        dependencies_incomplete: false,
        next_cursor: null,
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      timelineListResponseSchema.parse({
        entries: [],
        returned: 0,
        has_undated_tasks: 'yes',
        dependencies_incomplete: false,
        next_cursor: null,
      }),
    ).toThrow();
    expect(() =>
      timelineListResponseSchema.parse({
        entries: [{ ...task, prerequisite_ids: undefined }],
        returned: 1,
        has_undated_tasks: false,
        dependencies_incomplete: false,
        next_cursor: null,
      }),
    ).toThrow();
    expect(TIMELINE_EDGE_LIMIT).toBeGreaterThan(0);
  });
});
