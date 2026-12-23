import { createI18n } from '@arkebraid/i18n';
import {
  artifactReferenceListResponseSchema,
  artifactReferenceSchema,
  type ArtifactReference,
  type Task,
} from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import {
  ArtifactReferenceList,
  TaskArtifactReferences,
} from './TaskArtifactReferences.js';

const i18n = await createI18n('en');

const actorId = '11111111-1111-4111-8111-111111111111';

const reference = artifactReferenceSchema.parse({
  id: '22222222-2222-4222-8222-222222222222',
  workspace_id: '44444444-4444-4444-8444-444444444444',
  project_id: '55555555-5555-4555-8555-555555555555',
  task_id: '33333333-3333-4333-8333-333333333333',
  progress_id: null,
  provider: 'https',
  kind: 'document_url',
  repo_owner: null,
  repo_name: null,
  external_ref: null,
  url: 'https://example.test/spec?draft=1',
  title: '',
  label: 'Specification',
  source: 'user',
  revision: null,
  commit: null,
  version: null,
  cached_state: null,
  cached_synced_at: null,
  created_by_id: actorId,
  created_at: '2026-01-01T00:00:00.000Z',
});

const task = {
  id: reference.task_id,
  version: 7,
} as Task;

const api = {
  request: vi.fn(async () =>
    artifactReferenceListResponseSchema.parse({
      references: [reference],
      returned: 1,
      next_cursor: null,
    }),
  ),
} as unknown as Parameters<typeof TaskArtifactReferences>[0]['api'];

describe('task artifact references panel', () => {
  it('renders the label, kind badge, title and a safe user-opened URL', () => {
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ArtifactReferenceList
          references={[reference]}
          canWrite
          busy={false}
          onRemove={vi.fn()}
        />
      </I18nextProvider>,
    );
    expect(markup).toContain('https://example.test/spec?draft=1');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain('Specification');
    expect(markup).toContain('Document');
    expect(markup).toContain('data-testid="task-artifact-reference-remove"');
  });

  it('hides the remove affordance for read-only viewers', () => {
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ArtifactReferenceList
          references={[reference]}
          canWrite={false}
          busy={false}
          onRemove={vi.fn()}
        />
      </I18nextProvider>,
    );
    expect(markup).not.toContain('task-artifact-reference-remove');
  });

  it('shows the empty state without remove controls', () => {
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ArtifactReferenceList
          references={[]}
          canWrite
          busy={false}
          onRemove={vi.fn()}
        />
      </I18nextProvider>,
    );
    expect(markup).toContain('No artifact references recorded yet.');
  });

  // renderToStaticMarkup does not run effects, so this asserts static markup
  // only; the scoped list request and load-more/remove behaviour are exercised
  // by the responsive browser fixture in scripts/interface-assertions.mjs.
  it('offers the add form only to writers in static markup', () => {
    const writable = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <TaskArtifactReferences
          api={api}
          task={task}
          canWrite
          onTaskChanged={vi.fn()}
        />
      </I18nextProvider>,
    );
    expect(writable).toContain('data-testid="task-artifact-reference-form"');
    expect(writable).toContain('data-testid="task-artifact-reference-kind"');
    expect(writable).toContain('data-testid="task-artifact-reference-submit"');
    const readOnly = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <TaskArtifactReferences
          api={api}
          task={task}
          canWrite={false}
          onTaskChanged={vi.fn()}
        />
      </I18nextProvider>,
    );
    expect(readOnly).not.toContain('task-artifact-reference-form');
  });
});
