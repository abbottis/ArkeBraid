import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  labelColorSchema,
  projectLabelCreateSchema,
  projectLabelListResponseSchema,
  projectLabelSchema,
  type LabelColor,
  type ProjectLabel,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

const colorKey: Record<LabelColor, string> = {
  slate: 'colorSlate',
  blue: 'colorBlue',
  teal: 'colorTeal',
  green: 'colorGreen',
  amber: 'colorAmber',
  orange: 'colorOrange',
  red: 'colorRed',
  purple: 'colorPurple',
};

export function ProjectLabelsSettings({
  api,
  projectId,
  archived,
}: {
  api: ApiClient;
  projectId: string;
  archived: boolean;
}) {
  const { t } = useTranslation('taskPlanning');
  const [labels, setLabels] = useState<ProjectLabel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<LabelColor>('slate');
  const [description, setDescription] = useState('');
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setError(null);
    setBusy(true);
    void (async () => {
      try {
        const response = await api.request(
          `/projects/${encodeURIComponent(projectId)}/labels`,
          projectLabelListResponseSchema,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setLabels(
          [...response.labels].sort((left, right) =>
            left.name.localeCompare(right.name),
          ),
        );
      } catch (failure) {
        if (aborted(failure) || controller.signal.aborted) return;
        setError(errorCode(failure));
      } finally {
        if (request.current === controller) {
          request.current = null;
          setBusy(false);
        }
      }
    })();
    return () => {
      controller.abort();
      if (request.current === controller) request.current = null;
    };
  }, [api, projectId]);

  async function remove(label: ProjectLabel) {
    if (request.current || archived) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        `/projects/${encodeURIComponent(projectId)}/labels/${encodeURIComponent(label.id)}`,
        projectLabelSchema,
        {
          method: 'DELETE',
          version: label.version,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          body: {},
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setLabels((current) =>
        current === null
          ? null
          : current.filter((item) => item.id !== label.id),
      );
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current || archived) return;
    const parsed = projectLabelCreateSchema.safeParse({
      name,
      color,
      description,
    });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const created = await api.request(
        `/projects/${encodeURIComponent(projectId)}/labels`,
        projectLabelSchema,
        {
          method: 'POST',
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          body: parsed.data,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setLabels((current) =>
        [...(current ?? []), created].sort((left, right) =>
          left.name.localeCompare(right.name),
        ),
      );
      setName('');
      setDescription('');
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section
      className="project-labels-settings"
      aria-labelledby="project-labels-title"
      data-testid="project-labels-settings"
    >
      <h3 id="project-labels-title">{t('manageLabels')}</h3>
      {error !== null && <ErrorNotice code={error} />}
      {labels !== null &&
        (labels.length === 0 ? (
          <p className="field-help">{t('noLabels')}</p>
        ) : (
          <div className="project-labels-list">
            {labels.map((label) => (
              <div
                key={label.id}
                className="project-label-row"
                data-testid={`project-label-${label.id}`}
              >
                <span className={`label-chip label-color-${label.color}`}>
                  {label.name}
                </span>
                {label.description !== '' && (
                  <span className="field-help">{label.description}</span>
                )}
                {!archived && (
                  <button
                    type="button"
                    className="text-button"
                    data-testid={`project-label-delete-${label.id}`}
                    disabled={busy}
                    onClick={() => void remove(label)}
                  >
                    {t('deleteLabel')}
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      {!archived && (
        <form
          data-testid="project-label-create-form"
          onSubmit={(event) => void submit(event)}
          noValidate
        >
          <div className="form-field">
            <label htmlFor="project-label-name">{t('labelName')}</label>
            <input
              id="project-label-name"
              data-testid="project-label-name"
              type="text"
              maxLength={40}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="project-label-color">{t('labelColor')}</label>
            <select
              id="project-label-color"
              data-testid="project-label-color"
              value={color}
              onChange={(event) => setColor(event.target.value as LabelColor)}
            >
              {labelColorSchema.options.map((option) => (
                <option key={option} value={option}>
                  {t(colorKey[option])}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="project-label-description">
              {t('labelDescription')}
            </label>
            <textarea
              id="project-label-description"
              data-testid="project-label-description"
              rows={2}
              maxLength={200}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <button
            type="submit"
            className="button button-primary"
            data-testid="project-label-submit"
            disabled={busy}
          >
            {t('addLabel')}
          </button>
        </form>
      )}
    </section>
  );
}
