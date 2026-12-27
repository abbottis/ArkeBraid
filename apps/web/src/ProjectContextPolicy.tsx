import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  contextPolicySchema,
  type ContextPolicy,
  type ContextPolicyMode,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

/**
 * The one write this control can issue: a versioned policy change with an
 * explicit intent. A no-op (draft already matches the stored mode) returns
 * null so the caller never sends a redundant or accidental toggle.
 */
export function contextPolicyWrite(
  policy: ContextPolicy,
  mode: ContextPolicyMode,
): { body: { mode: ContextPolicyMode }; version?: number } | null {
  if (mode === policy.mode) return null;
  return policy.revision_version === null
    ? { body: { mode } }
    : { body: { mode }, version: policy.revision_version };
}

/**
 * Owner-only control for the default-off per-project context-retention policy.
 * The checkbox is a draft: it never writes until the explicit save action, so
 * loading or toggling cannot change the stored policy by accident.
 */
export function ProjectContextPolicy({
  api,
  projectId,
  workspaceRole,
}: {
  api: ApiClient;
  projectId: string;
  workspaceRole: 'owner' | 'member';
}) {
  const { t } = useTranslation('projectSettings');
  const [policy, setPolicy] = useState<ContextPolicy | null>(null);
  const [draft, setDraft] = useState<ContextPolicyMode>('disabled');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    setPolicy(null);
    setDraft('disabled');
    setFailure(null);
    setSaved(false);
    setConflict(false);
    api
      .request(`/projects/${projectId}/context-policy`, contextPolicySchema, {
        signal: controller.signal,
      })
      .then((current) => {
        if (!controller.signal.aborted) {
          setPolicy(current);
          setDraft(current.mode);
        }
      })
      .catch((error) => {
        if (!aborted(error) && !controller.signal.aborted)
          setFailure(errorCode(error));
      });
    return () => controller.abort();
  }, [api, projectId]);

  async function save() {
    if (policy === null || busy || workspaceRole !== 'owner') return;
    const intent = contextPolicyWrite(policy, draft);
    if (intent === null) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    setSaved(false);
    setConflict(false);
    try {
      const updated = await api.request(
        `/projects/${projectId}/context-policy`,
        contextPolicySchema,
        {
          method: 'PUT',
          body: intent.body,
          ...(intent.version === undefined ? {} : { version: intent.version }),
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setPolicy(updated);
      setDraft(updated.mode);
      setSaved(true);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      if (
        error instanceof ApiFailure &&
        error.code === 'conflict_stale_version'
      ) {
        // Another session changed the policy: reload the authoritative mode
        // and leave the control on the value the server actually holds.
        try {
          const latest = await api.request(
            `/projects/${projectId}/context-policy`,
            contextPolicySchema,
            { signal: controller.signal },
          );
          if (!controller.signal.aborted) {
            setPolicy(latest);
            setDraft(latest.mode);
            setConflict(true);
          }
        } catch (refresh) {
          if (!aborted(refresh) && !controller.signal.aborted)
            setFailure(errorCode(refresh));
        }
      } else setFailure(errorCode(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const owner = workspaceRole === 'owner';
  return (
    <div className="form-field">
      <p className="field-label">{t('contextPolicyTitle')}</p>
      <p className="field-help">{t('contextPolicyDescription')}</p>
      <p className="field-help" data-testid="project-context-policy-bounds">
        {t('contextPolicyBounds')}
      </p>
      <p className="field-help" data-testid="project-context-policy-access">
        {t('contextPolicyAccess')}
      </p>
      <div className="checkbox-field">
        <label htmlFor="project-context-policy">
          <input
            id="project-context-policy"
            data-testid="project-context-policy"
            type="checkbox"
            checked={draft === 'enabled'}
            disabled={busy || policy === null || !owner}
            onChange={(event) =>
              setDraft(event.target.checked ? 'enabled' : 'disabled')
            }
          />
          {t('contextPolicyRetain')}
        </label>
      </div>
      <button
        className="button button-secondary"
        data-testid="project-context-policy-save"
        type="button"
        disabled={busy || policy === null || !owner || draft === policy.mode}
        onClick={() => void save()}
      >
        {busy ? t('contextPolicySaving') : t('contextPolicySave')}
      </button>
      {!owner && (
        <p
          className="field-help"
          data-testid="project-context-policy-owner-only"
        >
          {t('contextPolicyOwnerOnly')}
        </p>
      )}
      {failure && (
        <ErrorNotice code={failure} testId="project-context-policy-error" />
      )}
      {conflict && (
        <Notice tone="info" testId="project-context-policy-conflict">
          {t('contextPolicyConflict')}
        </Notice>
      )}
      {saved && (
        <Notice tone="info" testId="project-context-policy-saved">
          {t('contextPolicySaved')}
        </Notice>
      )}
    </div>
  );
}
