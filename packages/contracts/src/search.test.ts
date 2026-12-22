import { describe, expect, it } from 'vitest';
import {
  searchDecisionQuerySchema,
  searchKindSchema,
  searchDecisionResponseSchema,
  searchResponseSchema,
} from './search.js';

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;

describe('decision search contract', () => {
  it('keeps the authored query bounds and the shared page limit', () => {
    expect(searchDecisionQuerySchema.parse({ q: 'staged' })).toEqual({
      q: 'staged',
      limit: 25,
    });
    expect(searchDecisionQuerySchema.parse({ q: '  staged  ' })).toEqual({
      q: 'staged',
      limit: 25,
    });
    expect(searchDecisionQuerySchema.safeParse({ q: '' }).success).toBe(false);
    expect(
      searchDecisionQuerySchema.safeParse({ q: 'x'.repeat(129) }).success,
    ).toBe(false);
    expect(
      searchDecisionQuerySchema.safeParse({ limit: 'not-a-number' }).success,
    ).toBe(false);
  });

  it('returns a bounded project-scoped result', () => {
    const parsed = searchDecisionResponseSchema.parse({
      items: [
        {
          kind: 'decision',
          id: id(5),
          project_id: id(3),
          project_title: 'Project',
          title: 'Ship staged ordering',
          state: 'accepted',
          revision: 1,
          detail: `/api/v1/projects/${id(3)}/decisions/${id(5)}`,
        },
      ],
      returned: 1,
      next_cursor: null,
    });
    expect(parsed.items[0]?.state).toBe('accepted');
    expect(
      searchDecisionResponseSchema.safeParse({
        items: Array.from({ length: 101 }, () => ({
          kind: 'decision',
          id: id(5),
          project_id: id(3),
          project_title: 'Project',
          title: 'Ship staged ordering',
          state: 'accepted',
          revision: 1,
          detail: `/api/v1/projects/${id(3)}/decisions/${id(5)}`,
        })),
        returned: 101,
        next_cursor: null,
      }).success,
    ).toBe(false);
  });

  it('leaves the generic search contract untouched', () => {
    expect(
      searchResponseSchema.safeParse({
        items: [
          {
            kind: 'task',
            id: id(9),
            project_id: id(3),
            project_title: 'Project',
            title: 'A task',
          },
        ],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(true);
    expect(searchKindSchema.options).not.toContain('decision');
  });
});
