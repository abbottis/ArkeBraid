import { describe, expect, it } from 'vitest';
import type { RecurrenceSeriesDetail } from '@arkebraid/contracts';
import {
  dateOnlyLabel,
  detailAfterCommand,
  initialSeriesDraft,
  preferredTimezone,
  reauthorizeEligible,
  selectionScope,
  seriesCreatePayload,
  seriesEditPayload,
  todayInZone,
  type SeriesFormDraft,
} from './Recurrence.js';
import type { PreferenceDraft } from './preferences.js';

const draft: PreferenceDraft = {
  locale: 'en',
  theme: 'dark',
  timezone: 'Europe/Berlin',
};

function fields(overrides: Partial<SeriesFormDraft> = {}): SeriesFormDraft {
  return {
    cadence: 'daily',
    interval: '1',
    weekday: '1',
    monthDay: '1',
    startDate: '2026-03-11',
    endDate: '',
    timezone: 'Europe/Berlin',
    dueOffset: '0',
    title: 'Weekly review',
    description: 'Review the open work',
    acceptance: 'Every item is triaged',
    priority: 'normal',
    ...overrides,
  };
}

function detail(): RecurrenceSeriesDetail {
  return {
    series: {
      id: '11111111-1111-4111-8111-111111111111',
      workspace_id: '22222222-2222-4222-8222-222222222222',
      project_id: '33333333-3333-4333-8333-333333333333',
      state: 'active',
      version: 4,
      current_revision: 2,
      next_local_date: '2026-03-12',
      skipped_through_local_date: null,
    },
    revision: {
      workspace_id: '22222222-2222-4222-8222-222222222222',
      project_id: '33333333-3333-4333-8333-333333333333',
      series_id: '11111111-1111-4111-8111-111111111111',
      template_revision: 2,
      cadence: 'weekly',
      interval: 2,
      weekday: 3,
      month_day: null,
      start_local_date: '2026-03-04',
      end_local_date: null,
      timezone: 'America/Los_Angeles',
      due_date_offset_days: 2,
      planned: {
        title: 'Captured title',
        description: 'Captured description',
        acceptance_criteria: 'Captured criteria',
        priority: 'high',
        assignee_id: '44444444-4444-4444-8444-444444444444',
        pull_enabled: true,
      },
      created_by_id: '55555555-5555-4555-8555-555555555555',
    },
  };
}

describe('reauthorizeEligible', () => {
  const actor = '55555555-5555-4555-8555-555555555555';
  const other = '66666666-6666-4666-8666-666666666666';

  it('offers reauthorisation to the same author on a paused series', () => {
    expect(reauthorizeEligible(actor, actor, 'paused')).toBe(true);
  });

  it('lets another writer take over a series it did not authorise', () => {
    expect(reauthorizeEligible(other, actor, 'active')).toBe(true);
    expect(reauthorizeEligible(other, actor, 'paused')).toBe(true);
  });

  it('keeps the same author on an active series to edit and pause instead', () => {
    expect(reauthorizeEligible(actor, actor, 'active')).toBe(false);
  });

  it('never offers reauthorisation for an ended series', () => {
    expect(reauthorizeEligible(other, actor, 'ended')).toBe(false);
    expect(reauthorizeEligible(actor, actor, 'ended')).toBe(false);
  });
});

describe('detailAfterCommand', () => {
  const current = detail();
  const paused = {
    ...current.series,
    state: 'paused' as const,
    version: current.series.version + 1,
  };

  it('pairs a pause with the revision the command did not change', () => {
    expect(detailAfterCommand('pause', current, paused)).toEqual({
      series: paused,
      revision: current.revision,
    });
  });

  it('requires an authoritative reload after a reauthorise appends a revision', () => {
    // Pairing the new series row with the previous revision would keep showing
    // the old authoriser and revision number, so the caller must refetch.
    expect(detailAfterCommand('reauthorize', current, paused)).toBeNull();
  });

  it('pairs resume and end the same way as pause', () => {
    const resumed = { ...paused, state: 'active' as const, version: 6 };
    const ended = { ...paused, state: 'ended' as const, version: 7 };
    expect(detailAfterCommand('resume', current, resumed)?.series).toEqual(
      resumed,
    );
    expect(detailAfterCommand('end', current, ended)?.series).toEqual(ended);
  });
});

describe('selectionScope', () => {
  const project = '33333333-3333-4333-8333-333333333333';
  const series = '11111111-1111-4111-8111-111111111111';

  it('separates projects and series so a late response cannot cross over', () => {
    expect(selectionScope(project, series)).not.toBe(
      selectionScope(project, null),
    );
    expect(selectionScope(project, series)).not.toBe(
      selectionScope('99999999-9999-4999-8999-999999999999', series),
    );
    expect(selectionScope(project, series)).toBe(
      selectionScope(project, series),
    );
  });
});

