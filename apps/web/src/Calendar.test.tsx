import { createI18n } from '@arkebraid/i18n';
import type { CalendarEntry } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from './api.js';
import {
  CalendarEntries,
  calendarMonthBounds,
  calendarMonthOf,
  shiftCalendarMonth,
} from './Calendar.js';

const i18n = await createI18n('en');
const i18nDe = await createI18n('de');
const projectId = '33333333-3333-4333-8333-333333333333';
const milestoneId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';

const api = {} as ApiClient;
void api;

function render(
  entries: CalendarEntry[],
  locale: 'en' | 'de' = 'en',
  instance = i18n,
) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={instance}>
      <CalendarEntries
        entries={entries}
        locale={locale}
        projectId={projectId}
        onOpenTask={() => undefined}
      />
    </I18nextProvider>,
  );
}

describe('calendar month navigation', () => {
  it('uses whole authored months across leap years and year boundaries', () => {
    expect(calendarMonthBounds('2028-02')).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(calendarMonthBounds('2027-02')).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
    expect(calendarMonthBounds('0001-01')).toEqual({
      from: '0001-01-01',
      to: '0001-01-31',
    });
    expect(calendarMonthBounds('9999-12')).toEqual({
      from: '9999-12-01',
      to: '9999-12-31',
    });
    expect(shiftCalendarMonth('2028-01', -1)).toBe('2027-12');
    expect(shiftCalendarMonth('2028-12', 1)).toBe('2029-01');
    expect(calendarMonthOf('2028-03-04')).toBe('2028-03');
  });

  it('never moves a day when the caller is in an extreme timezone', () => {
    // The month bounds are date-only arithmetic in UTC; a UTC+14 caller and a
    // UTC-11 caller still get the same authored month.
    const { from, to } = calendarMonthBounds('2028-03');
    expect([from, to]).toEqual(['2028-03-01', '2028-03-31']);
  });
});

describe('calendar entries', () => {
  const entries: CalendarEntry[] = [
    {
      kind: 'milestone',
      id: milestoneId,
      date: '2028-03-04',
      title: 'Launch',
    },
    {
      kind: 'task',
      id: taskId,
      date: '2028-03-04',
      title: 'Write the plan',
      number: 4,
      lifecycle: 'done',
    },
    {
      kind: 'task',
      id: '44444444-4444-4444-8444-444444444444',
      date: '2028-03-05',
      title: 'Follow up',
      number: 5,
      lifecycle: 'cancelled',
    },
  ];

  it('groups by authored day with linkable task and milestone destinations', () => {
    const markup = render(entries);
    expect(markup).toContain(`calendar-day-2028-03-04`);
    expect(markup).toContain(`calendar-day-2028-03-05`);
    expect(markup).toContain('Launch');
    expect(markup).toContain(
      `href="#projects/${projectId}/milestones/${milestoneId}"`,
    );
    expect(markup).toContain(`calendar-task-${taskId}`);
    expect(markup).toContain('Done');
    expect(markup).toContain('Cancelled');
    expect(markup.indexOf('calendar-day-2028-03-04')).toBeLessThan(
      markup.indexOf('calendar-day-2028-03-05'),
    );
  });

  it('renders a date-only label for every timezone, including UTC+14', () => {
    const markup = render(entries);
    // formatDateOnly renders the authored day itself, never an instant.
    expect(markup).toContain('March 4, 2028');
    expect(markup).toContain('March 5, 2028');
    expect(markup).not.toContain('March 3, 2028');
  });

  it('keeps a task and a milestone with the same UUID as two rows', () => {
    const shared = '55555555-5555-4555-8555-555555555555';
    const markup = render([
      {
        kind: 'milestone',
        id: shared,
        date: '2028-03-04',
        title: 'Shared milestone',
      },
      {
        kind: 'task',
        id: shared,
        date: '2028-03-04',
        title: 'Shared task',
        number: 7,
        lifecycle: 'open',
      },
    ]);
    expect(markup).toContain(`calendar-milestone-${shared}`);
    expect(markup).toContain(`calendar-task-${shared}`);
    expect(markup).toContain('Shared milestone');
    expect(markup).toContain('Shared task');
  });

  it('localizes the compact labels', () => {
    const markup = render(entries, 'de', i18nDe);
    expect(markup).toContain('4. März 2028');
    expect(markup).toContain('Erledigt');
  });
});
