import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bell,
  Check,
  Clock3,
  LoaderCircle,
  Minus,
  Palette,
} from 'lucide-react';
import {
  reminderPreferencesResponseSchema,
  type ReminderKind,
  type ReminderPreferences as ReminderPreferenceFlags,
  type ReminderPreferencesPatch,
} from '@arkebraid/contracts';
import {
  DisplayControls,
  ErrorNotice,
  Notice,
  Spinner,
  errorCode,
} from './components.js';
import { aborted, ApiFailure, type ApiClient } from './api.js';
import { AccountSecurity } from './AccountSecurity.js';
import { NotificationPreferences } from './NotificationPreferences.js';
import { NotificationDeliveries } from './NotificationDeliveries.js';
import { Webhooks } from './Webhooks.js';
import { Agents } from './Agents.js';
import { WorkspaceUsers } from './WorkspaceUsers.js';
import type { PreferenceDraft, Preferences } from './preferences.js';

const reminderKinds = [
  'due_tasks',
  'unanswered_questions',
  'review_pending',
  'stale_progress',
] as const satisfies readonly ReminderKind[];
const reminderPath = '/reminder-preferences';

function reminderPatch(
  kind: ReminderKind,
  value: boolean,
): ReminderPreferencesPatch {
  switch (kind) {
    case 'due_tasks':
      return { due_tasks: value };
    case 'unanswered_questions':
      return { unanswered_questions: value };
    case 'review_pending':
      return { review_pending: value };
    case 'stale_progress':
      return { stale_progress: value };
  }
}

