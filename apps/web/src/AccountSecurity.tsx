import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, ShieldCheck } from 'lucide-react';
import {
  mfaCodeRequestSchema,
  mfaConfirmResponseSchema,
  mfaDisableResponseSchema,
  mfaEnrollResponseSchema,
  mfaStatusResponseSchema,
  oidcUnlinkResponseSchema,
  type MfaStatusResponse,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';

/**
 * Account security panel: TOTP multi-factor authentication and an optional
 * single sign-on (OIDC) identity link. Recovery codes are disclosed exactly
 * once and kept only in component state, never in browser storage.
 */
export function AccountSecurity({
  api,
  initial,
}: {
  api: ApiClient;
  initial?: MfaStatusResponse;
}) {
  const { t } = useTranslation('workspace');
  const [status, setStatus] = useState<MfaStatusResponse | null>(
    initial ?? null,
  );
  const [enroll, setEnroll] = useState<{
    secret: string;
    otpauth_uri: string;
  } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const current = await api.request('/auth/mfa', mfaStatusResponseSchema, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(current);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [api]);

  useEffect(() => {
    if (initial !== undefined) return;
    void load();
    return () => request.current?.abort();
  }, [initial, load]);

  function run(controller: AbortController) {
    request.current = controller;
    setBusy(true);
    setError(null);
  }

  function settle(controller: AbortController) {
    if (request.current === controller) {
      request.current = null;
      setBusy(false);
    }
  }

  async function startSetup() {
    if (request.current) return;
    const controller = new AbortController();
    run(controller);
    setEnroll(null);
    setRecoveryCodes(null);
    setSetupCode('');
    try {
      const result = await api.request(
        '/auth/mfa/enroll',
        mfaEnrollResponseSchema,
        { method: 'POST', csrf: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setEnroll({
        secret: result.secret,
        otpauth_uri: result.otpauth_uri,
      });
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      settle(controller);
    }
  }

  async function confirmSetup() {
    if (request.current) return;
    const parsed = mfaCodeRequestSchema.safeParse({ code: setupCode });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const controller = new AbortController();
    run(controller);
    try {
      const result = await api.request(
        '/auth/mfa/confirm',
        mfaConfirmResponseSchema,
        {
          method: 'POST',
          body: { code: parsed.data.code },
          csrf: true,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setRecoveryCodes(result.recovery_codes);
      setEnroll(null);
      setSetupCode('');
      setStatus((current) =>
        current === null
          ? current
          : {
              ...current,
              enabled: true,
              verified_at: new Date().toISOString(),
              remaining_recovery_codes: result.recovery_codes.length,
            },
      );
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      settle(controller);
    }
  }

  async function disableMfa() {
    if (request.current) return;
    const parsed = mfaCodeRequestSchema.safeParse({ code: disableCode });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const controller = new AbortController();
    run(controller);
    try {
      await api.request('/auth/mfa/disable', mfaDisableResponseSchema, {
        method: 'POST',
        body: { code: parsed.data.code },
        csrf: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setDisableCode('');
      setRecoveryCodes(null);
      setStatus((current) =>
        current === null
          ? current
          : {
              ...current,
              enabled: false,
              verified_at: null,
              remaining_recovery_codes: 0,
            },
      );
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      settle(controller);
    }
  }

  async function unlinkOidc() {
    if (request.current) return;
    const controller = new AbortController();
    run(controller);
    try {
      await api.request('/auth/oidc/unlink', oidcUnlinkResponseSchema, {
        method: 'POST',
        csrf: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus((current) =>
        current === null ? current : { ...current, oidc_linked: false },
      );
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      settle(controller);
    }
  }

  return (
    <section
      className="content-card settings-card"
      aria-labelledby="account-security-title"
      data-testid="account-security"
    >
      <div className="settings-section-intro">
        <span className="section-icon" aria-hidden="true">
          <ShieldCheck size={22} strokeWidth={1.8} />
        </span>
        <div>
          <h2 id="account-security-title">{t('security.heading')}</h2>
        </div>
      </div>
      {error !== null && <ErrorNotice code={error} />}
      {status === null ? (
        <Spinner />
      ) : (
        <>
          <div className="security-block">
            <h3>{t('security.mfaHeading')}</h3>
            <p className="security-status">
              <span className="badge" data-testid="mfa-status">
                {t(
                  status.enabled
                    ? 'security.mfaEnabled'
                    : 'security.mfaDisabled',
                )}
              </span>
              {status.enabled && (
                <span
                  className="field-help"
                  data-testid="mfa-recovery-remaining"
                >
                  {t('security.recoveryRemaining', {
                    count: status.remaining_recovery_codes,
                  })}
                </span>
              )}
            </p>
            {status.enabled ? (
              <div className="form-field">
                <label htmlFor="mfa-disable-code">
                  {t('security.mfaCodeLabel')}
                </label>
                <input
                  id="mfa-disable-code"
                  data-testid="mfa-disable-code"
                  value={disableCode}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  spellCheck={false}
                  maxLength={32}
                  onChange={(event) => setDisableCode(event.target.value)}
                />
                <button
                  type="button"
                  className="button button-secondary"
                  data-testid="mfa-disable"
                  disabled={busy}
                  onClick={() => void disableMfa()}
                >
                  {t('security.mfaDisableButton')}
                </button>
              </div>
            ) : enroll === null ? (
              <button
                type="button"
                className="button button-primary"
                data-testid="mfa-enroll-start"
                disabled={busy}
                onClick={() => void startSetup()}
              >
                {t('security.mfaStartSetup')}
              </button>
            ) : (
              <div className="security-enroll">
                <p className="field-help">{t('security.mfaSecretLabel')}</p>
                <code
                  className="security-secret"
                  data-testid="mfa-enroll-secret"
                >
                  {enroll.secret}
                </code>
                <p className="field-help">{t('security.mfaUriLabel')}</p>
                <code className="security-uri" data-testid="mfa-enroll-uri">
                  {enroll.otpauth_uri}
                </code>
                <div className="form-field">
                  <label htmlFor="mfa-confirm-code">
                    {t('security.mfaCodeLabel')}
                  </label>
                  <input
                    id="mfa-confirm-code"
                    data-testid="mfa-confirm-code"
                    value={setupCode}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    spellCheck={false}
                    maxLength={32}
                    onChange={(event) => setSetupCode(event.target.value)}
                  />
                  <button
                    type="button"
                    className="button button-primary"
                    data-testid="mfa-confirm"
                    disabled={busy}
                    onClick={() => void confirmSetup()}
                  >
                    {t('security.mfaConfirmButton')}
                  </button>
                </div>
              </div>
            )}
            {recoveryCodes !== null && (
              <div
                className="security-recovery"
                data-testid="mfa-recovery-codes"
              >
                <h4>
                  <KeyRound size={16} aria-hidden="true" />
                  {t('security.recoveryHeading')}
                </h4>
                <p className="field-help">{t('security.recoveryHint')}</p>
                <ul className="security-recovery-list">
                  {recoveryCodes.map((code) => (
                    <li key={code}>
                      <code>{code}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="security-block">
            <h3>{t('security.oidcSignIn')}</h3>
            {status.oidc_linked ? (
              <>
                <p className="security-status">
                  <span className="status-pill" data-testid="oidc-status">
                    {t('security.oidcLinked')}
                  </span>
                </p>
                <button
                  type="button"
                  className="button button-secondary"
                  data-testid="oidc-unlink"
                  disabled={busy}
                  onClick={() => void unlinkOidc()}
                >
                  {t('security.oidcUnlink')}
                </button>
              </>
            ) : (
              <p className="field-help" data-testid="oidc-status">
                {t('security.oidcNotLinked')}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
