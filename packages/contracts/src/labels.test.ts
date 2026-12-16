import { describe, expect, it } from 'vitest';
import { ideaSchema } from './ideas.js';
import {
  labelColorSchema,
  labelDescriptionSchema,
  labelIdListSchema,
  labelNameSchema,
  projectLabelCreateSchema,
  projectLabelPatchSchema,
  taskLabelsWriteSchema,
  taskTriageBucketSchema,
} from './labels.js';
import { savedViewSchema } from './saved-views.js';
import { taskSchema } from './core.js';

const workspaceId = '00000000-0000-4000-8000-000000000002';
const projectId = '00000000-0000-4000-8000-000000000003';
const principalId = '00000000-0000-4000-8000-000000000004';
const taskId = '00000000-0000-4000-8000-000000000005';
const ideaId = '00000000-0000-4000-8000-000000000006';
const savedViewId = '00000000-0000-4000-8000-000000000007';
const labelId = '00000000-0000-4000-8000-000000000008';
const instant = '2026-01-01T00:00:00.000Z';

const codePoints = (value: string) => Array.from(value).length;

const historicalTask = {
  id: taskId,
  workspace_id: workspaceId,
  project_id: projectId,
  number: 1,
  title: 'Ship the feature',
  description: '',
  acceptance_criteria: '',
  lifecycle: 'open',
  assignee_id: null,
  assignee: null,
  pull_enabled: false,
  priority: 'normal',
  position: 0,
  due_date: null,
  version: 1,
  created_by_id: principalId,
  trashed_at: null,
  trashed_by_id: null,
  created_at: instant,
  updated_at: instant,
} as const;

const historicalIdea = {
  id: ideaId,
  workspace_id: workspaceId,
  project_id: projectId,
  title: 'Consider a companion idea',
  description: '',
  created_by_id: principalId,
  version: 1,
  created_at: instant,
  updated_at: instant,
  converted_at: null,
  converted_by_id: null,
  converted_task_id: null,
  trashed_at: null,
  trashed_by_id: null,
} as const;

const historicalSavedView = {
  id: savedViewId,
  name: 'Open board',
  filters: {
    lifecycle: null,
    assignee: null,
    trashed: false,
  },
  presentation: {
    surface: 'board',
    list_mode: 'tree',
    board_order: 'manual',
  },
  version: 1,
  created_at: instant,
  updated_at: instant,
} as const;

describe('labelNameSchema', () => {
  it.each(['a', 'Ärger', '😀', 'ä'.repeat(40), '😀'.repeat(40)])(
    'accepts %j within the 1-40 code point bound',
    (name) => {
      expect(codePoints(name)).toBeLessThanOrEqual(40);
      expect(labelNameSchema.parse(name)).toBe(name);
    },
  );

  it.each([
    '',
    '   ',
    '\t\n',
    '😀'.repeat(41),
    'ä'.repeat(41),
    'has\0nul',
    'lone\ud800high',
    'lone\udc00low',
  ])('rejects empty, blank or unsupported name %j', (name) => {
    expect(labelNameSchema.safeParse(name).success).toBe(false);
  });
});

describe('labelDescriptionSchema', () => {
  it.each(['', 'Plain text', '😀'.repeat(200)])(
    'accepts descriptions up to 200 code points',
    (description) => {
      expect(codePoints(description)).toBeLessThanOrEqual(200);
      expect(labelDescriptionSchema.parse(description)).toBe(description);
    },
  );

  it.each([
    '😀'.repeat(201),
    'ä'.repeat(201),
    'has\0nul',
    'lone\ud800high',
    'lone\udc00low',
  ])('rejects oversized or unsupported descriptions', (description) => {
    expect(labelDescriptionSchema.safeParse(description).success).toBe(false);
  });
});

describe('labelColorSchema', () => {
  it.each([
    'slate',
    'blue',
    'teal',
    'green',
    'amber',
    'orange',
    'red',
    'purple',
  ])('accepts palette value %s', (color) => {
    expect(labelColorSchema.parse(color)).toBe(color);
  });

  it.each([
    '#ffffff',
    'rgb(1, 2, 3)',
    'hsl(0, 0%, 0%)',
    'var(--color)',
    'transparent',
    'SLATE',
    ' slate',
  ])('rejects non-palette color %j', (color) => {
    expect(labelColorSchema.safeParse(color).success).toBe(false);
  });
});

