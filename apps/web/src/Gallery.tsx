import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { i18n as I18nInstance } from 'i18next';
import { AlertTriangle, Check, FolderOpen, LoaderCircle } from 'lucide-react';
import {
  Brand,
  DisplayControls,
  ErrorNotice,
  Notice,
  Spinner,
} from './components.js';
import type { ApiClient } from './api.js';
import { QuickSwitcher } from './QuickSwitcher.js';
import {
  applyDisplay,
  readDisplayPreferences,
  type PreferenceDraft,
} from './preferences.js';
import './gallery.css';
import './styles.css';

type RetryPhase = 'idle' | 'retrying' | 'queued';
type ConflictOutcome = 'none' | 'resolved' | 'kept';

// Fixed fixture values keep every gallery run deterministic. No workspace
// record is read, written or requested.
const fixture = {
  taskNumber: 7,
  taskVersion: 3,
  deliveryId: 'gallery-fixture-delivery',
  channel: 'telegram',
} as const;

// Long enough for the automated check to observe the busy state
// deterministically; short enough to keep the focused run quick.
const retryDelayMs = 2000;

// Synthetic search payload for the switcher fixture. It exercises the same
// /search reader as the product and never touches a workspace.
const quickProject = '11111111-1111-4111-8111-111111111111';
const quickSearchResults = {
  items: [
    {
      kind: 'project',
      id: quickProject,
      project_id: quickProject,
      project_title: 'Fixture project',
      title: 'Fixture project',
    },
    {
      kind: 'task',
      id: '22222222-2222-4222-8222-222222222222',
      project_id: quickProject,
      project_title: 'Fixture project',
      title: 'Fixture task',
    },
    {
      kind: 'question',
      id: '33333333-3333-4333-8333-333333333333',
      project_id: quickProject,
      project_title: 'Fixture project',
      title: 'Fixture question',
    },
    {
      kind: 'idea',
      id: '44444444-4444-4444-8444-444444444444',
      project_id: quickProject,
      project_title: 'Fixture project',
      title: 'Fixture idea',
    },
  ],
  returned: 4,
  next_cursor: null,
} as const;

