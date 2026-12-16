import { createI18n } from '@arkebraid/i18n';
import type { TaskLabelSummary } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { TaskFiltersBar, type TaskFiltersBarProps } from './TaskFiltersBar.js';

const i18n = await createI18n('en');

const labels: TaskLabelSummary[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Bug',
    color: 'red',
  },
];

const defaults: TaskFiltersBarProps = {
  surface: 'list',
  boardSort: 'manual',
  lifecycle: '',
  assignee: '',
  trashed: false,
  mode: 'tree',
  labelId: '',
  triage: '',
  labels,
  onSurfaceChange: vi.fn(),
  onBoardSortChange: vi.fn(),
  onLifecycleChange: vi.fn(),
  onAssigneeChange: vi.fn(),
  onTrashedChange: vi.fn(),
  onModeChange: vi.fn(),
  onLabelChange: vi.fn(),
  onTriageChange: vi.fn(),
};

function render(overrides: Partial<TaskFiltersBarProps> = {}) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskFiltersBar {...defaults} {...overrides} />
    </I18nextProvider>,
  );
}

describe('task filters bar', () => {
  it('renders every list filter including label and triage options', () => {
    const markup = render();
    expect(markup).toContain('task-surface');
    expect(markup).toContain('task-lifecycle-filter');
    expect(markup).toContain('task-assignee-filter');
    expect(markup).toContain('task-trash-filter');
    expect(markup).toContain('task-list-mode');
    expect(markup).toContain('task-label-filter');
    expect(markup).toContain('task-triage-filter');
    expect(markup).toContain('value="ready_for_handoff"');
    expect(markup).toContain('value="waiting_clarification"');
    expect(markup).toContain('value="blocked"');
    expect(markup).not.toContain('kanban-sort');
  });

  it('renders board filters without the list-only lifecycle filter', () => {
    const markup = render({ surface: 'board' });
    expect(markup).toContain('kanban-sort');
    expect(markup).toContain('task-label-filter');
    expect(markup).toContain('task-triage-filter');
    expect(markup).not.toContain('task-lifecycle-filter');
    expect(markup).not.toContain('task-list-mode');
  });

  it('hides the label filter when no labels exist and none is selected', () => {
    const markup = render({ labels: [], labelId: '' });
    expect(markup).not.toContain('task-label-filter');
    expect(markup).toContain('task-triage-filter');
  });
});