describe('projectLabelCreateSchema', () => {
  it('applies the slate color and empty description defaults', () => {
    expect(projectLabelCreateSchema.parse({ name: 'Bug' })).toEqual({
      name: 'Bug',
      description: '',
      color: 'slate',
    });
  });

  it('preserves explicitly supplied values', () => {
    expect(
      projectLabelCreateSchema.parse({
        name: 'Bug',
        description: 'Something is broken',
        color: 'red',
      }),
    ).toEqual({
      name: 'Bug',
      description: 'Something is broken',
      color: 'red',
    });
  });

  it.each([
    {},
    { description: 'missing name' },
    { name: '   ' },
    { name: 'x'.repeat(41) },
    { name: 'Valid', color: 'chartreuse' },
    { name: 'Valid', owner_id: principalId },
  ])('rejects invalid or unknown create fields %j', (value) => {
    expect(projectLabelCreateSchema.safeParse(value).success).toBe(false);
  });
});

describe('projectLabelPatchSchema', () => {
  it.each([
    { name: 'Renamed' },
    { description: '' },
    { color: 'teal' },
    { name: 'Renamed', description: 'Updated', color: 'amber' },
  ])('accepts a non-empty patch %j', (patch) => {
    expect(projectLabelPatchSchema.parse(patch)).toEqual(patch);
  });

  it.each([
    {},
    { name: '   ' },
    { name: 'x'.repeat(41) },
    { color: '#00ff00' },
    { name: 'Valid', workspace_id: workspaceId },
  ])('rejects empty or unknown patches %j', (patch) => {
    expect(projectLabelPatchSchema.safeParse(patch).success).toBe(false);
  });
});

describe('labelIdListSchema', () => {
  const ids = Array.from({ length: 20 }, (_, index) =>
    [
      '00000000-0000-4000-8000-0000000000',
      String(index + 1).padStart(2, '0'),
    ].join(''),
  );

  it('accepts an empty selection and the 20 label bound', () => {
    expect(labelIdListSchema.parse([])).toEqual([]);
    expect(labelIdListSchema.parse(ids)).toEqual(ids);
  });

  it.each([
    [[...ids, '00000000-0000-4000-8000-0000000000ff']],
    [[labelId, labelId]],
    [['not-a-uuid']],
  ])(
    'rejects more than 20, duplicates or malformed ids %j',
    (value: string[]) => {
      expect(labelIdListSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('taskLabelsWriteSchema', () => {
  const ids = Array.from({ length: 20 }, (_, index) =>
    [
      '00000000-0000-4000-8000-0000000000',
      String(index + 1).padStart(2, '0'),
    ].join(''),
  );

  it('accepts an empty selection and the 20 label bound', () => {
    expect(taskLabelsWriteSchema.parse({ label_ids: [] })).toEqual({
      label_ids: [],
    });
    expect(taskLabelsWriteSchema.parse({ label_ids: ids })).toEqual({
      label_ids: ids,
    });
  });

  it.each([
    {},
    { label_ids: [...ids, '00000000-0000-4000-8000-0000000000ff'] },
    { label_ids: [labelId, labelId] },
    { label_ids: ['not-a-uuid'] },
    { labels: ids },
  ])('rejects empty, oversized, duplicate or malformed writes %j', (value) => {
    expect(taskLabelsWriteSchema.safeParse(value).success).toBe(false);
  });
});

describe('taskTriageBucketSchema', () => {
  it.each(['ready_for_handoff', 'waiting_clarification', 'blocked'])(
    'accepts triage bucket %s',
    (bucket) => {
      expect(taskTriageBucketSchema.parse(bucket)).toBe(bucket);
    },
  );

  it.each(['ready', 'blocked ', 'READY_FOR_HANDOFF', '', 'unblocked'])(
    'rejects unsupported triage bucket %j',
    (bucket) => {
      expect(taskTriageBucketSchema.safeParse(bucket).success).toBe(false);
    },
  );
});

describe('label replay compatibility', () => {
  it('defaults task labels to an empty list for historical projections', () => {
    expect(taskSchema.parse(historicalTask).labels).toEqual([]);
    expect('labels' in historicalTask).toBe(false);
  });

  it('defaults idea labels to an empty list for historical projections', () => {
    expect(ideaSchema.parse(historicalIdea).labels).toEqual([]);
    expect('labels' in historicalIdea).toBe(false);
  });

  it('defaults saved view label filters for historical projections', () => {
    const parsed = savedViewSchema.parse(historicalSavedView);
    expect(parsed.filters.label_ids).toEqual([]);
    expect(parsed.filters.triage_bucket).toBeNull();
    expect('label_ids' in historicalSavedView.filters).toBe(false);
    expect('triage_bucket' in historicalSavedView.filters).toBe(false);
  });
});
