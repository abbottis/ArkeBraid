import { useCallback, useEffect, useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  notificationDeliveryListResponseSchema,
  notificationDeliveryRetryResponseSchema,
  type NotificationDeliveryItem,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import './notifications.css';

const stateFilters = [
  'all',
  'pending',
  'processing',
  'sent',
  'failed',
  'dead_letter',
] as const;
type StateFilter = (typeof stateFilters)[number];

function isRetryable(state: NotificationDeliveryItem['state']): boolean {
  return state === 'failed' || state === 'dead_letter';
}

const deliveryStateLabels: Record<NotificationDeliveryItem['state'], string> = {
  pending: 'statePending',
  processing: 'stateProcessing',
  sent: 'stateSent',
  failed: 'stateFailed',
  dead_letter: 'stateDeadLetter',
};

export function NotificationDeliveries({ api }: { api: ApiClient }) {
  const { t, i18n } = useTranslation('notifications');
  const [deliveries, setDeliveries] = useState<
    NotificationDeliveryItem[] | null
  >(null);
  const [filter, setFilter] = useState<StateFilter>('all');
  // A single in-flight request per card prevents a stale list/filter response
  // from overwriting a newer retry result.
  const [busy, setBusy] = useState<'load' | string | null>('load');
  const [error, setError] = useState<string | null>(null);
  const [queuedId, setQueuedId] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(
    async (state: StateFilter) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setBusy('load');
      setError(null);
      setQueuedId(null);
      try {
        const query = new URLSearchParams({ limit: '100', state });
        const response = await api.request(
          `/notification-deliveries?${query.toString()}`,
          notificationDeliveryListResponseSchema,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setDeliveries(response.deliveries);
      } catch (failure) {
        if (!aborted(failure) && !controller.signal.aborted)
          setError(errorCode(failure));
      } finally {
        if (request.current === controller) {
          request.current = null;
          setBusy(null);
        }
      }
    },
    [api],
  );

  useEffect(() => {
    void load(filter);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [filter, load]);

  async function retry(deliveryId: string) {
    if (request.current || error !== null) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(deliveryId);
    setError(null);
    setQueuedId(null);
    try {
      // The state changes only after the server confirms the retry.
      const response = await api.request(
        `/notification-deliveries/${deliveryId}/retry`,
        notificationDeliveryRetryResponseSchema,
        { method: 'POST', csrf: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setDeliveries((current) => {
        const updated =
          current === null
            ? [response.delivery]
            : current.map((item) =>
                item.id === response.delivery.id ? response.delivery : item,
              );
        // A state-filtered view drops the obligation once its new state no
        // longer matches. The success notice below still confirms the retry.
        return updated.filter(
          (item) => filter === 'all' || item.state === filter,
        );
      });
      setQueuedId(deliveryId);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  function formatTime(value: string | null): string {
    if (value === null) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : new Intl.DateTimeFormat(i18n.resolvedLanguage ?? 'en', {
          dateStyle: 'short',
          timeStyle: 'short',
        }).format(date);
  }

  return (
    <section
      className="content-card settings-card notification-deliveries"
      data-testid="notification-deliveries"
      aria-labelledby="notification-deliveries-title"
    >
      <div className="settings-section-intro">
        <span className="section-icon">
          <ListChecks size={21} aria-hidden="true" />
        </span>
        <div>
          <h2 id="notification-deliveries-title">{t('deliveryTitle')}</h2>
          <p>{t('deliveryDescription')}</p>
        </div>
      </div>
      <p className="field-help" data-testid="delivery-privacy-note">
        {t('deliveryPrivacy')}
      </p>
      {error && (
        <ErrorNotice
          code={error}
          onRetry={() => void load(filter)}
          testId="delivery-retry"
        />
      )}
      {queuedId !== null && (
        <Notice tone="success" testId="delivery-queued">
          {t('retryQueued')}
        </Notice>
      )}
      <label className="field-label" htmlFor="delivery-filter">
        {t('filterLabel')}
      </label>
      <select
        id="delivery-filter"
        className="inbox-filter"
        data-testid="delivery-filter"
        value={filter}
        disabled={busy !== null}
        onChange={(event) =>
          setFilter(event.currentTarget.value as StateFilter)
        }
      >
        {stateFilters.map((state) => (
          <option key={state} value={state}>
            {t(state === 'all' ? 'stateAll' : deliveryStateLabels[state])}
          </option>
        ))}
      </select>
      {busy === 'load' && <Spinner />}
      {deliveries && deliveries.length === 0 && (
        <p className="field-help" data-testid="delivery-empty">
          {t('deliveryEmpty')}
        </p>
      )}
      {deliveries && deliveries.length > 0 && (
        <div className="delivery-table-wrap">
          <table className="delivery-table">
            <caption className="sr-only">{t('deliveryTitle')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('channel')}</th>
                <th scope="col">{t('state')}</th>
                <th scope="col">{t('locale')}</th>
                <th scope="col">{t('attempts')}</th>
                <th scope="col">{t('lastError')}</th>
                <th scope="col">{t('createdAt')}</th>
                <th scope="col">{t('lastAttemptAt')}</th>
                <th scope="col">{t('retryDelivery')}</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((delivery) => (
                <tr
                  key={delivery.id}
                  data-testid={`delivery-row-${delivery.id}`}
                >
                  <td>{t(delivery.channel)}</td>
                  <td>
                    <span
                      className={`delivery-state delivery-state-${delivery.state}`}
                      data-testid={`delivery-state-${delivery.id}`}
                    >
                      {t(deliveryStateLabels[delivery.state])}
                    </span>
                  </td>
                  <td data-testid={`delivery-locale-${delivery.id}`}>
                    {delivery.locale.toUpperCase()}
                  </td>
                  <td>{delivery.attempts}</td>
                  <td data-testid={`delivery-error-${delivery.id}`}>
                    {delivery.last_error_code ?? '—'}
                  </td>
                  <td>{formatTime(delivery.created_at)}</td>
                  <td>{formatTime(delivery.last_attempt_at)}</td>
                  <td>
                    {isRetryable(delivery.state) ? (
                      <button
                        type="button"
                        className="button button-secondary"
                        disabled={busy !== null || error !== null}
                        data-testid={`delivery-retry-${delivery.id}`}
                        onClick={() => void retry(delivery.id)}
                      >
                        {busy === delivery.id
                          ? t('retrying')
                          : t('retryDelivery')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="sr-only" role="status">
        {busy !== null && busy !== 'load'
          ? t('retrying')
          : queuedId !== null
            ? t('retryQueued')
            : null}
      </p>
    </section>
  );
}
