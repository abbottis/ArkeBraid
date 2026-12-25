import { createI18n } from '@arkebraid/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from './api.js';
import type { DraftStore, TaskEditDraft } from './drafts.js';
import type { PreferenceDraft } from './preferences.js';
import { TaskDetail, evidenceScope } from './TaskDetail.js';

const draftsMock = vi.hoisted(() => ({
  emptyProjectDrafts: vi.fn(() => ({ edit: {} })),
  useProjectDrafts: vi.fn(() => ({})),
}));

vi.mock('./drafts.js', () => ({
  DraftStore: class {},
  editTaskPayload: vi.fn(),
  emptyProjectDrafts: draftsMock.emptyProjectDrafts,
  emptyTaskEditDraft: vi.fn(),
  newIdempotencyKey: vi.fn(() => '00000000-0000-4000-8000-000000000000'),
  taskActionIntent: vi.fn(),
  taskExecutionIntent: vi.fn(),
  taskPatch: vi.fn(),
  useProjectDrafts: draftsMock.useProjectDrafts,
}));

const i18n = await createI18n('en');

const actorId = '11111111-1111-4111-8111-111111111111';
const projectId = '55555555-5555-4555-8555-555555555555';
const taskId = '33333333-3333-4333-8333-333333333333';

const draft: PreferenceDraft = {
  locale: 'en',
  theme: 'system',
  timezone: 'UTC',
};

const storedEdit: TaskEditDraft = {
  title: 'Café – authored task draft',
  description: 'Description',
  acceptanceCriteria: 'Criteria',
  priority: 'normal',
  dueDate: '',
  pullEnabled: false,
  assigneeId: null,
  assigneeMode: 'unassigned',
};

function render(overrides: Partial<Parameters<typeof TaskDetail>[0]> = {}) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskDetail
        api={{} as unknown as ApiClient}
        projectId={projectId}
        taskId={taskId}
        actorId={actorId}
        actorKind="human"
        status="active"
        draft={draft}
        draftStore={{} as unknown as DraftStore}
        revision={0}
        projectLabels={[]}
        writing
        canWrite
        canVerify={false}
        onBack={vi.fn()}
        onTaskOpen={vi.fn()}
        onSaved={vi.fn()}
        onTrashed={vi.fn()}
        onRestored={vi.fn()}
        {...overrides}
      />
    </I18nextProvider>,
  );
}

describe('task detail seam', () => {
  it('renders the extracted detail shell without the overview', () => {
    const markup = render();
    expect(markup).toContain('content-card task-detail');
    expect(markup).toContain('aria-label="Tasks"');
    expect(markup).toContain('task-detail-content');
    expect(markup).toContain('content-loading');
    expect(markup).toContain('Loading…');
  });

  it('looks up the draft for the exact project and task', () => {
    let editTaskKeyRead = false;
    const projectDrafts = {
      get edit() {
        return {
          get [taskId]() {
            editTaskKeyRead = true;
            return storedEdit;
          },
        };
      },
    };
    draftsMock.useProjectDrafts.mockReturnValueOnce({
      [projectId]: projectDrafts,
    });
    const markup = render();
    expect(markup).toContain('content-card task-detail');
    expect(editTaskKeyRead).toBe(true);
    expect(draftsMock.emptyProjectDrafts).not.toHaveBeenCalled();
  });

  it('falls back to empty project drafts when the project draft is absent', () => {
    draftsMock.useProjectDrafts.mockReturnValueOnce({});
    render();
    expect(draftsMock.emptyProjectDrafts).toHaveBeenCalledTimes(1);
  });

  it('passes the shared draft store through to the store hook', () => {
    const draftStore = {} as unknown as DraftStore;
    render({ draftStore });
    expect(draftsMock.useProjectDrafts).toHaveBeenCalledWith(draftStore);
  });
});

describe('evidence scope affordances', () => {
  it('never offers evidence writes to a viewer', () => {
    // A viewer is neither owner nor maintainer, so Projects passes
    // canVerify=false alongside canWrite=false; verification is gated by the
    // maintainer/owner role, not by the writer role.
    expect(
      evidenceScope({
        canWrite: false,
        canVerify: false,
        liveProject: true,
        trashed: false,
      }),
    ).toEqual({ canWrite: false, canVerify: false });
  });

  it('keeps evidence read-only on an archived project for its owner', () => {
    expect(
      evidenceScope({
        canWrite: true,
        canVerify: true,
        liveProject: false,
        trashed: false,
      }),
    ).toEqual({ canWrite: false, canVerify: false });
  });

  it('keeps evidence read-only on a trashed task', () => {
    expect(
      evidenceScope({
        canWrite: true,
        canVerify: true,
        liveProject: true,
        trashed: true,
      }),
    ).toEqual({ canWrite: false, canVerify: false });
  });

  it('lets a contributor write evidence but never verify it', () => {
    expect(
      evidenceScope({
        canWrite: true,
        canVerify: false,
        liveProject: true,
        trashed: false,
      }),
    ).toEqual({ canWrite: true, canVerify: false });
  });

  it('lets a human maintainer write and verify on a live project', () => {
    expect(
      evidenceScope({
        canWrite: true,
        canVerify: true,
        liveProject: true,
        trashed: false,
      }),
    ).toEqual({ canWrite: true, canVerify: true });
  });
});
