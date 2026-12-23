import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  decisionCreateSchema,
  decisionLinkInputSchema,
  decisionListResponseSchema,
  decisionWriteResponseSchema,
  projectSchema,
  type Decision,
  type DecisionState,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Spinner, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

interface DecisionScope {
  api: ApiClient;
  projectId: string;
  actorId: string;
  actorKind: 'human' | 'agent';
  projectStatus: ReturnType<typeof projectSchema.parse>['status'];
  draft: PreferenceDraft;
}

type DecisionFilter = 'all' | DecisionState;

const readDecisions: ReadPage<Decision> = async (api, path, signal) => {
  const result = await api.request(path, decisionListResponseSchema, {
    signal,
  });
  return { items: result.decisions, nextCursor: result.next_cursor };
};

const stateKeys = {
  proposed: 'stateProposed',
  accepted: 'stateAccepted',
  rejected: 'stateRejected',
  superseded: 'stateSuperseded',
} as const;

function originSummary(decision: Decision, t: (key: string) => string): string {
  if (decision.origin.origin_kind === 'prose') return t('sourceProse');
  if (decision.origin.origin_kind === 'question')
    return `${t('sourceQuestion')} · ${decision.origin.origin_question_id ?? ''}`;
  return `${t('sourceAnswer')} · ${decision.origin.origin_question_id ?? ''} #${decision.origin.origin_answer_revision ?? ''}`;
}

function taskLinkLabel(projectId: string, taskId: string): string {
  return `#projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`;
}

interface DecisionFormProps {
  api: ApiClient;
  projectId: string;
  actorId: string;
  decision?: Decision | undefined;
  onDone: (decision: Decision) => void;
  onCancel: () => void;
}

