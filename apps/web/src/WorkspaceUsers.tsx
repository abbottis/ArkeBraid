import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Users } from 'lucide-react';
import {
  projectListResponseSchema,
  userInvitationCreateSchema,
  userInvitationIssueResponseSchema,
  userInvitationSchema,
  workspaceUserListResponseSchema,
  workspaceUserStateResponseSchema,
  type ProjectRole,
  type WorkspaceUserListResponse,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';

type WorkspaceUser = WorkspaceUserListResponse['users'][number];
type UserInvitation = WorkspaceUserListResponse['invitations'][number];

const roleOptions: readonly ProjectRole[] = [
  'viewer',
  'contributor',
  'maintainer',
];

export function WorkspaceUsers({
  api,
  initial,
}: {
  api: ApiClient;
  initial?: WorkspaceUserListResponse;
}) {
  const { t } = useTranslation(['workspace', 'projectSettings']);
  const [users, setUsers] = useState<WorkspaceUser[] | null>(
    initial?.users ?? null,
  );
  const [invitations, setInvitations] = useState<UserInvitation[] | null>(
    initial?.invitations ?? null,
  );
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>(
    [],
  );
  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [projectId, setProjectId] = useState('');
  const [projectRole, setProjectRole] = useState<ProjectRole>('viewer');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDisableId, setConfirmDisableId] = useState<string | null>(null);
  const [issued, setIssued] = useState<{
    invitation: UserInvitation;
    token: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const [userList, projectList] = await Promise.all([
        api.request('/users', workspaceUserListResponseSchema, {
          signal: controller.signal,
        }),
        api.request('/projects?limit=100', projectListResponseSchema, {
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted) return;
      setUsers(userList.users);
      setInvitations(userList.invitations);
      setProjects(
        projectList.projects.map((project) => ({
          id: project.id,
          name: project.name,
        })),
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
  }, [api]);

  useEffect(() => {
    if (initial !== undefined) return;
    void load();
    return () => request.current?.abort();
  }, [initial, load]);

  async function disableUser(user: WorkspaceUser) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmDisableId(null);
    try {
      const updated = await api.request(
        `/users/${encodeURIComponent(user.principal_id)}/disable`,
        workspaceUserStateResponseSchema,
        { method: 'POST', csrf: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setUsers((current) =>
        current === null
          ? current
          : current.map((item) =>
              item.principal_id === updated.principal_id
                ? { ...item, status: updated.status }
                : item,
            ),
      );
      setNotice('users.userDisabled');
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

  async function revokeInvitation(invitation: UserInvitation) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.request(
        `/users/invitations/${encodeURIComponent(invitation.id)}/revoke`,
        userInvitationSchema,
        { method: 'POST', csrf: true, signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setInvitations((current) =>
        current === null
          ? current
          : current.map((item) => (item.id === updated.id ? updated : item)),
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
    if (request.current) return;
    const parsed = userInvitationCreateSchema.safeParse({
      login,
      display_name: displayName,
      ...(projectId === ''
        ? {}
        : { project_id: projectId, project_role: projectRole }),
    });
    if (!parsed.success) {
      setError('validation_failed');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.request(
        '/users/invitations',
        userInvitationIssueResponseSchema,
        {
          method: 'POST',
          body: parsed.data,
          csrf: true,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setIssued({
        invitation: result.invitation,
        token: result.invite_token,
      });
      setInvitations((current) =>
        current === null
          ? [result.invitation]
          : [result.invitation, ...current],
      );
      setLogin('');
      setDisplayName('');
      setProjectId('');
      setProjectRole('viewer');
      setCopied(false);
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

  async function copyInviteLink() {
    if (inviteLink === null) return;
    try {
      await navigator?.clipboard?.writeText(inviteLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const inviteLink =
    issued === null
      ? null
      : `${typeof location !== 'undefined' ? location.origin : ''}/#accept-invite/${issued.token}`;

  return (
    <section
      className="content-card settings-card"
      aria-labelledby="workspace-users-title"
      data-testid="workspace-users"
    >
      <div className="settings-section-intro">
        <span className="section-icon" aria-hidden="true">
          <Users size={22} strokeWidth={1.8} />
        </span>
        <div>
          <h2 id="workspace-users-title">{t('users.heading')}</h2>
          <p>{t('users.subtitle')}</p>
        </div>
      </div>
      {error !== null && <ErrorNotice code={error} />}
      {notice !== null && (
        <Notice tone="success" testId="workspace-users-notice">
          {t(notice)}
        </Notice>
      )}
      {users === null && busy && <Spinner />}
      {users !== null && users.length > 0 && (
        <ul className="workspace-user-list">
          {users.map((user) => (
            <li
              key={user.principal_id}
              className="workspace-user-row"
              data-testid={`workspace-user-row-${user.principal_id}`}
            >
              <span className="workspace-user-name">{user.display_name}</span>
              {user.login !== null && (
                <span className="workspace-user-login">{user.login}</span>
              )}
              <span className="badge">
                {t(
                  user.workspace_role === 'owner'
                    ? 'users.ownerBadge'
                    : 'users.memberBadge',
                )}
              </span>
              <span className="status-pill">
                {t(
                  user.status === 'active'
                    ? 'users.userActive'
                    : 'users.userDisabled',
                )}
              </span>
              <span className="workspace-user-projects">
                {user.project_count}
              </span>
              {user.status === 'active' && user.workspace_role === 'member' && (
                <>
                  <button
                    type="button"
                    className="text-button"
                    data-testid={`workspace-user-disable-${user.principal_id}`}
                    disabled={busy}
                    onClick={() => {
                      if (confirmDisableId === user.principal_id) {
                        void disableUser(user);
                      } else {
                        setConfirmDisableId(user.principal_id);
                      }
                    }}
                  >
                    {t(
                      confirmDisableId === user.principal_id
                        ? 'users.confirmDisableUser'
                        : 'users.disableUser',
                    )}
                  </button>
                  {confirmDisableId === user.principal_id && (
                    <button
                      type="button"
                      className="text-button"
                      data-testid={`workspace-user-disable-cancel-${user.principal_id}`}
                      disabled={busy}
                      onClick={() => setConfirmDisableId(null)}
                    >
                      {t('cancel')}
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <h3>{t('users.inviteHeading')}</h3>
      <form
        data-testid="workspace-invite-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <div className="form-field">
          <label htmlFor="workspace-invite-login">
            {t('users.loginLabel')}
          </label>
          <input
            id="workspace-invite-login"
            data-testid="workspace-invite-login"
            value={login}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setLogin(event.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="workspace-invite-display-name">
            {t('users.displayNameLabel')}
          </label>
          <input
            id="workspace-invite-display-name"
            data-testid="workspace-invite-display-name"
            value={displayName}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="workspace-invite-project">
            {t('users.initialProjectLabel')}
          </label>
          <select
            id="workspace-invite-project"
            data-testid="workspace-invite-project"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">{t('users.initialProjectNone')}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="workspace-invite-role">
            {t('users.initialRoleLabel')}
          </label>
          <select
            id="workspace-invite-role"
            data-testid="workspace-invite-role"
            value={projectRole}
            onChange={(event) =>
              setProjectRole(event.target.value as ProjectRole)
            }
          >
            {roleOptions.map((option) => (
              <option key={option} value={option}>
                {t(`roles.${option}`, { ns: 'projectSettings' })}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="button button-primary"
          data-testid="workspace-invite-submit"
          disabled={busy}
        >
          {t(busy ? 'users.inviting' : 'users.inviteSubmit')}
        </button>
      </form>
      {inviteLink !== null && issued !== null && (
        <Notice tone="info" testId="workspace-invite-disclosure">
          <p>{t('users.inviteLinkHeading')}</p>
          <p className="field-help">{t('users.inviteLinkHint')}</p>
          <code data-testid="workspace-invite-link">{inviteLink}</code>
          <div className="notice-actions">
            <button
              type="button"
              className="button button-secondary"
              data-testid="workspace-invite-copy"
              onClick={() => void copyInviteLink()}
            >
              {copied ? t('users.copiedInviteLink') : t('users.copyInviteLink')}
            </button>
            <button
              type="button"
              className="button button-secondary"
              data-testid="workspace-invite-close"
              onClick={() => setIssued(null)}
            >
              {t('cancel')}
            </button>
          </div>
        </Notice>
      )}
      <h3>{t('users.invitationsHeading')}</h3>
      {invitations !== null &&
        (invitations.length === 0 ? (
          <p className="field-help">{t('users.invitationsEmpty')}</p>
        ) : (
          <ul className="workspace-invitation-list">
            {invitations.map((invitation) => (
              <li
                key={invitation.id}
                className="workspace-invitation-row"
                data-testid={`workspace-invitation-row-${invitation.id}`}
              >
                <span className="workspace-invitation-login">
                  {invitation.login}
                </span>
                <span>{invitation.display_name}</span>
                <span className="badge">
                  {t(`users.inviteStates.${invitation.state}`)}
                </span>
                {invitation.state === 'pending' && (
                  <button
                    type="button"
                    className="text-button"
                    data-testid={`workspace-invitation-revoke-${invitation.id}`}
                    disabled={busy}
                    onClick={() => void revokeInvitation(invitation)}
                  >
                    {t('users.revokeInvite')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
