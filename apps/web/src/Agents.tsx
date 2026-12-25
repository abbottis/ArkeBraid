import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Copy,
  KeyRound,
  LoaderCircle,
  Trash2,
  Users,
} from 'lucide-react';
import {
  agentDetailResponseSchema,
  agentSummarySchema,
  agentTokenMetadataSchema,
  projectListResponseSchema,
} from '@arkebraid/contracts';
import type { AgentCapability, AgentPreset } from '@arkebraid/contracts';
import { formatInstant, type Locale } from '@arkebraid/i18n';
import { ApiClient, ApiFailure, aborted } from './api.js';
import { errorCode, ErrorNotice, Spinner } from './components.js';

type AgentSummary = ReturnType<typeof agentSummarySchema.parse>;
type AgentTokenMetadata = ReturnType<typeof agentTokenMetadataSchema.parse>;
type AgentDetail = ReturnType<typeof agentDetailResponseSchema.parse>;
type ProjectList = ReturnType<typeof projectListResponseSchema.parse>;

interface TokenDraft {
  label: string;
  expiresAt: string;
}

interface GrantDraft {
  projectId: string;
  level: 'read' | 'write';
  pullEnabled: boolean;
  preset: AgentPreset | null;
  /** Only a touched preset is sent, so an older client never overwrites one. */
  presetTouched: boolean;
  /** True once the owner edits this project's draft; blocks re-seeding. */
  dirty: boolean;
}

/** The explicit owner read for one agent/project pair. */
type GrantCapabilities =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error' }
  | {
      status: 'ready';
      preset: AgentPreset | null;
      level: 'read' | 'write';
      capabilities: AgentCapability[];
    };

const CAPABILITIES: readonly AgentCapability[] = [
  'read',
  'plan',
  'reference',
  'collaborate',
  'execute',
  'propose',
  'maintain',
  'review',
  'human',
];

function grantKey(agentId: string, projectId: string): string {
  return `${agentId}\u0000${projectId}`;
}

/**
 * Seed a freshly selected project's draft from the authoritative read (or the
 * safe new-grant defaults once confirmed absent), but never clobber an edit
 * the owner already made for that same project.
 */
function seedGrantDraft(
  previous: Record<string, GrantDraft>,
  agentId: string,
  projectId: string,
  seed: {
    level: 'read' | 'write';
    pullEnabled: boolean;
    preset: AgentPreset | null;
  },
): Record<string, GrantDraft> {
  const draft = previous[agentId];
  if (draft === undefined || draft.projectId !== projectId || draft.dirty)
    return previous;
  return {
    ...previous,
    [agentId]: {
      ...draft,
      level: seed.level,
      pullEnabled: seed.pullEnabled,
      preset: seed.preset,
      presetTouched: false,
    },
  };
}

/**
 * The PUT body for a grant. An untouched preset is omitted so an older owner
 * client can never overwrite a preset a newer one stored; an explicit Legacy
 * selection sends null to clear it.
 */
export function grantUpdateBody(draft: {
  level: 'read' | 'write';
  pullEnabled: boolean;
  preset: AgentPreset | null;
  presetTouched: boolean;
}): {
  level: 'read' | 'write';
  pull_enabled: boolean;
  preset?: AgentPreset | null;
} {
  return {
    level: draft.level,
    pull_enabled: draft.pullEnabled,
    ...(draft.presetTouched ? { preset: draft.preset } : {}),
  };
}

/** Capabilities in the fixed display order, never the server's order. */
export function orderedCapabilities(
  capabilities: readonly AgentCapability[],
): AgentCapability[] {
  return CAPABILITIES.filter((capability) => capabilities.includes(capability));
}