describe('seriesCreatePayload', () => {
  it('keeps exactly the daily cadence parameters', () => {
    const parsed = seriesCreatePayload(fields());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toEqual({
      cadence: 'daily',
      interval: 1,
      start_local_date: '2026-03-11',
      timezone: 'Europe/Berlin',
      due_date_offset_days: 0,
      planned: {
        title: 'Weekly review',
        description: 'Review the open work',
        acceptance_criteria: 'Every item is triaged',
        priority: 'normal',
        assignee_id: null,
        pull_enabled: false,
      },
    });
  });

  it('sends the weekday only for a weekly series', () => {
    const parsed = seriesCreatePayload(
      fields({ cadence: 'weekly', weekday: '5' }),
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.weekday).toBe(5);
    expect(parsed.data.month_day).toBeUndefined();
  });

  it('sends the month day only for a monthly series', () => {
    const parsed = seriesCreatePayload(
      fields({ cadence: 'monthly', monthDay: '28' }),
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.month_day).toBe(28);
    expect(parsed.data.weekday).toBeUndefined();
  });

  it('omits an empty end date instead of sending a blank string', () => {
    const parsed = seriesCreatePayload(fields());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect('end_local_date' in parsed.data).toBe(false);
  });

  it('rejects an end date before the start date', () => {
    const parsed = seriesCreatePayload(
      fields({ startDate: '2026-03-11', endDate: '2026-03-10' }),
    );
    expect(parsed.success).toBe(false);
  });

  it('rejects a missing title and an out-of-range interval', () => {
    expect(seriesCreatePayload(fields({ title: '' })).success).toBe(false);
    expect(seriesCreatePayload(fields({ interval: '0' })).success).toBe(false);
    expect(seriesCreatePayload(fields({ interval: '366' })).success).toBe(
      false,
    );
  });

  it('rejects an unsupported timezone', () => {
    expect(
      seriesCreatePayload(fields({ timezone: 'Mars/Olympus' })).success,
    ).toBe(false);
  });
});

describe('seriesEditPayload', () => {
  it('submits the editable planned fields and carries the unseen ones', () => {
    const parsed = seriesEditPayload(
      fields({ cadence: 'monthly', monthDay: '3' }),
      {
        assignee_id: '44444444-4444-4444-8444-444444444444',
        pull_enabled: true,
      },
    );
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.planned).toEqual({
      title: 'Weekly review',
      description: 'Review the open work',
      acceptance_criteria: 'Every item is triaged',
      priority: 'normal',
      assignee_id: '44444444-4444-4444-8444-444444444444',
      pull_enabled: true,
    });
  });

  it('never lets a missing carry clear an unseen assignee or pull preference', () => {
    // Pinned contract hazard: the planned schema carries defaults, so an
    // omitted key is parsed back to null/false instead of staying untouched.
    const parsed = seriesEditPayload(fields());
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.planned?.assignee_id).toBeNull();
    expect(parsed.data.planned?.pull_enabled).toBe(false);
  });

  it('clears a cadence parameter that no longer applies', () => {
    const parsed = seriesEditPayload(fields({ cadence: 'daily' }));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.weekday).toBeNull();
    expect(parsed.data.month_day).toBeNull();
  });

  it('clears the end date when the field is emptied', () => {
    const parsed = seriesEditPayload(fields({ endDate: '' }));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.end_local_date).toBeNull();
  });

  it('rejects a blank timezone', () => {
    expect(seriesEditPayload(fields({ timezone: '' })).success).toBe(false);
  });
});

describe('initialSeriesDraft', () => {
  it('proposes today in the selected preference zone, not the browser zone', () => {
    const created = initialSeriesDraft(undefined, draft);
    expect(created.timezone).toBe('Europe/Berlin');
    expect(created.startDate).toBe(todayInZone('Europe/Berlin'));
    expect(created.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('falls back to UTC for an unusable preference zone', () => {
    expect(preferredTimezone({ ...draft, timezone: 'Nope/Nope' })).toBe('UTC');
    expect(preferredTimezone({ ...draft, timezone: '' })).toBe('UTC');
  });

  it('retains a captured series zone and prefill on edit', () => {
    const created = initialSeriesDraft(detail(), draft);
    expect(created.timezone).toBe('America/Los_Angeles');
    expect(created.cadence).toBe('weekly');
    expect(created.interval).toBe('2');
    expect(created.weekday).toBe('3');
    expect(created.startDate).toBe('2026-03-04');
    expect(created.endDate).toBe('');
    expect(created.dueOffset).toBe('2');
    expect(created.title).toBe('Captured title');
    expect(created.description).toBe('Captured description');
    expect(created.acceptance).toBe('Captured criteria');
    expect(created.priority).toBe('high');
  });
});

describe('todayInZone', () => {
  it('crosses midnight in the series zone, not the browser zone', () => {
    // 23:30 UTC is already the next day in Berlin and still the same day in
    // Los Angeles, so the browser's own zone can never decide this date.
    const now = new Date('2026-03-10T23:30:00.000Z');
    expect(todayInZone('Europe/Berlin', now)).toBe('2026-03-11');
    expect(todayInZone('America/Los_Angeles', now)).toBe('2026-03-10');
    expect(todayInZone('UTC', now)).toBe('2026-03-10');
  });
});

describe('dateOnlyLabel', () => {
  it('renders a calendar date without shifting the day', () => {
    expect(dateOnlyLabel('2026-03-11', 'en')).toBe('March 11, 2026');
  });

  it('falls back to the raw value for unusable input', () => {
    expect(dateOnlyLabel('not-a-date', 'en')).toBe('not-a-date');
  });
});
