import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { i18n as I18nInstance } from 'i18next';
import {
  ArrowRight,
  FolderOpen,
  House,
  Inbox as InboxIcon,
  LayoutGrid,
  LoaderCircle,
  LogOut,
  Menu,
  Search as SearchIcon,
  Settings as SettingsIcon,
  X,
} from 'lucide-react';
import {
  identityResponseSchema,
  loginResponseSchema,
  loginSuccessResponseSchema,
  oidcConfigResponseSchema,
  oidcStartResponseSchema,
  preferencePatchSchema,
  preferencesResponseSchema,
} from '@arkebraid/contracts';
import { ApiClient, ApiFailure, aborted } from './api.js';
import { AcceptInvite } from './AcceptInvite.js';
import {
  Brand,
  DisplayControls,
  ErrorNotice,
  Login,
  Spinner,
  errorCode,
} from './components.js';
import { ProjectDetail, ProjectList, type ProjectView } from './Projects.js';
import { DraftStore } from './drafts.js';
import { clearContentDrafts } from './ContentDrafts.js';
import { Home } from './Home.js';
import { Inbox } from './Inbox.js';
import { Search } from './Search.js';
import { QuickSwitcher } from './QuickSwitcher.js';
import { clearProjectSettingsDrafts } from './ProjectSettings.js';
import { Settings } from './Settings.js';
import {
  applyDisplay,
  preferenceChanges,
  readDisplayPreferences,
  toDraft,
  validTimezone,
  type PreferenceDraft,
  type Preferences,
} from './preferences.js';

type Principal = ReturnType<typeof identityResponseSchema.parse>['principal'];
type Route =
  | { kind: 'projects'; projectId?: undefined }
  | { kind: 'projects'; projectId: string; view: ProjectView }
  | { kind: 'settings' | 'home' | 'search' | 'inbox' };
function routeFromHash(): Route {
  if (location.hash === '#settings') return { kind: 'settings' };
  if (location.hash === '#home') return { kind: 'home' };
  if (location.hash === '#search') return { kind: 'search' };
  if (location.hash === '#inbox') return { kind: 'inbox' };
  const selected =
    /^#projects\/([0-9a-f-]{36})(?:\/(assigned|inbox|questions|decisions|ideas|activity|recurrence|templates|milestones|calendar|timeline|manage|tasks)(?:\/([0-9a-f-]{36}))?)?$/i.exec(
      location.hash,
    );
  const projectId = selected?.[1]?.toLowerCase();
  const view = selected?.[2]?.toLowerCase();
  const itemId = selected?.[3]?.toLowerCase();
  if (
    !projectId ||
    (itemId &&
      view !== 'questions' &&
      view !== 'ideas' &&
      view !== 'tasks' &&
      view !== 'milestones')
  )
    return { kind: 'projects' };
  if (itemId && view === 'tasks')
    return {
      kind: 'projects',
      projectId,
      view: { kind: 'task', taskId: itemId },
    };
  if (itemId && view === 'milestones')
    return {
      kind: 'projects',
      projectId,
      view: { kind: 'milestone', milestoneId: itemId },
    };
  if (itemId && view === 'ideas')
    return {
      kind: 'projects',
      projectId,
      view: { kind: 'idea', ideaId: itemId },
    };
  if (itemId)
    return {
      kind: 'projects',
      projectId,
      view: { kind: 'question', questionId: itemId },
    };
  if (
    view === 'assigned' ||
    view === 'inbox' ||
    view === 'questions' ||
    view === 'decisions' ||
    view === 'ideas' ||
    view === 'activity' ||
    view === 'recurrence' ||
    view === 'templates' ||
    view === 'milestones' ||
    view === 'calendar' ||
    view === 'timeline' ||
    view === 'manage'
  )
    return { kind: 'projects', projectId, view: { kind: view } };
  return { kind: 'projects', projectId, view: { kind: 'tasks' } };
}

