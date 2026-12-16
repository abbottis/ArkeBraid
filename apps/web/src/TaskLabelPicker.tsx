import { useTranslation } from 'react-i18next';
import type { TaskLabelSummary } from '@arkebraid/contracts';
import { ErrorNotice, Notice } from './components.js';

export function TaskLabelChips({
  labels,
}: {
  labels: readonly TaskLabelSummary[];
}) {
  if (labels.length === 0) return null;
  return (
    <span className="task-label-chips">
      {labels.map((label) => (
        <span
          key={label.id}
          className={`label-chip label-color-${label.color}`}
          data-testid={`task-label-chip-${label.id}`}
        >
          {label.name}
        </span>
      ))}
    </span>
  );
}

export function TaskLabelPicker({
  labels,
  selectedIds,
  disabled,
  busy,
  notice,
  error,
  onToggle,
  onSave,
}: {
  labels: readonly TaskLabelSummary[];
  selectedIds: readonly string[];
  disabled: boolean;
  busy: boolean;
  notice?: string | null;
  error?: string | null;
  onToggle: (labelId: string) => void;
  onSave: () => void;
}) {
  const { t } = useTranslation('taskPlanning');
  const selected = new Set(selectedIds);
  const locked = disabled || busy;
  return (
    <fieldset className="task-label-picker" disabled={locked}>
      <legend>{t('labels')}</legend>
      {error && <ErrorNotice code={error} testId="task-labels-error" />}
      {notice && (
        <Notice tone="success" testId="task-labels-notice">
          {notice}
        </Notice>
      )}
      {labels.length === 0 ? (
        <p className="field-help" data-testid="task-labels-empty">
          {t('noLabels')}
        </p>
      ) : (
        <div className="label-picker-list">
          {labels.map((label) => {
            const id = `task-label-${label.id}`;
            return (
              <label
                key={label.id}
                htmlFor={id}
                className={`label-chip label-color-${label.color}`}
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={selected.has(label.id)}
                  disabled={locked}
                  onChange={() => onToggle(label.id)}
                />
                {label.name}
              </label>
            );
          })}
        </div>
      )}
      <button
        type="button"
        className="button button-primary"
        data-testid="task-labels-save"
        disabled={locked || labels.length === 0}
        onClick={onSave}
      >
        {t('saveLabels')}
      </button>
    </fieldset>
  );
}
