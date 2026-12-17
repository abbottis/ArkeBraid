import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  acceptInviteResponseSchema,
  passwordSchema,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';

export function AcceptInvite({
  api,
  token,
  onDone,
}: {
  api: ApiClient;
  token: string;
  onDone: () => void;
}) {
  const { t } = useTranslation('workspace');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (password !== confirm) {
      setLocalError('mismatch');
      return;
    }
    if (!passwordSchema.safeParse(password).success) {
      setApiError('validation_failed');
      return;
    }
    setBusy(true);
    setLocalError(null);
    setApiError(null);
    try {
      await api.request('/auth/accept-invite', acceptInviteResponseSchema, {
        method: 'POST',
        body: {
          token,
          password,
          ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
        },
        csrf: true,
        ignoreUnauthorized: true,
      });
      setDone(true);
    } catch (failure) {
      if (!aborted(failure)) setApiError(errorCode(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-layout" id="main-content">
      <section className="login-main">
        <div className="login-card">
          <h1 id="page-title">{t('users.acceptInviteTitle')}</h1>
          <p className="page-description">{t('users.acceptInviteSubtitle')}</p>
          {done ? (
            <>
              <Notice tone="success" testId="accept-invite-success">
                {t('users.acceptInviteSuccess')}
              </Notice>
              <button
                className="button button-primary"
                type="button"
                data-testid="accept-invite-login"
                onClick={onDone}
              >
                {t('users.acceptInviteBackToLogin')}
              </button>
            </>
          ) : (
            <>
              {localError === 'mismatch' && (
                <Notice testId="accept-invite-mismatch">
                  {t('users.acceptInviteMismatch')}
                </Notice>
              )}
              {apiError && (
                <ErrorNotice code={apiError} id="accept-invite-error" />
              )}
              <form onSubmit={(event) => void submit(event)} noValidate>
                <div className="form-field">
                  <label htmlFor="accept-invite-display-name">
                    {t('users.displayNameLabel')}
                  </label>
                  <input
                    id="accept-invite-display-name"
                    data-testid="accept-invite-display-name"
                    type="text"
                    autoComplete="name"
                    maxLength={128}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="accept-invite-password">
                    {t('users.acceptInvitePassword')}
                  </label>
                  <input
                    id="accept-invite-password"
                    data-testid="accept-invite-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    aria-invalid={apiError === 'validation_failed'}
                    aria-describedby={
                      apiError ? 'accept-invite-error' : undefined
                    }
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="accept-invite-confirm">
                    {t('users.acceptInviteConfirm')}
                  </label>
                  <input
                    id="accept-invite-confirm"
                    data-testid="accept-invite-confirm"
                    type="password"
                    autoComplete="new-password"
                    required
                    maxLength={128}
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                  />
                </div>
                <button
                  className="button button-primary"
                  type="submit"
                  data-testid="accept-invite-submit"
                  disabled={busy}
                >
                  {t('users.acceptInviteSubmit')}
                </button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