export function App({ i18n }: { i18n: I18nInstance }) {
  // The hook's language-specific wrapper changes identity. Session effects use
  // the stable instance created at the application boundary instead.
  const { t } = useTranslation([
    'common',
    'auth',
    'projects',
    'settings',
    'workspace',
    'notifications',
  ]);
  const [api] = useState(() => new ApiClient());
  const [draftStore] = useState(() => new DraftStore());
  const [phase, setPhase] = useState<
    'checking' | 'anonymous' | 'authenticated' | 'unavailable'
  >('checking');
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [workspaceRole, setWorkspaceRole] = useState<'owner' | 'member'>(
    'owner',
  );
  const [draft, setDraft] = useState(readDisplayPreferences);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const draftRevision = useRef(0);
  const [timezoneTouched, setTimezoneTouched] = useState(false);
  const [saved, setSaved] = useState<Preferences | null>(null);
  const [route, setRoute] = useState(routeFromHash);
  const [inviteToken, setInviteToken] = useState<string | null>(() => {
    const match = /^#accept-invite\/([A-Za-z0-9_-]{16,256})$/.exec(
      location.hash,
    );
    return match?.[1] ?? null;
  });
  const [expired, setExpired] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [shellError, setShellError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [revision, setRevision] = useState(0);
  const oidcConfigAbort = useRef<AbortController | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const drawerNavigating = useRef(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const compact = matchMedia('(max-width: 1199px)');
    const closeOnResize = () => {
      if (!compact.matches && drawer.current?.open) drawer.current.close();
    };
    compact.addEventListener('change', closeOnResize);
    return () => compact.removeEventListener('change', closeOnResize);
  }, []);

  useLayoutEffect(() => {
    applyDisplay({ locale: draft.locale, theme: draft.theme, timezone: 'UTC' });
    if (i18n.language !== draft.locale) void i18n.changeLanguage(draft.locale);
    const media = matchMedia('(prefers-color-scheme: dark)');
    const changed = () => applyDisplay(draftRef.current);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, [draft.locale, draft.theme, i18n]);

  useEffect(() => {
    api.onUnauthorized = () => {
      api.invalidate();
      draftStore.clearAll();
      clearContentDrafts(api);
      clearProjectSettingsDrafts(api);
      setPrincipal(null);
      setWorkspaceRole('owner');
      setSaved(null);
      setConflict(false);
      setSettingsError(null);
      setShellError(null);
      setSavedSuccess(false);
      setSaving(false);
      setTimezoneTouched(false);
      setDraft((current) => ({ ...current, timezone: 'UTC' }));
      setMfaChallenge(false);
      setExpired(true);
      setPhase('anonymous');
      drawer.current?.close();
    };
    return () => {
      api.onUnauthorized = undefined;
    };
  }, [api, draftStore]);

  const activate = useCallback(
    async (identity: Principal, preferences: Preferences, epoch: number) => {
      await i18n.changeLanguage(preferences.locale);
      if (api.epoch !== epoch) throw new DOMException('', 'AbortError');
      const next = toDraft(preferences);
      applyDisplay(next);
      setDraft(next);
      setSaved(preferences);
      setPrincipal(identity);
      setExpired(false);
      setConflict(false);
      setSettingsError(null);
      setSavedSuccess(false);
      setSaving(false);
      setTimezoneTouched(false);
      setPhase('authenticated');
    },
    [api, i18n],
  );

  const openSession = useCallback(
    async (
      identity: Principal,
      workspaceRole: 'owner' | 'member' | undefined,
      csrfToken: string,
      epoch: number,
    ) => {
      api.setCsrf(csrfToken);
      setWorkspaceRole(workspaceRole ?? 'owner');
      draftStore.clearAll();
      clearContentDrafts(api);
      clearProjectSettingsDrafts(api);
      setPhase('checking');
      try {
        const response = await api.request(
          '/preferences',
          preferencesResponseSchema,
        );
        await activate(identity, response.preferences, epoch);
      } catch (failure) {
        if (aborted(failure) || api.epoch !== epoch) return;
        setGateError(errorCode(failure));
        setPhase('unavailable');
      }
    },
    [api, activate, draftStore],
  );

  const initialize = useCallback(async () => {
    api.invalidate();
    const epoch = api.epoch;
    setGateError(null);
    setPhase('checking');

    if (typeof location !== 'undefined') {
      const params = new URLSearchParams(location.search);
      const code = params.get('code');
      const state = params.get('state');
      if (code && state) {
        history.replaceState(null, '', location.pathname + location.hash);
        try {
          const response = await api.request(
            '/auth/oidc/callback',
            loginResponseSchema,
            {
              method: 'POST',
              body: { code, state },
              csrf: true,
              ignoreUnauthorized: true,
            },
          );
          if (api.epoch !== epoch) return;
          if ('mfa_required' in response) {
            api.setCsrf(response.csrf_token);
            setMfaChallenge(true);
            setPhase('anonymous');
            return;
          }
          await openSession(
            response.principal,
            response.workspace_role,
            response.csrf_token,
            epoch,
          );
          return;
        } catch (failure) {
          if (aborted(failure) || api.epoch !== epoch) return;
          // Fall through to the ordinary identity probe; a rejected callback
          // must not strand the visitor on the boot gate.
        }
      }
    }

    try {
      const identity = await api.request('/me', identityResponseSchema, {
        ignoreUnauthorized: true,
      });
      setWorkspaceRole(identity.workspace_role ?? 'owner');
      const response = await api.request(
        '/preferences',
        preferencesResponseSchema,
      );
      await activate(identity.principal, response.preferences, epoch);
    } catch (failure) {
      if (aborted(failure) || api.epoch !== epoch) return;
      if (failure instanceof ApiFailure && failure.status === 401) {
        setPhase('anonymous');
        const controller = new AbortController();
        oidcConfigAbort.current = controller;
        try {
          const config = await api.request(
            '/auth/oidc/config',
            oidcConfigResponseSchema,
            { ignoreUnauthorized: true, signal: controller.signal },
          );
          setOidcEnabled(config.enabled);
        } catch {
          // OIDC availability is best-effort and never blocks sign-in.
        }
      } else {
        setGateError(errorCode(failure));
        setPhase('unavailable');
      }
    }
  }, [api, activate, openSession]);
  useEffect(() => {
    void initialize();
    return () => {
      oidcConfigAbort.current?.abort();
      oidcConfigAbort.current = null;
      api.invalidate();
    };
  }, [api, initialize]);

  useEffect(() => {
    const changed = () => {
      setRoute(routeFromHash());
      const match = /^#accept-invite\/([A-Za-z0-9_-]{16,256})$/.exec(
        location.hash,
      );
      setInviteToken(match?.[1] ?? null);
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const routeKey = location.hash;
  useEffect(() => {
    if (phase === 'authenticated')
      document.getElementById('page-title')?.focus();
  }, [routeKey, phase]);
  useEffect(() => {
    const namespace =
      phase === 'anonymous'
        ? 'auth'
        : route.kind === 'settings'
          ? 'settings'
          : route.kind === 'inbox'
            ? 'notifications'
            : 'projects';
    document.title =
      phase === 'checking' || phase === 'unavailable'
        ? 'ArkeBraid'
        : t('pageTitle', { ns: namespace });
    if (phase === 'authenticated' || phase === 'anonymous')
      document.documentElement.removeAttribute('data-booting');
  }, [phase, route.kind, t]);

  const onDisplay = useCallback((patch: Partial<PreferenceDraft>) => {
    draftRevision.current += 1;
    if (Object.prototype.hasOwnProperty.call(patch, 'timezone'))
      setTimezoneTouched(true);
    setDraft((current) => ({ ...current, ...patch }));
    setSavedSuccess(false);
    setSettingsError(null);
  }, []);

  async function login(loginName: string, password: string) {
    const epoch = api.epoch;
    const response = await api.request('/auth/login', loginResponseSchema, {
      method: 'POST',
      body: { login: loginName, password },
      csrf: true,
      ignoreUnauthorized: true,
    });
    if (api.epoch !== epoch) throw new DOMException('', 'AbortError');
    if ('mfa_required' in response) {
      api.setCsrf(response.csrf_token);
      setMfaChallenge(true);
      return;
    }
    await openSession(
      response.principal,
      response.workspace_role,
      response.csrf_token,
      epoch,
    );
  }

  async function verifyMfa(code: string) {
    const epoch = api.epoch;
    const response = await api.request(
      '/auth/mfa/verify',
      loginSuccessResponseSchema,
      {
        method: 'POST',
        body: { code },
        csrf: true,
        ignoreUnauthorized: true,
      },
    );
    if (api.epoch !== epoch) throw new DOMException('', 'AbortError');
    setMfaChallenge(false);
    await openSession(
      response.principal,
      response.workspace_role,
      response.csrf_token,
      epoch,
    );
  }

  async function startOidc() {
    const response = await api.request(
      '/auth/oidc/start',
      oidcStartResponseSchema,
      { method: 'POST', csrf: true, ignoreUnauthorized: true },
    );
    window.location.assign(response.authorization_url);
  }

  async function logout() {
    if (loggingOut) return;
    api.invalidate();
    const epoch = api.epoch;
    setLoggingOut(true);
    setSaving(false);
    setShellError(null);
    drawer.current?.close();
    try {
      await api.request(
        '/auth/logout',
        { parse: () => null },
        { method: 'POST', csrf: true },
      );
      if (api.epoch !== epoch) return;
      api.invalidate();
      draftStore.clearAll();
      clearContentDrafts(api);
      clearProjectSettingsDrafts(api);
      setPrincipal(null);
      setWorkspaceRole('owner');
      setSaved(null);
      setConflict(false);
      setSettingsError(null);
      setSavedSuccess(false);
      setTimezoneTouched(false);
      setDraft((current) => ({ ...current, timezone: 'UTC' }));
      setMfaChallenge(false);
      setExpired(false);
      setPhase('anonymous');
    } catch (failure) {
      if (!aborted(failure) && api.epoch === epoch) {
        setShellError(errorCode(failure));
        setRevision((value) => value + 1);
      }
    } finally {
      setLoggingOut(false);
    }
  }

  async function savePreferences() {
    if (!saved || saving) return;
    const changes = preferenceChanges(draft, saved, timezoneTouched);
    if (changes.timezone !== undefined && !validTimezone(changes.timezone)) {
      setSettingsError('invalid_timezone');
      return;
    }
    const parsed = preferencePatchSchema.safeParse(changes);
    if (!parsed.success) {
      setSettingsError('validation_failed');
      return;
    }
    const intentRevision = draftRevision.current;
    const epoch = api.epoch;
    setSaving(true);
    setSettingsError(null);
    setSavedSuccess(false);
    try {
      const response = await api.request(
        '/preferences',
        preferencesResponseSchema,
        {
          method: 'PATCH',
          body: parsed.data,
          version: saved.version,
          csrf: true,
        },
      );
      if (api.epoch !== epoch) return;
      setSaved(response.preferences);
      if (draftRevision.current === intentRevision) {
        setDraft(toDraft(response.preferences));
        setTimezoneTouched(false);
      }
      setConflict(false);
      setSavedSuccess(true);
    } catch (failure) {
      if (aborted(failure) || api.epoch !== epoch) return;
      if (failure instanceof ApiFailure && failure.status === 409) {
        setConflict(true);
        try {
          const latest = await api.request(
            '/preferences',
            preferencesResponseSchema,
          );
          if (api.epoch === epoch) setSaved(latest.preferences);
        } catch (refreshFailure) {
          if (!aborted(refreshFailure) && api.epoch === epoch)
            setSettingsError(errorCode(refreshFailure));
        }
      } else setSettingsError(errorCode(failure));
    } finally {
      if (api.epoch === epoch) setSaving(false);
    }
  }

  const dirty =
    saved !== null &&
    Object.keys(preferenceChanges(draft, saved, timezoneTouched)).length > 0;
  if (inviteToken)
    return (
      <AcceptInvite
        api={api}
        token={inviteToken}
        onDone={() => {
          location.hash = '';
        }}
      />
    );
  if (phase === 'checking' || phase === 'unavailable')
    return (
      <main
        className="session-gate"
        data-testid="session-gate"
        aria-busy={phase === 'checking'}
      >
        <Brand compact />
        {gateError ? (
          <ErrorNotice code={gateError} onRetry={() => void initialize()} />
        ) : (
          <Spinner />
        )}
      </main>
    );
  if (phase === 'anonymous')
    return (
      <Login
        draft={draft}
        onDisplay={onDisplay}
        onLogin={login}
        expired={expired}
        mfaChallenge={mfaChallenge}
        onMfaVerify={verifyMfa}
        oidcEnabled={oidcEnabled}
        onOidcStart={startOidc}
      />
    );
  if (!principal || !saved) return null;

  const openTask = (projectId: string, taskId: string) => {
    draftStore.setSelectedTask(projectId, taskId);
    location.hash = `projects/${projectId}`;
  };

  const navigate = (hash: string) => {
    location.hash = hash;
  };

  const openNewTask = (projectId: string) => {
    draftStore.setCreateOpen(projectId, true);
    location.hash = `projects/${projectId}/tasks`;
  };

  function closeAfterNavigation(href: string) {
    drawerNavigating.current = location.hash !== href;
    drawer.current?.close();
  }

  function restoreNavigationFocus() {
    setDrawerOpen(false);
    if (drawerNavigating.current) {
      drawerNavigating.current = false;
      return;
    }
    if (menuButton.current?.getClientRects().length) {
      menuButton.current.focus({ preventScroll: true });
    } else {
      sidebar.current
        ?.querySelector<HTMLElement>('a[aria-current="page"]')
        ?.focus({ preventScroll: true });
    }
  }

  const navigation = (mobile = false) => (
    <nav aria-label={t('navigation')} className="primary-navigation">
      <a
        href="#home"
        aria-current={route.kind === 'home' ? 'page' : undefined}
        data-testid={mobile ? 'mobile-nav-home' : 'nav-home'}
        onClick={() => {
          if (mobile) closeAfterNavigation('#home');
        }}
      >
        <House size={20} aria-hidden="true" />
        {t('home', { ns: 'workspace' })}
      </a>
      <a
        href="#projects"
        data-testid={mobile ? 'mobile-nav-projects' : 'nav-projects'}
        aria-current={route.kind === 'projects' ? 'page' : undefined}
        onClick={() => {
          if (mobile) closeAfterNavigation('#projects');
        }}
      >
        <LayoutGrid size={20} aria-hidden="true" />
        {t('projects')}
      </a>
      <a
        href="#search"
        aria-current={route.kind === 'search' ? 'page' : undefined}
        data-testid={mobile ? 'mobile-nav-search' : 'nav-search'}
        onClick={() => {
          if (mobile) closeAfterNavigation('#search');
        }}
      >
        <SearchIcon size={20} aria-hidden="true" />
        {t('search', { ns: 'workspace' })}
      </a>
      {principal.kind === 'human' && (
        <a
          href="#inbox"
          aria-current={route.kind === 'inbox' ? 'page' : undefined}
          data-testid={mobile ? 'mobile-nav-inbox' : 'nav-inbox'}
          onClick={() => {
            if (mobile) closeAfterNavigation('#inbox');
          }}
        >
          <InboxIcon size={20} aria-hidden="true" />
          {t('title', { ns: 'notifications' })}
        </a>
      )}
      <a
        href="#settings"
        data-testid={mobile ? 'mobile-nav-settings' : 'nav-settings'}
        aria-current={route.kind === 'settings' ? 'page' : undefined}
        onClick={() => {
          if (mobile) closeAfterNavigation('#settings');
        }}
      >
        <SettingsIcon size={20} aria-hidden="true" />
        {t('settings')}
        {dirty && (
          <span className="unsaved-dot" aria-label={t('unsavedChanges')} />
        )}
      </a>
    </nav>
  );
  const account = (mobile = false) => (
    <div className="sidebar-account">
      <div className="account-details">
        <span className="avatar" aria-hidden="true">
          {Array.from(principal.display_name)[0]?.toLocaleUpperCase(
            draft.locale,
          )}
        </span>
        <div>
          <strong>{principal.display_name}</strong>
          <small>{t('owner')}</small>
        </div>
      </div>
      <button
        type="button"
        className="logout-button"
        onClick={() => void logout()}
        disabled={loggingOut}
        data-testid={mobile ? 'mobile-logout-button' : 'logout-button'}
      >
        {loggingOut ? (
          <LoaderCircle size={18} className="spin" aria-hidden="true" />
        ) : (
          <LogOut size={18} aria-hidden="true" />
        )}
        {t(loggingOut ? 'signingOut' : 'signOut')}
      </button>
    </div>
  );
  return (
    <div className="app-shell" data-testid="protected-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
      >
        {t('skipToContent')}
      </a>
      <aside ref={sidebar} className="desktop-sidebar">
        <Brand />
        {navigation()}
        <div className="sidebar-bottom">{account()}</div>
      </aside>
      <dialog
        ref={drawer}
        id="mobile-navigation"
        className="mobile-drawer"
        aria-labelledby="mobile-navigation-title"
        data-testid="mobile-navigation"
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const controls = event.currentTarget.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled])',
          );
          const first = controls.item(0);
          const last = controls.item(controls.length - 1);
          if (!first || !last) return;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
        onClose={restoreNavigationFocus}
      >
        <div className="drawer-heading">
          <h2 id="mobile-navigation-title">{t('navigation')}</h2>
          <button
            type="button"
            className="icon-button"
            data-testid="mobile-menu-close"
            aria-label={t('closeMenu')}
            onClick={() => drawer.current?.close()}
          >
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <Brand />
        {navigation(true)}
        <div className="sidebar-bottom">{account(true)}</div>
      </dialog>
      <div className="shell-body">
        <header className="topbar">
          <div className="topbar-leading">
            <button
              ref={menuButton}
              type="button"
              className="icon-button mobile-menu-button"
              data-testid="mobile-menu-open"
              aria-label={t('openMenu')}
              aria-expanded={drawerOpen}
              aria-controls="mobile-navigation"
              onClick={() => {
                drawer.current?.showModal();
                setDrawerOpen(true);
              }}
            >
              <Menu size={23} aria-hidden="true" />
            </button>
            <span className="topbar-mark">
              <FolderOpen size={17} aria-hidden="true" />
              {t('workspace')}
            </span>
          </div>
          <QuickSwitcher
            api={api}
            projectId={
              route.kind === 'projects' ? (route.projectId ?? null) : null
            }
            onTaskOpen={openTask}
            onNavigate={navigate}
            onNewTask={openNewTask}
          />
          {route.kind !== 'settings' && (
            <DisplayControls draft={draft} onChange={onDisplay} compact />
          )}
          {dirty && (
            <a className="unsaved-topbar" href="#settings">
              {t('unsavedChanges')}
              <ArrowRight size={14} aria-hidden="true" />
            </a>
          )}
        </header>
        <main id="main-content" className="main-content" tabIndex={-1}>
          {shellError && <ErrorNotice code={shellError} />}
          {route.kind === 'settings' ? (
            <Settings
              api={api}
              workspaceRole={workspaceRole}
              draft={draft}
              saved={saved}
              onChange={onDisplay}
              onSave={() => void savePreferences()}
              onUseSaved={() => {
                draftRevision.current += 1;
                setDraft(toDraft(saved));
                setTimezoneTouched(false);
                setConflict(false);
                setSettingsError(null);
                setSavedSuccess(false);
              }}
              busy={saving}
              dirty={dirty}
              conflict={conflict}
              error={settingsError}
              success={savedSuccess}
            />
          ) : route.kind === 'home' ? (
            <Home api={api} actorId={principal.id} onTaskOpen={openTask} />
          ) : route.kind === 'search' ? (
            <Search api={api} onTaskOpen={openTask} />
          ) : route.kind === 'inbox' && principal.kind === 'human' ? (
            <Inbox api={api} draft={draft} />
          ) : route.kind === 'projects' && route.projectId ? (
            <ProjectDetail
              key={routeKey}
              api={api}
              id={route.projectId}
              view={route.view}
              draft={draft}
              revision={revision}
              actorId={principal.id}
              actorKind={principal.kind}
              draftStore={draftStore}
              workspaceRole={workspaceRole}
            />
          ) : (
            <ProjectList
              api={api}
              draft={draft}
              revision={revision}
              draftStore={draftStore}
              workspaceRole={workspaceRole}
            />
          )}
        </main>
      </div>
    </div>
  );
}
