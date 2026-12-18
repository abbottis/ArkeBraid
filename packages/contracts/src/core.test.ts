import { describe, expect, it } from 'vitest';
import {
  activeClaimSchema,
  errorEnvelopeSchema,
  idempotencyKeySchema,
  projectCreateSchema,
  projectPatchSchema,
  projectReadinessPolicySchema,
  projectSchema,
  readyTaskQuerySchema,
  readyTaskSchema,
  readyTaskResponseSchema,
  taskCompleteSchema,
  taskReadinessSchema,
  taskCreateSchema,
  taskDependenciesQuerySchema,
  taskDependencyListResponseSchema,
  taskDependencyWriteSchema,
  taskIdSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  taskManualBlockerWriteSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskSchema,
} from './index.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const minimal = { project_id: projectId, title: '  Draft a plan  ' };
const task = {
  id: taskId,
  workspace_id: '00000000-0000-4000-8000-000000000004',
  project_id: projectId,
  number: 1,
  title: minimal.title,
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
  created_at: '2026-11-15T12:00:00.000Z',
  updated_at: '2026-11-15T12:00:00.000Z',
};

describe('project creation and safe authored text', () => {
  it('supplies descriptive defaults without rewriting authored content', () => {
    expect(projectCreateSchema.parse({ name: '  Plan e\u0301 😀  ' })).toEqual({
      name: '  Plan e\u0301 😀  ',
      description: '',
      objective: '',
      working_rules: '',
    });
  });

  it.each([
    'status',
    'version',
    'workspace_id',
    'created_by_id',
    'origin_idea_id',
    'next_task_number',
  ])('rejects protected project creation field %s', (field) => {
    expect(
      projectCreateSchema.safeParse({ name: 'Project', [field]: 'forged' })
        .success,
    ).toBe(false);
  });

  it.each(['\0', '\uD800', '\uDC00'])(
    'rejects unsupported project text encoding: %j',
    (bad) => {
      expect(
        projectCreateSchema.safeParse({ name: `Title${bad}` }).success,
      ).toBe(false);
      expect(
        projectPatchSchema.safeParse({ description: `Text${bad}` }).success,
      ).toBe(false);
      expect(
        projectPatchSchema.safeParse({ name: `Title${bad}` }).success,
      ).toBe(false);
    },
  );

  it('retains valid surrogate pairs, combining characters, whitespace and line endings', () => {
    const description = '  e\u0301 😀\r\nAuthored text\n';
    expect(projectPatchSchema.parse({ description })).toEqual({ description });
    expect(
      projectCreateSchema.parse({ name: 'Project', description }).description,
    ).toBe(description);
  });

  it('enforces existing limits and rejects undefined-only project patches', () => {
    expect(
      projectCreateSchema.safeParse({
        name: 'x'.repeat(200),
        description: 'x'.repeat(20_000),
      }).success,
    ).toBe(true);
    for (const value of [
      { name: ' \t\n' },
      { name: 'x'.repeat(201) },
      { name: 'Project', description: 'x'.repeat(20_001) },
    ])
      expect(projectCreateSchema.safeParse(value).success).toBe(false);
    expect(
      projectPatchSchema.safeParse({ description: undefined }).success,
    ).toBe(false);
  });
});

