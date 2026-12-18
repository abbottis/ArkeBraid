import { describe, expect, it, vi } from 'vitest';
import {
  savedViewCreateSchema,
  type SavedViewCreate,
  type Task,
} from '@arkebraid/contracts';
import {
  DraftStore,
  createProjectPayload,
  createTaskPayload,
  editTaskPayload,
  emptyProjectCreateDraft,
  emptyTaskCreateDraft,
  emptyTaskEditDraft,
  intentFor,
  newIdempotencyKey,
  newProjectKey,
  taskActionIntent,
  taskExecutionIntent,
  taskPatch,
} from './drafts.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    workspace_id: '44444444-4444-4444-8444-444444444444',
    project_id: projectId,
    number: 7,
    title: 'Write the brief',
    description: 'Describe the work',
    acceptance_criteria: 'Brief reviewed',
    lifecycle: 'open',
    parent_id: null,
    origin_idea_id: null,
    child_count: 0,
    open_child_count: 0,
    assignee_id: null,
    assignee: null,
    pull_enabled: false,
    priority: 'normal',
    position: 0,
    due_date: null,
    version: 3,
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
    readiness: {
      ready_for_handoff: true,
      policy_mode: 'advisory',
      missing: [],
    },
    labels: [],
    ...overrides,
  };
}

describe('idempotency intent', () => {
  it('keeps one key for a repeated payload and replaces it when the payload changes', () => {
    const first = intentFor(null, { title: 'A' });
    expect(intentFor(first, { title: 'A' }).key).toBe(first.key);
    expect(intentFor(first, { title: 'B' }).key).not.toBe(first.key);
  });

  it('generates keys accepted by the contract', () => {
    expect(newIdempotencyKey()).toMatch(/^[0-9A-Za-z._:-]{8,128}$/);
  });

  it('refuses to generate a key without secure randomness', () => {
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', undefined);
    try {
      expect(() => newIdempotencyKey()).toThrow(/Secure randomness/);
    } finally {
      vi.stubGlobal('crypto', originalCrypto);
    }
  });
});

describe('task payloads', () => {
  it('builds a create payload with the actor as assignee when requested', () => {
    expect(
      createTaskPayload(
        { title: 'Ship it', description: '', assignToMe: true },
        actorId,
        projectId,
      ),
    ).toEqual({
      project_id: projectId,
      title: 'Ship it',
      description: '',
      acceptance_criteria: '',
      assignee_id: actorId,
      pull_enabled: false,
      priority: 'normal',
      due_date: null,
      label_ids: [],
    });
  });

  it('leaves a task unassigned by default', () => {
    expect(
      createTaskPayload(
        { title: 'Ship it', description: '', assignToMe: false },
        actorId,
        projectId,
      ).assignee_id,
    ).toBeNull();
  });

  it('sends only changed fields and normalizes an empty due date', () => {
    const original = task({ due_date: '2026-02-01', assignee_id: actorId });
    const patch = editTaskPayload(
      {
        ...emptyTaskEditDraft(original, actorId),
        title: 'New title',
        dueDate: '',
        assigneeMode: 'unassigned',
      },
      original,
      actorId,
    );
    expect(patch).toEqual({
      title: 'New title',
      due_date: null,
      assignee_id: null,
    });
    expect(taskPatch(patch)).toEqual(patch);
  });

  it('never reassigns a foreign agent-owned task on an unrelated edit', () => {
    const agentId = '55555555-5555-4555-8555-555555555555';
    const original = task({ assignee_id: agentId });
    const draft = {
      ...emptyTaskEditDraft(original, actorId),
      description: 'Only the description changed',
    };
    expect(draft.assigneeMode).toBe('keep');
    expect(editTaskPayload(draft, original, actorId)).toEqual({
      description: 'Only the description changed',
    });
  });

  it('reassigns to the actor only when the owner explicitly chooses it', () => {
    const agentId = '55555555-5555-4555-8555-555555555555';
    const original = task({ assignee_id: agentId });
    const draft = {
      ...emptyTaskEditDraft(original, actorId),
      assigneeMode: 'me' as const,
    };
    expect(editTaskPayload(draft, original, actorId)).toEqual({
      assignee_id: actorId,
    });
  });

  it('omits assignee and pull changes while a claim is active', () => {
    const generation = '77777777-7777-4777-8777-777777777777';
    const claimed = task({
      active_claim: {
        generation,
        principal_id: actorId,
        principal: { id: actorId, kind: 'human', display_name: 'Me' },
        acquired_at: '2026-01-01T00:00:00.000Z',
        last_progress_at: null,
        acknowledged_handoff_id: null,
      },
    });
    const draft = {
      ...emptyTaskEditDraft(claimed, actorId),
      description: 'Descriptive edit during a claim',
      assigneeMode: 'me' as const,
      pullEnabled: true,
    };
    expect(editTaskPayload(draft, claimed, actorId)).toEqual({
      description: 'Descriptive edit during a claim',
    });
  });

  it.each(['done', 'cancelled'] as const)(
    'keeps stale assignment drafts out of a %s task edit',
    (lifecycle) => {
      const closed = task({ lifecycle });
      const draft = {
        ...emptyTaskEditDraft(closed, actorId),
        description: 'Retained descriptive edit',
        assigneeMode: 'me' as const,
        pullEnabled: true,
      };
      expect(editTaskPayload(draft, closed, actorId)).toEqual({
        description: 'Retained descriptive edit',
      });
    },
  );

  it('rejects an empty patch', () => {
    const original = task();
    expect(
      editTaskPayload(emptyTaskEditDraft(original, actorId), original, actorId),
    ).toEqual({});
    expect(() =>
      taskPatch(
        editTaskPayload(
          emptyTaskEditDraft(original, actorId),
          original,
          actorId,
        ),
      ),
    ).toThrow();
  });
});

