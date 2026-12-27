import { createI18n } from '@arkebraid/i18n';
import type {
  TaskReview,
  TaskReviewRequest,
  TaskReviewStatusView,
} from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { TaskReviewView } from './TaskReview.js';

const i18n = await createI18n('en');

const reviewerId = '22222222-2222-4222-8222-222222222222';
const submitterId = '11111111-1111-4111-8111-111111111111';
const taskId = '33333333-3333-4333-8333-333333333333';

const request: TaskReviewRequest = {
  id: '44444444-4444-4444-8444-444444444444',
  workspace_id: '55555555-5555-4555-8555-555555555555',
  project_id: '66666666-6666-4666-8666-666666666666',
  task_id: taskId,
  submission_id: '77777777-7777-4777-8777-777777777777',
  mode: 'quick',
  request_version: 1,
  task_version: 3,
  expected_task_version: 3,
  criterion_ref: 'acceptance_criteria',
  criterion_version: '4',
  criterion_digest: 'sha256:11111111111111111111111111111111',
  criterion_text: 'The acceptance criterion text',
  criteria_missing: false,
  generation: null,
  requested_by_id: submitterId,
  requested_at: '2026-01-01T00:00:00.000Z',
  restored: false,
};

function view(
  overrides: Partial<TaskReviewStatusView> = {},
): TaskReviewStatusView {
  return {
    task_id: taskId,
    task_version: 3,
    request: {
      ...request,
      result: 'The submitted result text',
      submitter_id: submitterId,
      submitted_at: '2026-01-01T00:05:00.000Z',
    },
    decision: null,
    status: 'pending',
    eligibility: {
      binding: 'review',
      pinned: false,
      review_policy_revision_id: null,
      can_submit: false,
      can_decide: true,
      project_role: 'owner',
      decision_blocked_reason: null,
    },
    ...overrides,
  };
}

function render(
  status: TaskReviewStatusView | null,
  overrides: Partial<Parameters<typeof TaskReviewView>[0]> = {},
) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskReviewView
        status={status}
        actorId={reviewerId}
        actorKind="human"
        canVerify
        busy={false}
        error={null}
        notice={null}
        onSubmit={() => undefined}
        onAccept={() => undefined}
        onChanges={() => undefined}
        onReload={() => undefined}
        {...overrides}
      />
    </I18nextProvider>,
  );
}

const history: TaskReview[] = [
  {
    request,
    decision: {
      id: '88888888-8888-4888-8888-888888888888',
      workspace_id: '55555555-5555-4555-8555-555555555555',
      project_id: '66666666-6666-4666-8666-666666666666',
      task_id: taskId,
      request_id: request.id,
      decision: 'changes_requested',
      reviewer_id: reviewerId,
      reason: 'The criterion is not met yet.',
      decided_at: '2026-01-02T00:00:00.000Z',
      restored: false,
    },
    status: 'changes_requested',
  },
];

describe('task review view', () => {
  it('labels an unresolved restored request as restored history, never pending', () => {
    const restored: TaskReview = {
      request: { ...request, restored: true },
      decision: null,
      status: null,
    };
    // The server reports the restored record with no status and no authority.
    const markup = render(
      view({
        request: {
          ...request,
          restored: true,
          result: 'The submitted result text',
          submitter_id: submitterId,
          submitted_at: '2026-01-01T00:05:00.000Z',
        },
        decision: null,
        status: null,
        eligibility: {
          ...view().eligibility,
          binding: 'direct',
          can_submit: false,
          can_decide: false,
          decision_blocked_reason: 'not_pending',
        },
      }),
      { history: [restored] },
    );
    expect(markup).toContain('task-review-history');
    expect(markup).toContain('Restored review history');
    expect(markup).not.toContain('Waiting for a decision');
  });

  it('renders nothing for an ordinary direct task with no review history', () => {
    const markup = render(
      view({
        request: null,
        decision: null,
        status: null,
        eligibility: { ...view().eligibility, binding: 'direct' },
      }),
    );
    expect(markup).not.toContain('task-review');
  });

  it('renders recorded history read-only when the binding is direct again', () => {
    const markup = render(
      view({
        status: 'changes_requested',
        eligibility: {
          ...view().eligibility,
          binding: 'direct',
          can_submit: false,
          can_decide: false,
          decision_blocked_reason: 'not_pending',
        },
      }),
      { history },
    );
    expect(markup).toContain('task-review-history');
    expect(markup).toContain('The criterion is not met yet.');
    expect(markup).not.toContain('task-review-submit');
    expect(markup).not.toContain('task-review-decision');
    expect(markup).not.toContain('task-review-role');
  });

  it('names why the current caller cannot decide', () => {
    const markup = render(
      view({
        eligibility: {
          ...view().eligibility,
          can_decide: false,
          project_role: null,
          decision_blocked_reason: 'not_reviewer',
        },
      }),
      { canVerify: false },
    );
    expect(markup).toContain('task-review-not-allowed');
    expect(markup).toContain('Only another owner or maintainer can decide.');
  });

  it('renders the waiting state while a decision is outstanding', () => {
    const markup = render(view(), { canVerify: false });
    expect(markup).toContain('task-review-waiting');
    expect(markup).toContain('Waiting for a reviewer decision.');
    expect(markup).toContain('task-review-criterion');
    expect(markup).toContain('The submitted result text');
  });

  it('renders the decision panel for an eligible reviewer', () => {
    const markup = render(view());
    expect(markup).toContain('task-review-decision');
    expect(markup).toContain('task-review-criterion');
    expect(markup).toContain('task-review-result-text');
    expect(markup).toContain('task-review-reason');
    expect(markup).toContain('task-review-accept');
    expect(markup).toContain('task-review-changes');
  });

  it('hides the decision controls when the reviewer cannot decide', () => {
    const markup = render(view(), { canVerify: false });
    expect(markup).not.toContain('task-review-decision');
    expect(markup).not.toContain('task-review-accept');
    expect(markup).not.toContain('task-review-changes');
    expect(markup).toContain('task-review-criterion');
  });

  it('never offers a decision to the submitter', () => {
    const markup = render(view());
    expect(markup).toContain('task-review-decision');
    const own = render(view(), { actorId: submitterId });
    expect(own).not.toContain('task-review-decision');
    expect(own).not.toContain('task-review-accept');
  });

  it('offers the submit form when submission is allowed', () => {
    const markup = render(
      view({
        status: null,
        request: null,
        decision: null,
        eligibility: { ...view().eligibility, can_submit: true },
      }),
    );
    expect(markup).toContain('task-review-result');
    expect(markup).toContain('task-review-submit');
  });

  it('renders the rework history with its reason', () => {
    const markup = render(view({ status: 'changes_requested' }), { history });
    expect(markup).toContain('task-review-history');
    expect(markup).toContain('task-review-history-item');
    expect(markup).toContain('task-review-history-reason');
    expect(markup).toContain('The criterion is not met yet.');
    expect(markup).toContain('Changes requested');
  });

  it('surfaces a load failure with a retry affordance', () => {
    const onReload = vi.fn();
    const markup = render(null, { error: 'forbidden', onReload });
    expect(markup).toContain('task-review-error');
    expect(markup).toContain('task-review-load-error');
  });
});
