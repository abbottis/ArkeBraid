import { describe, expect, it } from 'vitest';
import {
  recurrenceCadenceSchema,
  recurrenceCreateInputSchema,
  recurrenceCreateSchema,
  recurrenceEditInputSchema,
  recurrenceEditSchema,
  recurrenceListQuerySchema,
  recurrenceListSchema,
  recurrenceLocalDateSchema,
  recurrenceOccurrenceSchema,
  recurrencePlannedSchema,
  recurrencePreviewQuerySchema,
  recurrencePreviewResultSchema,
  recurrencePreviewSchema,
  recurrenceRevisionSchema,
  recurrenceSeriesCommandSchema,
  recurrenceSeriesDetailSchema,
  recurrenceSeriesListResponseSchema,
  recurrenceSeriesListItemSchema,
  recurrenceSeriesRefSchema,
  recurrenceSeriesSchema,
  recurrenceStateSchema,
} from './index.js';

const uuid = '00000000-0000-4000-8000-000000000001';

const planned = { title: 'Draft the weekly report' };

const daily = {
  project_id: uuid,
  cadence: 'daily',
  interval: 1,
  start_local_date: '2024-01-31',
  timezone: 'Europe/Berlin',
  planned,
} as const;

describe('WP12 recurrence enums', () => {
  it('accepts exactly the bounded cadences and states', () => {
    expect(recurrenceCadenceSchema.options).toEqual([
      'daily',
      'weekly',
      'monthly',
    ]);
    expect(recurrenceStateSchema.options).toEqual([
      'active',
      'paused',
      'ended',
    ]);
    expect(recurrenceCadenceSchema.safeParse('yearly').success).toBe(false);
  });
});

describe('WP12 recurrence local dates', () => {
  it('accepts real calendar dates and rejects impossible or year-zero dates', () => {
    expect(recurrenceLocalDateSchema.parse('2024-02-29')).toBe('2024-02-29');
    for (const value of [
      '2024-02-31',
      '2023-02-29',
      '2024-13-01',
      '2024-1-1',
      '0000-01-01',
      'not-a-date',
    ]) {
      expect(recurrenceLocalDateSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('WP12 recurrence create contract', () => {
  it('accepts a daily series with no cadence-specific parameter', () => {
    expect(recurrenceCreateSchema.parse(daily)).toMatchObject({
      cadence: 'daily',
      interval: 1,
      due_date_offset_days: 0,
      planned: {
        title: 'Draft the weekly report',
        description: '',
        acceptance_criteria: '',
        priority: 'normal',
        assignee_id: null,
        pull_enabled: false,
      },
    });
  });

  it('accepts weekly with a weekday and monthly with a month day', () => {
    expect(
      recurrenceCreateSchema.parse({
        ...daily,
        cadence: 'weekly',
        interval: 2,
        weekday: 3,
      }),
    ).toMatchObject({ cadence: 'weekly', weekday: 3 });
    expect(
      recurrenceCreateSchema.parse({
        ...daily,
        cadence: 'monthly',
        interval: 1,
        month_day: 31,
      }),
    ).toMatchObject({ cadence: 'monthly', month_day: 31 });
  });

  it('rejects a cadence carrying another cadence parameters', () => {
    expect(
      recurrenceCreateSchema.safeParse({ ...daily, weekday: 1 }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({ ...daily, month_day: 1 }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        cadence: 'weekly',
        interval: 1,
      }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        cadence: 'weekly',
        weekday: 1,
        month_day: 1,
      }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        cadence: 'monthly',
        interval: 1,
      }).success,
    ).toBe(false);
  });

  it('rejects out-of-bound parameters and an end before the start', () => {
    for (const patch of [
      { interval: 0 },
      { interval: 366 },
      { cadence: 'weekly', weekday: 0 },
      { cadence: 'weekly', weekday: 8 },
      { cadence: 'monthly', month_day: 0 },
      { cadence: 'monthly', month_day: 32 },
      { due_date_offset_days: -1 },
    ]) {
      expect(
        recurrenceCreateSchema.safeParse({ ...daily, ...patch }).success,
      ).toBe(false);
    }
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        start_local_date: '2024-05-01',
        end_local_date: '2024-04-30',
      }).success,
    ).toBe(false);
  });

  it('rejects unsupported text and a non-IANA timezone', () => {
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        planned: { title: 'bad\u0000title' },
      }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({
        ...daily,
        planned: { title: 'bad\ud800title' },
      }).success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({ ...daily, timezone: '+02:00' })
        .success,
    ).toBe(false);
    expect(
      recurrenceCreateSchema.safeParse({ ...daily, timezone: 'Mars/Olympus' })
        .success,
    ).toBe(false);
  });

  it('canonicalises a supported IANA zone and keeps an inclusive end date', () => {
    const parsed = recurrenceCreateSchema.parse({
      ...daily,
      timezone: 'Europe/Berlin',
      end_local_date: '2024-01-31',
    });
    expect(parsed.timezone).toBe('Europe/Berlin');
    expect(parsed.end_local_date).toBe('2024-01-31');
  });
});