describe('project create payload', () => {
  it('fills optional metadata with empty strings', () => {
    expect(
      createProjectPayload({
        name: 'Launch',
        description: '',
        objective: '',
        workingRules: '',
      }),
    ).toEqual({
      name: 'Launch',
      description: '',
      objective: '',
      working_rules: '',
    });
  });

  it('rejects a blank name', () => {
    expect(() =>
      createProjectPayload({
        name: '   ',
        description: '',
        objective: '',
        workingRules: '',
      }),
    ).toThrow();
  });
});

describe('DraftStore', () => {
  it('clears a create draft when it still matches the confirmed snapshot', () => {
    const store = new DraftStore();
    store.updateCreate(projectId, { title: 'A', description: '' });
    const intent = intentFor(
      null,
      createTaskPayload(store.get(projectId).create, actorId, projectId),
    );
    store.setCreateIntent(projectId, intent);
    store.confirmCreate(projectId, intent, actorId);
    expect(store.get(projectId).create).toEqual(emptyTaskCreateDraft());
    expect(store.get(projectId).createIntent).toBeNull();
  });

  it('preserves edits typed while the create request was pending', () => {
    const store = new DraftStore();
    store.updateCreate(projectId, { title: 'A' });
    const intent = intentFor(
      null,
      createTaskPayload(store.get(projectId).create, actorId, projectId),
    );
    store.setCreateIntent(projectId, intent);
    store.updateCreate(projectId, { title: 'A edited' });
    store.confirmCreate(projectId, intent, actorId);
    expect(store.get(projectId).create.title).toBe('A edited');
  });

  it('clears a task edit draft when it matches the confirmed patch', () => {
    const store = new DraftStore();
    const original = task();
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Changed',
    });
    const patch = { title: 'Changed' };
    store.confirmEdit(projectId, original.id, patch, original, actorId);
    expect(store.get(projectId).edit[original.id]).toBeUndefined();
  });

  it('preserves task edits that no longer match the confirmed patch', () => {
    const store = new DraftStore();
    const original = task();
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Confirmed',
    });
    const patch = { title: 'Confirmed' };
    store.confirmEdit(projectId, original.id, patch, original, actorId);
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Confirmed + more',
    });
    store.confirmEdit(projectId, original.id, patch, original, actorId);
    expect(store.get(projectId).edit[original.id]?.title).toBe(
      'Confirmed + more',
    );
  });

  it('drops a discarded edit after a successful restore', () => {
    const store = new DraftStore();
    const original = task();
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Unsaved change before restore',
    });
    store.clearEdit(projectId, original.id);
    expect(store.get(projectId).edit[original.id]).toBeUndefined();
  });

  it('keeps the unsaved edit when a restore fails', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Unsaved change before restore',
    });
    store.confirmRestore(
      projectId,
      original.id,
      taskActionIntent(null, original),
    );
    expect(store.get(projectId).edit[original.id]?.title).toBe(
      'Unsaved change before restore',
    );
  });

  it('clears only the restored task edit', () => {
    const store = new DraftStore();
    const original = task();
    const other = task({
      id: '99999999-9999-4999-8999-999999999999',
      number: 8,
    });
    store.setEdit(projectId, original.id, {
      ...emptyTaskEditDraft(original, actorId),
      title: 'Restored task edit',
    });
    store.setEdit(projectId, other.id, {
      ...emptyTaskEditDraft(other, actorId),
      title: 'Other task edit',
    });
    store.clearEdit(projectId, original.id);
    expect(store.get(projectId).edit[original.id]).toBeUndefined();
    expect(store.get(projectId).edit[other.id]?.title).toBe('Other task edit');
  });

  it('keeps the selected task and create form open per project', () => {
    const store = new DraftStore();
    const taskId = task().id;
    store.setSelectedTask(projectId, taskId);
    store.setCreateOpen(projectId, true);
    expect(store.get(projectId).selectedTaskId).toBe(taskId);
    expect(store.get(projectId).createOpen).toBe(true);
    const other = '66666666-6666-4666-8666-666666666666';
    expect(store.get(other).selectedTaskId).toBeNull();
    expect(store.get(other).createOpen).toBe(false);
    store.clearAll();
    expect(store.get(projectId).selectedTaskId).toBeNull();
    expect(store.get(projectId).createOpen).toBe(false);
  });

  it('clears every draft on a session boundary', () => {
    const store = new DraftStore();
    store.updateCreate(projectId, { title: 'A' });
    store.setEdit(projectId, task().id, emptyTaskEditDraft(task(), actorId));
    store.updateProjectCreate({ name: 'Launch' });
    store.clearAll();
    expect(store.get(projectId).create).toEqual(emptyTaskCreateDraft());
    expect(store.get(projectId).edit).toEqual({});
    expect(store.getProjectCreate().name).toBe('');
  });
});

