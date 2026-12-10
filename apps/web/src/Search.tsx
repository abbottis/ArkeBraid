import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Search as SearchIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { searchQuerySchema, searchResponseSchema } from '@arkebraid/contracts';
import type { ApiClient } from './api.js';
import { ErrorNotice, Spinner } from './components.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';

export type Hit = ReturnType<
  typeof searchResponseSchema.parse
>['items'][number];
type SearchRow = { id: string; hit: Hit };
export type OpenTask = (projectId: string, taskId: string) => void;

export const readResults: ReadPage<SearchRow> = async (api, path, signal) => {
  const page = await api.request(path, searchResponseSchema, { signal });
  return {
    items: page.items.map((hit) => ({ id: `${hit.kind}:${hit.id}`, hit })),
    nextCursor: page.next_cursor,
  };
};

function destination(hit: Exclude<Hit, { kind: 'task' }>): string {
  const project = `#projects/${hit.project_id}`;
  if (hit.kind === 'question') return `${project}/questions/${hit.id}`;
  if (hit.kind === 'idea') return `${project}/ideas/${hit.id}`;
  return project;
}

function SearchResults({
  api,
  query,
  onTaskOpen,
}: {
  api: ApiClient;
  query: string;
  onTaskOpen: OpenTask;
}) {
  const { t } = useTranslation(['workspace', 'projects']);
  const results = useCollection(
    api,
    `/search?${new URLSearchParams({ q: query })}`,
    readResults,
  );
  return (
    <section
      className="task-section"
      data-testid="search-results"
      aria-labelledby="search-results-title"
    >
      <h2 id="search-results-title" className="mb-3 break-words">
        {t('searchView.results', { query })}
      </h2>
      {results.error && (
        <ErrorNotice code={results.error} onRetry={results.retry} />
      )}
      {results.loading && <Spinner />}
      {!results.loading && !results.error && results.items.length === 0 && (
        <p className="task-subtitle" role="status">
          {t('searchView.noResults')}
        </p>
      )}
      {results.items.length > 0 && (
        <ul className="task-list" role="list">
          {results.items.map(({ id, hit }) => {
            const content = (
              <>
                <span className="task-row-main">
                  <span className="task-row-title line-clamp-3 whitespace-pre-wrap">
                    {hit.title}
                  </span>
                  <span className="task-row-meta">
                    <span>{t(`searchView.kind.${hit.kind}`)}</span>
                    {hit.kind !== 'project' && (
                      <span className="break-words">{hit.project_title}</span>
                    )}
                  </span>
                </span>
                <ArrowUpRight
                  size={18}
                  aria-hidden="true"
                  className="shrink-0"
                />
              </>
            );
            const testId = `search-result-${hit.kind}-${hit.id}`;
            return (
              <li key={id}>
                {hit.kind === 'task' ? (
                  <button
                    data-testid={testId}
                    type="button"
                    className="task-row"
                    onClick={() => onTaskOpen(hit.project_id, hit.id)}
                  >
                    {content}
                  </button>
                ) : (
                  <a
                    data-testid={testId}
                    href={destination(hit)}
                    className="task-row"
                  >
                    {content}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {results.nextCursor && (
        <div className="load-more">
          <button
            type="button"
            className="button button-secondary"
            disabled={results.busy}
            onClick={results.more}
            data-testid="search-load-more"
          >
            {results.busy
              ? t('loadingMore', { ns: 'projects' })
              : t('searchView.more')}
          </button>
        </div>
      )}
    </section>
  );
}

export function Search({
  api,
  onTaskOpen,
}: {
  api: ApiClient;
  onTaskOpen: OpenTask;
}) {
  const { t } = useTranslation('workspace');
  const [value, setValue] = useState('');
  const [run, setRun] = useState<{ query: string; sequence: number } | null>(
    null,
  );
  const query = value.trim();
  const input = searchQuerySchema.safeParse({ q: query });
  const invalid = query.length > 0 && !input.success;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (input.success)
      setRun((previous) => ({
        query: input.data.q,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
  }

  return (
    <div data-testid="search-view">
      <div className="page-heading">
        <h1 id="page-title" tabIndex={-1}>
          {t('search')}
        </h1>
      </div>
      <form className="content-card" role="search" onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="workspace-search">{t('searchView.input')}</label>
          <div className="flex flex-wrap items-end gap-2">
            <input
              type="search"
              id="workspace-search"
              data-testid="search-input"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              className="min-w-0 flex-1"
              autoComplete="off"
              aria-invalid={invalid}
              aria-describedby={invalid ? 'search-limit' : undefined}
            />
            <button
              className="button button-primary"
              data-testid="search-submit"
              type="submit"
              disabled={!input.success}
            >
              <SearchIcon size={17} aria-hidden="true" />
              {t('search')}
            </button>
          </div>
          {invalid && (
            <p id="search-limit" className="field-help" role="alert">
              {t('searchView.limit')}
            </p>
          )}
        </div>
      </form>
      {run && (
        <SearchResults
          key={run.sequence}
          api={api}
          query={run.query}
          onTaskOpen={onTaskOpen}
        />
      )}
    </div>
  );
}