function DecisionForm({
  api,
  projectId,
  actorId,
  decision,
  onDone,
  onCancel,
}: DecisionFormProps) {
  const { t } = useTranslation('decisions');
  const [title, setTitle] = useState(decision?.title ?? '');
  const [body, setBody] = useState(decision?.body ?? '');
  const [originKind, setOriginKind] = useState<'prose' | 'question' | 'answer'>(
    decision?.origin.origin_kind === 'prose'
      ? 'prose'
      : decision?.origin.origin_kind === 'question'
        ? 'question'
        : decision?.origin.origin_kind === 'answer'
          ? 'answer'
          : 'prose',
  );
  const [originQuestionId, setOriginQuestionId] = useState(
    decision?.origin.origin_question_id ?? '',
  );
  const [originAnswerRevision, setOriginAnswerRevision] = useState(
    decision?.origin.origin_answer_revision === null ||
      decision?.origin.origin_answer_revision === undefined
      ? ''
      : String(decision.origin.origin_answer_revision),
  );
  const [links, setLinks] = useState<string[]>(
    decision?.links.map((link) => link.task_id) ?? [],
  );
  const [linkDraft, setLinkDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    const origin =
      originKind === 'prose'
        ? { origin_kind: 'prose' as const }
        : originKind === 'question'
          ? {
              origin_kind: 'question' as const,
              origin_question_id: originQuestionId,
            }
          : {
              origin_kind: 'answer' as const,
              origin_question_id: originQuestionId,
              origin_answer_revision: Number(originAnswerRevision),
            };
    try {
      const parsed = decisionCreateSchema.safeParse({
        title,
        body,
        origin,
        links: links.map((task_id) => ({ task_id })),
      });
      if (!parsed.success) {
        setFailure('validation_failed');
        return;
      }
      const result = decision
        ? await api.request(
            `/projects/${projectId}/decisions/${decision.id}`,
            decisionWriteResponseSchema,
            {
              method: 'PATCH',
              csrf: true,
              body: parsed.data,
              version: decision.version,
              idempotencyKey: newIdempotencyKey(),
              signal: controller.signal,
            },
          )
        : await api.request(
            `/projects/${projectId}/decisions`,
            decisionWriteResponseSchema,
            {
              method: 'POST',
              csrf: true,
              body: parsed.data,
              idempotencyKey: newIdempotencyKey(),
              signal: controller.signal,
            },
          );
      if (controller.signal.aborted) return;
      onDone(result.decision);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      setFailure(
        error instanceof ApiFailure ? errorCode(error) : 'network_error',
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <form className="task-edit-form" onSubmit={submit}>
      <label className="field">
        <span>{t('decisionTitle')}</span>
        <input
          data-testid="decision-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={400}
          required
        />
      </label>
      <label className="field">
        <span>{t('decisionBody')}</span>
        <textarea
          data-testid="decision-body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={6}
        />
      </label>
      <label className="field">
        <span>{t('decisionSource')}</span>
        <select
          data-testid="decision-source"
          value={originKind}
          onChange={(event) =>
            setOriginKind(event.target.value as 'prose' | 'question' | 'answer')
          }
        >
          <option value="prose">{t('sourceProse')}</option>
          <option value="question">{t('sourceQuestion')}</option>
          <option value="answer">{t('sourceAnswer')}</option>
        </select>
      </label>
      {originKind !== 'prose' && (
        <label className="field">
          <span>{t('sourceQuestionLabel')}</span>
          <input
            data-testid="decisions-question"
            value={originQuestionId}
            onChange={(event) => setOriginQuestionId(event.target.value)}
            placeholder="00000000-0000-4000-8000-000000000000"
          />
        </label>
      )}
      {originKind === 'answer' && (
        <label className="field">
          <span>{t('sourceAnswerRevision')}</span>
          <input
            data-testid="decision-answer-revision"
            value={originAnswerRevision}
            onChange={(event) => setOriginAnswerRevision(event.target.value)}
            inputMode="numeric"
          />
        </label>
      )}
      <fieldset className="field">
        <legend>{t('linkTasks')}</legend>
        <p className="task-subtitle">{t('linkTasksHint')}</p>
        <ul className="task-list" role="list" data-testid="decision-link-tasks">
          {links.map((taskId) => (
            <li key={taskId}>
              <a href={taskLinkLabel(projectId, taskId)}>{taskId}</a>
              <button
                type="button"
                className="button button-secondary"
                onClick={() =>
                  setLinks((current) => current.filter((id) => id !== taskId))
                }
              >
                {t('removeTaskLink')}
              </button>
            </li>
          ))}
        </ul>
        <div className="inline-fields">
          <input
            data-testid="decision-link-input"
            value={linkDraft}
            onChange={(event) => setLinkDraft(event.target.value)}
            placeholder="00000000-0000-4000-8000-000000000000"
          />
          <button
            type="button"
            className="button button-secondary"
            onClick={() => {
              const value = linkDraft.trim();
              if (value === '') return;
              const parsed = decisionLinkInputSchema.safeParse({
                task_id: value,
              });
              if (!parsed.success) {
                setFailure('validation_failed');
                return;
              }
              setFailure(null);
              setLinks((current) =>
                current.includes(parsed.data.task_id)
                  ? current
                  : [...current, parsed.data.task_id],
              );
              setLinkDraft('');
            }}
          >
            {t('addTaskLink')}
          </button>
        </div>
      </fieldset>
      {failure !== null && (
        <ErrorNotice code={failure} onRetry={() => setFailure(null)} />
      )}
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          onClick={onCancel}
        >
          {t('close')}
        </button>
        <button className="button" type="submit" disabled={busy}>
          {busy
            ? t('loading')
            : decision
              ? t('saveDecision')
              : t('submitDecision')}
        </button>
      </div>
      <span className="visually-hidden" aria-live="polite">
        {actorId}
      </span>
    </form>
  );
}

function BindingActions({
  api,
  projectId,
  decision,
  onDone,
  onCancel,
  mode,
}: {
  api: ApiClient;
  projectId: string;
  decision: Decision;
  onDone: (decision: Decision) => void;
  onCancel: () => void;
  mode: 'accept' | 'reject' | 'supersede';
}) {
  const { t } = useTranslation('decisions');
  const [reason, setReason] = useState('');
  const [title, setTitle] = useState(decision.title);
  const [body, setBody] = useState(decision.body);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const result =
        mode === 'supersede'
          ? await api.request(
              `/projects/${projectId}/decisions/${decision.id}/supersede`,
              decisionWriteResponseSchema,
              {
                method: 'POST',
                csrf: true,
                body: { title, body, reason },
                version: decision.version,
                idempotencyKey: newIdempotencyKey(),
                signal: controller.signal,
              },
            )
          : await api.request(
              `/projects/${projectId}/decisions/${decision.id}/${mode}`,
              decisionWriteResponseSchema,
              {
                method: 'POST',
                csrf: true,
                body: { reason },
                version: decision.version,
                idempotencyKey: newIdempotencyKey(),
                signal: controller.signal,
              },
            );
      if (controller.signal.aborted) return;
      onDone(result.decision);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      setFailure(
        error instanceof ApiFailure ? errorCode(error) : 'network_error',
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <form className="task-edit-form" onSubmit={submit}>
      {mode === 'supersede' && (
        <>
          <label className="field">
            <span>{t('decisionTitle')}</span>
            <input
              data-testid="decision-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={400}
              required
            />
          </label>
          <label className="field">
            <span>{t('decisionBody')}</span>
            <textarea
              data-testid="decision-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={6}
            />
          </label>
        </>
      )}
      <label className="field">
        <span>{t('reasonLabel')}</span>
        <textarea
          data-testid="decision-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          maxLength={1000}
          required
        />
      </label>
      {failure !== null && (
        <ErrorNotice code={failure} onRetry={() => setFailure(null)} />
      )}
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          onClick={onCancel}
        >
          {t('close')}
        </button>
        <button className="button" type="submit" disabled={busy}>
          {busy
            ? t('loading')
            : mode === 'accept'
              ? t('acceptDecision')
              : mode === 'reject'
                ? t('rejectDecision')
                : t('supersedeDecision')}
        </button>
      </div>
    </form>
  );
}

export function DecisionsSection({
  api,
  projectId,
  actorId,
  actorKind,
  projectStatus,
  draft,
}: DecisionScope) {
  const { t } = useTranslation('decisions');
  const [filter, setFilter] = useState<DecisionFilter>('all');
  const [form, setForm] = useState<
    | { kind: 'create' }
    | { kind: 'edit'; decision: Decision }
    | { kind: 'accept'; decision: Decision }
    | { kind: 'reject'; decision: Decision }
    | { kind: 'supersede'; decision: Decision }
    | null
  >(null);
  const collection = useCollection<Decision>(
    api,
    `/projects/${projectId}/decisions${filter === 'all' ? '' : `?state=${filter}`}`,
    readDecisions,
    { limit: 10, refreshWhenVisible: true },
  );
  const writable = projectStatus !== 'archived';
  const bindingAllowed = actorKind === 'human' && writable;

  return (
    <section className="task-section" aria-labelledby={undefined}>
      <div className="section-heading">
        <h2>{t('title')}</h2>
        <button
          className="button button-secondary"
          type="button"
          data-testid="decision-new"
          disabled={!writable}
          onClick={() => setForm({ kind: 'create' })}
        >
          {t('newDecision')}
        </button>
      </div>
      <p className="task-subtitle">{t('subtitle')}</p>
      <div className="inline-fields">
        <label className="field">
          <span>{t('filterLabel')}</span>
          <select
            data-testid="decisions-filter-state"
            value={filter}
            onChange={(event) =>
              setFilter(event.target.value as DecisionFilter)
            }
          >
            <option value="all">{t('filterAll')}</option>
            <option value="proposed">{t('filterProposed')}</option>
            <option value="accepted">{t('filterAccepted')}</option>
            <option value="rejected">{t('filterRejected')}</option>
            <option value="superseded">{t('filterSuperseded')}</option>
          </select>
        </label>
      </div>
      {collection.error && (
        <ErrorNotice code={collection.error} onRetry={collection.retry} />
      )}
      {collection.loading && <Spinner />}
      {!collection.loading && collection.items.length === 0 && (
        <p className="task-subtitle" data-testid="decisions-empty">
          {t('empty')}
        </p>
      )}
      <ul className="task-list" role="list">
        {collection.items.map((decision) => (
          <li key={decision.id} className="content-card">
            <div className="task-detail-content">
              <h3 data-testid="decision-detail">{decision.title}</h3>
              <p className="task-subtitle">
                {t(stateKeys[decision.state])} · {t('revisionLabel')}{' '}
                {decision.revision} · {originSummary(decision, t)}
              </p>
              {decision.body !== '' && (
                <p className="user-content">{decision.body}</p>
              )}
              <p className="task-subtitle">
                {t('createdBy')} {decision.created_by.display_name} ·{' '}
                {t('createdAt')}{' '}
                {new Intl.DateTimeFormat(draft.locale, {
                  dateStyle: 'medium',
                  timeStyle: 'medium',
                  timeZone: validTimezone(draft.timezone)
                    ? draft.timezone
                    : 'UTC',
                }).format(new Date(decision.created_at))}
              </p>
              <ul
                className="task-list"
                role="list"
                data-testid="decision-links"
              >
                {decision.links.map((link) => (
                  <li key={link.task_id}>
                    <a href={taskLinkLabel(projectId, link.task_id)}>
                      {link.task_id}
                    </a>
                  </li>
                ))}
              </ul>
              {decision.state === 'proposed' && (
                <p className="task-subtitle" data-testid="decision-notice">
                  {t('noticeProposed')}
                </p>
              )}
              {decision.state === 'accepted' && (
                <p className="task-subtitle" data-testid="decision-notice">
                  {t('noticeAccepted')}
                </p>
              )}
              {decision.state === 'rejected' && (
                <p className="task-subtitle" data-testid="decision-notice">
                  {t('noticeRejected')}
                </p>
              )}
              {decision.state === 'superseded' && (
                <p className="task-subtitle" data-testid="decision-notice">
                  {t('noticeSuperseded')}
                </p>
              )}
              <div className="form-actions">
                {writable && (
                  <button
                    className="button button-secondary"
                    type="button"
                    data-testid="decision-edit"
                    disabled={actorId !== decision.created_by_id}
                    onClick={() => setForm({ kind: 'edit', decision })}
                  >
                    {t('saveDecision')}
                  </button>
                )}
                {bindingAllowed && decision.state === 'proposed' && (
                  <>
                    <button
                      className="button"
                      type="button"
                      data-testid="decision-accept"
                      onClick={() => setForm({ kind: 'accept', decision })}
                    >
                      {t('acceptDecision')}
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      data-testid="decision-reject"
                      onClick={() => setForm({ kind: 'reject', decision })}
                    >
                      {t('rejectDecision')}
                    </button>
                    <button
                      className="button button-secondary"
                      type="button"
                      data-testid="decision-supersede"
                      onClick={() => setForm({ kind: 'supersede', decision })}
                    >
                      {t('supersedeDecision')}
                    </button>
                  </>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {collection.nextCursor && (
        <div className="load-more">
          <button
            className="button button-secondary"
            type="button"
            onClick={collection.more}
            disabled={collection.busy}
          >
            {t('loading')}
          </button>
        </div>
      )}
      {form !== null && (
        <div className="modal-backdrop">
          <div
            className="content-card"
            role="dialog"
            aria-modal="true"
            data-testid="decision-form"
          >
            <h2>
              {form.kind === 'create'
                ? t('createTitle')
                : form.kind === 'edit'
                  ? t('editTitle')
                  : t('reasonLabel')}
            </h2>
            {form.kind === 'create' || form.kind === 'edit' ? (
              <DecisionForm
                api={api}
                projectId={projectId}
                actorId={actorId}
                decision={form.kind === 'edit' ? form.decision : undefined}
                onDone={(decision) => {
                  setForm(null);
                  void collection.refresh();
                  void decision;
                }}
                onCancel={() => setForm(null)}
              />
            ) : (
              <BindingActions
                api={api}
                projectId={projectId}
                decision={form.decision}
                mode={
                  form.kind === 'accept'
                    ? 'accept'
                    : form.kind === 'reject'
                      ? 'reject'
                      : 'supersede'
                }
                onDone={() => {
                  setForm(null);
                  void collection.refresh();
                }}
                onCancel={() => setForm(null)}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function TaskDecisionLinks({
  api,
  projectId,
  taskId,
}: {
  api: ApiClient;
  projectId: string;
  taskId: string;
}) {
  const { t } = useTranslation(['decisions', 'tasks']);
  // The task relation belongs to the page scope, so the filtered list is
  // complete before pagination and its cursor is bound to this task.
  const collection = useCollection<Decision>(
    api,
    `/projects/${projectId}/decisions?task_id=${encodeURIComponent(taskId)}`,
    readDecisions,
    { limit: 10, refreshWhenVisible: true },
  );
  const loading = collection.loading && collection.items.length === 0;
  const empty = !collection.loading && collection.items.length === 0;
  return (
    <section className="task-related">
      <h3>{t('decisionLinkLabel', { ns: 'tasks' })}</h3>
      {loading ? (
        <p className="task-subtitle" data-testid="task-decisions-loading">
          <Spinner /> {t('loading')}
        </p>
      ) : empty ? (
        <p className="task-subtitle" data-testid="task-decisions-empty">
          {t('empty')}
        </p>
      ) : (
        <>
          <ul className="task-list" role="list" data-testid="task-decisions">
            {collection.items.map((decision) => (
              <li key={decision.id}>
                <span data-testid="task-decision-title">{decision.title}</span>{' '}
                <span className="task-subtitle">
                  {t(stateKeys[decision.state])}
                </span>
              </li>
            ))}
          </ul>
          {collection.nextCursor ? (
            <button
              type="button"
              className="button button-secondary"
              data-testid="task-decisions-more"
              disabled={collection.loading}
              onClick={() => void collection.more()}
            >
              {t('showMore')}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

export function PromoteAnswerButton({
  api,
  projectId,
  questionId,
  answerRevision,
  title,
  body,
  onDone,
}: {
  api: ApiClient;
  projectId: string;
  questionId: string;
  answerRevision: number;
  title: string;
  body: string;
  onDone: () => void;
}) {
  const { t } = useTranslation('decisions');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const promote = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await api.request(
        `/projects/${projectId}/decisions`,
        decisionWriteResponseSchema,
        {
          method: 'POST',
          csrf: true,
          body: {
            title,
            body,
            origin: {
              origin_kind: 'answer',
              origin_question_id: questionId,
              origin_answer_revision: answerRevision,
            },
          },
          idempotencyKey: newIdempotencyKey(),
        },
      );
      onDone();
    } catch (error) {
      if (aborted(error)) return;
      setFailure(
        error instanceof ApiFailure ? errorCode(error) : 'network_error',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="form-actions">
      <button
        className="button button-secondary"
        type="button"
        data-testid="decision-promote"
        disabled={busy}
        onClick={promote}
      >
        {t('promote')}
      </button>
      {failure !== null && (
        <ErrorNotice code={failure} onRetry={() => setFailure(null)} />
      )}
    </div>
  );
}