describe('task action intents', () => {
  it('binds the idempotency key to the expected version', () => {
    const original = task({ version: 3 });
    const first = taskActionIntent(null, original);
    expect(first.payload).toEqual({
      task_id: original.id,
      expected_version: 3,
    });
    expect(taskActionIntent(first, original).key).toBe(first.key);
    const second = taskActionIntent(first, task({ version: 4 }));
    expect(second.key).not.toBe(first.key);
    expect(second.payload.expected_version).toBe(4);
  });

  it('keeps an uncertain trash intent across a remount and clears it after success', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const intent = taskActionIntent(
      store.get(projectId).trashIntents[original.id] ?? null,
      original,
    );
    store.setTrashIntent(projectId, original.id, intent);
    // Simulated remount: a fresh component reads the same session store.
    const remounted = taskActionIntent(
      store.get(projectId).trashIntents[original.id] ?? null,
      original,
    );
    expect(remounted.key).toBe(intent.key);
    expect(remounted.payload.expected_version).toBe(3);
    store.confirmTrash(projectId, original.id, remounted);
    expect(store.get(projectId).trashIntents[original.id]).toBeUndefined();
  });

  it('does not clear a newer trash intent when an older submission confirms', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const older = taskActionIntent(null, original);
    store.setTrashIntent(projectId, original.id, older);
    const newer = taskActionIntent(older, task({ version: 4 }));
    store.setTrashIntent(projectId, original.id, newer);
    store.confirmTrash(projectId, original.id, older);
    expect(store.get(projectId).trashIntents[original.id]?.key).toBe(newer.key);
    store.confirmTrash(projectId, original.id, newer);
    expect(store.get(projectId).trashIntents[original.id]).toBeUndefined();
  });

  it('keeps restore intents separate from trash intents', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const trash = taskActionIntent(null, original);
    const restore = taskActionIntent(null, original);
    store.setTrashIntent(projectId, original.id, trash);
    store.setRestoreIntent(projectId, original.id, restore);
    expect(store.get(projectId).trashIntents[original.id]?.key).toBe(trash.key);
    expect(store.get(projectId).restoreIntents[original.id]?.key).toBe(
      restore.key,
    );
    store.confirmRestore(projectId, original.id, restore);
    expect(store.get(projectId).restoreIntents[original.id]).toBeUndefined();
    expect(store.get(projectId).trashIntents[original.id]?.key).toBe(trash.key);
  });

  it('clears action intents on a session boundary', () => {
    const store = new DraftStore();
    const original = task();
    store.setTrashIntent(
      projectId,
      original.id,
      taskActionIntent(null, original),
    );
    store.setRestoreIntent(
      projectId,
      original.id,
      taskActionIntent(null, original),
    );
    store.clearAll();
    expect(store.get(projectId).trashIntents).toEqual({});
    expect(store.get(projectId).restoreIntents).toEqual({});
  });
});