export function Gallery({ i18n }: { i18n: I18nInstance }) {
  const { t } = useTranslation([
    'gallery',
    'common',
    'projects',
    'settings',
    'tasks',
    'notifications',
  ]);
  const [draft, setDraft] = useState<PreferenceDraft>(readDisplayPreferences);
  const [retryPhase, setRetryPhase] = useState<RetryPhase>('idle');
  const [conflictOutcome, setConflictOutcome] =
    useState<ConflictOutcome>('none');
  const [announcement, setAnnouncement] = useState('');
  const [quickRequests, setQuickRequests] = useState<string[]>([]);
  const [quickOutcome, setQuickOutcome] = useState('');
  const retryTimer = useRef<number | undefined>(undefined);
  const quickApi = useMemo(
    () =>
      ({
        request: async (path: string) => {
          setQuickRequests((previous) => [...previous, path]);
          if (path.includes('q=zzz'))
            return { items: [], returned: 0, next_cursor: null };
          return quickSearchResults;
        },
      }) as unknown as ApiClient,
    [],
  );

  useEffect(
    () => () => {
      window.clearTimeout(retryTimer.current);
    },
    [],
  );

  const handleDraftChange = useCallback(
    (patch: Partial<PreferenceDraft>) => {
      setDraft((previous) => {
        const next = { ...previous, ...patch };
        applyDisplay(next);
        return next;
      });
      void i18n.changeLanguage(patch.locale ?? draft.locale);
    },
    [draft.locale, i18n],
  );

  const runRetry = useCallback(() => {
    window.clearTimeout(retryTimer.current);
    setRetryPhase('retrying');
    setAnnouncement(t('retrying', { ns: 'notifications' }));
    retryTimer.current = window.setTimeout(() => {
      setRetryPhase('queued');
      setAnnouncement(t('retryQueued', { ns: 'notifications' }));
    }, retryDelayMs);
  }, [t]);

  const resolveConflict = useCallback(
    (outcome: 'resolved' | 'kept') => {
      setConflictOutcome(outcome);
      setAnnouncement(
        outcome === 'resolved' ? t('conflictResolved') : t('conflictKept'),
      );
    },
    [t],
  );

  const retryStateText = (() => {
    if (retryPhase === 'queued')
      return t('statePending', { ns: 'notifications' });
    if (retryPhase === 'retrying')
      return t('retrying', { ns: 'notifications' });
    return t('stateFailed', { ns: 'notifications' });
  })();

  return (
    <div className="gallery-shell">
      <a className="skip-link" href="#gallery-main">
        {t('skipToContent', { ns: 'common' })}
      </a>
      <header className="gallery-topbar">
        <Brand compact />
        <DisplayControls draft={draft} onChange={handleDraftChange} compact />
      </header>
      <main id="gallery-main" className="gallery-main" tabIndex={-1}>
        <div className="gallery-heading">
          <h1>{t('title')}</h1>
          <p>{t('subtitle')}</p>
          <p className="gallery-fixture-note">{t('fixtureNote')}</p>
        </div>
        <p className="sr-only" role="status" data-testid="gallery-live">
          {announcement}
        </p>
        <div className="gallery-grid">
          <section
            className="content-card gallery-panel"
            data-testid="gallery-loading"
            aria-labelledby="gallery-loading-heading"
          >
            <h2 id="gallery-loading-heading">{t('loading')}</h2>
            <div className="content-loading" aria-busy="true">
              <Spinner />
            </div>
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-empty"
            aria-labelledby="gallery-empty-heading"
          >
            <h2 id="gallery-empty-heading">{t('empty')}</h2>
            <div
              className="empty-state gallery-empty"
              data-testid="gallery-empty-state"
            >
              <span className="empty-icon">
                <FolderOpen size={31} aria-hidden="true" />
              </span>
              <p
                className="gallery-empty-title"
                data-testid="gallery-empty-title"
              >
                {t('emptyTitle', { ns: 'projects' })}
              </p>
              <p className="gallery-empty-copy">
                {t('emptyDescription', { ns: 'projects' })}
              </p>
            </div>
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-error"
            aria-labelledby="gallery-error-heading"
          >
            <h2 id="gallery-error-heading">{t('error')}</h2>
            <ErrorNotice
              code="network_error"
              onRetry={() => setAnnouncement(t('retry', { ns: 'common' }))}
              testId="gallery-error-retry"
            />
            <ErrorNotice code="service_unavailable" />
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-conflict"
            aria-labelledby="gallery-conflict-heading"
          >
            <h2 id="gallery-conflict-heading">{t('conflict')}</h2>
            <p className="gallery-meta" data-testid="gallery-conflict-meta">
              {`Task #${fixture.taskNumber} · v${fixture.taskVersion} → v${
                fixture.taskVersion + 1
              }`}
            </p>
            {conflictOutcome === 'none' ? (
              <Notice tone="error" testId="gallery-conflict-notice">
                <strong>{t('conflictTitle', { ns: 'tasks' })}</strong>
                <p>{t('conflictDescription', { ns: 'tasks' })}</p>
                <div className="notice-actions">
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => resolveConflict('resolved')}
                    data-testid="gallery-conflict-use-latest"
                  >
                    {t('useLatest', { ns: 'tasks' })}
                  </button>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => resolveConflict('kept')}
                    data-testid="gallery-conflict-keep-editing"
                  >
                    {t('keepEditing', { ns: 'tasks' })}
                  </button>
                </div>
              </Notice>
            ) : (
              <Notice
                tone={conflictOutcome === 'resolved' ? 'success' : 'info'}
                testId="gallery-conflict-outcome"
              >
                {conflictOutcome === 'resolved'
                  ? t('conflictResolved')
                  : t('conflictKept')}
              </Notice>
            )}
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-retry"
            aria-labelledby="gallery-retry-heading"
          >
            <h2 id="gallery-retry-heading">{t('retry')}</h2>
            <div className="gallery-retry-row">
              <span
                className={`gallery-retry-state gallery-retry-state-${retryPhase}`}
                data-testid="gallery-retry-state"
              >
                {retryPhase === 'queued' ? (
                  <Check size={16} aria-hidden="true" />
                ) : retryPhase === 'retrying' ? (
                  <LoaderCircle className="spin" size={16} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={16} aria-hidden="true" />
                )}
                {retryStateText}
              </span>
              <button
                className="text-button"
                type="button"
                onClick={runRetry}
                disabled={retryPhase === 'retrying'}
                data-testid="gallery-retry-action"
              >
                {retryPhase === 'queued'
                  ? t('retryAgain')
                  : retryPhase === 'retrying'
                    ? t('retrying', { ns: 'notifications' })
                    : t('retryDelivery', { ns: 'notifications' })}
              </button>
            </div>
            <p className="gallery-meta" data-testid="gallery-retry-meta">
              {`Delivery ${fixture.deliveryId} · ${fixture.channel}`}
            </p>
            {retryPhase === 'queued' && (
              <Notice tone="success" testId="gallery-retry-success">
                {t('retryQueued', { ns: 'notifications' })}
              </Notice>
            )}
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-success"
            aria-labelledby="gallery-success-heading"
          >
            <h2 id="gallery-success-heading">{t('success')}</h2>
            <div
              className="save-status"
              aria-live="polite"
              data-testid="gallery-save-status"
            >
              <span className="saved-label">
                <Check size={16} aria-hidden="true" />
                {t('saved', { ns: 'settings' })}
              </span>
            </div>
            <Notice tone="success" testId="gallery-success-notice">
              {t('taskCreated', { ns: 'tasks' })}
            </Notice>
          </section>

          <section
            className="content-card gallery-panel"
            data-testid="gallery-quick-switcher"
            aria-labelledby="gallery-quick-switcher-heading"
          >
            <h2 id="gallery-quick-switcher-heading">{t('quickSwitcher')}</h2>
            <textarea
              className="gallery-draft"
              data-testid="gallery-quick-draft"
              defaultValue="Fixture draft that must survive the switcher."
              aria-label={t('quickSwitcherDraft')}
            />
            <QuickSwitcher
              api={quickApi}
              projectId={quickProject}
              onTaskOpen={(projectId, taskId) =>
                setQuickOutcome(`task:${projectId}:${taskId}`)
              }
              onNavigate={(hash) => setQuickOutcome(`nav:${hash}`)}
              onNewTask={(projectId) => setQuickOutcome(`new:${projectId}`)}
            />
            <p
              className="gallery-meta"
              data-testid="gallery-quick-outcome"
              role="status"
            >
              {quickOutcome}
            </p>
            <p className="sr-only" data-testid="gallery-quick-requests">
              {quickRequests.join('\n')}
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
