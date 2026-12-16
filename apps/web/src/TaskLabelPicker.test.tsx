import { createI18n } from '@arkebraid/i18n';
import type { TaskLabelSummary } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { TaskLabelChips, TaskLabelPicker } from './TaskLabelPicker.js';

const i18n = await createI18n('en');

const labels: TaskLabelSummary[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Bug',
    color: 'red',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Docs',
    color: 'blue',
  },
];

function renderChips(labels: readonly TaskLabelSummary[]) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskLabelChips labels={labels} />
    </I18nextProvider>,
  );
}

function renderPicker(overrides: {
  labels?: readonly TaskLabelSummary[];
  selectedIds?: readonly string[];
  disabled?: boolean;
  busy?: boolean;
  notice?: string | null;
  error?: string | null;
}) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskLabelPicker
        labels={overrides.labels ?? labels}
        selectedIds={overrides.selectedIds ?? []}
        disabled={overrides.disabled ?? false}
        busy={overrides.busy ?? false}
        notice={overrides.notice ?? null}
        error={overrides.error ?? null}
        onToggle={vi.fn()}
        onSave={vi.fn()}
      />
    </I18nextProvider>,
  );
}

describe('task label chips', () => {
  it('renders nothing without labels', () => {
    expect(renderChips([])).toBe('');
  });

  it('renders a colored chip per label', () => {
    const markup = renderChips(labels);
    expect(markup).toContain('label-color-red');
    expect(markup).toContain('label-color-blue');
    expect(markup).toContain(
      'task-label-chip-11111111-1111-4111-8111-111111111111',
    );
    expect(markup).toContain(
      'task-label-chip-22222222-2222-4222-8222-222222222222',
    );
  });
});

describe('task label picker', () => {
  it('shows an empty state when the project has no labels', () => {
    const markup = renderPicker({ labels: [] });
    expect(markup).toContain('No labels yet.');
    expect(markup).toContain('task-labels-empty');
  });

  it('reflects the selected labels in the checkbox state', () => {
    const markup = renderPicker({
      selectedIds: ['11111111-1111-4111-8111-111111111111'],
    });
    expect(markup).toContain('checked=""');
    expect(markup).toContain('task-labels-save');
  });

  it('disables inputs and save while disabled', () => {
    const markup = renderPicker({ disabled: true });
    expect(markup).toContain('disabled=""');
    expect(markup).toContain('task-labels-save');
  });

  it('renders notice and error feedback', () => {
    const markup = renderPicker({
      notice: 'Labels updated.',
      error: 'conflict_label_exists',
    });
    expect(markup).toContain('task-labels-notice');
    expect(markup).toContain('Labels updated.');
    expect(markup).toContain('role="alert"');
    expect(markup).toContain(
      'A label with this name already exists in the project.',
    );
  });
});