describe('task execution intents', () => {
  const generation = '77777777-7777-4777-8777-777777777777';
  const otherGeneration = '88888888-8888-4888-8888-888888888888';

  it('binds the idempotency key to version, kind, generation and authored text', () => {
    const original = task({ version: 3 });
    const claim = taskExecutionIntent(null, original, 'claim', {});
    expect(claim.payload).toEqual({
      task_id: original.id,
      expected_version: 3,
      kind: 'claim',
      body: {},
    });
    expect(taskExecutionIntent(claim, original, 'claim', {}).key).toBe(
      claim.key,
    );
    const release = taskExecutionIntent(claim, original, 'release', {
      generation,
    });
    expect(release.key).not.toBe(claim.key);
    expect(
      taskExecutionIntent(release, original, 'release', { generation }).key,
    ).toBe(release.key);
    expect(
      taskExecutionIntent(release, original, 'release', {
        generation: otherGeneration,
      }).key,
    ).not.toBe(release.key);
    expect(
      taskExecutionIntent(claim, task({ version: 4 }), 'claim', {}).key,
    ).not.toBe(claim.key);
  });

  it('keeps an uncertain complete intent across a remount and clears it after success', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const body = { mode: 'claimed' as const, generation, result: 'Shipped' };
    const intent = taskExecutionIntent(
      store.get(projectId).executionIntents[original.id] ?? null,
      original,
      'complete',
      body,
    );
    store.setExecutionIntent(projectId, original.id, intent);
    store.updateExecution(projectId, original.id, { result: 'Shipped' });
    const remounted = taskExecutionIntent(
      store.get(projectId).executionIntents[original.id] ?? null,
      original,
      'complete',
      body,
    );
    expect(remounted.key).toBe(intent.key);
    expect(remounted.payload.expected_version).toBe(3);
    store.confirmExecution(projectId, original.id, remounted, body);
    expect(store.get(projectId).executionIntents[original.id]).toBeUndefined();
    expect(store.get(projectId).execution[original.id]).toBeUndefined();
  });

  it('does not clear a newer intent when an older submission confirms', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const older = taskExecutionIntent(null, original, 'claim', {});
    store.setExecutionIntent(projectId, original.id, older);
    const newer = taskExecutionIntent(older, task({ version: 4 }), 'claim', {});
    store.setExecutionIntent(projectId, original.id, newer);
    store.confirmExecution(projectId, original.id, older, {});
    expect(store.get(projectId).executionIntents[original.id]?.key).toBe(
      newer.key,
    );
    store.confirmExecution(projectId, original.id, newer, {});
    expect(store.get(projectId).executionIntents[original.id]).toBeUndefined();
  });

  it('keeps recovery text typed while the request was in flight', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const body = {
      action: 'release' as const,
      generation,
      reason: 'Owner recovery',
    };
    const intent = taskExecutionIntent(null, original, 'recover', body);
    store.setExecutionIntent(projectId, original.id, intent);
    store.updateExecution(projectId, original.id, {
      recoveryReason: 'Owner recovery',
    });
    store.updateExecution(projectId, original.id, {
      recoveryReason: 'Owner recovery: blocked by incident',
    });
    store.confirmExecution(projectId, original.id, intent, body);
    expect(store.get(projectId).execution[original.id]?.recoveryReason).toBe(
      'Owner recovery: blocked by incident',
    );
    store.clearAll();
    expect(store.get(projectId).execution).toEqual({});
    expect(store.get(projectId).executionIntents).toEqual({});
  });

  it('retires only the definitively failed intent', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const failed = taskExecutionIntent(null, original, 'claim', {});
    store.setExecutionIntent(projectId, original.id, failed);
    store.retireExecutionIntent(projectId, original.id, failed);
    expect(store.get(projectId).executionIntents[original.id]).toBeUndefined();
  });

  it('preserves the recovery action across remount and a late confirmation of a different choice', () => {
    const store = new DraftStore();
    const original = task({ version: 3 });
    const body = {
      action: 'start' as const,
      generation: null,
      reason: 'Take over',
    };
    const intent = taskExecutionIntent(null, original, 'recover', body);
    store.updateExecution(projectId, original.id, {
      recoveryAction: 'start',
      recoveryReason: body.reason,
    });
    store.setExecutionIntent(projectId, original.id, intent);
    store.updateExecution(projectId, original.id, {
      recoveryAction: 'complete',
    });
    expect(store.get(projectId).execution[original.id]?.recoveryAction).toBe(
      'complete',
    );
    store.confirmExecution(projectId, original.id, intent, body);
    expect(store.get(projectId).execution[original.id]?.recoveryAction).toBe(
      'complete',
    );
    expect(store.get(projectId).executionIntents[original.id]).toBeUndefined();
    store.clearAll();
    expect(store.get(projectId).execution).toEqual({});
  });
});

