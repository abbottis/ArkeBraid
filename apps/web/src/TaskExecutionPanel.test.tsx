import { createI18n } from '@arkebraid/i18n';
import type { Task } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TaskExecutionPanel,
  type TaskExecutionPanelProps,
} from './TaskExecutionPanel.js';
import type { PreferenceDraft } from './preferences.js';

const i18n = await createI18n('en');

const actorId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';

const draft: PreferenceDraft = {
  locale: 'en',
  theme: 'system',
  timezone: 'UTC',
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    workspace_id: '44444444-4444-4444-8444-444444444444',
    project_id: '55555555-5555-4555-8555-555555555555',
    number: 1,
    title: 'Example task',
    description: 'Description',
    acceptance_criteria: 'Criteria',
    lifecycle: 'in_progress',
    assignee_id: null,
    assignee: null,
    pull_enabled: false,
    priority: 'normal',
    position: 1,
    due_date: null,
    version: 1,
    created_by_id: actorId,
    trashed_at: null,
    trashed_by_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    active_claim: null,
    completion: null,
    blocking_question_count: 0,
    blocking_prerequisite_count: 0,
    external_link_count: 0,
    manual_blocker: null,
    parent_id: null,
    origin_idea_id: null,
    child_count: 0,
    open_child_count: 0,
    labels: [],
    readiness: {
      ready_for_handoff: true,
      policy_mode: 'advisory',
      missing: [],
    },
    ...overrides,
  };
}

const defaults: TaskExecutionPanelProps = {
  task: task(),
  actorId,
  actorKind: 'human',
  projectStatus: 'active',
  draft,
  execution: { result: '', recoveryReason: '', recoveryAction: 'start' },
  executionIntent: null,
  executionError: null,
  executionBusy: false,
  recoveryValidation: null,
  busy: false,
  onUpdateExecution: vi.fn(),
  onClearRecoveryValidation: vi.fn(),
  onRetryExecution: vi.fn(),
  onClaim: vi.fn(),
  onRelease: vi.fn(),
  onComplete: vi.fn(),
  onRecover: vi.fn(),
};

function render(overrides: Partial<TaskExecutionPanelProps> = {}) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskExecutionPanel {...defaults} {...overrides} />
    </I18nextProvider>,
  );
}

describe('task execution panel', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the own claim, start time, and release/done actions', () => {
    const markup = render({
      task: task({
        active_claim: {
          generation: '66666666-6666-4666-8666-666666666666',
          principal_id: actorId,
          principal: {
            id: actorId,
            kind: 'human',
            display_name: 'You',
          },
          acquired_at: '2026-01-02T03:04:05.000Z',
          last_progress_at: null,
          acknowledged_handoff_id: null,
        },
      }),
    });
    expect(markup).toContain('task-claim-holder');
    expect(markup).toContain('task-claim-started');
    expect(markup).toContain('No saved progress yet');
    expect(markup).not.toContain('task-claim-acknowledged');
    expect(markup).toContain('task-release');
    expect(markup).toContain('task-done');
  });

  it('shows approximate relative claim ages with the exact zone and instants', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:07:05.000Z'));
    const markup = render({
      task: task({
        active_claim: {
          generation: '66666666-6666-4666-8666-666666666666',
          principal_id: actorId,
          principal: {
            id: actorId,
            kind: 'human',
            display_name: 'You',
          },
          acquired_at: '2026-01-02T03:04:05.000Z',
          last_progress_at: '2026-01-02T03:06:05.000Z',
          acknowledged_handoff_id: null,
        },
      }),
    });
    expect(markup).toContain('Approximate, based on the device clock');
    expect(markup).toContain('Claim started 3 minutes ago');
    expect(markup).toContain('Last progress 1 minute ago');
    expect(markup).toContain('Actual time zone: UTC');
    expect(markup).toContain('Started Jan 2, 2026, 3:04:05 AM');
    expect(markup).toContain('Last saved Jan 2, 2026, 3:06:05 AM');
  });

  it('shows a foreign claim and the owner recovery form', () => {
    const markup = render({
      actorKind: 'human',
      task: task({
        active_claim: {
          generation: '66666666-6666-4666-8666-666666666666',
          principal_id: otherId,
          principal: {
            id: otherId,
            kind: 'human',
            display_name: 'Rival',
          },
          acquired_at: '2026-01-02T03:04:05.000Z',
          last_progress_at: '2026-01-03T04:05:06.000Z',
          acknowledged_handoff_id: '77777777-7777-4777-8777-777777777777',
        },
      }),
    });
    expect(markup).toContain('task-claim-holder');
    expect(markup).toContain('Claimed by Rival');
    expect(markup).toContain('task-claim-started');
    expect(markup).toContain('task-claim-acknowledged');
    expect(markup).toContain('Handoff acknowledged');
    expect(markup).toContain('Last saved ');
    expect(markup).not.toContain('No saved progress yet');
    expect(markup).toContain('recovery-action');
    expect(markup).toContain('recovery-submit');
  });
});
