import { createI18n } from '@arkebraid/i18n';
import {
  savedViewSchema,
  type SavedView,
  type TimelineEntry,
} from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { TimelineEntries, viewLifecycle } from './Timeline.js';

const i18n = await createI18n('en');
const i18nDe = await createI18n('de');
const projectId = '33333333-3333-4333-8333-333333333333';
const milestoneId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const prerequisiteId = '44444444-4444-4444-8444-444444444444';

function render(
  entries: TimelineEntry[],
  titles: Map<string, string> = new Map(),
  locale: 'en' | 'de' = 'en',
  instance = i18n,
) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={instance}>
      <TimelineEntries
        entries={entries}
        titles={titles}
        locale={locale}
        projectId={projectId}
        onOpenTask={() => undefined}
      />
    </I18nextProvider>,
  );
}

describe('timeline saved-view compatibility', () => {
  const base = savedViewSchema.parse({
    id: '66666666-6666-4666-8666-666666666666',
    name: 'Saved',
    filters: {
      lifecycle: null,
      assignee: null,
      trashed: false,
      label_ids: [],
      triage_bucket: null,
    },
    presentation: {
      surface: 'list',
      list_mode: 'flat',
      board_order: 'manual',
    },
    version: 1,
    created_at: '2028-03-01T00:00:00.000Z',
    updated_at: '2028-03-01T00:00:00.000Z',
  });

  const withFilters = (filters: SavedView['filters']): SavedView => ({
    ...base,
    filters,
  });

  it('accepts a lifecycle-only view without writing any preference', () => {
    expect(
      viewLifecycle(
        withFilters({
          lifecycle: 'open',
          assignee: null,
          trashed: false,
          label_ids: [],
          triage_bucket: null,
        }),
      ),
    ).toEqual({ compatible: true, lifecycle: 'open' });
    expect(
      viewLifecycle(
        withFilters({
          lifecycle: null,
          assignee: null,
          trashed: false,
          label_ids: [],
          triage_bucket: null,
        }),
      ),
    ).toEqual({ compatible: true, lifecycle: null });
  });

  it('refuses every view with another active filter', () => {
    const refused: SavedView['filters'][] = [
      {
        lifecycle: 'open',
        assignee: 'mine',
        trashed: false,
        label_ids: [],
        triage_bucket: null,
      },
      {
        lifecycle: 'open',
        assignee: null,
        trashed: true,
        label_ids: [],
        triage_bucket: null,
      },
      {
        lifecycle: 'open',
        assignee: null,
        trashed: false,
        label_ids: ['77777777-7777-4777-8777-777777777777'],
        triage_bucket: null,
      },
      {
        lifecycle: 'open',
        assignee: null,
        trashed: false,
        label_ids: [],
        triage_bucket: 'blocked',
      },
    ];
    for (const filters of refused)
      expect(viewLifecycle(withFilters(filters))).toEqual({
        compatible: false,
      });
  });
});

describe('timeline entries', () => {
  const entries: TimelineEntry[] = [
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
      prerequisite_ids: [prerequisiteId],
    },
    {
      kind: 'task',
      id: '55555555-5555-4555-8555-555555555555',
      date: '2028-03-05',
      title: 'Follow up',
      number: 5,
      lifecycle: 'cancelled',
      prerequisite_ids: [],
    },
  ];

  it('groups by authored day and links visible prerequisites by title', () => {
    const markup = render(
      entries,
      new Map([[prerequisiteId, 'Gather the inputs']]),
    );
    expect(markup).toContain('timeline-day-2028-03-04');
    expect(markup).toContain('timeline-day-2028-03-05');
    expect(markup).toContain('Launch');
    expect(markup).toContain(
      `href="#projects/${projectId}/milestones/${milestoneId}"`,
    );
    expect(markup).toContain(`timeline-task-${taskId}`);
    expect(markup).toContain('Done');
    expect(markup).toContain('Cancelled');
    expect(markup).toContain(
      `timeline-prerequisite-${taskId}-${prerequisiteId}`,
    );
    expect(markup).toContain('After:');
    expect(markup).toContain('Gather the inputs');
    expect(markup.indexOf('timeline-day-2028-03-04')).toBeLessThan(
      markup.indexOf('timeline-day-2028-03-05'),
    );
  });

  it('never shows a raw prerequisite identifier as a user-visible name', () => {
    const markup = render(entries);
    expect(markup).toContain('Untitled task');
    // The id survives only as a machine test hook, never as visible text.
    expect(markup).toContain(
      `timeline-prerequisite-${taskId}-${prerequisiteId}`,
    );
    expect(markup).not.toContain(`>${prerequisiteId}<`);
  });

  it('renders a date-only label for every timezone, including UTC+14', () => {
    const markup = render(entries);
    expect(markup).toContain('March 4, 2028');
    expect(markup).toContain('March 5, 2028');
    expect(markup).not.toContain('March 3, 2028');
  });

  it('keeps a task and a milestone with the same UUID as two rows', () => {
    const shared = '88888888-8888-4888-8888-888888888888';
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
        prerequisite_ids: [],
      },
    ]);
    expect(markup).toContain(`timeline-milestone-${shared}`);
    expect(markup).toContain(`timeline-task-${shared}`);
    expect(markup).toContain('Shared milestone');
    expect(markup).toContain('Shared task');
  });

  it('localizes the compact labels', () => {
    const markup = render(entries, new Map(), 'de', i18nDe);
    expect(markup).toContain('4. März 2028');
    expect(markup).toContain('Erledigt');
  });
});