interface Disclosure {
  token: AgentTokenMetadata;
  value: string;
  apiOrigin: string;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function defaultTokenDraft(): TokenDraft {
  return {
    label: '',
    expiresAt: toLocalInput(
      new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
    ),
  };
}

function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export const AGENT_PROJECT_PAGE_LIMIT = 100;

/** First page and every cursor page use the same limit contract. */
export function agentProjectPageUrl(cursor: string | null): string {
  const query = new URLSearchParams({
    limit: String(AGENT_PROJECT_PAGE_LIMIT),
  });
  if (cursor !== null) query.set('cursor', cursor);
  return `/projects?${query.toString()}`;
}

/** Appends a page without duplicating projects already shown. */
export function appendAgentProjects(
  current: ReadonlyArray<ProjectList['projects'][number]>,
  page: ReadonlyArray<ProjectList['projects'][number]>,
): ProjectList['projects'] {
  const seen = new Set(current.map((project) => project.id));
  return [...current, ...page.filter((project) => !seen.has(project.id))];
}

/** Fetches one cursor page and rejects if the request was cancelled. */
export async function requestAgentProjectPage(
  api: Pick<ApiClient, 'request'>,
  cursor: string | null,
  signal: AbortSignal,
): Promise<ProjectList> {
  const page = await api.request(
    agentProjectPageUrl(cursor),
    projectListResponseSchema,
    { signal },
  );
  if (signal.aborted) throw new DOMException('Request aborted', 'AbortError');
  return page;
}

/**
 * Shared confirmation dialog. Native dialog semantics keep focus inside the
 * prompt and make Escape cancel without performing the destructive action.
 */
function ConfirmationDialog({
  titleId,
  title,
  description,
  cancelLabel,
  confirmLabel,
  confirmTestId,
  onCancel,
  onConfirm,
}: {
  titleId: string;
  title: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  confirmTestId: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const restore = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = panel.current;
    if (dialog === null) return;
    restore.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-confirm-cancel]')?.focus();
    return () => {
      restore.current?.focus();
      restore.current = null;
    };
  }, []);

  function close() {
    panel.current?.close();
    onCancel();
  }

  return (
    <dialog
      ref={panel}
      className="confirmation confirmation-dialog"
      role="alertdialog"
      aria-labelledby={titleId}
      data-testid={`${confirmTestId}-dialog`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={onCancel}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not([disabled])',
          ),
        );
        const first = controls[0];
        const last = controls.at(-1);
        if (first === undefined || last === undefined) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <p id={titleId}>{title}</p>
      <p>{description}</p>
      <div className="confirmation__actions">
        <button
          type="button"
          className="button button-secondary"
          data-confirm-cancel
          onClick={close}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className="button button-danger"
          data-testid={confirmTestId}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Owner-only agent administration. The section is rendered inside Settings and
 * performs its own scoped loads and mutations; it never shares the preference
 * form state.
 */
