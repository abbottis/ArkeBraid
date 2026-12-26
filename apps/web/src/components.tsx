import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  Globe,
  LoaderCircle,
  Lock,
  Monitor,
  ShieldCheck,
} from 'lucide-react';
import {
  loginRequestSchema,
  supportedLocales,
  supportedThemes,
} from '@arkebraid/contracts';
import { ApiFailure, aborted } from './api.js';
import { BrandLockup, BrandMark } from './brand.js';
import type { PreferenceDraft } from './preferences.js';

const errorCodes = new Set([
  'validation_failed',
  'unauthenticated',
  'forbidden',
  'not_found',
  'notification_binding_unavailable',
  'webhook_not_configured',
  'rate_limited',
  'internal_error',
  'service_unavailable',
  'conflict_stale_version',
  'project_archived',
  'project_paused',
  'conflict_existing_claim',
  'conflict_foreign_claim',
  'claim_required',
  'claim_invalid_generation',
  'idempotency_conflict',
  'task_trashed',
  'idea_trashed',
  'conflict_idea_converted',
  'blocked_prerequisite',
  'blocked_manual',
  'not_ready_for_handoff',
  'conflict_dependency_cycle',
  'conflict_dependency_exists',
  'conflict_cross_project_dependency',
  'conflict_label_exists',
  'conflict_link_exists',
  'review_required',
  'review_not_pending',
  'review_not_required',
  'review_stale_criterion',
  'task_grouping',
  'conflict_open_children',
  'conflict_hierarchy',
  'invalid_transition',
  'network_error',
  'invalid_timezone',
]);

export function errorCode(error: unknown): string {
  return error instanceof ApiFailure && errorCodes.has(error.code)
    ? error.code
    : 'internal_error';
}