describe('WP12 recurrence planned snapshot', () => {
  it('applies bounded defaults and rejects an unknown field', () => {
    expect(recurrencePlannedSchema.parse(planned)).toEqual({
      title: 'Draft the weekly report',
      description: '',
      acceptance_criteria: '',
      priority: 'normal',
      assignee_id: null,
      pull_enabled: false,
    });
    expect(
      recurrencePlannedSchema.safeParse({ ...planned, tokens: 1 }).success,
    ).toBe(false);
    expect(recurrencePlannedSchema.safeParse({ title: '   ' }).success).toBe(
      false,
    );
  });
});

describe('WP12 stored series, revision and occurrence contracts', () => {
  it('parses a mutable series row with a nullable pointer and watermark', () => {
    expect(
      recurrenceSeriesSchema.parse({
        id: uuid,
        workspace_id: uuid,
        project_id: uuid,
        state: 'active',
        version: 2,
        current_revision: 3,
        next_local_date: null,
        skipped_through_local_date: '2024-01-01',
      }),
    ).toMatchObject({
      state: 'active',
      current_revision: 3,
      next_local_date: null,
    });
    expect(
      recurrenceSeriesSchema.parse({
        id: uuid,
        workspace_id: uuid,
        project_id: uuid,
        state: 'ended',
        version: 1,
        current_revision: null,
        next_local_date: null,
        skipped_through_local_date: null,
      }),
    ).toMatchObject({ current_revision: null });
    expect(
      recurrenceSeriesSchema.safeParse({
        id: uuid,
        workspace_id: uuid,
        project_id: uuid,
        state: 'active',
        version: 0,
        current_revision: 1,
        next_local_date: null,
        skipped_through_local_date: null,
      }).success,
    ).toBe(false);
  });

  it('parses an immutable configuration revision with its authoriser', () => {
    expect(
      recurrenceRevisionSchema.parse({
        workspace_id: uuid,
        project_id: uuid,
        series_id: uuid,
        template_revision: 3,
        cadence: 'monthly',
        interval: 1,
        weekday: null,
        month_day: 31,
        start_local_date: '2024-01-31',
        end_local_date: null,
        timezone: 'UTC',
        due_date_offset_days: 0,
        planned,
        created_by_id: uuid,
      }),
    ).toMatchObject({
      template_revision: 3,
      cadence: 'monthly',
      month_day: 31,
    });
    expect(
      recurrenceRevisionSchema.safeParse({
        workspace_id: uuid,
        project_id: uuid,
        series_id: uuid,
        template_revision: 0,
        cadence: 'monthly',
        interval: 1,
        weekday: null,
        month_day: 31,
        start_local_date: '2024-01-31',
        end_local_date: null,
        timezone: 'UTC',
        due_date_offset_days: 0,
        planned,
        created_by_id: uuid,
      }).success,
    ).toBe(false);
  });

  it('records a real materialisation with its immutable revision link', () => {
    expect(
      recurrenceOccurrenceSchema.parse({
        series_id: uuid,
        local_date: '2024-01-01',
        series_revision: 3,
        task_id: uuid,
      }),
    ).toMatchObject({ series_revision: 3, task_id: uuid });
    expect(
      recurrenceOccurrenceSchema.safeParse({
        series_id: uuid,
        local_date: '2024-01-01',
        series_revision: 0,
        task_id: uuid,
      }).success,
    ).toBe(false);
    expect(
      recurrenceOccurrenceSchema.safeParse({
        series_id: uuid,
        local_date: '2024-01-01',
        series_revision: 1,
      }).success,
    ).toBe(false);
  });
});