export function Agents({
  api,
  locale,
  timezone,
}: {
  api: ApiClient;
  locale: Locale;
  timezone: string;
}) {
  const { t } = useTranslation('agents');
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [apiOrigin, setApiOrigin] = useState('');
  const [projects, setProjects] = useState<ProjectList['projects']>([]);
  const [projectCursor, setProjectCursor] = useState<string | null>(null);
  const [loadingMoreProjects, setLoadingMoreProjects] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [details, setDetails] = useState<Record<string, AgentDetail>>({});
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});
  const [tokenDrafts, setTokenDrafts] = useState<Record<string, TokenDraft>>(
    {},
  );
  const [grantDrafts, setGrantDrafts] = useState<Record<string, GrantDraft>>(
    {},
  );
  const [grantCapabilities, setGrantCapabilities] = useState<
    Record<string, GrantCapabilities>
  >({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [disclosure, setDisclosure] = useState<Disclosure | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [confirmToken, setConfirmToken] = useState<{
    agentId: string;
    tokenId: string;
    label: string;
  } | null>(null);
  const [confirmGrant, setConfirmGrant] = useState<{
    agentId: string;
    projectId: string;
    projectName: string;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const projectsRequest = useRef<AbortController | null>(null);
  const loadMoreRequest = useRef<AbortController | null>(null);

  const markBusy = useCallback((key: string, on: boolean) => {
    setBusy((previous) => {
      const next = new Set(previous);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    projectsRequest.current?.abort();
    loadMoreRequest.current?.abort();
    const controller = new AbortController();
    projectsRequest.current = controller;
    setLoading(true);
    setError(null);
    setProjectCursor(null);
    setLoadingMoreProjects(false);
    try {
      const [agentList, projectList] = await Promise.all([
        api.listAgents({ signal: controller.signal }),
        api.request(agentProjectPageUrl(null), projectListResponseSchema, {
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted) return;
      setAgents(agentList.agents);
      setApiOrigin(agentList.api_origin);
      setProjects(projectList.projects);
      setProjectCursor(projectList.next_cursor);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [api]);

  const loadMoreProjects = useCallback(async () => {
    if (projectCursor === null || loadingMoreProjects) return;
    loadMoreRequest.current?.abort();
    const controller = new AbortController();
    loadMoreRequest.current = controller;
    setLoadingMoreProjects(true);
    try {
      const page = await requestAgentProjectPage(
        api,
        projectCursor,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setProjects((current) => appendAgentProjects(current, page.projects));
      setProjectCursor(page.next_cursor);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (!controller.signal.aborted) setLoadingMoreProjects(false);
    }
  }, [api, projectCursor, loadingMoreProjects]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      projectsRequest.current?.abort();
      loadMoreRequest.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (disclosure) dialog.current?.showModal();
  }, [disclosure]);

  function fetchDetail(agentId: string) {
    const key = `detail:${agentId}`;
    markBusy(key, true);
    void (async () => {
      try {
        const detail = await api.getAgent(agentId);
        setDetails((previous) => ({ ...previous, [agentId]: detail }));
        setDetailErrors((previous) => {
          if (!(agentId in previous)) return previous;
          const next = { ...previous };
          delete next[agentId];
          return next;
        });
      } catch (failure) {
        if (!aborted(failure))
          setDetailErrors((previous) => ({
            ...previous,
            [agentId]: errorCode(failure),
          }));
      } finally {
        markBusy(key, false);
      }
    })();
  }

  function openDetail(agentId: string) {
    setExpanded((previous) => new Set(previous).add(agentId));
    if (details[agentId] || detailErrors[agentId]) return;
    fetchDetail(agentId);
  }

  function closeDetail(agentId: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      next.delete(agentId);
      return next;
    });
  }

  async function create() {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setNameError(t('nameRequired'));
      return;
    }
    if (Array.from(trimmed).length > 200) {
      setNameError(t('nameInvalid'));
      return;
    }
    setCreating(true);
    setNameError(null);
    try {
      const result = await api.createAgent(trimmed);
      setAgents((previous) =>
        previous === null ? [result.agent] : [...previous, result.agent],
      );
      setName('');
      setStatus(t('statusCreated'));
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      setCreating(false);
    }
  }

  async function issueToken(agentId: string) {
    const draft = tokenDrafts[agentId] ?? defaultTokenDraft();
    const expiresAt = fromLocalInput(draft.expiresAt);
    if (expiresAt.length === 0) {
      setError('validation_failed');
      return;
    }
    const key = `issue:${agentId}`;
    markBusy(key, true);
    try {
      const result = await api.issueAgentToken(agentId, {
        label: draft.label,
        expires_at: expiresAt,
      });
      setDetails((previous) => {
        const current = previous[agentId];
        if (current === undefined) return previous;
        return {
          ...previous,
          [agentId]: { ...current, tokens: [...current.tokens, result.token] },
        };
      });
      setCopied(false);
      setCopyFailed(false);
      setDisclosure({
        token: result.token,
        value: result.token_value,
        apiOrigin: result.api_origin,
      });
      setStatus(t('statusTokenIssued'));
    } catch (failure) {
      if (!aborted(failure)) {
        setError(errorCode(failure));
        // An ambiguous issuance may have created a token. Refresh the metadata
        // so the owner can see and revoke it; never retry the issuance mutation.
        fetchDetail(agentId);
      }
    } finally {
      markBusy(key, false);
    }
  }

  async function revokeToken() {
    if (confirmToken === null) return;
    const { agentId, tokenId } = confirmToken;
    setConfirmToken(null);
    const key = `revoke:${agentId}:${tokenId}`;
    markBusy(key, true);
    try {
      await api.revokeAgentToken(agentId, tokenId);
      setDetails((previous) => {
        const current = previous[agentId];
        if (current === undefined) return previous;
        return {
          ...previous,
          [agentId]: {
            ...current,
            tokens: current.tokens.map((token) =>
              token.id === tokenId
                ? { ...token, revoked_at: new Date().toISOString() }
                : token,
            ),
          },
        };
      });
      setStatus(t('statusTokenRevoked'));
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      markBusy(key, false);
    }
  }

  function loadGrantCapabilities(agentId: string, projectId: string) {
    if (projectId.length === 0) return;
    const key = grantKey(agentId, projectId);
    setGrantCapabilities((previous) => ({
      ...previous,
      [key]: { status: 'loading' },
    }));
    void (async () => {
      try {
        const result = await api.getProjectGrant(projectId, agentId);
        setGrantCapabilities((previous) => {
          if (previous[key]?.status !== 'loading') return previous;
          return {
            ...previous,
            [key]: {
              status: 'ready',
              preset: result.grant.preset,
              level: result.grant.level,
              capabilities: result.grant.capabilities,
            },
          };
        });
        // Seed the whole draft from the authoritative read unless the owner
        // already edited this project, so a preset-only save keeps the real
        // level and pull instead of read/false.
        setGrantDrafts((previous) =>
          seedGrantDraft(previous, agentId, projectId, {
            level: result.grant.level,
            pullEnabled: result.grant.pull_enabled,
            preset: result.grant.preset,
          }),
        );
      } catch (failure) {
        if (!aborted(failure)) {
          const missing =
            failure instanceof ApiFailure && failure.code === 'not_found';
          setGrantCapabilities((previous) => ({
            ...previous,
            [key]: missing ? { status: 'missing' } : { status: 'error' },
          }));
          if (missing)
            // Confirmed absent: seed the safe new-grant defaults, still
            // guarded by any edit the owner already made for this project.
            setGrantDrafts((previous) =>
              seedGrantDraft(previous, agentId, projectId, {
                level: 'read',
                pullEnabled: false,
                preset: null,
              }),
            );
        }
      }
    })();
  }

  async function saveGrant(agentId: string) {
    const draft = grantDrafts[agentId];
    if (draft === undefined || draft.projectId.length === 0) return;
    const key = `grant:${agentId}`;
    markBusy(key, true);
    try {
      const result = await api.setProjectGrant(
        draft.projectId,
        agentId,
        grantUpdateBody(draft),
      );
      setDetails((previous) => {
        const current = previous[agentId];
        if (current === undefined) return previous;
        const grants = current.grants.filter(
          (grant) => grant.project_id !== result.grant.project_id,
        );
        grants.push(result.grant);
        grants.sort((left, right) =>
          left.project_name.localeCompare(right.project_name),
        );
        return { ...previous, [agentId]: { ...current, grants } };
      });
      // A successful save owns the preset it sent. Clear the touched flag so
      // the next level/pull-only edit omits the field and never re-sends a
      // stale preset over another owner's newer choice. Clear only when the
      // same selection still carries the same preset; a newer local change is
      // preserved and stays explicit.
      setGrantDrafts((previous) => {
        const current = previous[agentId];
        if (
          current === undefined ||
          current.projectId !== draft.projectId ||
          current.preset !== draft.preset ||
          !current.presetTouched
        )
          return previous;
        return {
          ...previous,
          [agentId]: { ...current, presetTouched: false },
        };
      });
      // Re-read the explicit grant so the shown preset and capabilities are
      // the stored ones, never a client-side guess.
      loadGrantCapabilities(agentId, draft.projectId);
      setStatus(
        result.changed ? t('statusGrantSaved') : t('statusGrantUnchanged'),
      );
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      markBusy(key, false);
    }
  }

  async function revokeGrant() {
    if (confirmGrant === null) return;
    const { agentId, projectId } = confirmGrant;
    setConfirmGrant(null);
    const key = `revoke-grant:${agentId}:${projectId}`;
    markBusy(key, true);
    try {
      await api.revokeProjectGrant(projectId, agentId);
      setDetails((previous) => {
        const current = previous[agentId];
        if (current === undefined) return previous;
        return {
          ...previous,
          [agentId]: {
            ...current,
            grants: current.grants.filter(
              (grant) => grant.project_id !== projectId,
            ),
          },
        };
      });
      // Invalidate this project's cached read and draft so a stale grant
      // cannot silently recreate the revoked grant.
      setGrantCapabilities((previous) => {
        const cacheKey = grantKey(agentId, projectId);
        if (!(cacheKey in previous)) return previous;
        const next = { ...previous };
        delete next[cacheKey];
        return next;
      });
      setGrantDrafts((previous) => {
        const draft = previous[agentId];
        if (draft === undefined || draft.projectId !== projectId)
          return previous;
        return {
          ...previous,
          [agentId]: {
            projectId,
            level: 'read',
            pullEnabled: false,
            preset: null,
            presetTouched: false,
            dirty: false,
          },
        };
      });
      setStatus(t('statusGrantRevoked'));
    } catch (failure) {
      if (!aborted(failure)) setError(errorCode(failure));
    } finally {
      markBusy(key, false);
    }
  }

  async function copyToken() {
    if (disclosure === null) return;
    try {
      await navigator.clipboard.writeText(disclosure.value);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }

  function closeDisclosure() {
    dialog.current?.close();
    setDisclosure(null);
  }

  const tokenDraft = (agentId: string): TokenDraft =>
    tokenDrafts[agentId] ?? defaultTokenDraft();
  const grantDraft = (agentId: string): GrantDraft =>
    grantDrafts[agentId] ?? {
      projectId: '',
      level: 'read',
      pullEnabled: false,
      preset: null,
      presetTouched: false,
      dirty: false,
    };

  const grantCapabilitiesFor = (agentId: string): GrantCapabilities =>
    grantCapabilities[grantKey(agentId, grantDraft(agentId).projectId)] ?? {
      status: 'idle',
    };

  return (
    <section
      className="content-card settings-card"
      data-testid="agents-section"
      aria-labelledby="agents-title"
    >
      <div className="settings-section-intro">
        <span className="section-icon" aria-hidden="true">
          <Users size={22} strokeWidth={1.8} />
        </span>
        <div>
          <h2 id="agents-title">{t('title')}</h2>
          <p>{t('description')}</p>
        </div>
      </div>

      {error !== null && (
        <ErrorNotice
          code={error}
          onRetry={() => void load()}
          id="agents-error"
        />
      )}
      {status !== null && (
        <p className="save-status" role="status" data-testid="agents-status">
          {status}
        </p>
      )}

      {apiOrigin.length > 0 && (
        <div className="agent-connection">
          <h3>{t('connectionTitle')}</h3>
          <p>{t('connectionDescription')}</p>
          <label htmlFor="agents-api-origin">{t('apiOriginLabel')}</label>
          <code id="agents-api-origin" data-testid="agents-api-origin">
            {apiOrigin}
          </code>
          <p className="field-help">{t('apiOriginHelp')}</p>
        </div>
      )}

      {loading ? (
        <Spinner />
      ) : (
        agents !== null && (
          <>
            <div className="agent-create">
              <label htmlFor="agent-name">{t('nameLabel')}</label>
              <div className="field-row">
                <input
                  id="agent-name"
                  data-testid="agent-name"
                  value={name}
                  maxLength={200}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (nameError !== null) setNameError(null);
                  }}
                  aria-invalid={nameError !== null}
                  aria-describedby={
                    nameError !== null ? 'agent-name-error' : undefined
                  }
                />
                <button
                  type="button"
                  className="button button-primary"
                  data-testid="agent-create"
                  disabled={creating || name.trim().length === 0}
                  onClick={() => void create()}
                >
                  {creating ? (
                    <LoaderCircle
                      size={18}
                      className="spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  {creating ? t('creating') : t('create')}
                </button>
              </div>
              {nameError !== null && (
                <p className="form-error" id="agent-name-error" role="alert">
                  {nameError}
                </p>
              )}
              <p className="field-help">{t('createDescription')}</p>
            </div>

            {projectCursor !== null && (
              <div className="agent-projects-more">
                <button
                  type="button"
                  className="button button-secondary"
                  data-testid="agents-load-more-projects"
                  disabled={loadingMoreProjects}
                  onClick={() => void loadMoreProjects()}
                >
                  {loadingMoreProjects
                    ? t('loadingMore', { ns: 'projects' })
                    : t('loadMore', { ns: 'projects' })}
                </button>
                <p className="field-help">{t('loadMoreProjectsHelp')}</p>
              </div>
            )}

            {agents.length === 0 ? (
              <p className="empty-state" data-testid="agents-empty">
                {t('empty')}
              </p>
            ) : (
              <ul className="agent-list">
                {agents.map((agent) => {
                  const detail = details[agent.id];
                  const detailError = detailErrors[agent.id];
                  const isExpanded = expanded.has(agent.id);
                  const grantState = grantCapabilitiesFor(agent.id);
                  const presetLoadable =
                    grantState.status === 'ready' ||
                    grantState.status === 'missing';
                  return (
                    <li
                      key={agent.id}
                      className="agent-card"
                      data-testid={`agent-card-${agent.id}`}
                    >
                      <div className="agent-card__header">
                        <div>
                          <span className="agent-card__name">{agent.name}</span>
                          <span
                            className={`badge ${
                              agent.status === 'active'
                                ? 'badge-agent'
                                : 'badge-muted'
                            }`}
                          >
                            {agent.status === 'active'
                              ? t('statusActive')
                              : t('statusDisabled')}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="text-button"
                          data-testid={`agent-manage-${agent.id}`}
                          aria-expanded={isExpanded}
                          onClick={() =>
                            isExpanded
                              ? closeDetail(agent.id)
                              : openDetail(agent.id)
                          }
                        >
                          {isExpanded ? t('manageClose') : t('manage')}
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="agent-card__body">
                          {detailError !== undefined && (
                            <ErrorNotice
                              code={detailError}
                              onRetry={() => {
                                setDetailErrors((previous) => {
                                  const next = { ...previous };
                                  delete next[agent.id];
                                  return next;
                                });
                                openDetail(agent.id);
                              }}
                            />
                          )}
                          {detail === undefined && detailError === undefined ? (
                            <Spinner />
                          ) : null}
                          {detail !== undefined && (
                            <>
                              <section
                                className="agent-tokens"
                                aria-labelledby={`tokens-${agent.id}`}
                              >
                                <h3 id={`tokens-${agent.id}`}>
                                  <KeyRound size={16} aria-hidden="true" />{' '}
                                  {t('tokensTitle')}
                                </h3>
                                {detail.tokens.length === 0 ? (
                                  <p>{t('tokensEmpty')}</p>
                                ) : (
                                  <ul className="token-list">
                                    {detail.tokens.map((token) => (
                                      <li
                                        key={token.id}
                                        className="token-list__item"
                                      >
                                        <div>
                                          <span>
                                            {token.label.length > 0
                                              ? token.label
                                              : '—'}
                                          </span>
                                          <span
                                            className={
                                              token.revoked_at
                                                ? 'badge badge-muted'
                                                : 'badge'
                                            }
                                          >
                                            {token.revoked_at
                                              ? t('revokedBadge')
                                              : `${t('expiresLabel')}: ${formatInstant(
                                                  token.expires_at,
                                                  locale,
                                                  timezone,
                                                )}`}
                                          </span>
                                        </div>
                                        {token.revoked_at === null && (
                                          <button
                                            type="button"
                                            className="text-button"
                                            data-testid={`agent-token-revoke-${token.id}`}
                                            disabled={busy.has(
                                              `revoke:${agent.id}:${token.id}`,
                                            )}
                                            onClick={() =>
                                              setConfirmToken({
                                                agentId: agent.id,
                                                tokenId: token.id,
                                                label: token.label,
                                              })
                                            }
                                          >
                                            <Trash2
                                              size={15}
                                              aria-hidden="true"
                                            />
                                            {t('revoke')}
                                          </button>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                <div className="form-field">
                                  <label htmlFor={`token-label-${agent.id}`}>
                                    {t('tokenLabel')}
                                  </label>
                                  <input
                                    id={`token-label-${agent.id}`}
                                    value={tokenDraft(agent.id).label}
                                    maxLength={200}
                                    onChange={(event) =>
                                      setTokenDrafts((previous) => ({
                                        ...previous,
                                        [agent.id]: {
                                          ...tokenDraft(agent.id),
                                          label: event.target.value,
                                        },
                                      }))
                                    }
                                  />
                                  <p className="field-help">
                                    {t('tokenLabelHelp')}
                                  </p>
                                </div>
                                <div className="form-field">
                                  <label htmlFor={`token-expires-${agent.id}`}>
                                    {t('expiresLabel')}
                                  </label>
                                  <input
                                    id={`token-expires-${agent.id}`}
                                    type="datetime-local"
                                    value={tokenDraft(agent.id).expiresAt}
                                    onChange={(event) =>
                                      setTokenDrafts((previous) => ({
                                        ...previous,
                                        [agent.id]: {
                                          ...tokenDraft(agent.id),
                                          expiresAt: event.target.value,
                                        },
                                      }))
                                    }
                                  />
                                  <p className="field-help">
                                    {t('expiresHelp')}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  className="button button-secondary"
                                  data-testid={`agent-token-issue-${agent.id}`}
                                  disabled={busy.has(`issue:${agent.id}`)}
                                  onClick={() => void issueToken(agent.id)}
                                >
                                  {busy.has(`issue:${agent.id}`) ? (
                                    <LoaderCircle
                                      size={18}
                                      className="spin"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {busy.has(`issue:${agent.id}`)
                                    ? t('issuing')
                                    : t('issue')}
                                </button>
                              </section>

                              <section
                                className="agent-grants"
                                aria-labelledby={`grants-${agent.id}`}
                              >
                                <h3 id={`grants-${agent.id}`}>
                                  {t('grantsTitle')}
                                </h3>
                                {detail.grants.length === 0 ? (
                                  <p>{t('grantsEmpty')}</p>
                                ) : (
                                  <ul className="grant-list">
                                    {detail.grants.map((grant) => (
                                      <li
                                        key={grant.project_id}
                                        className="grant-list__item"
                                        data-testid={`agent-grant-${grant.project_id}`}
                                      >
                                        <span>{grant.project_name}</span>
                                        <span className="badge">
                                          {grant.level === 'write'
                                            ? t('levelWrite')
                                            : t('levelRead')}
                                          {grant.pull_enabled ? ' + pull' : ''}
                                        </span>
                                        <button
                                          type="button"
                                          className="text-button"
                                          data-testid={`agent-grant-revoke-${grant.project_id}`}
                                          disabled={busy.has(
                                            `revoke-grant:${agent.id}:${grant.project_id}`,
                                          )}
                                          onClick={() =>
                                            setConfirmGrant({
                                              agentId: agent.id,
                                              projectId: grant.project_id,
                                              projectName: grant.project_name,
                                            })
                                          }
                                        >
                                          <Trash2
                                            size={15}
                                            aria-hidden="true"
                                          />
                                          {t('revokeGrant')}
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                <div className="form-field">
                                  <label htmlFor={`grant-project-${agent.id}`}>
                                    {t('projectLabel')}
                                  </label>
                                  <select
                                    id={`grant-project-${agent.id}`}
                                    value={grantDraft(agent.id).projectId}
                                    onChange={(event) => {
                                      const projectId = event.target.value;
                                      setGrantDrafts((previous) => ({
                                        ...previous,
                                        [agent.id]: {
                                          projectId,
                                          level: 'read',
                                          pullEnabled: false,
                                          preset: null,
                                          presetTouched: false,
                                          dirty: false,
                                        },
                                      }));
                                      loadGrantCapabilities(
                                        agent.id,
                                        projectId,
                                      );
                                    }}
                                  >
                                    <option value="">
                                      {t('projectLabel')}
                                    </option>
                                    {projects.map((project) => (
                                      <option
                                        key={project.id}
                                        value={project.id}
                                      >
                                        {project.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="form-field">
                                  <label htmlFor={`grant-level-${agent.id}`}>
                                    {t('levelLabel')}
                                  </label>
                                  <select
                                    id={`grant-level-${agent.id}`}
                                    value={grantDraft(agent.id).level}
                                    onChange={(event) =>
                                      setGrantDrafts((previous) => ({
                                        ...previous,
                                        [agent.id]: {
                                          ...grantDraft(agent.id),
                                          level: event.target.value as
                                            'read' | 'write',
                                          pullEnabled:
                                            grantDraft(agent.id).pullEnabled &&
                                            event.target.value === 'write',
                                          dirty: true,
                                        },
                                      }))
                                    }
                                  >
                                    <option value="read">
                                      {t('levelRead')}
                                    </option>
                                    <option value="write">
                                      {t('levelWrite')}
                                    </option>
                                  </select>
                                </div>
                                <div className="form-field">
                                  <label htmlFor={`grant-preset-${agent.id}`}>
                                    {t('presetLabel')}
                                  </label>
                                  <select
                                    id={`grant-preset-${agent.id}`}
                                    data-testid={`grant-preset-${agent.id}`}
                                    value={
                                      grantDraft(agent.id).preset ?? 'legacy'
                                    }
                                    disabled={
                                      !presetLoadable ||
                                      busy.has(`grant:${agent.id}`)
                                    }
                                    onChange={(event) => {
                                      const value = event.target.value;
                                      setGrantDrafts((previous) => ({
                                        ...previous,
                                        [agent.id]: {
                                          ...grantDraft(agent.id),
                                          preset:
                                            value === 'legacy'
                                              ? null
                                              : (value as AgentPreset),
                                          presetTouched: true,
                                          dirty: true,
                                        },
                                      }));
                                    }}
                                  >
                                    <option value="legacy">
                                      {t('presetLegacy')}
                                    </option>
                                    <option value="planner">
                                      {t('presetPlanner')}
                                    </option>
                                    <option value="worker">
                                      {t('presetWorker')}
                                    </option>
                                    <option value="reviewer">
                                      {t('presetReviewer')}
                                    </option>
                                  </select>
                                  <p className="field-help">
                                    {t('presetHelp')}
                                  </p>
                                </div>
                                {grantState.status === 'ready' && (
                                  <div className="form-field">
                                    <p className="field-label">
                                      {t('capabilitiesTitle')}
                                    </p>
                                    <ul className="capability-list">
                                      {orderedCapabilities(
                                        grantState.capabilities,
                                      ).map((capability) => (
                                        <li
                                          key={capability}
                                          data-testid={`grant-capability-${agent.id}-${capability}`}
                                        >
                                          {t(
                                            `capability${capability[0]!.toUpperCase()}${capability.slice(1)}`,
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                    {grantState.level === 'read' &&
                                    grantState.preset !== null ? (
                                      <p className="field-help">
                                        {t('presetDormant')}
                                      </p>
                                    ) : null}
                                  </div>
                                )}
                                {grantState.status === 'missing' && (
                                  <p className="field-help">
                                    {t('grantNotConfigured')}
                                  </p>
                                )}
                                {grantState.status === 'loading' && (
                                  <p className="field-help">
                                    {t('grantLoading')}
                                  </p>
                                )}
                                {grantState.status === 'error' && (
                                  <p className="field-help" role="alert">
                                    {t('grantLoadFailed')}
                                  </p>
                                )}
                                <div className="checkbox-field">
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={grantDraft(agent.id).pullEnabled}
                                      disabled={
                                        grantDraft(agent.id).level !== 'write'
                                      }
                                      onChange={(event) =>
                                        setGrantDrafts((previous) => ({
                                          ...previous,
                                          [agent.id]: {
                                            ...grantDraft(agent.id),
                                            pullEnabled: event.target.checked,
                                            dirty: true,
                                          },
                                        }))
                                      }
                                    />
                                    {t('pullLabel')}
                                  </label>
                                  <p className="field-help">{t('pullHelp')}</p>
                                </div>
                                <button
                                  type="button"
                                  className="button button-secondary"
                                  data-testid={`agent-grant-save-${agent.id}`}
                                  disabled={
                                    grantDraft(agent.id).projectId.length ===
                                      0 ||
                                    busy.has(`grant:${agent.id}`) ||
                                    grantState.status === 'loading' ||
                                    grantState.status === 'error'
                                  }
                                  onClick={() => void saveGrant(agent.id)}
                                >
                                  {busy.has(`grant:${agent.id}`) ? (
                                    <LoaderCircle
                                      size={18}
                                      className="spin"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {busy.has(`grant:${agent.id}`)
                                    ? t('savingGrant')
                                    : t('saveGrant')}
                                </button>
                              </section>
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )
      )}

      {confirmToken !== null && (
        <ConfirmationDialog
          titleId="confirm-token-title"
          title={t('confirmTokenTitle')}
          description={t('confirmTokenDescription')}
          cancelLabel={t('cancel')}
          confirmLabel={t('confirm')}
          confirmTestId="confirm-token"
          onCancel={() => setConfirmToken(null)}
          onConfirm={() => void revokeToken()}
        />
      )}

      {confirmGrant !== null && (
        <ConfirmationDialog
          titleId="confirm-grant-title"
          title={t('confirmGrantTitle')}
          description={t('confirmGrantDescription')}
          cancelLabel={t('cancel')}
          confirmLabel={t('confirm')}
          confirmTestId="confirm-grant"
          onCancel={() => setConfirmGrant(null)}
          onConfirm={() => void revokeGrant()}
        />
      )}

      <dialog
        ref={dialog}
        className="agent-dialog"
        aria-labelledby="agent-token-reveal-title"
        data-testid="agent-token-dialog"
        onClose={() => setDisclosure(null)}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const controls = event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled])',
          );
          const first = controls.item(0);
          const last = controls.item(controls.length - 1);
          if (first === null || last === null) return;
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        {disclosure !== null && (
          <div>
            <h2 id="agent-token-reveal-title">{t('revealTitle')}</h2>
            <p>{t('revealDescription')}</p>
            <label htmlFor="agent-token-value">{t('tokenValueLabel')}</label>
            <div className="token-value">
              <input
                id="agent-token-value"
                data-testid="agent-token-value"
                readOnly
                value={disclosure.value}
                onFocus={(event) => event.target.select()}
              />
              <button
                type="button"
                className="button button-secondary"
                data-testid="agent-token-copy"
                onClick={() => void copyToken()}
              >
                {copied ? (
                  <Check size={16} aria-hidden="true" />
                ) : (
                  <Copy size={16} aria-hidden="true" />
                )}
                {copied ? t('copied') : t('copy')}
              </button>
            </div>
            {copyFailed && (
              <p className="form-error" role="alert">
                {t('copyFailed')}
              </p>
            )}
            <p className="field-help">
              {t('apiOriginLabel')}: <code>{disclosure.apiOrigin}</code>
            </p>
            <div className="form-actions">
              <button
                type="button"
                className="button button-primary"
                data-testid="agent-token-done"
                onClick={closeDisclosure}
              >
                {t('done')}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