export function Brand({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation('common');
  if (compact) {
    return (
      <div className="brand brand-compact">
        <span className="brand-symbol" aria-hidden="true">
          <BrandMark />
        </span>
        <strong>ArkeBraid</strong>
      </div>
    );
  }
  return (
    <div className="brand">
      <span className="brand-symbol">
        <BrandLockup />
      </span>
      <small>{t('workspace')}</small>
    </div>
  );
}

export function Spinner() {
  const { t } = useTranslation('common');
  return (
    <span className="loading-line" role="status">
      <LoaderCircle className="spin" size={19} aria-hidden="true" />
      {t('loading')}
    </span>
  );
}

export function Notice({
  children,
  tone = 'error',
  testId,
  id,
}: {
  children: ReactNode;
  tone?: 'error' | 'info' | 'success';
  testId?: string;
  id?: string | undefined;
}) {
  return (
    <div
      className={`notice notice-${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
      data-testid={testId}
      id={id}
    >
      <AlertCircle size={19} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function ErrorNotice({
  code,
  onRetry,
  testId,
  id,
}: {
  code: string;
  onRetry?: () => void;
  testId?: string;
  id?: string;
}) {
  const { t } = useTranslation(['errors', 'common']);
  return (
    <Notice id={id}>
      <p>{t(errorCodes.has(code) ? code : 'internal_error')}</p>
      {onRetry && (
        <button
          className="text-button"
          type="button"
          onClick={onRetry}
          data-testid={testId}
        >
          {t('retry', { ns: 'common' })}
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      )}
    </Notice>
  );
}

const languageKey = {
  en: 'languageEnglish',
  de: 'languageGerman',
  es: 'languageSpanish',
  fr: 'languageFrench',
} as const;
const themeKey = {
  system: 'themeSystem',
  light: 'themeLight',
  dark: 'themeDark',
} as const;

export function DisplayControls({
  draft,
  onChange,
  compact = false,
  settings = false,
}: {
  draft: PreferenceDraft;
  onChange: (patch: Partial<PreferenceDraft>) => void;
  compact?: boolean;
  settings?: boolean;
}) {
  const { t } = useTranslation(['common', 'settings']);
  return (
    <div
      className={`display-controls ${compact ? 'display-controls-compact' : ''}`}
    >
      <div className="control-field">
        <label htmlFor="locale-select" className={compact ? 'sr-only' : ''}>
          {t(settings ? 'languageLabel' : 'language', {
            ns: settings ? 'settings' : 'common',
          })}
        </label>
        <div className="select-wrap">
          <Globe size={17} aria-hidden="true" />
          <select
            id="locale-select"
            data-testid="locale-select"
            value={draft.locale}
            onChange={(event) =>
              onChange({
                locale: event.target.value as PreferenceDraft['locale'],
              })
            }
          >
            {supportedLocales.map((locale) => (
              <option key={locale} value={locale}>
                {t(languageKey[locale])}
              </option>
            ))}
          </select>
        </div>
        {settings && (
          <p className="field-help">
            {t('languageDescription', { ns: 'settings' })}
          </p>
        )}
      </div>
      <div className="control-field">
        <label htmlFor="theme-select" className={compact ? 'sr-only' : ''}>
          {t(settings ? 'themeLabel' : 'theme', {
            ns: settings ? 'settings' : 'common',
          })}
        </label>
        <div className="select-wrap">
          <Monitor size={17} aria-hidden="true" />
          <select
            id="theme-select"
            data-testid="theme-select"
            value={draft.theme}
            onChange={(event) =>
              onChange({
                theme: event.target.value as PreferenceDraft['theme'],
              })
            }
          >
            {supportedThemes.map((theme) => (
              <option key={theme} value={theme}>
                {t(themeKey[theme])}
              </option>
            ))}
          </select>
        </div>
        {settings && (
          <p className="field-help">
            {t('themeDescription', { ns: 'settings' })}
          </p>
        )}
      </div>
    </div>
  );
}

export function Login({
  draft,
  onDisplay,
  onLogin,
  expired,
  mfaChallenge = false,
  onMfaVerify,
  oidcEnabled = false,
  onOidcStart,
}: {
  draft: PreferenceDraft;
  onDisplay: (patch: Partial<PreferenceDraft>) => void;
  onLogin: (login: string, password: string) => Promise<void>;
  expired: boolean;
  mfaChallenge?: boolean;
  onMfaVerify?: (code: string) => Promise<void>;
  oidcEnabled?: boolean;
  onOidcStart?: () => Promise<void>;
}) {
  const { t } = useTranslation(['auth', 'common', 'workspace']);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const parsed = loginRequestSchema.safeParse({ login, password });
    if (!parsed.success) {
      setError('validation_failed');
      if (parsed.error.issues.some((issue) => issue.path[0] === 'login'))
        input.current?.focus();
      else document.getElementById('login-password')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onLogin(parsed.data.login, parsed.data.password);
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      setBusy(false);
    }
  }
  async function verifyMfa(event: FormEvent) {
    event.preventDefault();
    if (busy || onMfaVerify === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onMfaVerify(mfaCode);
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      setBusy(false);
    }
  }
  async function startOidc() {
    if (busy || onOidcStart === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onOidcStart();
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-layout" id="main-content">
      <section className="login-story" aria-label="ArkeBraid">
        <Brand />
        <div className="story-copy">
          <p>{t('subtitle')}</p>
        </div>
        <div className="security-note">
          <ShieldCheck size={20} aria-hidden="true" />
          <span>{t('secureNote')}</span>
        </div>
      </section>
      <section className="login-main">
        <div className="login-mobile-brand">
          <Brand compact />
        </div>
        <div className="login-card">
          <div className="eyebrow">
            <Lock size={14} aria-hidden="true" />
            {t('workspace', { ns: 'common' })}
          </div>
          <h1 id="page-title">{t('title')}</h1>
          <p className="page-description">{t('loginHint')}</p>
          {expired && <Notice tone="info">{t('sessionExpired')}</Notice>}
          {error && <ErrorNotice code={error} id="login-error" />}
          {mfaChallenge ? (
            <form onSubmit={(event) => void verifyMfa(event)} noValidate>
              <h2 className="login-challenge-title">
                {t('security.mfaChallengeTitle', { ns: 'workspace' })}
              </h2>
              <p className="page-description">
                {t('security.mfaChallengeSubtitle', { ns: 'workspace' })}
              </p>
              <div className="form-field">
                <label htmlFor="login-mfa-code">
                  {t('security.mfaCodeLabel', { ns: 'workspace' })}
                </label>
                <input
                  id="login-mfa-code"
                  data-testid="login-mfa-code"
                  name="mfa-code"
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  inputMode="numeric"
                  spellCheck={false}
                  required
                  maxLength={32}
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value)}
                  aria-invalid={error === 'validation_failed'}
                  aria-describedby={error ? 'login-error' : undefined}
                />
              </div>
              <button
                type="submit"
                className="button button-primary login-submit"
                data-testid="login-mfa-submit"
                disabled={busy}
              >
                {busy ? (
                  <LoaderCircle size={18} className="spin" aria-hidden="true" />
                ) : null}
                {t('security.mfaVerifySubmit', { ns: 'workspace' })}
                {!busy && <ArrowRight size={18} aria-hidden="true" />}
              </button>
            </form>
          ) : (
            <>
              <form onSubmit={(event) => void submit(event)} noValidate>
                <div className="form-field">
                  <label htmlFor="login-username">{t('login')}</label>
                  <input
                    ref={input}
                    id="login-username"
                    data-testid="login-username"
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    maxLength={128}
                    value={login}
                    onChange={(event) => setLogin(event.target.value)}
                    aria-invalid={error === 'validation_failed'}
                    aria-describedby={error ? 'login-error' : undefined}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="login-password">{t('password')}</label>
                  <div className="password-wrap">
                    <input
                      id="login-password"
                      data-testid="login-password"
                      name="password"
                      type={visible ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      maxLength={512}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      aria-invalid={error === 'validation_failed'}
                      aria-describedby={error ? 'login-error' : undefined}
                    />
                    <button
                      type="button"
                      className="icon-button reveal-password"
                      aria-label={t(visible ? 'hidePassword' : 'showPassword')}
                      aria-pressed={visible}
                      onClick={() => setVisible((value) => !value)}
                    >
                      {visible ? (
                        <EyeOff size={19} aria-hidden="true" />
                      ) : (
                        <Eye size={19} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  className="button button-primary login-submit"
                  data-testid="login-submit"
                  disabled={busy}
                >
                  {busy ? (
                    <LoaderCircle
                      size={18}
                      className="spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  {t(busy ? 'submitting' : 'submit')}
                  {!busy && <ArrowRight size={18} aria-hidden="true" />}
                </button>
              </form>
              {oidcEnabled && onOidcStart && (
                <button
                  type="button"
                  className="button button-secondary login-oidc"
                  data-testid="login-oidc-start"
                  disabled={busy}
                  onClick={() => void startOidc()}
                >
                  {t('security.oidcSignIn', { ns: 'workspace' })}
                </button>
              )}
            </>
          )}
          <div className="login-display">
            <DisplayControls draft={draft} onChange={onDisplay} />
          </div>
        </div>
        <p className="login-mobile-security">
          <ShieldCheck size={16} aria-hidden="true" />
          {t('secureNote')}
        </p>
      </section>
    </main>
  );
}
