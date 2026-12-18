import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import {
  projectListResponseSchema,
  webhookDeliveryListResponseSchema,
  webhookDeliveryRetryResponseSchema,
  webhookEndpointCreateSchema,
  webhookEndpointSchema,
  webhookEventTypeSchema,
  webhookListResponseSchema,
  webhookPingResponseSchema,
  webhookSecretResponseSchema,
  type WebhookDelivery,
  type WebhookEndpoint,
  type WebhookEventType,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';
import './notifications.css';

const selectableEvents = webhookEventTypeSchema.options.filter(
  (event) => event !== 'webhook.ping',
);

const deliveryStateLabels = {
  pending: 'statePending',
  processing: 'stateProcessing',
  sent: 'stateSent',
  failed: 'stateFailed',
  dead_letter: 'stateDeadLetter',
} as const;

const stateFilters = [
  'all',
  'pending',
  'processing',
  'sent',
  'failed',
  'dead_letter',
] as const;
type WebhookStateFilter = (typeof stateFilters)[number];

type ResponseSchema<T> = { parse(value: unknown): T };

function isRetryable(state: WebhookDelivery['state']): boolean {
  return state === 'failed' || state === 'dead_letter';
}

export function Webhooks({ api }: { api: ApiClient }) {
  const { t } = useTranslation(['notifications', 'common']);
  const [forbidden, setForbidden] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[] | null>(null);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>(
    [],
  );
  const [deliveries, setDeliveries] = useState<WebhookDelivery[] | null>(null);
  const [stateFilter, setStateFilter] = useState<WebhookStateFilter>('all');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [disclosure, setDisclosure] = useState<{
    secret: string;
    prefix: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [projectId, setProjectId] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<WebhookEventType[]>([
    'task.ready',
    'task.handed_off',
    'question.answered',
  ]);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const [webhookList, projectList, deliveryList] = await Promise.all([
        api.request('/webhooks', webhookListResponseSchema, {
          signal: controller.signal,
        }),
        api.request('/projects?limit=100', projectListResponseSchema, {
          signal: controller.signal,
        }),
        api.request(
          `/webhook-deliveries?limit=50&state=${stateFilter}`,
          webhookDeliveryListResponseSchema,
          { signal: controller.signal },
        ),
      ]);
      if (controller.signal.aborted) return;
      setConfigured(webhookList.configured);
      setEndpoints(webhookList.endpoints);
      setProjects(
        projectList.projects.map((project) => ({
          id: project.id,
          name: project.name,
        })),
      );
      setDeliveries(deliveryList.deliveries);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      if (failure instanceof ApiFailure && failure.status === 403) {
        setForbidden(true);
        return;
      }
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [api, stateFilter]);

  useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  async function send<T>(
    path: string,
    schema: ResponseSchema<T>,
    options: {
      method: 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      version?: number;
      idempotencyKey?: string;
    },
  ): Promise<T | null> {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await api.request(path, schema, {
        method: options.method,
        csrf: true,
        body: options.body,
        ...(options.version === undefined ? {} : { version: options.version }),
        ...(options.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: options.idempotencyKey }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      return result;
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return null;
      if (failure instanceof ApiFailure && failure.status === 403) {
        setForbidden(true);
        return null;
      }
      setError(errorCode(failure));
      return null;
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function toggleEvent(event: WebhookEventType) {
    setSelectedEvents((current) =>
      current.includes(event)
        ? current.filter((item) => item !== event)
        : [...current, event],
    );
  }

  async function toggle(endpoint: WebhookEndpoint) {
    if (busy || !configured) return;
    const updated = await send(
      `/webhooks/${endpoint.id}`,
      webhookEndpointSchema,
      {
        method: 'PATCH',
        version: endpoint.version,
        body: { enabled: !endpoint.enabled },
      },
    );
    if (updated === null) return;
    setEndpoints((current) =>
      current === null
        ? current
        : current.map((item) => (item.id === updated.id ? updated : item)),
    );
  }

  async function ping(endpoint: WebhookEndpoint) {
    if (busy || !configured) return;
    const response = await send(
      `/webhooks/${endpoint.id}/ping`,
      webhookPingResponseSchema,
      {
        method: 'POST',
        body: {},
        idempotencyKey: newIdempotencyKey(),
      },
    );
    if (response === null) return;
    setNotice('webhookPingQueued');
    void load();
  }

  async function rotate(endpoint: WebhookEndpoint) {
    if (busy || !configured) return;
    const response = await send(
      `/webhooks/${endpoint.id}/rotate-secret`,
      webhookSecretResponseSchema,
      {
        method: 'POST',
        version: endpoint.version,
        body: {},
        idempotencyKey: newIdempotencyKey(),
      },
    );
    if (response === null) return;
    setDisclosure({
      secret: response.secret,
      prefix: response.endpoint.secret_prefix,
    });
    setCopied(false);
    setEndpoints((current) =>
      current === null
        ? current
        : current.map((item) =>
            item.id === response.endpoint.id ? response.endpoint : item,
          ),
    );
  }

  async function remove(endpoint: WebhookEndpoint) {
    if (busy || !configured) return;
    const response = await send(
      `/webhooks/${endpoint.id}`,
      webhookEndpointSchema,
      {
        method: 'DELETE',
        version: endpoint.version,
        body: {},
        idempotencyKey: newIdempotencyKey(),
      },
    );
    if (response === null) return;
    void load();
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy || !configured) return;
    const parsed = webhookEndpointCreateSchema.safeParse({
      project_id: projectId === '' ? null : projectId,
      name,
      url,
      event_types: selectedEvents,
    });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const response = await send('/webhooks', webhookSecretResponseSchema, {
      method: 'POST',
      body: parsed.data,
      idempotencyKey: newIdempotencyKey(),
    });
    if (response === null) return;
    setDisclosure({
      secret: response.secret,
      prefix: response.endpoint.secret_prefix,
    });
    setCopied(false);
    setName('');
    setUrl('');
    void load();
  }

  async function retry(delivery: WebhookDelivery) {
    if (busy || !configured) return;
    const response = await send(
      `/webhook-deliveries/${delivery.id}/retry`,
      webhookDeliveryRetryResponseSchema,
      { method: 'POST', body: {} },
    );
    if (response === null) return;
    setDeliveries((current) => {
      const updated =
        current === null
          ? [response.delivery]
          : current.map((item) =>
              item.id === response.delivery.id ? response.delivery : item,
            );
      return updated.filter(
        (item) => stateFilter === 'all' || item.state === stateFilter,
      );
    });
  }

  async function copySecret() {
    if (disclosure === null) return;
    try {
      await navigator.clipboard?.writeText(disclosure.secret);
      setCopied(true);
    } catch {
      // Clipboard access can be denied; the secret stays visible for manual copy.
    }
  }

  if (forbidden) return null;

  return (
    <section
      className="content-card settings-card"
      aria-labelledby="webhooks-title"
      data-testid="webhooks-section"
    >
      <div className="settings-section-intro">
        <span className="section-icon">
          <Webhook size={21} aria-hidden="true" />
        </span>
        <div>
          <h2 id="webhooks-title">{t('webhooksTitle')}</h2>
          <p>{t('webhooksDescription')}</p>
        </div>
      </div>
      {busy && <Spinner />}
      {!configured && endpoints !== null && (
        <Notice tone="info" testId="webhooks-unconfigured">
          {t('webhooksNotConfigured')}
        </Notice>
      )}
      {error !== null && <ErrorNotice code={error} />}
      {notice !== null && (
        <Notice tone="info" testId="webhooks-notice">
          {t(notice)}
        </Notice>
      )}
      {disclosure !== null && (
        <Notice tone="info" testId="webhook-secret-disclosure">
          <p>{t('webhookSecretDisclosure')}</p>
          <code
            className="webhook-secret-value"
            data-testid="webhook-secret-value"
          >
            {disclosure.secret}
          </code>
          <div className="webhook-actions">
            <button
              type="button"
              className="button button-secondary"
              data-testid="webhook-secret-copy"
              onClick={() => void copySecret()}
            >
              {copied ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
              {copied ? t('webhookCopied') : t('webhookCopySecret')}
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-testid="webhook-secret-close"
              onClick={() => setDisclosure(null)}
            >
              {t('close', { ns: 'common' })}
            </button>
          </div>
        </Notice>
      )}
      {endpoints !== null && endpoints.length === 0 && (
        <p className="field-help" data-testid="webhook-empty">
          {t('webhookEmpty')}
        </p>
      )}
      {endpoints !== null && endpoints.length > 0 && (
        <ul className="webhook-list">
          {endpoints.map((endpoint) => {
            const scope =
              endpoint.project_id === null
                ? t('webhookScopeWorkspace')
                : (projects.find(
                    (project) => project.id === endpoint.project_id,
                  )?.name ?? endpoint.project_id);
            return (
              <li
                key={endpoint.id}
                className="webhook-item"
                data-testid={`webhook-item-${endpoint.id}`}
              >
                <h3>{endpoint.name}</h3>
                <p className="webhook-url">{endpoint.url}</p>
                <p className="field-help">
                  {t('webhookScope')}: {scope}
                </p>
                <p className="field-help">
                  {t('webhookEvents')}: {endpoint.event_types.join(', ')}
                </p>
                <p className="field-help" data-testid="webhook-secret-prefix">
                  {endpoint.secret_prefix}
                </p>
                <div className="webhook-actions">
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid={`webhook-toggle-${endpoint.id}`}
                    disabled={busy || !configured}
                    onClick={() => void toggle(endpoint)}
                  >
                    {endpoint.enabled
                      ? t('webhookDisable')
                      : t('webhookEnable')}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid={`webhook-ping-${endpoint.id}`}
                    disabled={busy || !configured}
                    onClick={() => void ping(endpoint)}
                  >
                    <Send size={16} aria-hidden="true" />
                    {t('webhookPing')}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid={`webhook-rotate-${endpoint.id}`}
                    disabled={busy || !configured}
                    onClick={() => void rotate(endpoint)}
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                    {t('webhookRotateSecret')}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid={`webhook-delete-${endpoint.id}`}
                    disabled={busy || !configured}
                    onClick={() => void remove(endpoint)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                    {t('webhookDelete')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <form
        data-testid="webhook-create-form"
        onSubmit={(event) => void create(event)}
        noValidate
      >
        <div className="form-field">
          <label className="field-label" htmlFor="webhook-name">
            {t('webhookName')}
          </label>
          <input
            id="webhook-name"
            data-testid="webhook-create-name"
            value={name}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="field-label" htmlFor="webhook-url">
            {t('webhookUrl')}
          </label>
          <input
            id="webhook-url"
            data-testid="webhook-create-url"
            type="url"
            inputMode="url"
            value={url}
            maxLength={2_048}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="field-label" htmlFor="webhook-scope">
            {t('webhookScope')}
          </label>
          <select
            id="webhook-scope"
            data-testid="webhook-create-scope"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">{t('webhookScopeWorkspace')}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="form-field">
          <legend className="field-label">{t('webhookEvents')}</legend>
          <div className="webhook-events-grid">
            {selectableEvents.map((event) => (
              <label key={event} className="webhook-event">
                <input
                  type="checkbox"
                  data-testid={`webhook-create-event-${event}`}
                  checked={selectedEvents.includes(event)}
                  onChange={() => toggleEvent(event)}
                />
                <span>{event}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <button
          type="submit"
          className="button button-primary"
          data-testid="webhook-create-submit"
          disabled={busy || !configured}
        >
          {t('webhookCreate')}
        </button>
      </form>
      <h3>{t('webhookDeliveriesTitle')}</h3>
      <label className="field-label" htmlFor="webhook-delivery-filter">
        {t('filterLabel')}
      </label>
      <select
        id="webhook-delivery-filter"
        className="inbox-filter"
        data-testid="webhook-delivery-filter"
        value={stateFilter}
        disabled={busy}
        onChange={(event) =>
          setStateFilter(event.currentTarget.value as WebhookStateFilter)
        }
      >
        {stateFilters.map((state) => (
          <option key={state} value={state}>
            {t(state === 'all' ? 'stateAll' : deliveryStateLabels[state])}
          </option>
        ))}
      </select>
      {deliveries !== null && deliveries.length === 0 && (
        <p className="field-help" data-testid="webhook-delivery-empty">
          {t('webhookDeliveryEmpty')}
        </p>
      )}
      {deliveries !== null && deliveries.length > 0 && (
        <div className="delivery-table-wrap">
          <table className="delivery-table">
            <caption className="sr-only">{t('webhookDeliveriesTitle')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('webhookEvents')}</th>
                <th scope="col">{t('state')}</th>
                <th scope="col">{t('attempts')}</th>
                <th scope="col">{t('webhookHttpStatus')}</th>
                <th scope="col">{t('lastError')}</th>
                <th scope="col">{t('lastAttemptAt')}</th>
                <th scope="col">{t('retryDelivery')}</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((delivery) => (
                <tr
                  key={delivery.id}
                  data-testid={`webhook-delivery-row-${delivery.id}`}
                >
                  <td>{delivery.event_type}</td>
                  <td>
                    <span
                      className={`delivery-state delivery-state-${delivery.state}`}
                      data-testid={`webhook-delivery-state-${delivery.id}`}
                    >
                      {t(deliveryStateLabels[delivery.state])}
                    </span>
                  </td>
                  <td>{delivery.attempts}</td>
                  <td>{delivery.last_http_status ?? '—'}</td>
                  <td data-testid={`webhook-delivery-error-${delivery.id}`}>
                    {delivery.last_error_code ?? '—'}
                    {delivery.last_error_message === null
                      ? ''
                      : ` — ${delivery.last_error_message}`}
                  </td>
                  <td>
                    {delivery.last_attempt_at === null
                      ? '—'
                      : new Date(delivery.last_attempt_at).toLocaleString()}
                  </td>
                  <td>
                    {isRetryable(delivery.state) ? (
                      <button
                        type="button"
                        className="button button-secondary"
                        data-testid={`webhook-delivery-retry-${delivery.id}`}
                        disabled={busy || !configured}
                        onClick={() => void retry(delivery)}
                      >
                        {t('retryDelivery')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