describe('create confirmation', () => {
  it('reports preserved task edits so the form stays open', () => {
    const store = new DraftStore();
    store.updateCreate(projectId, { title: 'A', description: '' });
    const intent = intentFor(
      null,
      createTaskPayload(store.get(projectId).create, actorId, projectId),
    );
    store.setCreateIntent(projectId, intent);
    store.updateCreate(projectId, { title: 'A edited' });
    expect(store.confirmCreate(projectId, intent, actorId)).toBe(true);
    expect(store.get(projectId).create.title).toBe('A edited');
    expect(store.get(projectId).createIntent).toBeNull();
  });

  it('reports a matching task draft so the form closes', () => {
    const store = new DraftStore();
    store.updateCreate(projectId, { title: 'A', description: '' });
    const intent = intentFor(
      null,
      createTaskPayload(store.get(projectId).create, actorId, projectId),
    );
    store.setCreateIntent(projectId, intent);
    expect(store.confirmCreate(projectId, intent, actorId)).toBe(false);
    expect(store.get(projectId).create).toEqual(emptyTaskCreateDraft());
  });

  it('reports preserved project edits so the form stays open', () => {
    const store = new DraftStore();
    store.updateProjectCreate({ name: 'Launch' });
    const intent = intentFor(
      null,
      createProjectPayload(store.getProjectCreate()),
    );
    store.setProjectCreateIntent(intent);
    store.updateProjectCreate({ name: 'Launch edited' });
    expect(store.confirmProjectCreate(intent)).toBe(true);
    expect(store.getProjectCreate().name).toBe('Launch edited');
    expect(store.get(newProjectKey).projectIntent).toBeNull();
  });

  it('reports a matching project draft so the form closes', () => {
    const store = new DraftStore();
    store.updateProjectCreate({ name: 'Launch' });
    const intent = intentFor(
      null,
      createProjectPayload(store.getProjectCreate()),
    );
    store.setProjectCreateIntent(intent);
    expect(store.confirmProjectCreate(intent)).toBe(false);
    expect(store.getProjectCreate()).toEqual(emptyProjectCreateDraft());
  });
});

describe('saved view intent', () => {
  function savedViewBody(name: string): SavedViewCreate {
    return savedViewCreateSchema.parse({
      name,
      filters: { lifecycle: 'open' },
      presentation: {
        surface: 'list',
        list_mode: 'tree',
        board_order: 'manual',
      },
    });
  }

  it('reuses the stored key and exact body after a remount', () => {
    const store = new DraftStore();
    const body = savedViewBody('Weekly');
    const intent = intentFor(store.get(projectId).savedView.intent, body);
    store.updateSavedView(projectId, { name: body.name, intent });

    // A remount only sees the persisted draft, never component state.
    const remounted = store.get(projectId);
    expect(remounted.savedView.name).toBe('Weekly');
    const retry = intentFor(remounted.savedView.intent, body);
    expect(retry.key).toBe(intent.key);
    expect(retry.payload).toEqual(body);
  });

  it('forms a new key when the authored name changes', () => {
    const store = new DraftStore();
    const first = intentFor(null, savedViewBody('Weekly'));
    store.updateSavedView(projectId, { name: 'Weekly', intent: first });
    const changed = intentFor(first, savedViewBody('Weekly review'));
    expect(changed.key).not.toBe(first.key);
  });

  it('drops the intent after success but keeps the authored name', () => {
    const store = new DraftStore();
    const body = savedViewBody('Weekly');
    const intent = intentFor(null, body);
    store.updateSavedView(projectId, { name: body.name, intent });
    store.clearSavedViewIntent(projectId, intent);
    expect(store.get(projectId).savedView.intent).toBeNull();
    expect(store.get(projectId).savedView.name).toBe('Weekly');
  });

  it('ignores a stale clear for a newer intent', () => {
    const store = new DraftStore();
    const stale = intentFor(null, savedViewBody('Weekly'));
    store.updateSavedView(projectId, { name: 'Weekly', intent: stale });
    const newer = intentFor(stale, savedViewBody('Weekly review'));
    store.updateSavedView(projectId, { name: 'Weekly review', intent: newer });
    store.clearSavedViewIntent(projectId, stale);
    expect(store.get(projectId).savedView.intent?.key).toBe(newer.key);
  });
});
