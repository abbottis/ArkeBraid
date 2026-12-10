import { useTranslation } from 'react-i18next';
import { Notice } from './components.js';
import type { ProjectViewSaveState } from './projectViewPreferences.js';

export function ProjectViewSaveNotice({
  state,
  onRetry,
  onUseSaved,
}: {
  state: ProjectViewSaveState;
  onRetry: () => void;
  onUseSaved: () => void;
}) {
  const { t } = useTranslation('viewPreferences');
  const conflict = state.status === 'conflict';
  const failed =
    state.status === 'save-failed' || state.status === 'load-failed';
  return (
    <>
      {state.limitReached && (
        <Notice tone="info" testId="project-view-preferences-limit">
          {t('expansionLimit')}
        </Notice>
      )}
      {(conflict || failed) && (
        <Notice
          tone={conflict ? 'info' : 'error'}
          testId={
            conflict
              ? 'project-view-preferences-conflict'
              : 'project-view-preferences-error'
          }
        >
          <p>
            {t(
              conflict
                ? 'conflict'
                : state.status === 'load-failed'
                  ? 'loadFailed'
                  : 'saveFailed',
            )}
          </p>
          <div className="notice-actions">
            <button
              className="button button-primary"
              type="button"
              data-testid="project-view-preferences-retry"
              onClick={onRetry}
            >
              {t(state.status === 'load-failed' ? 'reload' : 'retry')}
            </button>
            {conflict && (
              <button
                className="button button-secondary"
                type="button"
                data-testid="project-view-preferences-use-saved"
                onClick={onUseSaved}
              >
                {t('useSaved')}
              </button>
            )}
          </div>
        </Notice>
      )}
      <div role="status">
        {state.status === 'saving' ? (
          <p
            className="field-help"
            data-testid="project-view-preferences-pending"
          >
            {t('saving')}
          </p>
        ) : state.status === 'saved' ? (
          <p
            className="field-help"
            data-testid="project-view-preferences-saved"
          >
            {t('saved')}
          </p>
        ) : null}
      </div>
    </>
  );
}
