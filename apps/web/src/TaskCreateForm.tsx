import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LoaderCircle } from 'lucide-react';
import { taskSchema, type Task } from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';
import {
  createTaskPayload,
  emptyProjectDrafts,
  intentFor,
  useProjectDrafts,
  type DraftStore,
} from './drafts.js';

export function TaskCreateForm({
  api,
  projectId,
  actorId,
  draftStore,
  onCreated,
  onCancel,
}: {
  api: ApiClient;
  projectId: string;
  actorId: string;
  draftStore: DraftStore;
  onCreated: (task: Task, keptOpen: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('tasks');
  const projectDrafts =
    useProjectDrafts(draftStore)[projectId] ?? emptyProjectDrafts();
  const create = projectDrafts.create;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    let payload;
    try {
      payload = createTaskPayload(create, actorId, projectId);
    } catch {
      setValidation('titleRequired');
      return;
    }
    const intent = intentFor(projectDrafts.createIntent, payload);
    draftStore.setCreateIntent(projectId, intent);
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setValidation(null);
    try {
      const created = await api.request('/tasks', taskSchema, {
        method: 'POST',
        body: payload,
        csrf: true,
        idempotencyKey: intent.key,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      const keptOpen = draftStore.confirmCreate(projectId, intent, actorId);
      onCreated(created, keptOpen);
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      const code = errorCode(failure);
      if (code === 'validation_failed') setValidation('titleRequired');
      else setError(code);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="task-form"
      onSubmit={(event) => void submit(event)}
      noValidate
      data-testid="task-create-form"
    >
      <h3>{t('createTitle')}</h3>
      <p className="field-help">{t('createDescription')}</p>
      {error && <ErrorNotice code={error} testId="task-create-error" />}
      {validation && (
        <Notice
          tone="error"
          testId="task-create-validation"
          id="task-create-validation"
        >
          {t(validation)}
        </Notice>
      )}
      <div className="form-field">
        <label htmlFor="task-create-title">{t('taskTitle')}</label>
        <input
          id="task-create-title"
          data-testid="task-create-title"
          value={create.title}
          maxLength={200}
          required
          aria-invalid={validation !== null}
          aria-describedby={validation ? 'task-create-validation' : undefined}
          onChange={(event) =>
            draftStore.updateCreate(projectId, { title: event.target.value })
          }
        />
        <p className="field-help">{t('taskTitleHint')}</p>
      </div>
      <div className="form-field">
        <label htmlFor="task-create-description">{t('taskDescription')}</label>
        <textarea
          id="task-create-description"
          data-testid="task-create-description"
          value={create.description}
          maxLength={20_000}
          rows={4}
          onChange={(event) =>
            draftStore.updateCreate(projectId, {
              description: event.target.value,
            })
          }
        />
        <p className="field-help">{t('taskDescriptionHint')}</p>
      </div>
      <div className="form-field checkbox-field">
        <label htmlFor="task-create-assign">
          <input
            id="task-create-assign"
            data-testid="task-create-assign"
            type="checkbox"
            checked={create.assignToMe}
            onChange={(event) =>
              draftStore.updateCreate(projectId, {
                assignToMe: event.target.checked,
              })
            }
          />
          {t('assignToMe')}
        </label>
      </div>
      <div className="form-actions">
        <button
          type="submit"
          className="button button-primary"
          data-testid="task-create-submit"
          disabled={busy}
        >
          {busy ? (
            <LoaderCircle size={18} className="spin" aria-hidden="true" />
          ) : null}
          {t(busy ? 'creating' : 'create')}
        </button>
        <button
          type="button"
          className="button button-secondary"
          data-testid="task-create-cancel"
          onClick={onCancel}
          disabled={busy}
        >
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
