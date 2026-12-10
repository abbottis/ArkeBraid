import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search as SearchIcon } from 'lucide-react';
import { ApiClient } from './api.js';
import { ErrorNotice, Spinner } from './components.js';
import { useCollection } from './ProjectCollaboration.js';
import { readResults, type Hit } from './Search.js';

const searchLimit = 20;
const queryDelay = 150;

function platformHint(): string {
  if (typeof navigator === 'undefined') return 'Ctrl K';
  const platform =
    `${navigator.userAgent} ${navigator.platform ?? ''}`.toLowerCase();
  return platform.includes('mac') ||
    platform.includes('iphone') ||
    platform.includes('ipad')
    ? '⌘K'
    : 'Ctrl K';
}

function destination(hit: Hit): string {
  if (hit.kind === 'question')
    return `#projects/${hit.project_id}/questions/${hit.id}`;
  if (hit.kind === 'idea') return `#projects/${hit.project_id}/ideas/${hit.id}`;
  return `#projects/${hit.project_id}`;
}

function SearchResults({
  api,
  query,
  onTaskOpen,
  onNavigate,
}: {
  api: ApiClient;
  query: string;
  onTaskOpen: (projectId: string, taskId: string) => void;
  onNavigate: (hash: string) => void;
}) {
  const { t } = useTranslation('workspace');
  const path = `/search?${new URLSearchParams({ q: query })}`;
  const results = useCollection(api, path, readResults, {
    limit: searchLimit,
  });
  return (
    <>
      {results.error && (
        <ErrorNotice code={results.error} onRetry={results.retry} />
      )}
      {results.loading && <Spinner />}
      {!results.loading && !results.error && results.items.length === 0 && (
        <p className="quick-switcher-empty" role="status">
          {t('searchView.noResults')}
        </p>
      )}
      {results.items.length > 0 && (
        <ul
          className="quick-switcher-list"
          aria-label={t('searchView.results', { query })}
        >
          {results.items.map((row) => {
            const { hit } = row;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className="quick-switcher-row"
                  data-quick-row
                  onClick={() => {
                    if (hit.kind === 'task') onTaskOpen(hit.project_id, hit.id);
                    else onNavigate(destination(hit));
                  }}
                >
                  <span className="quick-switcher-kind">
                    {t(`searchView.kind.${hit.kind}`)}
                  </span>
                  <span className="quick-switcher-row-main">
                    <span className="quick-switcher-row-title">
                      {hit.title}
                    </span>
                    {hit.kind !== 'project' && (
                      <span className="quick-switcher-row-project">
                        {hit.project_title}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {results.nextCursor && (
        <button
          type="button"
          className="quick-switcher-more"
          data-quick-row
          onClick={results.more}
          disabled={results.busy}
        >
          {results.busy ? t('loading', { ns: 'common' }) : t('searchView.more')}
        </button>
      )}
    </>
  );
}

export interface QuickSwitcherProps {
  api: ApiClient;
  projectId: string | null;
  onTaskOpen: (projectId: string, taskId: string) => void;
  onNavigate: (hash: string) => void;
  onNewTask: (projectId: string) => void;
}

export function QuickSwitcher({
  api,
  projectId,
  onTaskOpen,
  onNavigate,
  onNewTask,
}: QuickSwitcherProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoreFocusAfterClose = useRef(false);
  const hint = useMemo(platformHint, []);

  const close = useCallback((restoreFocus = true) => {
    setQuery('');
    setDebouncedQuery('');
    restoreFocusAfterClose.current = restoreFocus;
    setOpen(false);
  }, []);

  const openSwitcher = useCallback(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setOpen(true);
  }, []);

  useEffect(() => {
    if (open || !restoreFocusAfterClose.current) return;
    restoreFocusAfterClose.current = false;
    const target = returnFocus.current;
    if (target && document.contains(target))
      target.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (open) close();
      else openSwitcher();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close, openSwitcher]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!query) {
      setDebouncedQuery('');
      return;
    }
    const id = window.setTimeout(
      () => setDebouncedQuery(query.trim().slice(0, 128)),
      queryDelay,
    );
    return () => window.clearTimeout(id);
  }, [query]);

  const navigate = useCallback(
    (hash: string) => {
      close();
      onNavigate(hash);
    },
    [close, onNavigate],
  );

  const openTask = useCallback(
    (taskProjectId: string, taskId: string) => {
      close();
      onTaskOpen(taskProjectId, taskId);
    },
    [close, onTaskOpen],
  );

  const openQuestions = useCallback(() => {
    navigate(projectId ? `#projects/${projectId}/questions` : '#home');
  }, [navigate, projectId]);

  const openResumableWork = useCallback(() => {
    navigate(projectId ? `#projects/${projectId}/assigned` : '#home');
  }, [navigate, projectId]);

  const startNewTask = useCallback(() => {
    // Without an active project, route to the project list so the user picks
    // one explicitly. The project list order is not a user choice and may
    // include read-only projects.
    if (projectId) {
      close();
      onNewTask(projectId);
      return;
    }
    navigate('#projects');
  }, [projectId, close, onNewTask, navigate]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rows = Array.from(
      dialog.querySelectorAll<HTMLElement>('[data-quick-row]'),
    );
    const first = rows[0];
    const last = rows[rows.length - 1];
    if (!first || !last) return;
    const current = document.activeElement;
    const index = current instanceof HTMLElement ? rows.indexOf(current) : -1;
    event.preventDefault();
    if (event.key === 'ArrowDown') {
      if (index === -1) first.focus();
      else {
        const next = rows[index + 1];
        if (next) next.focus();
        else first.focus();
      }
    } else if (index === -1) {
      last.focus();
    } else {
      const previous = rows[index - 1];
      if (previous) previous.focus();
      else inputRef.current?.focus();
    }
  };

  return (
    <>
      <button
        type="button"
        className="quick-switcher-trigger"
        data-testid="quick-switcher-trigger"
        aria-label={t('quickSwitcher.trigger')}
        aria-keyshortcuts="Control+K Meta+K"
        onClick={openSwitcher}
      >
        <SearchIcon size={18} aria-hidden="true" />
        <span className="quick-switcher-trigger-text">
          {t('quickSwitcher.trigger')}
        </span>
        <kbd className="quick-switcher-trigger-kbd" aria-hidden="true">
          {hint}
        </kbd>
      </button>
      {open && (
        <dialog
          ref={dialogRef}
          className="quick-switcher"
          role="dialog"
          aria-modal="true"
          aria-label={t('quickSwitcher.dialog')}
          data-testid="quick-switcher"
          onKeyDown={handleKeyDown}
          onClose={() => close()}
        >
          <div className="quick-switcher-input-row">
            <SearchIcon size={18} aria-hidden="true" />
            <input
              ref={inputRef}
              className="quick-switcher-input"
              type="text"
              role="searchbox"
              aria-label={t('searchView.input')}
              aria-controls="quick-switcher-results"
              autoComplete="off"
              spellCheck={false}
              maxLength={128}
              value={query}
              placeholder={t('searchView.input')}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="quick-switcher-input"
            />
            <kbd className="quick-switcher-trigger-kbd" aria-hidden="true">
              Esc
            </kbd>
          </div>
          <div className="quick-switcher-body">
            <ul
              className="quick-switcher-list quick-switcher-shortcuts"
              aria-label={t('quickSwitcher.dialog')}
            >
              <li>
                <button
                  type="button"
                  className="quick-switcher-row"
                  data-quick-row
                  onClick={openQuestions}
                >
                  <span className="quick-switcher-kind">
                    {t('quickSwitcher.openQuestions')}
                  </span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="quick-switcher-row"
                  data-quick-row
                  onClick={openResumableWork}
                >
                  <span className="quick-switcher-kind">
                    {t('quickSwitcher.resumableWork')}
                  </span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="quick-switcher-row"
                  data-quick-row
                  onClick={startNewTask}
                >
                  <span className="quick-switcher-kind">
                    {t('quickSwitcher.newTask')}
                  </span>
                </button>
              </li>
            </ul>
            <div className="quick-switcher-results" id="quick-switcher-results">
              {debouncedQuery && (
                <SearchResults
                  api={api}
                  query={debouncedQuery}
                  onTaskOpen={openTask}
                  onNavigate={navigate}
                />
              )}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
