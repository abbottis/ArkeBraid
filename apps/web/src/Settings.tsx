import { useTranslation } from 'react-i18next';
import { Check, Clock3, LoaderCircle, Palette } from 'lucide-react';
import { DisplayControls, ErrorNotice, Notice } from './components.js';
import type { ApiClient } from './api.js';
import { AccountSecurity } from './AccountSecurity.js';
import { NotificationPreferences } from './NotificationPreferences.js';
import { NotificationDeliveries } from './NotificationDeliveries.js';
import { Webhooks } from './Webhooks.js';
import { Agents } from './Agents.js';
import { WorkspaceUsers } from './WorkspaceUsers.js';
import type { PreferenceDraft, Preferences } from './preferences.js';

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
      <NotificationDeliveries api={api} />
    </>
  );
}
