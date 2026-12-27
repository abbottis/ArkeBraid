import { describe, expect, it } from 'vitest';
import {
  CALENDAR_RANGE_DAYS,
  calendarListQuerySchema,
  calendarListResponseSchema,
} from './calendar.js';

const valid = { from_date: '2028-01-01', to_date: '2028-01-02' };

describe('calendar query contract', () => {
  it('accepts two consecutive days and counts both endpoints', () => {
    expect(calendarListQuerySchema.parse(valid)).toEqual({
      from_date: '2028-01-01',
      to_date: '2028-01-02',
      limit: 50,
    });
  });

  it('accepts a single day and an entire leap year', () => {
    expect(
      calendarListQuerySchema.parse({
        from_date: '2028-03-04',
        to_date: '2028-03-04',
      }).limit,
    ).toBe(50);
    expect(
      calendarListQuerySchema.parse({
        from_date: '2028-01-01',
        to_date: '2028-12-31',
        limit: '100',
      }),
    ).toMatchObject({ limit: 100 });
    expect(CALENDAR_RANGE_DAYS).toBe(366);
  });

  it('rejects a 367-day span, a reversed range and a 0001-01-01 to 9999-12-31 span', () => {
    expect(() =>
      calendarListQuerySchema.parse({
        from_date: '2028-01-01',
        to_date: '2029-01-01',
      }),
    ).toThrow(/at most 366 days/u);
    expect(() =>
      calendarListQuerySchema.parse({
        from_date: '2028-03-05',
        to_date: '2028-03-04',
      }),
    ).toThrow(/on or after/u);
    expect(() =>
      calendarListQuerySchema.parse({
        from_date: '0001-01-01',
        to_date: '9999-12-31',
      }),
    ).toThrow(/at most 366 days/u);
  });

  it('rejects missing, malformed and out-of-range selectors', () => {
    expect(() =>
      calendarListQuerySchema.parse({ to_date: '2028-01-02' }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({ from_date: '2028-01-01' }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({
        from_date: '2028-02-30',
        to_date: '2028-03-01',
      }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({
        from_date: '0000-01-01',
        to_date: '2028-03-01',
      }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({ ...valid, limit: '0' }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({ ...valid, limit: '101' }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({ ...valid, archived: 'true' }),
    ).toThrow();
    expect(() =>
      calendarListQuerySchema.parse({ ...valid, cursor: 'not base64!' }),
    ).toThrow();
  });

  it('keeps a valid long astral milestone name intact', () => {
    const name = '🚀'.repeat(200);
    const parsed = calendarListResponseSchema.parse({
      entries: [
        {
          kind: 'milestone',
          id: '00000000-0000-4000-8000-000000000001',
          date: '2028-01-01',
          title: name,
        },
      ],
      returned: 1,
      next_cursor: null,
    });
    expect(parsed.entries[0]?.title).toBe(name);
    expect(() =>
      calendarListResponseSchema.parse({
        entries: [
          {
            kind: 'milestone',
            id: '00000000-0000-4000-8000-000000000001',
            date: '2028-01-01',
            title: '🚀'.repeat(201),
          },
        ],
        returned: 1,
        next_cursor: null,
      }),
    ).toThrow();
  });

  it('keeps the response envelope strict and bounded', () => {
    expect(
      calendarListResponseSchema.parse({
        entries: [],
        returned: 0,
        next_cursor: null,
      }),
    ).toEqual({ entries: [], returned: 0, next_cursor: null });
    expect(() =>
      calendarListResponseSchema.parse({
        entries: [],
        returned: 0,
        next_cursor: null,
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      calendarListResponseSchema.parse({
        entries: [
          {
            kind: 'task',
            id: '00000000-0000-4000-8000-000000000001',
            date: '2028-01-01',
            title: 'T',
          },
        ],
        returned: 1,
        next_cursor: null,
      }),
    ).toThrow();
  });
});
