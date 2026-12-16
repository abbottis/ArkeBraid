import { describe, expect, it } from 'vitest';
import {
  ideaConvertSchema,
  ideaCreateSchema,
  ideaListQuerySchema,
  ideaPatchSchema,
  ideaSchema,
} from './ideas.js';

const id = '00000000-0000-4000-8000-000000000006';
const instant = '2026-11-19T00:00:00.000Z';
const idea = {
  id,
  workspace_id: id,
  project_id: id,
  title: ' Café 💡 ',
  description: '  Preserve composed and decomposed text e\u0301.\n',
  created_by_id: id,
  version: 1,
  created_at: instant,
  updated_at: instant,
  converted_at: null,
  converted_by_id: null,
  converted_task_id: null,
  trashed_at: null,
  trashed_by_id: null,
  labels: [],
};

describe('idea contracts', () => {
  it('preserves authored text and supports edits of either ordinary field', () => {
    const { title, description } = idea;
    expect(ideaCreateSchema.parse({ title })).toEqual({
      title,
      description: '',
      label_ids: [],
    });
    expect(ideaCreateSchema.parse({ title, description })).toEqual({
      title,
      description,
      label_ids: [],
    });
    expect(ideaPatchSchema.parse({ description })).toEqual({ description });
    expect(ideaPatchSchema.safeParse({}).success).toBe(false);
  });

  it.each([' ', 'x'.repeat(201), '\0', '\ud800'])(
    'rejects invalid authored title %j',
    (title) => {
      expect(ideaCreateSchema.safeParse({ title }).success).toBe(false);
      expect(ideaPatchSchema.safeParse({ title }).success).toBe(false);
    },
  );

  it.each([
    'created_by_id',
    'project_id',
    'converted_task_id',
    'converted_at',
    'trashed_at',
    'version',
  ])('rejects supplied server-managed field %s in new writes', (field) => {
    expect(
      ideaCreateSchema.safeParse({ title: idea.title, [field]: id }).success,
    ).toBe(false);
    expect(
      ideaPatchSchema.safeParse({ title: idea.title, [field]: id }).success,
    ).toBe(false);
    expect(ideaConvertSchema.safeParse({ [field]: id }).success).toBe(false);
  });

  it('normalizes empty conversion intents and keeps custom scheduling strict', () => {
    expect(ideaConvertSchema.parse({})).toEqual({
      priority: 'normal',
      due_date: null,
    });
    const scheduled = { priority: 'high', due_date: '2028-02-29' };
    expect(ideaConvertSchema.parse(scheduled)).toEqual(scheduled);
    expect(
      ideaConvertSchema.safeParse({ due_date: '2027-02-29' }).success,
    ).toBe(false);
    expect(
      ideaConvertSchema.safeParse({ due_date: '0000-01-01' }).success,
    ).toBe(false);
    expect(
      ideaConvertSchema.safeParse({ title: 'Override idea title' }).success,
    ).toBe(false);
  });

  it('defaults to a bounded open inbox and accepts only released filters', () => {
    expect(ideaListQuerySchema.parse({})).toEqual({ state: 'open', limit: 25 });
    expect(
      ideaListQuerySchema.parse({
        limit: '100',
        state: 'converted',
        cursor: 'abc-123',
      }),
    ).toEqual({ limit: 100, state: 'converted', cursor: 'abc-123' });
    for (const input of [
      { state: 'done' },
      { limit: '101' },
      { limit: '25\n' },
      { cursor: '/' },
      { project_id: id },
    ])
      expect(ideaListQuerySchema.safeParse(input).success).toBe(false);
  });

  it('pairs lifecycle markers and keeps conversion and trash exclusive', () => {
    expect(ideaSchema.parse(idea)).toEqual(idea);
    const converted = {
      ...idea,
      converted_at: instant,
      converted_by_id: id,
      converted_task_id: id,
      version: 2,
    };
    expect(ideaSchema.parse(converted)).toEqual(converted);
    const trashed = {
      ...idea,
      trashed_at: instant,
      trashed_by_id: id,
      version: 2,
    };
    expect(ideaSchema.parse(trashed)).toEqual(trashed);
    for (const changes of [
      { converted_at: instant },
      { trashed_by_id: id },
      { converted_task_id: id },
      { ...converted, trashed_at: instant, trashed_by_id: id },
    ])
      expect(ideaSchema.safeParse({ ...idea, ...changes }).success).toBe(false);
  });
});
