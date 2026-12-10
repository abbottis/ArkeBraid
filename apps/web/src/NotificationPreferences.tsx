import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Check, Minus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  notificationPreferenceResponseSchema,
  notificationPreferencesResponseSchema,
  type NotificationChannel,
} from '@arkebraid/contracts';
import { aborted, ApiFailure, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import './notifications.css';

type Preferences = ReturnType<
  typeof notificationPreferencesResponseSchema.parse
>['channels'];
const channelNames = ['email', 'telegram'] as const;
const preferencePath = '/notification-preferences';

function readPreferences(api: ApiClient, signal: AbortSignal) {
  return api.request(preferencePath, notificationPreferencesResponseSchema, {
    signal,
  });
}

export function NotificationPreferences({ api }: { api: ApiClient }) {
  const { t } = useTranslation('notifications');
  const [channels, setChannels] = useState<Preferences | null>(null);
  const [busy, setBusy] = useState<'load' | NotificationChannel | null>('load');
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
      const response = await readPreferences(api, controller.signal);
      if (!controller.signal.aborted) setChannels(response.channels);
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

  async function toggle(channel: NotificationChannel) {
    if (!channels || request.current || error) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(channel);
    setConflict(false);
    setSaved(false);
    try {
      const before = channels[channel];
      const response = await api.request(
        `${preferencePath}/${channel}`,
        notificationPreferenceResponseSchema,
        {
          method: 'PATCH',
          body: { enabled: !before.enabled },
          version: before.version,
          csrf: true,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setChannels({ ...channels, [response.channel]: response.preference });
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
        const latest = await readPreferences(api, controller.signal);
        if (!controller.signal.aborted) setChannels(latest.channels);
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
      className="content-card settings-card notification-preferences"
      data-testid="notification-preferences"
      aria-labelledby="notification-preferences-title"
    >
      <div className="settings-section-intro">
        <span className="section-icon">
          <Bell size={21} aria-hidden="true" />
        </span>
        <div>
          <h2 id="notification-preferences-title">{t('settingsTitle')}</h2>
          <p>{t('settingsDescription')}</p>
        </div>
      </div>
      {conflict && (
        <Notice tone="info" testId="notification-preferences-conflict">
          {t('settingsConflict')}
        </Notice>
      )}
      {error && (
        <ErrorNotice
          code={error}
          onRetry={() => void load()}
          testId="notification-preferences-retry"
        />
      )}
      {busy === 'load' && <Spinner />}
      {channels && (
        <ul className="notification-channels" role="list">
          {channelNames.map((channel) => {
            const details = channels[channel];
            return (
              <li key={channel} className="notification-channel">
                <div>
                  <h3>{t(channel)}</h3>
                  <p
                    id={`notification-${channel}-availability`}
                    className="field-help"
                    data-testid={`notification-${channel}-availability`}
                  >
                    {t(details.verified ? 'verified' : 'unverified')}
                  </p>
                </div>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={busy !== null || error !== null}
                  aria-describedby={`notification-${channel}-availability`}
                  aria-pressed={details.enabled}
                  data-testid={`notification-${channel}-toggle`}
                  onClick={() => void toggle(channel)}
                >
                  {details.enabled ? (
                    <Check size={17} aria-hidden="true" />
                  ) : (
                    <Minus size={17} aria-hidden="true" />
                  )}
                  {t(`allow_${channel}`)}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="sr-only" role="status">
        {busy && busy !== 'load' ? t('saving') : saved ? t('saved') : null}
      </p>
    </section>
  );
}