describe('ordinary task writes', () => {
  it('requires only project/title and supplies defaults without assigning position', () => {
    expect(taskCreateSchema.parse(minimal)).toEqual({
      ...minimal,
      description: '',
      acceptance_criteria: '',
      assignee_id: null,
      pull_enabled: false,
      priority: 'normal',
      due_date: null,
      label_ids: [],
    });
    expect(taskCreateSchema.safeParse({ title: 'Task' }).success).toBe(false);
    expect(taskCreateSchema.safeParse({ project_id: projectId }).success).toBe(
      false,
    );
  });

  const protectedFields = [
    'id',
    'workspace_id',
    'number',
    'lifecycle',
    'version',
    'created_by_id',
    'trashed_at',
    'trashed_by_id',
    'child_count',
    'open_child_count',
    'claim',
    'claim_id',
    'active_claim',
    'completion',
    'result',
    'generation',
    'recovery_reason',
    'recovered_by_id',
    'actor',
    'actor_id',
    'audit',
    'assignee',
    '__proto__',
  ];
  it.each(protectedFields)(
    'rejects managed field %s in create and patch',
    (field) => {
      expect(
        taskCreateSchema.safeParse({ ...minimal, [field]: 'forged' }).success,
      ).toBe(false);
      expect(
        taskPatchSchema.safeParse({ description: 'Valid', [field]: 'forged' })
          .success,
      ).toBe(false);
    },
  );

  it('never permits moving a task to another project through PATCH', () => {
    expect(
      taskPatchSchema.safeParse({ title: 'Task', project_id: projectId })
        .success,
    ).toBe(false);
  });

  it('pairs child creation with a parent version and keeps hierarchy out of ordinary PATCH', () => {
    const child = { parent_id: taskId, parent_version: 4 };
    expect(taskCreateSchema.parse({ ...minimal, ...child })).toMatchObject(
      child,
    );
    for (const fields of [
      { parent_id: taskId },
      { parent_version: 4 },
      { parent_id: null, parent_version: 4 },
      { parent_id: taskId, parent_version: 0 },
    ])
      expect(
        taskCreateSchema.safeParse({ ...minimal, ...fields }).success,
      ).toBe(false);
    expect(taskPatchSchema.safeParse({ title: 'Task', ...child }).success).toBe(
      false,
    );
  });

  it('requires a version for a destination task and omits it for moves to the root', () => {
    const attach = { parent_id: taskId, parent_version: 4, position: 0 };
    expect(taskMoveSchema.parse(attach)).toEqual(attach);
    expect(taskMoveSchema.parse({ parent_id: null })).toEqual({
      parent_id: null,
    });
    for (const input of [
      {},
      { parent_id: taskId },
      { parent_id: null, parent_version: 4 },
      { parent_id: taskId, parent_version: 0 },
      { ...attach, project_id: projectId },
    ])
      expect(taskMoveSchema.safeParse(input).success).toBe(false);
    expect(taskCompleteSchema.parse({ mode: 'grouping' })).toEqual({
      mode: 'grouping',
      result: '',
    });
    expect(
      taskCompleteSchema.safeParse({ mode: 'grouping', generation: taskId })
        .success,
    ).toBe(false);
  });

  it('requires a strict versioned relative anchor and excludes absolute position', () => {
    const relative = { task_id: taskId, version: 4, side: 'before' };
    const move = { parent_id: null, relative };
    expect(taskMoveSchema.parse(move)).toEqual(move);
    for (const input of [
      { ...move, position: 0 },
      { ...move, relative: { ...relative, version: 0 } },
      { ...move, relative: { ...relative, side: 'above' } },
      { ...move, relative: { ...relative, task_id: 'unknown' } },
      { ...move, relative: { ...relative, project_id: projectId } },
    ])
      expect(taskMoveSchema.safeParse(input).success).toBe(false);
  });

  it('keeps patches partial and accepts false, zero, empty descriptions and null dates as changes', () => {
    for (const value of [
      { title: 'New title' },
      { description: '' },
      { acceptance_criteria: '' },
      { assignee_id: null },
      { pull_enabled: false },
      { priority: 'urgent' },
      { position: 0 },
      { due_date: null },
    ])
      expect(taskPatchSchema.parse(value)).toEqual(value);
    for (const value of [
      {},
      { title: undefined },
      { description: undefined, position: undefined },
      null,
      [],
    ])
      expect(taskPatchSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    '',
    ' \n\t',
    'x'.repeat(201),
    'bad\0title',
    'bad\uD800',
    'bad\uDC00',
  ])('rejects invalid task title %j', (title) => {
    expect(taskCreateSchema.safeParse({ ...minimal, title }).success).toBe(
      false,
    );
    expect(taskPatchSchema.safeParse({ title }).success).toBe(false);
  });

  it('bounds descriptive text and rejects unsupported encoding without normalization', () => {
    const description = ' e\u0301 😀\r\n';
    expect(
      taskCreateSchema.parse({
        ...minimal,
        description,
        acceptance_criteria: description,
      }).description,
    ).toBe(description);
    for (const field of ['description', 'acceptance_criteria']) {
      expect(
        taskCreateSchema.safeParse({ ...minimal, [field]: 'x'.repeat(20_000) })
          .success,
      ).toBe(true);
      for (const value of [
        'x'.repeat(20_001),
        'bad\0',
        'bad\uD800',
        'bad\uDC00',
      ])
        expect(taskPatchSchema.safeParse({ [field]: value }).success).toBe(
          false,
        );
    }
  });

  it('validates priority, boolean, assignee and bounded integer positions', () => {
    expect(
      taskCreateSchema.safeParse({
        ...minimal,
        assignee_id: principalId,
        pull_enabled: true,
        priority: 'high',
        position: 2_147_483_647,
      }).success,
    ).toBe(true);
    for (const value of [
      { assignee_id: 'unassigned' },
      { pull_enabled: 'true' },
      { priority: 'critical' },
      { position: -1 },
      { position: 0.5 },
      { position: 2_147_483_648 },
    ])
      expect(taskCreateSchema.safeParse({ ...minimal, ...value }).success).toBe(
        false,
      );
  });

  it.each([
    '0001-01-01',
    '9999-12-31',
    '2028-02-29',
    '2026-11-15',
    '2000-02-29',
  ])('keeps valid date-only value %s unchanged', (due_date) => {
    expect(taskCreateSchema.parse({ ...minimal, due_date }).due_date).toBe(
      due_date,
    );
  });
  it.each([
    '0000-01-01',
    '2027-02-29',
    '1900-02-29',
    '2026-04-31',
    '2026-2-01',
    '2026-11-15T00:00:00Z',
    '15/11/2026',
  ])('rejects invalid calendar date %s', (due_date) => {
    expect(taskPatchSchema.safeParse({ due_date }).success).toBe(false);
  });
});

describe('task queries and stable response contracts', () => {
  it('defaults pagination/trash state and transforms only literal query values', () => {
    expect(taskListQuerySchema.parse({ project_id: projectId })).toEqual({
      project_id: projectId,
      limit: 25,
      trashed: false,
    });
    expect(
      taskListQuerySchema.parse({
        project_id: projectId,
        limit: '100',
        trashed: 'true',
        assignee_id: 'unassigned',
        lifecycle: 'done',
        cursor: 'opaque_AA-11',
      }),
    ).toEqual({
      project_id: projectId,
      limit: 100,
      trashed: true,
      assignee_id: 'unassigned',
      lifecycle: 'done',
      cursor: 'opaque_AA-11',
    });
    expect(readyTaskQuerySchema.parse({ project_id: projectId })).toEqual({
      project_id: projectId,
      limit: 25,
    });
  });

  it.each([
    { limit: '0' },
    { limit: '101' },
    { limit: '25\n' },
    { limit: 25 },
    { limit: '01' },
    { limit: '1e2' },
    { limit: ['1', '2'] },
    { trashed: 'yes' },
    { trashed: true },
    { lifecycle: 'blocked' },
    { assignee_id: 'other' },
    { cursor: '' },
    { cursor: 'x'.repeat(1025) },
    { cursor: 'AA==' },
    { cursor: 'AA\n' },
    { workspace_id: projectId },
  ])('rejects invalid or unscoped query values', (query) => {
    expect(
      taskListQuerySchema.safeParse({ project_id: projectId, ...query })
        .success,
    ).toBe(false);
  });

  it('requires project scope and excludes ordinary list filters from the ready query', () => {
    expect(taskListQuerySchema.safeParse({}).success).toBe(false);
    for (const value of [
      { lifecycle: 'open' },
      { assignee_id: principalId },
      { trashed: 'false' },
    ])
      expect(
        readyTaskQuerySchema.safeParse({ project_id: projectId, ...value })
          .success,
      ).toBe(false);
  });

  it.each([
    'assigned_open',
    'assigned_resume',
    'human_unassigned',
    'agent_pull',
  ])('exposes the stable selection reason %s', (selection_reason) => {
    expect(
      readyTaskSchema.parse({ ...task, selection_reason }).selection_reason,
    ).toBe(selection_reason);
    expect(taskSchema.safeParse({ ...task, selection_reason }).success).toBe(
      false,
    );
  });

  it('accepts the exact task projection and bounded positive versions/numbers', () => {
    expect(taskSchema.parse(task)).toEqual({
      ...task,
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
    });
    expect(
      taskSchema.parse({
        ...task,
        assignee_id: principalId,
        assignee: {
          id: principalId,
          kind: 'agent',
          display_name: 'Named agent',
        },
      }).assignee?.kind,
    ).toBe('agent');
    for (const field of ['version', 'number']) {
      expect(
        taskSchema.safeParse({ ...task, [field]: 2_147_483_647 }).success,
      ).toBe(true);
      for (const value of [0, -1, 0.5, 2_147_483_648])
        expect(taskSchema.safeParse({ ...task, [field]: value }).success).toBe(
          false,
        );
    }
    expect(
      taskSchema.safeParse({ ...task, private_hash: 'hidden' }).success,
    ).toBe(false);
    expect(taskIdSchema.safeParse('not-a-uuid').success).toBe(false);
  });

  it('validates direct parent filters and projects a grouping completion without a claim generation', () => {
    for (const parent_id of [taskId, 'root'])
      expect(
        taskListQuerySchema.parse({ project_id: projectId, parent_id })
          .parent_id,
      ).toBe(parent_id);
    expect(
      taskListQuerySchema.safeParse({
        project_id: projectId,
        parent_id: 'other',
      }).success,
    ).toBe(false);
    expect(
      readyTaskQuerySchema.safeParse({
        project_id: projectId,
        parent_id: 'root',
      }).success,
    ).toBe(false);
    const hierarchy = {
      parent_id: '00000000-0000-4000-8000-000000000005',
      child_count: 2,
      open_child_count: 0,
      completion: {
        id: taskId,
        generation: null,
        author_id: principalId,
        result: 'Grouped',
        created_at: task.created_at,
      },
    };
    expect(
      taskSchema.parse({ ...task, lifecycle: 'done', ...hierarchy }),
    ).toMatchObject(hierarchy);
  });

  it('keeps counters private and requires explicit eligibility reasons in ready responses', () => {
    expect(
      projectSchema.safeParse({
        id: projectId,
        workspace_id: task.workspace_id,
        name: 'Project',
        description: '',
        objective: '',
        working_rules: '',
        status: 'active',
        version: 1,
        created_at: task.created_at,
        updated_at: task.updated_at,
        next_task_number: 2,
      }).success,
    ).toBe(false);
    const response = { tasks: [task], returned: 1, next_cursor: null };
    expect(taskListResponseSchema.parse(response)).toEqual({
      ...response,
      tasks: [taskSchema.parse(task)],
    });
    expect(
      readyTaskResponseSchema.parse({
        ...response,
        tasks: [{ ...task, selection_reason: 'assigned_open' }],
        scope: 'eligible_flat_leaf',
      }).scope,
    ).toBe('eligible_flat_leaf');
    expect(
      readyTaskResponseSchema.safeParse({
        ...response,
        scope: 'eligible_flat_leaf',
      }).success,
    ).toBe(false);
    expect(
      readyTaskResponseSchema.safeParse({
        ...response,
        tasks: [{ ...task, selection_reason: 'assigned_open' }],
        scope: 'assigned_open_leaf',
      }).success,
    ).toBe(false);
    expect(readyTaskResponseSchema.safeParse(response).success).toBe(false);
    expect(
      readyTaskResponseSchema.safeParse({ ...response, scope: 'all_ready' })
        .success,
    ).toBe(false);
  });
});

describe('idempotency and core errors', () => {
  it('accepts only bounded ASCII keys without trimming or case folding', () => {
    for (const key of ['A123._:-', 'x'.repeat(128)])
      expect(idempotencyKeySchema.parse(key)).toBe(key);
    for (const key of [
      'x'.repeat(7),
      'x'.repeat(129),
      ' leading-space',
      'trailing-space ',
      'slash/key',
      'unicode-é',
      'validkey\n',
      'validkey\0',
    ])
      expect(idempotencyKeySchema.safeParse(key).success).toBe(false);
  });

  it.each([
    'idempotency_conflict',
    'task_trashed',
    'idea_trashed',
    'conflict_idea_converted',
    'invalid_transition',
    'blocked_prerequisite',
    'blocked_manual',
    'not_ready_for_handoff',
    'conflict_dependency_cycle',
    'conflict_dependency_exists',
    'conflict_cross_project_dependency',
  ])('exposes stable error code %s', (code) => {
    const value = {
      error: { code, message: 'Operation failed.', request_id: 'request-1' },
    };
    expect(errorEnvelopeSchema.parse(value)).toEqual(value);
  });
});

describe('readiness commands and projections', () => {
  it('requires the prerequisite selector and current version with no managed fields', () => {
    const intent = { prerequisite_task_id: taskId, prerequisite_version: 1 };
    expect(taskDependencyWriteSchema.parse(intent)).toEqual(intent);
    for (const value of [
      { prerequisite_task_id: taskId },
      { ...intent, prerequisite_task_id: 'other' },
      { ...intent, prerequisite_version: 0 },
      { ...intent, prerequisite_version: '1' },
      { ...intent, dependent_task_id: taskId },
    ])
      expect(taskDependencyWriteSchema.safeParse(value).success).toBe(false);
  });

  it('defaults the dependency direction and validates typed paging values', () => {
    expect(taskDependenciesQuerySchema.parse({})).toEqual({
      direction: 'prerequisites',
      limit: 25,
    });
    expect(
      taskDependenciesQuerySchema.parse({
        direction: 'dependents',
        limit: '100',
        cursor: 'opaque_AA-11',
      }),
    ).toEqual({ direction: 'dependents', limit: 100, cursor: 'opaque_AA-11' });
    for (const value of [
      { direction: 'all' },
      { limit: '101' },
      { cursor: 'AA==' },
      { project_id: projectId },
    ])
      expect(taskDependenciesQuerySchema.safeParse(value).success).toBe(false);
  });

  it('projects bounded dependency pages with explicit trash and satisfaction state', () => {
    const edge = {
      prerequisite_task_id: taskId,
      dependent_task_id: '00000000-0000-4000-8000-000000000005',
      task: {
        id: taskId,
        number: 1,
        title: 'Trashed prerequisite',
        lifecycle: 'done',
        version: 2,
        trashed: true,
      },
      satisfied: false,
    };
    const page = { items: [edge], returned: 1, next_cursor: null };
    expect(taskDependencyListResponseSchema.parse(page)).toEqual({
      ...page,
      items: [{ ...edge, cross_project: false }],
    });
    expect(
      taskDependencyListResponseSchema.safeParse({
        ...page,
        items: [{ ...edge, task: { ...edge.task, trashed: 'true' } }],
      }).success,
    ).toBe(false);
  });

  it('accepts cross-project dependency peers with their source project', () => {
    const foreignProject = '00000000-0000-4000-8000-000000000006';
    const page = {
      items: [
        {
          prerequisite_task_id: taskId,
          dependent_task_id: '00000000-0000-4000-8000-000000000005',
          cross_project: true,
          task: {
            id: taskId,
            project_id: foreignProject,
            number: 7,
            title: 'Foreign prerequisite',
            lifecycle: 'in_progress',
            version: 3,
            trashed: false,
          },
          satisfied: false,
        },
      ],
      returned: 1,
      next_cursor: null,
    };
    expect(taskDependencyListResponseSchema.parse(page)).toEqual(page);
  });

  it('replaces inaccessible dependency peers with a redacted stub', () => {
    const edge = {
      prerequisite_task_id: taskId,
      dependent_task_id: '00000000-0000-4000-8000-000000000005',
      task: { id: taskId, redacted: true },
      satisfied: false,
    };
    const page = { items: [edge], returned: 1, next_cursor: null };
    expect(taskDependencyListResponseSchema.parse(page)).toEqual({
      ...page,
      items: [{ ...edge, cross_project: false }],
    });
    for (const leaked of [
      { title: 'Hidden prerequisite' },
      { lifecycle: 'open' },
      { number: 1 },
      { version: 1 },
      { trashed: false },
      { project_id: projectId },
    ])
      expect(
        taskDependencyListResponseSchema.safeParse({
          ...page,
          items: [{ ...edge, task: { ...edge.task, ...leaked } }],
        }).success,
      ).toBe(false);
    expect(
      taskDependencyListResponseSchema.safeParse({
        ...page,
        items: [{ ...edge, task: { ...edge.task, redacted: false } }],
      }).success,
    ).toBe(false);
  });

  it('preserves a blocker reason exactly and keeps readiness out of ordinary PATCH', () => {
    const reason = '  Préparer e\u0301\n😀  ';
    expect(taskManualBlockerWriteSchema.parse({ reason })).toEqual({ reason });
    expect(
      taskManualBlockerWriteSchema.safeParse({ reason: '😀'.repeat(1000) })
        .success,
    ).toBe(true);
    for (const invalid of [' \t\n ', '😀'.repeat(1001), '\0', '\uD800'])
      expect(
        taskManualBlockerWriteSchema.safeParse({ reason: invalid }).success,
      ).toBe(false);
    expect(
      taskManualBlockerWriteSchema.safeParse({ reason, set_by_id: principalId })
        .success,
    ).toBe(false);
    const fields = {
      blocking_prerequisite_count: 2,
      manual_blocker: {
        id: taskId,
        reason,
        set_by_id: principalId,
        set_at: task.created_at,
      },
    };
    expect(taskSchema.parse({ ...task, ...fields })).toMatchObject(fields);
    for (const [name, value] of Object.entries(fields))
      expect(
        taskPatchSchema.safeParse({ title: 'A task', [name]: value }).success,
      ).toBe(false);
  });
});

describe('readiness policy and handoff readiness contracts', () => {
  it('defaults the project readiness policy and preserves explicit strict settings', () => {
    expect(projectReadinessPolicySchema.parse({})).toEqual({
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    });
    expect(
      projectReadinessPolicySchema.parse({
        mode: 'strict',
        require_description: false,
        require_acceptance_criteria: true,
      }),
    ).toEqual({
      mode: 'strict',
      require_description: false,
      require_acceptance_criteria: true,
    });
    for (const value of [
      { mode: 'blocking' },
      { require_description: 'yes' },
      { require_acceptance_criteria: 1 },
      { unknown: true },
    ])
      expect(projectReadinessPolicySchema.safeParse(value).success).toBe(false);
  });

  it('projects explicit task readiness with typed missing reasons', () => {
    const readiness = {
      ready_for_handoff: false,
      policy_mode: 'strict',
      missing: [
        'description',
        'acceptance_criteria',
        'blocking_question',
        'blocking_prerequisite',
        'manual_blocker',
        'not_leaf',
        'project_inactive',
      ],
    };
    expect(taskReadinessSchema.parse(readiness)).toEqual(readiness);
    for (const value of [
      { ready_for_handoff: 'false', policy_mode: 'strict', missing: [] },
      { ready_for_handoff: false, policy_mode: 'advisory' },
      { ready_for_handoff: false, policy_mode: 'advisory', missing: ['other'] },
      {
        ready_for_handoff: false,
        policy_mode: 'advisory',
        missing: 'description',
      },
      { ...readiness, extra: true },
    ])
      expect(taskReadinessSchema.safeParse(value).success).toBe(false);
  });

  it('replays historical task and project projections with readiness defaults', () => {
    expect(taskSchema.parse(task).readiness).toEqual({
      ready_for_handoff: true,
      policy_mode: 'advisory',
      missing: [],
    });
    expect(
      projectSchema.parse({
        id: projectId,
        workspace_id: task.workspace_id,
        name: 'Plan',
        description: '',
        objective: '',
        working_rules: '',
        status: 'active',
        version: 1,
        created_at: task.created_at,
        updated_at: task.updated_at,
      }).readiness_policy,
    ).toEqual({
      mode: 'advisory',
      require_description: true,
      require_acceptance_criteria: false,
    });
    expect(
      taskSchema.parse({
        ...task,
        readiness: {
          ready_for_handoff: false,
          policy_mode: 'strict',
          missing: ['not_leaf'],
        },
      }).readiness,
    ).toEqual({
      ready_for_handoff: false,
      policy_mode: 'strict',
      missing: ['not_leaf'],
    });
  });

  it('defaults active claim progress timestamps without accepting invalid values', () => {
    const claim = {
      generation: taskId,
      principal_id: principalId,
      principal: {
        id: principalId,
        kind: 'agent',
        display_name: 'Named agent',
      },
      acquired_at: task.created_at,
    };
    expect(activeClaimSchema.parse(claim)).toEqual({
      ...claim,
      last_progress_at: null,
      acknowledged_handoff_id: null,
    });
    expect(
      activeClaimSchema.parse({
        ...claim,
        acknowledged_handoff_id: taskId,
      }).acknowledged_handoff_id,
    ).toBe(taskId);
    expect(
      activeClaimSchema.parse({ ...claim, last_progress_at: task.updated_at })
        .last_progress_at,
    ).toBe(task.updated_at);
    for (const last_progress_at of ['2026-11-15', 'not-a-date', 1])
      expect(
        activeClaimSchema.safeParse({ ...claim, last_progress_at }).success,
      ).toBe(false);
  });
});
