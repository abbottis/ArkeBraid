import { describe, expect, it } from 'vitest';
import {
  decisionCreateSchema,
  decisionDetailSchema,
  decisionEditSchema,
  decisionIdSchema,
  decisionListQuerySchema,
  decisionReasonSchema,
  decisionSupersedeSchema,
} from './decisions.js';
import { contextDecisionSchema } from './context.js';

const uuid = '00000000-0000-4000-8000-000000000001';
const successorId = '00000000-0000-4000-8000-000000000002';

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid,
    workspace_id: uuid,
    project_id: uuid,
    revision: 1,
    state: 'proposed',
    title: 'Ship staged ordering',
    body: 'Body',
    origin: {
      origin_kind: 'prose',
      origin_question_id: null,
      origin_answer_revision: null,
    },
    predecessor_id: null,
    successor_id: null,
    version: 1,
    created_by_id: uuid,
    created_by: { id: uuid, kind: 'human', display_name: 'Ada' },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    links: [],
    ...overrides,
  };
}

describe('decision contracts', () => {
  it('applies create defaults for body, origin and links', () => {
    const parsed = decisionCreateSchema.parse({
      title: 'Ship staged ordering',
    });
    expect(parsed.body).toBe('');
    expect(parsed.origin).toEqual({ origin_kind: 'prose' });
    expect(parsed.links).toEqual([]);
  });

  it('keeps the task-link cap below the contract maximum', () => {
    const links = Array.from({ length: 11 }, () => ({ task_id: uuid }));
    expect(
      decisionCreateSchema.safeParse({ title: 'Title', links }).success,
    ).toBe(false);
    const ten = Array.from({ length: 10 }, () => ({ task_id: uuid }));
    expect(
      decisionCreateSchema.safeParse({ title: 'Title', links: ten }).success,
    ).toBe(true);
  });

  it('requires a nonblank title', () => {
    expect(decisionCreateSchema.safeParse({ title: ' ' }).success).toBe(false);
  });

  it('requires at least one editable field', () => {
    expect(decisionEditSchema.safeParse({}).success).toBe(false);
    expect(decisionEditSchema.safeParse({ body: 'x' }).success).toBe(true);
  });

  it('requires a reason for binding transitions', () => {
    expect(decisionReasonSchema.safeParse({ reason: ' ' }).success).toBe(false);
    expect(
      decisionSupersedeSchema.safeParse({ title: 'Next', reason: 'superseded' })
        .success,
    ).toBe(true);
  });

  it('accepts the optional task filter without changing the default scope', () => {
    expect(decisionListQuerySchema.parse({}).task_id).toBeUndefined();
    expect(decisionListQuerySchema.parse({ task_id: uuid }).task_id).toBe(uuid);
  });

  it('enforces the superseded/successor shape and forbids self links', () => {
    expect(
      decisionDetailSchema.safeParse(
        detail({ state: 'superseded', successor_id: successorId }),
      ).success,
    ).toBe(true);
    expect(
      decisionDetailSchema.safeParse(detail({ state: 'superseded' })).success,
    ).toBe(false);
    expect(
      decisionDetailSchema.safeParse(
        detail({ state: 'accepted', predecessor_id: uuid }),
      ).success,
    ).toBe(false);
    expect(
      decisionDetailSchema.safeParse(detail({ predecessor_id: uuid })).success,
    ).toBe(false);
  });

  it('keeps the startup projection link list bounded', () => {
    const links = Array.from({ length: 11 }, () => ({
      task_id: uuid,
      number: 1,
      detail: '/api/v1/tasks/00000000-0000-4000-8000-000000000001',
    }));
    expect(
      contextDecisionSchema.safeParse({
        id: uuid,
        revision: 1,
        state: 'accepted',
        title: 'Title',
        body: 'Body',
        body_truncated: false,
        origin: {
          origin_kind: 'prose',
          origin_question_id: null,
          origin_answer_revision: null,
        },
        created_by: { id: uuid, kind: 'human', display_name: 'Ada' },
        created_at: '2026-01-01T00:00:00.000Z',
        links,
        detail:
          '/api/v1/projects/00000000-0000-4000-8000-000000000001/decisions/00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(false);
    expect(decisionIdSchema.safeParse(uuid).success).toBe(true);
  });
});
