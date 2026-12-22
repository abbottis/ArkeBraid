import { createI18n } from '@arkebraid/i18n';
import type { Decision } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';

const collection = vi.hoisted(() => ({
  items: [] as Decision[],
  loading: false,
  error: null as string | null,
  nextCursor: null as string | null,
  paths: [] as string[],
}));

vi.mock('./ProjectCollaboration.js', () => ({
  useCollection: (_api: unknown, path: string) => {
    collection.paths.push(path);
    return {
      ...collection,
      refresh: async () => undefined,
      more: async () => undefined,
    };
  },
  Collection: () => null,
}));

vi.mock('./drafts.js', () => ({
  newIdempotencyKey: () => 'decision-test-key',
}));

const { DecisionsSection, TaskDecisionLinks } = await import('./Decisions.js');

const i18n = await createI18n('en');

const decision: Decision = {
  id: '11111111-1111-4111-8111-111111111111',
  workspace_id: '00000000-0000-4000-8000-000000000001',
  project_id: '22222222-2222-4222-8222-222222222222',
  revision: 2,
  state: 'proposed',
  title: 'Ship staged ordering',
  body: 'Export the ordering after the staged decision.',
  origin: {
    origin_kind: 'prose',
    origin_question_id: null,
    origin_answer_revision: null,
  },
  created_by_id: '33333333-3333-4333-8333-333333333333',
  created_by: {
    id: '33333333-3333-4333-8333-333333333333',
    kind: 'human',
    display_name: 'Ada',
  },
  created_at: '2026-01-02T03:04:05.000Z',
  updated_at: '2026-01-02T03:04:05.000Z',
  predecessor_id: null,
  successor_id: null,
  version: 3,
  links: [{ task_id: '44444444-4444-4444-8444-444444444444' }],
};

const draft = { locale: 'en', theme: 'light', timezone: 'UTC' } as const;

function renderSection() {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <DecisionsSection
        api={{} as never}
        projectId="22222222-2222-4222-8222-222222222222"
        actorId="33333333-3333-4333-8333-333333333333"
        actorKind="human"
        projectStatus="active"
        draft={draft}
      />
    </I18nextProvider>,
  );
}

function renderLinks() {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskDecisionLinks
        api={{} as never}
        projectId="22222222-2222-4222-8222-222222222222"
        taskId="44444444-4444-4444-8444-444444444444"
      />
    </I18nextProvider>,
  );
}

describe('project decisions UI', () => {
  it('renders the decision section shell with its available controls', () => {
    collection.items = [];
    collection.loading = false;
    collection.error = null;
    collection.nextCursor = null;
    const markup = renderSection();
    expect(markup).toContain('Decisions');
    expect(markup).toContain('data-testid="decision-new"');
    expect(markup).toContain('data-testid="decisions-filter-state"');
    expect(markup).toContain('Proposed');
    expect(markup).toContain('Accepted');
    expect(markup).toContain('data-testid="decisions-empty"');
  });

  it('renders a stored decision with its state, revision and task links', () => {
    collection.items = [decision];
    collection.loading = false;
    collection.error = null;
    collection.nextCursor = null;
    const markup = renderSection();
    expect(markup).toContain('Ship staged ordering');
    expect(markup).toContain('Proposed');
    expect(markup).toContain('Ada');
    expect(markup).toContain('data-testid="decision-edit"');
    expect(markup).toContain('data-testid="decision-accept"');
    expect(markup).toContain('data-testid="decision-links"');
  });

  it('queries the task relation before pagination and offers continuation', () => {
    collection.paths.length = 0;
    collection.items = [decision];
    collection.loading = false;
    collection.error = null;
    collection.nextCursor = 'next';
    const markup = renderLinks();
    expect(collection.paths).toContain(
      '/projects/22222222-2222-4222-8222-222222222222/decisions?task_id=44444444-4444-4444-8444-444444444444',
    );
    expect(markup).toContain('Ship staged ordering');
    expect(markup).toContain('Linked decisions');
    expect(markup).toContain('data-testid="task-decisions"');
    expect(markup).toContain('data-testid="task-decisions-more"');
    expect(markup).toContain('Show more');
  });

  it('shows an honest loading state before the first task-linked page', () => {
    collection.items = [];
    collection.loading = true;
    collection.error = null;
    collection.nextCursor = null;
    const markup = renderLinks();
    expect(markup).toContain('data-testid="task-decisions-loading"');
    expect(markup).toContain('Loading decisions…');
    expect(markup).not.toContain('data-testid="task-decisions-empty"');
  });
});