describe('WP12 recurrence command contracts', () => {
  it('pins the series scope and exact version for state commands', () => {
    expect(
      recurrenceSeriesCommandSchema.parse({
        project_id: uuid,
        series_id: uuid,
        version: 1,
      }),
    ).toMatchObject({ project_id: uuid, series_id: uuid, version: 1 });
    for (const version of [0, -1, 1.5, undefined]) {
      expect(
        recurrenceSeriesCommandSchema.safeParse({
          project_id: uuid,
          series_id: uuid,
          version,
        }).success,
      ).toBe(false);
    }
  });

  it('accepts a partial edit and rejects unknown keys and a non-positive version', () => {
    expect(
      recurrenceEditSchema.parse({
        project_id: uuid,
        series_id: uuid,
        version: 2,
        planned: { title: 'Revised' },
        weekday: null,
      }),
    ).toMatchObject({ version: 2, weekday: null });
    expect(
      recurrenceEditSchema.safeParse({
        project_id: uuid,
        series_id: uuid,
        version: 2,
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      recurrenceEditSchema.safeParse({
        project_id: uuid,
        series_id: uuid,
        version: 0,
      }).success,
    ).toBe(false);
  });

  it('bounds list and preview limits with defaults', () => {
    expect(recurrenceListSchema.parse({ project_id: uuid }).limit).toBe(50);
    expect(
      recurrenceListSchema.safeParse({ project_id: uuid, limit: 0 }).success,
    ).toBe(false);
    expect(
      recurrenceListSchema.safeParse({ project_id: uuid, limit: 101 }).success,
    ).toBe(false);
    expect(
      recurrencePreviewSchema.parse({ project_id: uuid, series_id: uuid })
        .limit,
    ).toBe(10);
    expect(
      recurrencePreviewSchema.safeParse({
        project_id: uuid,
        series_id: uuid,
        limit: 33,
      }).success,
    ).toBe(false);
  });
});

describe('WP12 recurrence HTTP wire contracts', () => {
  it('accepts a project-less create body and shares the schedule refinement', () => {
    const body: Record<string, unknown> = { ...daily };
    delete body.project_id;
    expect(recurrenceCreateInputSchema.parse(body)).toMatchObject({
      cadence: 'daily',
      interval: 1,
      due_date_offset_days: 0,
    });
    expect(
      recurrenceCreateInputSchema.safeParse({ ...body, weekday: 1 }).success,
    ).toBe(false);
    expect(
      recurrenceCreateInputSchema.safeParse({
        ...body,
        cadence: 'weekly',
        interval: 1,
      }).success,
    ).toBe(false);
    expect(
      recurrenceCreateInputSchema.safeParse({
        ...body,
        project_id: uuid,
      }).success,
    ).toBe(false);
  });

  it('accepts a project-less partial edit body and refuses selector keys', () => {
    expect(
      recurrenceEditInputSchema.parse({ planned: { title: 'Revised' } }),
    ).toMatchObject({ planned: { title: 'Revised' } });
    expect(recurrenceEditInputSchema.parse({ weekday: null })).toMatchObject({
      weekday: null,
    });
    for (const key of ['project_id', 'series_id', 'version']) {
      expect(recurrenceEditInputSchema.safeParse({ [key]: uuid }).success).toBe(
        false,
      );
    }
  });

  it('parses a project-pinned series reference', () => {
    expect(
      recurrenceSeriesRefSchema.parse({ project_id: uuid, series_id: uuid }),
    ).toMatchObject({ project_id: uuid, series_id: uuid });
    expect(
      recurrenceSeriesRefSchema.safeParse({ project_id: uuid }).success,
    ).toBe(false);
  });

  it('coerces a bounded query limit from its wire string and keeps a cursor', () => {
    expect(recurrenceListQuerySchema.parse({}).limit).toBe(50);
    expect(recurrenceListQuerySchema.parse({ limit: '100' }).limit).toBe(100);
    expect(recurrenceListQuerySchema.parse({ limit: '7' }).limit).toBe(7);
    expect(recurrenceListQuerySchema.parse({}).cursor).toBeUndefined();
    expect(
      recurrenceListQuerySchema.parse({ cursor: 'Zm9vLWJhcl8xMg' }).cursor,
    ).toBe('Zm9vLWJhcl8xMg');
    for (const limit of ['0', '101', '1000', '1.5', ' 7', 'x']) {
      expect(recurrenceListQuerySchema.safeParse({ limit }).success).toBe(
        false,
      );
    }
    for (const cursor of ['', 'has space', 'line\nbreak', 'not+base64']) {
      expect(recurrenceListQuerySchema.safeParse({ cursor }).success).toBe(
        false,
      );
    }
    expect(recurrencePreviewQuerySchema.parse({}).limit).toBe(10);
    expect(recurrencePreviewQuerySchema.parse({ limit: '32' }).limit).toBe(32);
    expect(
      recurrencePreviewQuerySchema.safeParse({ limit: '33' }).success,
    ).toBe(false);
  });

  it('shapes a list, a detail and a preview response', () => {
    const series = recurrenceSeriesSchema.parse({
      id: uuid,
      workspace_id: uuid,
      project_id: uuid,
      state: 'active',
      version: 2,
      current_revision: 3,
      next_local_date: '2024-02-01',
      skipped_through_local_date: null,
    });
    // A listing item is a series row plus the current revision's title.
    const listed = recurrenceSeriesListItemSchema.parse({
      ...series,
      planned_title: 'Daily sweep',
    });
    expect(recurrenceSeriesListItemSchema.safeParse(series).success).toBe(
      false,
    );
    expect(
      recurrenceSeriesListResponseSchema.parse({
        series: [listed],
        returned: 1,
        next_cursor: 'Zm9vLWJhcl8xMg',
      }),
    ).toMatchObject({ returned: 1, next_cursor: 'Zm9vLWJhcl8xMg' });
    expect(
      recurrenceSeriesListResponseSchema.safeParse({
        series: [listed],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(true);
    expect(
      recurrenceSeriesListResponseSchema.safeParse({
        series: [listed],
        returned: 1,
      }).success,
    ).toBe(false);
    const revision = recurrenceRevisionSchema.parse({
      workspace_id: uuid,
      project_id: uuid,
      series_id: uuid,
      template_revision: 3,
      cadence: 'monthly',
      interval: 1,
      weekday: null,
      month_day: 31,
      start_local_date: '2024-01-31',
      end_local_date: null,
      timezone: 'UTC',
      due_date_offset_days: 0,
      planned,
      created_by_id: uuid,
    });
    expect(
      recurrenceSeriesDetailSchema.parse({ series, revision }),
    ).toMatchObject({ revision: { template_revision: 3 } });
    expect(
      recurrencePreviewResultSchema.parse({
        series_id: uuid,
        project_id: uuid,
        local_dates: ['2024-02-01', '2024-03-01'],
      }),
    ).toMatchObject({ local_dates: ['2024-02-01', '2024-03-01'] });
  });
});