function ReminderPreferences({ api }: { api: ApiClient }) {
  const { t } = useTranslation('notifications');
  const [reminders, setReminders] = useState<ReminderPreferenceFlags | null>(
    null,
  );
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState<'load' | ReminderKind | null>('load');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy('load');
    setError(null);
    setSaved(false);
    try {
      const response = await api.request(
        reminderPath,
        reminderPreferencesResponseSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setReminders(response.reminders);
      setVersion(response.version);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }, [api]);

  useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  async function toggle(kind: ReminderKind) {
    if (!reminders || request.current || error) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(kind);
    setConflict(false);
    setSaved(false);
    try {
      const response = await api.request(
        reminderPath,
        reminderPreferencesResponseSchema,
        {
          method: 'PATCH',
          body: reminderPatch(kind, !reminders[kind]),
          version,
          csrf: true,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setReminders(response.reminders);
      setVersion(response.version);
      setSaved(true);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      if (
        !(failure instanceof ApiFailure) ||
        failure.code !== 'conflict_stale_version'
      ) {
        setError(errorCode(failure));
        return;
      }
      setConflict(true);
      try {
        const latest = await api.request(
          reminderPath,
          reminderPreferencesResponseSchema,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setReminders(latest.reminders);
          setVersion(latest.version);
        }
      } catch (refreshFailure) {
        if (!aborted(refreshFailure) && !controller.signal.aborted)
          setError(errorCode(refreshFailure));
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <section
      className="content-card settings-card notification-preferences reminder-preferences"
      data-testid="reminder-preferences"
      aria-labelledby="reminder-preferences-title"
    >
      <div className="settings-section-intro">
        <span className="section-icon">
          <Bell size={21} aria-hidden="true" />
        </span>
        <div>
          <h2 id="reminder-preferences-title">{t('reminderSettingsTitle')}</h2>
          <p>{t('reminderSettingsDescription')}</p>
        </div>
      </div>
      {conflict && (
        <Notice tone="info" testId="reminder-preferences-conflict">
          {t('reminderConflict')}
        </Notice>
      )}
      {error && (
        <ErrorNotice
          code={error}
          onRetry={() => void load()}
          testId="reminder-preferences-retry"
        />
      )}
      {busy === 'load' && <Spinner />}
      {reminders && (
        <ul className="notification-channels" role="list">
          {reminderKinds.map((kind) => {
            const helpId = `reminder-${kind}-help`;
            return (
              <li key={kind} className="notification-channel">
                <div>
                  <h3>{t(`reminder_${kind}`)}</h3>
                  <p id={helpId} className="field-help">
                    {t(`reminder_${kind}_help`)}
                  </p>
                </div>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={busy !== null || error !== null}
                  aria-describedby={helpId}
                  aria-pressed={reminders[kind]}
                  aria-label={t('reminderAllowNamed', {
                    category: t(`reminder_${kind}`),
                  })}
                  data-testid={`reminder-${kind}-toggle`}
                  onClick={() => void toggle(kind)}
                >
                  {reminders[kind] ? (
                    <Check size={17} aria-hidden="true" />
                  ) : (
                    <Minus size={17} aria-hidden="true" />
                  )}
                  {t(`reminder_${kind}`)}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="sr-only" role="status">
        {busy && busy !== 'load'
          ? t('reminderSaving')
          : saved
            ? t('reminderSaved')
            : null}
      </p>
    </section>
  );
}

export function Settings({
  api,
  workspaceRole = 'owner',
  draft,
  saved,
  onChange,
  onSave,
  onUseSaved,
  busy,
  dirty,
  conflict,
  error,
  success,
}: {
  api: ApiClient;
  workspaceRole?: 'owner' | 'member';
  draft: PreferenceDraft;
  saved: Preferences;
  onChange: (patch: Partial<PreferenceDraft>) => void;
  onSave: () => void;
  onUseSaved: () => void;
  busy: boolean;
  dirty: boolean;
  conflict: boolean;
  error: string | null;
  success: boolean;
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      <div className="page-heading">
        <div>
          <h1 id="page-title" tabIndex={-1}>
            {t('title')}
          </h1>
          <p className="page-description">{t('subtitle')}</p>
        </div>
      </div>
      <form
        className="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSave();
        }}
        noValidate
      >
        {conflict && (
          <Notice tone="info" testId="preferences-conflict">
            <strong>{t('conflictTitle')}</strong>
            <p>{t('conflictDescription')}</p>
            <div className="notice-actions">
              <button
                className="button button-primary"
                type="button"
                data-testid="preferences-retry"
                onClick={onSave}
                disabled={busy}
              >
                {t('retrySave')}
              </button>
              <button
                className="button button-secondary"
                type="button"
                data-testid="preferences-use-saved"
                onClick={onUseSaved}
                disabled={busy}
              >
                {t('useSaved')}
              </button>
            </div>
          </Notice>
        )}
        {error && <ErrorNotice code={error} id="settings-error" />}
        {saved.timezone_fallback && (
          <Notice tone="info">{t('timeZoneFallback')}</Notice>
        )}
        <section className="content-card settings-card">
          <div className="settings-section-intro">
            <span className="section-icon">
              <Palette size={21} aria-hidden="true" />
            </span>
            <div>
              <h2>{t('appearanceTitle')}</h2>
              <p>{t('appearanceDescription')}</p>
            </div>
          </div>
          <DisplayControls draft={draft} onChange={onChange} settings />
        </section>
        <section className="content-card settings-card">
          <div className="settings-section-intro">
            <span className="section-icon">
              <Clock3 size={21} aria-hidden="true" />
            </span>
            <div>
              <h2>{t('timeZoneTitle')}</h2>
              <p>{t('timeZoneDescription')}</p>
            </div>
          </div>
          <div className="form-field timezone-field">
            <label htmlFor="timezone-input">{t('timeZoneLabel')}</label>
            <input
              id="timezone-input"
              data-testid="timezone-input"
              name="timezone"
              value={draft.timezone}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={
                error === 'invalid_timezone'
                  ? 'timezone-help settings-error'
                  : 'timezone-help'
              }
              aria-invalid={error === 'invalid_timezone'}
              onChange={(event) => onChange({ timezone: event.target.value })}
            />
            <p id="timezone-help" className="field-help">
              {t('timeZoneHint')}
            </p>
          </div>
        </section>
        <div className="settings-actions">
          <div className="save-status" aria-live="polite">
            {dirty ? (
              <span className="unsaved-label">{t('unsaved')}</span>
            ) : success ? (
              <span className="saved-label" data-testid="preferences-saved">
                <Check size={17} aria-hidden="true" />
                {t('saved')}
              </span>
            ) : null}
          </div>
          <button
            className="button button-primary"
            type="submit"
            data-testid="settings-save"
            disabled={busy || !dirty || conflict}
          >
            {busy && (
              <LoaderCircle className="spin" size={18} aria-hidden="true" />
            )}
            {t(busy ? 'saving' : 'save')}
          </button>
        </div>
      </form>
      <AccountSecurity api={api} />
      {workspaceRole === 'owner' && (
        <>
          <WorkspaceUsers api={api} />
          <Agents api={api} locale={draft.locale} timezone={draft.timezone} />
          <Webhooks api={api} />
        </>
      )}
      <NotificationPreferences api={api} />
      <ReminderPreferences api={api} />
      <NotificationDeliveries api={api} />
    </>
  );
}
