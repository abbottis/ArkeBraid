import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  projectMemberGrantSchema,
  projectMemberListResponseSchema,
  projectMemberRevokeResponseSchema,
  projectMemberSchema,
  projectRoleSchema,
  type AvailableWorkspaceHuman,
  type ProjectMember,
  type ProjectMemberListResponse,
  type ProjectRole,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

const roleOptions: readonly ProjectRole[] = projectRoleSchema.options;
const memberPath = (projectId: string, principalId: string) =>
  `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(principalId)}`;

export function ProjectMembers({
  api,
  projectId,
  initial,
}: {
  api: ApiClient;
  projectId: string;
  initial?: ProjectMemberListResponse;
}) {
  const { t } = useTranslation('projectSettings');
  const [members, setMembers] = useState<ProjectMember[] | null>(
    initial?.members ?? null,
  );
  const [available, setAvailable] = useState<AvailableWorkspaceHuman[]>(
    initial?.available_humans ?? [],
  );
  const [selectedId, setSelectedId] = useState('');
  const [role, setRole] = useState<ProjectRole>('contributor');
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
      const response = await api.request(
        `/projects/${encodeURIComponent(projectId)}/members`,
        projectMemberListResponseSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setMembers(response.members);
      setAvailable(response.available_humans);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [api, projectId]);

  useEffect(() => {
    if (initial !== undefined) return;
    void load();
    return () => request.current?.abort();
  }, [initial, load]);

  async function changeRole(member: ProjectMember, next: ProjectRole) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.request(
        memberPath(projectId, member.principal_id),
        projectMemberSchema,
        {
          method: 'PUT',
          body: { role: next },
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setMembers((current) =>
        current === null
          ? current
          : current.map((item) =>
              item.principal_id === updated.principal_id ? updated : item,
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
  }

  async function remove(member: ProjectMember) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await api.request(
        memberPath(projectId, member.principal_id),
        projectMemberRevokeResponseSchema,
        {
          method: 'DELETE',
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          body: {},
          signal: controller.signal,
        },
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
    if (!controller.signal.aborted) await load();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current || selectedId === '') return;
    const parsed = projectMemberGrantSchema.safeParse({ role });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const granted = await api.request(
        memberPath(projectId, selectedId),
        projectMemberSchema,
        {
          method: 'PUT',
          body: parsed.data,
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setMembers((current) =>
        current === null ? current : [...current, granted],
      );
      setAvailable((current) =>
        current.filter((item) => item.principal_id !== granted.principal_id),
      );
      setSelectedId('');
      setRole('contributor');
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
      className="project-members"
      aria-labelledby="project-members-title"
      data-testid="project-members"
    >
      <h3 id="project-members-title">{t('membersHeading')}</h3>
      <p className="field-help">{t('membersHelp')}</p>
      {error !== null && <ErrorNotice code={error} />}
      {members !== null &&
        (members.length === 0 ? (
          <p className="field-help">{t('membersEmpty')}</p>
        ) : (
          <ul className="project-member-list">
            {members.map((member) => (
              <li
                key={member.principal_id}
                className="project-member-row"
                data-testid={`project-member-row-${member.principal_id}`}
              >
                <span className="project-member-name">
                  {member.display_name}
                </span>
                {member.status === 'disabled' && (
                  <span className="status-pill">{t('memberDisabled')}</span>
                )}
                <label htmlFor={`project-member-role-${member.principal_id}`}>
                  {t('memberRole')}
                </label>
                <select
                  id={`project-member-role-${member.principal_id}`}
                  data-testid={`project-member-role-${member.principal_id}`}
                  value={member.role}
                  disabled={busy}
                  onChange={(event) =>
                    void changeRole(member, event.target.value as ProjectRole)
                  }
                >
                  {roleOptions.map((option) => (
                    <option key={option} value={option}>
                      {t(`roles.${option}`)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="text-button"
                  data-testid={`project-member-remove-${member.principal_id}`}
                  disabled={busy}
                  onClick={() => void remove(member)}
                >
                  {t('memberRemove')}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {available.length === 0 ? (
        <p className="field-help">{t('memberUnavailable')}</p>
      ) : (
        <form
          data-testid="project-member-grant-form"
          onSubmit={(event) => void submit(event)}
          noValidate
        >
          <div className="form-field">
            <label htmlFor="project-member-select">{t('memberSelect')}</label>
            <select
              id="project-member-select"
              data-testid="project-member-select"
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              <option value="">{t('memberSelectPlaceholder')}</option>
              {available.map((human) => (
                <option key={human.principal_id} value={human.principal_id}>
                  {human.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="project-member-role">{t('memberRole')}</label>
            <select
              id="project-member-role"
              data-testid="project-member-role"
              value={role}
              onChange={(event) => setRole(event.target.value as ProjectRole)}
            >
              {roleOptions.map((option) => (
                <option key={option} value={option}>
                  {t(`roles.${option}`)}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="button button-primary"
            data-testid="project-member-grant"
            disabled={busy || selectedId === ''}
          >
            {t('memberGrant')}
          </button>
        </form>
      )}
    </section>
  );
}
