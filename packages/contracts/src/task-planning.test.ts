import { describe, expect, it } from 'vitest';
import {
  ESTIMATE_MINUTES_MAX,
  estimateMinutesSchema,
  taskPlanningPatchSchema,
  taskPlanningSchema,
} from './task-planning.js';
import { taskPatchSchema, taskSchema } from './core.js';

const taskId = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';

describe('estimateMinutesSchema', () => {
  it('keeps unknown (null) distinct from zero and the upper bound', () => {
    expect(estimateMinutesSchema.parse(null)).toBeNull();
    expect(estimateMinutesSchema.parse(0)).toBe(0);
    expect(estimateMinutesSchema.parse(1)).toBe(1);
    expect(estimateMinutesSchema.parse(ESTIMATE_MINUTES_MAX)).toBe(
      ESTIMATE_MINUTES_MAX,
    );
  });

  it.each([
    -1,
    1_000_001,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '30',
    true,
    {},
  ])('rejects a non-integer or out-of-range estimate %j', (value) => {
    expect(estimateMinutesSchema.safeParse(value).success).toBe(false);
  });
});

describe('taskPlanningSchema', () => {
  const projection = {
    task_id: taskId,
    project_id: projectId,
    estimate_minutes: null,
    task_version: 1,
  };

  it('round-trips unknown and known estimates with the task version', () => {
    expect(taskPlanningSchema.parse(projection)).toEqual(projection);
    expect(
      taskPlanningSchema.parse({ ...projection, estimate_minutes: 45 }),
    ).toEqual({ ...projection, estimate_minutes: 45 });
  });

  it.each([
    { ...projection, task_version: 0 },
    { ...projection, task_version: 1.5 },
    { ...projection, estimate_minutes: 1_000_001 },
    { ...projection, estimate_minutes: -1 },
    { ...projection, task_id: 'not-a-uuid' },
    { ...projection, extra: true },
  ])('rejects a malformed projection %j', (value) => {
    expect(taskPlanningSchema.safeParse(value).success).toBe(false);
  });
});

describe('taskPlanningPatchSchema', () => {
  it('requires the estimate key and accepts null or a bounded integer', () => {
    expect(taskPlanningPatchSchema.parse({ estimate_minutes: null })).toEqual({
      estimate_minutes: null,
    });
    expect(taskPlanningPatchSchema.parse({ estimate_minutes: 0 })).toEqual({
      estimate_minutes: 0,
    });
    expect(taskPlanningPatchSchema.parse({ estimate_minutes: 60 })).toEqual({
      estimate_minutes: 60,
    });
  });

  it.each([
    {},
    { estimate_minutes: 1_000_001 },
    { estimate_minutes: -1 },
    { estimate_minutes: 1.5 },
    { extra: true },
  ])('rejects a malformed planning patch %j', (value) => {
    expect(taskPlanningPatchSchema.safeParse(value).success).toBe(false);
  });
});

describe('default task shapes stay unchanged', () => {
  const task = {
    id: taskId,
    workspace_id: '00000000-0000-4000-8000-000000000004',
    project_id: projectId,
    number: 1,
    title: 'Fixture task',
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
    created_by_id: '00000000-0000-4000-8000-000000000003',
    trashed_at: null,
    trashed_by_id: null,
    created_at: '2026-11-15T12:00:00.000Z',
    updated_at: '2026-11-15T12:00:00.000Z',
  };

  it('keeps the estimate off the strict default task and patch schemas', () => {
    expect(taskSchema.safeParse(task).success).toBe(true);
    expect(
      taskSchema.safeParse({ ...task, estimate_minutes: 30 }).success,
    ).toBe(false);
    expect(taskPatchSchema.safeParse({ estimate_minutes: 30 }).success).toBe(
      false,
    );
  });
});
