import { describe, expect, it } from 'vitest';
import {
  projectReviewPolicyCommandSchema,
  projectReviewPolicySchema,
  taskReviewAcceptanceSchema,
  taskReviewChangeRequestSchema,
  taskReviewRequestSchema,
  taskReviewSchema,
  taskReviewSubmitSchema,
} from './reviews.js';

const requestId = '00000000-0000-4000-8000-000000000007';
const digest = 'a'.repeat(64);

const request = {
  id: requestId,
  workspace_id: '00000000-0000-4000-8000-000000000001',
  project_id: '00000000-0000-4000-8000-000000000004',
  task_id: '00000000-0000-4000-8000-000000000005',
  submission_id: '00000000-0000-4000-8000-000000000008',
  mode: 'claimed',
  request_version: 1,
  task_version: 1,
  expected_task_version: 2,
  criterion_ref: 'acceptance_criteria',
  criterion_version: '1',
  criterion_digest: digest,
  criterion_text: 'It works',
  criteria_missing: false,
  generation: '00000000-0000-4000-8000-000000000009',
  requested_by_id: '00000000-0000-4000-8000-000000000002',
  requested_at: '2026-12-16T00:00:00.000Z',
  restored: false,
};

describe('project review policy contracts', () => {
  it('accepts the direct and review modes', () => {
    expect(projectReviewPolicyCommandSchema.parse({ mode: 'direct' })).toEqual({
      mode: 'direct',
    });
    expect(projectReviewPolicyCommandSchema.parse({ mode: 'review' })).toEqual({
      mode: 'review',
    });
    expect(() =>
      projectReviewPolicyCommandSchema.parse({ mode: 'optional' }),
    ).toThrow();
  });

  it('represents an absent policy as direct with no revision', () => {
    const policy = projectReviewPolicySchema.parse({
      project_id: '00000000-0000-4000-8000-000000000004',
      mode: 'direct',
      revision_id: null,
      revision_version: null,
      actor_id: null,
      changed_at: null,
    });
    expect(policy.revision_id).toBeNull();
    expect(policy.mode).toBe('direct');
  });
});

describe('task review contracts', () => {
  it('keeps the request bound to the frozen completion mode', () => {
    expect(taskReviewRequestSchema.parse(request).mode).toBe('claimed');
    expect(() =>
      taskReviewRequestSchema.parse({ ...request, mode: 'reviewed' }),
    ).toThrow();
    expect(() =>
      taskReviewRequestSchema.parse({
        ...request,
        criterion_ref: 'description',
      }),
    ).toThrow();
    expect(() =>
      taskReviewRequestSchema.parse({
        ...request,
        criterion_digest: 'not-a-digest',
      }),
    ).toThrow();
  });

  it('requires a request id for every decision', () => {
    expect(taskReviewAcceptanceSchema.parse({ request_id: requestId })).toEqual(
      { request_id: requestId },
    );
    expect(() => taskReviewAcceptanceSchema.parse({})).toThrow();
    expect(() =>
      taskReviewChangeRequestSchema.parse({
        request_id: requestId,
        reason: '   ',
      }),
    ).toThrow();
    expect(
      taskReviewChangeRequestSchema.parse({
        request_id: requestId,
        reason: 'add a test',
      }).reason,
    ).toBe('add a test');
  });

  it('parses the three submission modes and rejects an unknown one', () => {
    expect(
      taskReviewSubmitSchema.parse({
        mode: 'claimed',
        generation: request.generation,
        result: '',
      }).mode,
    ).toBe('claimed');
    expect(
      taskReviewSubmitSchema.parse({ mode: 'quick', result: '' }).mode,
    ).toBe('quick');
    expect(
      taskReviewSubmitSchema.parse({ mode: 'grouping', result: '' }).mode,
    ).toBe('grouping');
    expect(() => taskReviewSubmitSchema.parse({ mode: 'reviewed' })).toThrow();
  });

  it('projects a pending request with no decision', () => {
    const review = taskReviewSchema.parse({
      request,
      decision: null,
      status: 'pending',
    });
    expect(review.status).toBe('pending');
    expect(review.decision).toBeNull();
  });
});
