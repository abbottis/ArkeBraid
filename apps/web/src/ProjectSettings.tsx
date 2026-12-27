import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  projectPatchSchema,
  projectReviewPolicySchema,
  projectSchema,
  type ProjectReadinessPolicy,
  type ProjectReviewPolicy,
} from '@arkebraid/contracts';
import { ApiFailure, aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';
import { ProjectContextPolicy } from './ProjectContextPolicy.js';
import { ProjectLabelsSettings } from './ProjectLabelsSettings.js';
import { ProjectMembers } from './ProjectMembers.js';
import { ProjectPortability } from './ProjectPortability.js';

type Project = ReturnType<typeof projectSchema.parse>;
const fields = [
  'name',
  'description',
  'objective',
  'working_rules',
  'repo_url',
  'repo_default_branch',
  'repo_monorepo_dir',
] as const;
type Field = (typeof fields)[number];
type Draft = {
  version: number;
  changes: Partial<Record<Field, string>>;
  readiness?: ProjectReadinessPolicy;
};
const drafts = new WeakMap<ApiClient, Map<string, Draft>>();

export function clearProjectSettingsDrafts(api: ApiClient) {
  drafts.delete(api);
}

export function ProjectSettings({
  api,
  item,
  onChange,
  workspaceRole = 'owner',
}: {
  api: ApiClient;
  item: Project;
  onChange: (project: Project) => void;
  workspaceRole?: 'owner' | 'member';
}) {
  const { t } = useTranslation('projectSettings');
  const [edit, setEdit] = useState<Draft>(
    () =>
      drafts.get(api)?.get(item.id) ?? { version: item.version, changes: {} },
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [policy, setPolicy] = useState<ProjectReviewPolicy | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyFailure, setPolicyFailure] = useState<string | null>(null);
  const [policySaved, setPolicySaved] = useState(false);
  const [policyConflict, setPolicyConflict] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setPolicy(null);
    setPolicyFailure(null);
    setPolicySaved(false);
    setPolicyConflict(false);
    api
      .request(
        `/projects/${item.id}/review-policy`,
        projectReviewPolicySchema,
        { signal: controller.signal },
      )
      .then((current) => {
        if (!controller.signal.aborted) setPolicy(current);
      })
      .catch((error) => {
        if (!aborted(error) && !controller.signal.aborted)
          setPolicyFailure(errorCode(error));
      });
    return () => controller.abort();
  }, [api, item.id]);

  async function writeReviewMode(mode: 'direct' | 'review') {
    if (policyBusy || workspaceRole !== 'owner' || policy === null) return;
    const controller = new AbortController();
    setPolicyBusy(true);
    setPolicyFailure(null);
    setPolicySaved(false);
    setPolicyConflict(false);
    try {
      const updated = await api.request(
        `/projects/${item.id}/review-policy`,
        projectReviewPolicySchema,
        {
          method: 'PUT',
          body: { mode },
          // The direct/absent state has no version to match on.
          ...(policy.revision_version === null
            ? {}
            : { version: policy.revision_version }),
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setPolicy(updated);
      setPolicySaved(true);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      if (
        error instanceof ApiFailure &&
        error.code === 'conflict_stale_version'
      ) {
        // Another tab changed the policy: reload the authoritative mode and
        // leave the control on the value the server actually holds.
        try {
          const latest = await api.request(
            `/projects/${item.id}/review-policy`,
            projectReviewPolicySchema,
            { signal: controller.signal },
          );
          if (!controller.signal.aborted) {
            setPolicy(latest);
            setPolicyConflict(true);
          }
        } catch (refresh) {
          if (!aborted(refresh) && !controller.signal.aborted)
            setPolicyFailure(errorCode(refresh));
        }
      } else setPolicyFailure(errorCode(error));
    } finally {
      if (!controller.signal.aborted) setPolicyBusy(false);
    }
  }
  const archived = item.status === 'archived';
  const readiness = edit.readiness ?? item.readiness_policy;
  const readinessChanged =
    readiness.mode !== item.readiness_policy.mode ||
    readiness.require_description !==
      item.readiness_policy.require_description ||
    readiness.require_acceptance_criteria !==
      item.readiness_policy.require_acceptance_criteria;
  const dirty = Object.keys(edit.changes).length > 0 || readinessChanged;

  function remember(value: Draft) {
    const projectDrafts = drafts.get(api) ?? new Map<string, Draft>();
    const hasReadiness =
      value.readiness !== undefined &&
      (value.readiness.mode !== item.readiness_policy.mode ||
        value.readiness.require_description !==
          item.readiness_policy.require_description ||
        value.readiness.require_acceptance_criteria !==
          item.readiness_policy.require_acceptance_criteria);
    if (Object.keys(value.changes).length || hasReadiness)
      projectDrafts.set(item.id, value);
    else projectDrafts.delete(item.id);
    drafts.set(api, projectDrafts);
    setEdit(value);
  }

  function setReadiness(patch: Partial<ProjectReadinessPolicy>) {
    remember({
      version: dirty ? edit.version : item.version,
      changes: edit.changes,
      readiness: { ...readiness, ...patch },
    });
    setSaved(false);
  }

  function setField(field: Field, value: string) {
    const changes = { ...edit.changes };
    if (value === (item[field] ?? '')) delete changes[field];
    else changes[field] = value;
    remember({ version: dirty ? edit.version : item.version, changes });
    setSaved(false);
  }

  async function write(
    action?: 'pause' | 'resume' | 'archive' | 'unarchive',
    status?: 'active' | 'paused',
  ) {
    if (request.current || (!action && (archived || !dirty))) return;
    const body: Record<string, unknown> = Object.fromEntries(
      Object.entries(edit.changes).map(([field, value]) => [
        field,
        field.startsWith('repo_') && !value ? null : value,
      ]),
    );
    if (!action && readinessChanged) body.readiness_policy = readiness;
    const patch = projectPatchSchema.safeParse(body);
    if (!action && !patch.success) {
      setFailure('validation_failed');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    setSaved(false);
    try {
      const latest = await api.request(
        `/projects/${item.id}${action ? `/${action}` : ''}`,
        projectSchema,
        {
          method: action ? 'POST' : 'PATCH',
          body: action ? (status ? { status } : {}) : patch.data,
          version: action ? item.version : edit.version,
          csrf: true,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      onChange(latest);
      remember({
        version: latest.version,
        changes: action ? edit.changes : {},
      });
      setConfirmArchive(false);
      setSaved(true);
    } catch (error) {
      if (aborted(error) || controller.signal.aborted) return;
      setFailure(errorCode(error));
      if (
        error instanceof ApiFailure &&
        error.code === 'conflict_stale_version'
      ) {
        try {
          const latest = await api.request(
            `/projects/${item.id}`,
            projectSchema,
            { signal: controller.signal },
          );
          if (!controller.signal.aborted) {
            onChange(latest);
            remember({ ...edit, version: latest.version });
          }
        } catch (refresh) {
          if (!aborted(refresh) && !controller.signal.aborted)
            setFailure(errorCode(refresh));
        }
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="content-card project-managed"
      aria-labelledby="project-settings-title"
      data-testid="project-manage-view"
    >
      <h2 id="project-settings-title">{t('manage')}</h2>
      {failure && <ErrorNotice code={failure} />}
      {saved && (
        <Notice tone="info" testId="project-manage-saved">
          {t('saved')}
        </Notice>
      )}
      <form
        className="project-manage-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void write();
        }}
      >
        <fieldset className="project-manage-stack" disabled={busy || archived}>
          <legend>{t('metadata')}</legend>
          {fields.map((field) => {
            const id = `project-setting-${field}`;
            const value = edit.changes[field] ?? item[field] ?? '';
            return (
              <div className="form-field" key={field}>
                <label htmlFor={id}>{t(field)}</label>
                {field === 'description' ||
                field === 'objective' ||
                field === 'working_rules' ? (
                  <textarea
                    id={id}
                    data-testid={id}
                    rows={3}
                    value={value}
                    maxLength={20000}
                    onChange={(event) => setField(field, event.target.value)}
                  />
                ) : (
                  <input
                    id={id}
                    data-testid={id}
                    value={value}
                    required={field === 'name'}
                    type="text"
                    onChange={(event) => setField(field, event.target.value)}
                  />
                )}
              </div>
            );
          })}
          <div className="form-field">
            <label htmlFor="project-setting-readiness-mode">
              {t('readinessMode')}
            </label>
            <select
              id="project-setting-readiness-mode"
              data-testid="project-setting-readiness-mode"
              value={readiness.mode}
              onChange={(event) =>
                setReadiness({
                  mode: event.target.value === 'strict' ? 'strict' : 'advisory',
                })
              }
            >
              <option value="advisory">{t('readinessModeAdvisory')}</option>
              <option value="strict">{t('readinessModeStrict')}</option>
            </select>
          </div>
          <div className="form-field checkbox-field">
            <label htmlFor="project-setting-require-description">
              <input
                id="project-setting-require-description"
                data-testid="project-setting-require-description"
                type="checkbox"
                checked={readiness.require_description}
                onChange={(event) =>
                  setReadiness({
                    require_description: event.target.checked,
                  })
                }
              />
              {t('requireDescription')}
            </label>
          </div>
          <div className="form-field checkbox-field">
            <label htmlFor="project-setting-require-acceptance">
              <input
                id="project-setting-require-acceptance"
                data-testid="project-setting-require-acceptance"
                type="checkbox"
                checked={readiness.require_acceptance_criteria}
                onChange={(event) =>
                  setReadiness({
                    require_acceptance_criteria: event.target.checked,
                  })
                }
              />
              {t('requireAcceptanceCriteria')}
            </label>
          </div>
          <button
            className="button button-primary"
            data-testid="project-manage-save"
            disabled={!dirty}
            type="submit"
          >
            {t('save')}
          </button>
        </fieldset>
      </form>
      <div className="form-field">
        <label htmlFor="project-setting-review-mode">
          {t('reviewPolicyTitle')}
        </label>
        <p className="field-help">{t('reviewPolicyDescription')}</p>
        <select
          id="project-setting-review-mode"
          data-testid="project-setting-review-mode"
          value={policy?.mode ?? 'direct'}
          disabled={policyBusy || policy === null || workspaceRole !== 'owner'}
          onChange={(event) =>
            void writeReviewMode(
              event.target.value === 'review' ? 'review' : 'direct',
            )
          }
        >
          <option value="direct">{t('reviewPolicyDirect')}</option>
          <option value="review">{t('reviewPolicyReview')}</option>
        </select>
        {workspaceRole !== 'owner' && (
          <p className="field-help" data-testid="project-review-owner-only">
            {t('reviewPolicyOwnerOnly')}
          </p>
        )}
      </div>
      {policyFailure && (
        <ErrorNotice code={policyFailure} testId="project-review-error" />
      )}
      {policyConflict && (
        <Notice tone="info" testId="project-review-conflict">
          {t('reviewPolicyConflict')}
        </Notice>
      )}
      {policySaved && (
        <Notice tone="info" testId="project-review-saved">
          {t('reviewPolicySaved')}
        </Notice>
      )}
      <ProjectContextPolicy
        key={item.id}
        api={api}
        projectId={item.id}
        workspaceRole={workspaceRole}
      />
      <div className="notice-actions">
        {item.status === 'active' && (
          <button
            className="button button-secondary"
            data-testid="project-pause"
            type="button"
            disabled={busy}
            onClick={() => void write('pause')}
          >
            {t('pause')}
          </button>
        )}
        {item.status === 'paused' && (
          <button
            className="button button-secondary"
            data-testid="project-resume"
            type="button"
            disabled={busy}
            onClick={() => void write('resume')}
          >
            {t('resume')}
          </button>
        )}
        {!archived && (
          <button
            className="button button-secondary"
            data-testid={
              confirmArchive ? 'project-archive-confirm' : 'project-archive'
            }
            type="button"
            disabled={busy}
            onClick={() =>
              confirmArchive ? void write('archive') : setConfirmArchive(true)
            }
          >
            {t(confirmArchive ? 'confirmArchive' : 'archive')}
          </button>
        )}
        {!archived && confirmArchive && (
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={() => setConfirmArchive(false)}
          >
            {t('cancel')}
          </button>
        )}
        {archived && (
          <>
            <button
              className="button button-secondary"
              data-testid="project-unarchive-active"
              type="button"
              disabled={busy}
              onClick={() => void write('unarchive', 'active')}
            >
              {t('activate')}
            </button>
            <button
              className="button button-secondary"
              data-testid="project-unarchive-paused"
              type="button"
              disabled={busy}
              onClick={() => void write('unarchive', 'paused')}
            >
              {t('unarchivePaused')}
            </button>
          </>
        )}
      </div>
      <ProjectLabelsSettings
        api={api}
        projectId={item.id}
        archived={archived}
      />
      <ProjectMembers api={api} projectId={item.id} />
      <ProjectPortability
        api={api}
        projectId={item.id}
        archived={archived}
        canImport={workspaceRole === 'owner'}
      />
    </section>
  );
}
