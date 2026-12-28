import { useSyncExternalStore } from 'react';
import {
  taskCreateSchema,
  taskPatchSchema,
  projectCreateSchema,
  type Task,
  type TaskCreate,
  type TaskPatch,
  type TaskMove,
  type ProjectCreate,
  type TaskClaim,
  type TaskRelease,
  type TaskComplete,
  type TaskRecover,
  type TaskTriageBucket,
  type ProjectQuestionCreate,
  type TaskQuestionCreate,
  type QuestionAnswer,
} from '@arkebraid/contracts';
import type { ApiClient } from './api.js';
import {
  initialProjectViewSave,
  ProjectViewEditor,
  type ProjectViewEdit,
  type ProjectViewSaveState,
} from './projectViewPreferences.js';

/** Key for the project-creation draft, which has no project id yet. */
export const newProjectKey = 'new-project';

export interface ProjectCreateDraft {
  name: string;
  description: string;
  objective: string;
  workingRules: string;
}

export interface TaskCreateDraft {
  title: string;
  description: string;
  assignToMe: boolean;
}

export interface TaskEditDraft {
  title: string;
  description: string;
  acceptanceCriteria: string;
  priority: Task['priority'];
  dueDate: string;
  pullEnabled: boolean;
  /** `keep` preserves a foreign assignee unless the owner explicitly reassigns. */
  assigneeMode: 'keep' | 'me' | 'unassigned' | 'participant';
  assigneeId: string | null;
  assigneeLabel?: string;
  /** Canonical task from which the edit began, retained across navigation. */
  base?: Task;
}

/**
 * Authored execution text. The result belongs to completing the task, the
 * reason to an owner recovery. Both survive settings/locale changes because
 * they live in the session DraftStore, not in a component.
 */
export interface TaskExecutionDraft {
  result: string;
  recoveryReason: string;
  recoveryAction: 'release' | 'start' | 'complete';
}

export type TaskExecutionBody =
  TaskClaim | TaskRelease | TaskComplete | TaskRecover;

export type TaskExecutionKind = 'claim' | 'release' | 'complete' | 'recover';

/**
 * Execution intent. The command body (including the claim generation) is part
 * of the semantic intent, so an uncertain retry resends exactly what the user
 * submitted instead of deriving a fresh generation from a newer task version.
 */
export interface TaskExecutionIntent {
  readonly key: string;
  readonly payload: {
    task_id: string;
    expected_version: number;
    kind: TaskExecutionKind;
    body: TaskExecutionBody;
  };
}

export interface SubmittedIntent {
  readonly key: string;
  readonly payload: unknown;
}

export interface QuestionIntent {
  key: string;
  path: string;
  version?: number;
  body: ProjectQuestionCreate | TaskQuestionCreate | QuestionAnswer;
}

/**
 * Authored saved-view name plus the submitted intent. The intent is kept
 * across navigation/remount so an uncertain outcome can be retried with the
 * exact same idempotency key and request body instead of creating a duplicate.
 */
export interface SavedViewDraft {
  name: string;
  intent: SubmittedIntent | null;
}

export const emptySavedViewDraft: SavedViewDraft = {
  name: '',
  intent: null,
};

/**
 * A choice row keeps a stable identity and label number so removing another
 * row never renames or re-identifies the remaining rows.
 */
export interface QuestionChoice {
  id: string;
  number: number;
  value: string;
}

export interface QuestionDraft {
  text: string;
  recipient: string;
  recipientName: string;
  blocking: boolean;
  choices: QuestionChoice[];
  choice: number | null;
  open: boolean;
  pending: QuestionIntent | null;
  error: string | null;
}

export const emptyQuestionDraft: QuestionDraft = {
  text: '',
  recipient: '',
  recipientName: '',
  blocking: false,
  choices: [],
  choice: null,
  open: false,
  pending: null,
  error: null,
};

/**
 * Trash/restore intent. The expected version is part of the semantic intent:
 * a retry must resend the version that was submitted, never a freshly loaded
 * one, so a changed version deliberately produces a new key.
 */
export interface TaskActionIntent {
  readonly key: string;
  readonly payload: { task_id: string; expected_version: number };
}

export interface TaskListView {
  surface: 'list' | 'board';
  boardSort: 'manual' | 'priority';
  mode: 'tree' | 'flat';
  lifecycle: '' | Task['lifecycle'];
  assignee: '' | 'mine' | 'unassigned';
  labelId: string;
  triage: '' | TaskTriageBucket;
  trashed: boolean;
  expanded: Readonly<Record<string, boolean>>;
}

export type BoardCommand =
  | { kind: 'move'; body: TaskMove }
  | { kind: 'complete'; body: TaskComplete }
  | { kind: 'claim' | 'cancel' | 'reopen'; body: Record<string, never> };

export interface BoardIntent {
  key: string;
  taskId: string;
  version: number;
  command: BoardCommand;
}

export interface SubtaskDraft {
  title: string;
  open: boolean;
  pending: { key: string; payload: TaskCreate } | null;
  error: string | null;
}

export const emptySubtask: SubtaskDraft = {
  title: '',
  open: false,
  pending: null,
  error: null,
};

export interface BlockerDraft {
  reason: string;
  pending: {
    key: string;
    version: number;
    method: 'PUT' | 'DELETE';
    body?: { reason: string };
  } | null;
  error: string | null;
}

export const emptyBlocker: BlockerDraft = {
  reason: '',
  pending: null,
  error: null,
};

/**
 * The task estimate editor is an opt-in planning projection, so its draft
 * keeps the authored text plus the single in-flight write intent. `input` is
 * seeded from the server value when the disclosure opens and `''` means an
 * untouched unknown, never an authored zero.
 */
export interface EstimateDraft {
  input: string;
  pending: {
    key: string;
    version: number;
    body: { estimate_minutes: number | null };
  } | null;
  error: string | null;
}

export const emptyEstimate: EstimateDraft = {
  input: '',
  pending: null,
  error: null,
};

export interface ProjectDrafts {
  create: TaskCreateDraft;
  createIntent: SubmittedIntent | null;
  edit: Record<string, TaskEditDraft>;
  project: ProjectCreateDraft;
  projectIntent: SubmittedIntent | null;
  selectedTaskId: string | null;
  createOpen: boolean;
  taskView: TaskListView;
  taskViewSave: ProjectViewSaveState;
  boardIntent: BoardIntent | null;
  subtasks: Record<string, SubtaskDraft>;
  blockers: Record<string, BlockerDraft>;
  estimates: Record<string, EstimateDraft>;
  trashIntents: Record<string, TaskActionIntent>;
  restoreIntents: Record<string, TaskActionIntent>;
  execution: Record<string, TaskExecutionDraft>;
  executionIntents: Record<string, TaskExecutionIntent>;
  questions: Record<string, QuestionDraft>;
  savedView: SavedViewDraft;
}

export function emptyTaskCreateDraft(): TaskCreateDraft {
  return { title: '', description: '', assignToMe: false };
}

export function emptyTaskEditDraft(task: Task, actorId: string): TaskEditDraft {
  return {
    title: task.title,
    description: task.description,
    acceptanceCriteria: task.acceptance_criteria,
    priority: task.priority,
    dueDate: task.due_date ?? '',
    pullEnabled: task.pull_enabled,
    assigneeId: task.assignee_id,
    assigneeMode:
      task.assignee_id === null
        ? 'unassigned'
        : task.assignee_id === actorId
          ? 'me'
          : 'keep',
  };
}

export function emptyProjectCreateDraft(): ProjectCreateDraft {
  return { name: '', description: '', objective: '', workingRules: '' };
}

const EMPTY_PROJECT: ProjectDrafts = {
  create: emptyTaskCreateDraft(),
  createIntent: null,
  edit: {},
  project: emptyProjectCreateDraft(),
  projectIntent: null,
  selectedTaskId: null,
  createOpen: false,
  taskView: {
    surface: 'list',
    boardSort: 'manual',
    mode: 'tree',
    lifecycle: '',
    assignee: '',
    labelId: '',
    triage: '',
    trashed: false,
    expanded: {},
  },
  taskViewSave: initialProjectViewSave,
  boardIntent: null,
  subtasks: {},
  blockers: {},
  estimates: {},
  trashIntents: {},
  restoreIntents: {},
  execution: {},
  executionIntents: {},
  questions: {},
  savedView: emptySavedViewDraft,
};

export function emptyProjectDrafts(): ProjectDrafts {
  return EMPTY_PROJECT;
}

/**
 * Project drafts live in session memory and clear on session boundaries.
 * Project view editors save their layout preferences through the API.
 */
export class DraftStore {
  private projects = new Map<string, ProjectDrafts>();
  private projectViews = new Map<string, ProjectViewEditor>();
  private snapshot: Record<string, ProjectDrafts> = {};
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): Record<string, ProjectDrafts> => this.snapshot;

  get(projectId: string): ProjectDrafts {
    return this.projects.get(projectId) ?? EMPTY_PROJECT;
  }

  private write(projectId: string, next: ProjectDrafts): void {
    this.projects.set(projectId, next);
    this.snapshot = { ...this.snapshot, [projectId]: next };
    for (const listener of this.listeners) listener();
  }

  updateTaskView(
    projectId: string,
    patch: Partial<
      Pick<
        TaskListView,
        'lifecycle' | 'assignee' | 'labelId' | 'triage' | 'trashed'
      >
    >,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      taskView: { ...current.taskView, ...patch },
    });
  }

  loadTaskView(projectId: string, api: ApiClient): void {
    if (this.projectViews.has(projectId)) return;
    const editor = new ProjectViewEditor(
      api,
      `/projects/${projectId}/view-preferences`,
      (preferences, taskViewSave) => {
        const current = this.get(projectId);
        this.write(projectId, {
          ...current,
          taskView: {
            ...current.taskView,
            surface: preferences.surface,
            mode: preferences.list_mode,
            boardSort: preferences.board_order,
            expanded: Object.fromEntries(
              preferences.expanded_task_ids.map((id) => [id, true]),
            ),
          },
          taskViewSave,
        });
      },
    );
    this.projectViews.set(projectId, editor);
    editor.start();
  }

  editTaskView(projectId: string, edit: ProjectViewEdit): void {
    this.projectViews.get(projectId)?.edit(edit);
  }

  retryTaskView(projectId: string): void {
    this.projectViews.get(projectId)?.retry();
  }

  keepSavedTaskView(projectId: string): void {
    this.projectViews.get(projectId)?.useSaved();
  }

  setBoardIntent(projectId: string, boardIntent: BoardIntent | null): void {
    this.write(projectId, { ...this.get(projectId), boardIntent });
  }

  setTaskExpanded(projectId: string, taskId: string, expanded: boolean): void {
    this.editTaskView(projectId, { expanded: { [taskId]: expanded } });
  }

  updateSubtask(
    projectId: string,
    parentId: string,
    patch: Partial<SubtaskDraft>,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      subtasks: {
        ...current.subtasks,
        [parentId]: {
          ...(current.subtasks[parentId] ?? emptySubtask),
          ...patch,
        },
      },
    });
  }

  updateBlocker(
    projectId: string,
    taskId: string,
    patch: Partial<BlockerDraft>,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      blockers: {
        ...current.blockers,
        [taskId]: { ...(current.blockers[taskId] ?? emptyBlocker), ...patch },
      },
    });
  }

  updateEstimate(
    projectId: string,
    taskId: string,
    patch: Partial<EstimateDraft>,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      estimates: {
        ...current.estimates,
        [taskId]: { ...(current.estimates[taskId] ?? emptyEstimate), ...patch },
      },
    });
  }

  updateQuestion(
    projectId: string,
    key: string,
    patch: Partial<QuestionDraft>,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      questions: {
        ...current.questions,
        [key]: { ...(current.questions[key] ?? emptyQuestionDraft), ...patch },
      },
    });
  }

  clearQuestion(projectId: string, key: string, intent: QuestionIntent): void {
    const current = this.get(projectId);
    if (current.questions[key]?.pending !== intent) return;
    const questions = { ...current.questions };
    delete questions[key];
    this.write(projectId, { ...current, questions });
  }

  updateCreate(projectId: string, patch: Partial<TaskCreateDraft>): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      create: { ...current.create, ...patch },
    });
  }

  setCreateIntent(projectId: string, intent: SubmittedIntent): void {
    const current = this.get(projectId);
    this.write(projectId, { ...current, createIntent: intent });
  }

  /**
   * Clears the create draft only when it still equals the confirmed submitted
   * snapshot. Edits typed while the request was in flight are preserved, and a
   * consumed intent is always dropped so a changed payload gets a fresh key.
   */
  confirmCreate(
    projectId: string,
    intent: SubmittedIntent,
    actorId: string,
  ): boolean {
    const current = this.get(projectId);
    const payload = intent.payload as TaskCreate;
    const matches =
      current.create.title === payload.title &&
      current.create.description === payload.description &&
      (current.create.assignToMe ? actorId : null) === payload.assignee_id;
    this.write(projectId, {
      ...current,
      create: matches ? emptyTaskCreateDraft() : current.create,
      createIntent: null,
    });
    return !matches;
  }

  updateSavedView(projectId: string, patch: Partial<SavedViewDraft>): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      savedView: { ...current.savedView, ...patch },
    });
  }

  setSavedViewIntent(projectId: string, intent: SubmittedIntent): void {
    this.updateSavedView(projectId, { intent });
  }

  /**
   * Drops a pending saved-view intent only while it is still the stored one.
   * Used after success or a definitive client error so the next deliberate
   * Save forms a fresh intent; uncertain outcomes keep it for exact retry.
   */
  clearSavedViewIntent(projectId: string, intent: SubmittedIntent): void {
    const current = this.get(projectId);
    const stored = current.savedView.intent;
    if (!stored || stored.key !== intent.key) return;
    this.write(projectId, {
      ...current,
      savedView: { ...current.savedView, intent: null },
    });
  }

  updateProjectCreate(patch: Partial<ProjectCreateDraft>): void {
    const current = this.get(newProjectKey);
    this.write(newProjectKey, {
      ...current,
      project: { ...current.project, ...patch },
    });
  }

  getProjectCreate(): ProjectCreateDraft {
    return this.get(newProjectKey).project;
  }

  setProjectCreateIntent(intent: SubmittedIntent): void {
    const current = this.get(newProjectKey);
    this.write(newProjectKey, { ...current, projectIntent: intent });
  }

  confirmProjectCreate(intent: SubmittedIntent): boolean {
    const current = this.get(newProjectKey);
    const payload = intent.payload as ProjectCreate;
    const matches =
      current.project.name === payload.name &&
      current.project.description === payload.description &&
      current.project.objective === payload.objective &&
      current.project.workingRules === payload.working_rules;
    this.write(newProjectKey, {
      ...current,
      project: matches ? emptyProjectCreateDraft() : current.project,
      projectIntent: null,
    });
    return !matches;
  }

  setTrashIntent(
    projectId: string,
    taskId: string,
    intent: TaskActionIntent,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      trashIntents: { ...current.trashIntents, [taskId]: intent },
    });
  }

  setRestoreIntent(
    projectId: string,
    taskId: string,
    intent: TaskActionIntent,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      restoreIntents: { ...current.restoreIntents, [taskId]: intent },
    });
  }

  /** Drops a stored action intent only when it is still the submitted one. */
  confirmTrash(
    projectId: string,
    taskId: string,
    intent: TaskActionIntent,
  ): void {
    this.clearActionIntent(projectId, taskId, intent, 'trashIntents');
  }

  confirmRestore(
    projectId: string,
    taskId: string,
    intent: TaskActionIntent,
  ): void {
    this.clearActionIntent(projectId, taskId, intent, 'restoreIntents');
  }

  private clearActionIntent(
    projectId: string,
    taskId: string,
    intent: TaskActionIntent,
    field: 'trashIntents' | 'restoreIntents',
  ): void {
    const current = this.get(projectId);
    const stored = current[field][taskId];
    if (
      !stored ||
      stored.key !== intent.key ||
      !samePayload(stored.payload, intent.payload)
    )
      return;
    const next = { ...current[field] };
    delete next[taskId];
    this.write(projectId, { ...current, [field]: next });
  }

  updateExecution(
    projectId: string,
    taskId: string,
    patch: Partial<TaskExecutionDraft>,
  ): void {
    const current = this.get(projectId);
    const existing = current.execution[taskId] ?? {
      result: '',
      recoveryReason: '',
      recoveryAction: 'start' as const,
    };
    this.write(projectId, {
      ...current,
      execution: {
        ...current.execution,
        [taskId]: { ...existing, ...patch },
      },
    });
  }

  setExecutionIntent(
    projectId: string,
    taskId: string,
    intent: TaskExecutionIntent,
  ): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      executionIntents: {
        ...current.executionIntents,
        [taskId]: intent,
      },
    });
  }

  /**
   * Drops the intent only when it is still the submitted one, and clears only
   * the authored text that still matches the confirmed snapshot. Text typed
   * while the request was in flight survives.
   */
  confirmExecution(
    projectId: string,
    taskId: string,
    intent: TaskExecutionIntent,
    body: TaskExecutionBody,
  ): void {
    const current = this.get(projectId);
    const stored = current.executionIntents[taskId];
    if (
      !stored ||
      stored.key !== intent.key ||
      !samePayload(stored.payload, intent.payload)
    )
      return;
    const intents = { ...current.executionIntents };
    delete intents[taskId];
    const draft = current.execution[taskId];
    const execution = { ...current.execution };
    if (draft) {
      const next = { ...draft };
      if ('result' in body && next.result === body.result) next.result = '';
      if ('reason' in body && next.recoveryReason === body.reason)
        next.recoveryReason = '';
      const newerAction =
        'action' in body && next.recoveryAction !== body.action;
      if ('action' in body && !newerAction) next.recoveryAction = 'start';
      if (
        next.result === '' &&
        next.recoveryReason === '' &&
        next.recoveryAction === 'start' &&
        !newerAction
      )
        delete execution[taskId];
      else execution[taskId] = next;
    }
    this.write(projectId, {
      ...current,
      executionIntents: intents,
      execution,
    });
  }

  /** Drops a definitive-failure intent so the user must form a new one. */
  retireExecutionIntent(
    projectId: string,
    taskId: string,
    intent: TaskExecutionIntent,
  ): void {
    const current = this.get(projectId);
    const stored = current.executionIntents[taskId];
    if (!stored || stored.key !== intent.key) return;
    const intents = { ...current.executionIntents };
    delete intents[taskId];
    this.write(projectId, { ...current, executionIntents: intents });
  }

  setSelectedTask(projectId: string, taskId: string | null): void {
    const current = this.get(projectId);
    this.write(projectId, { ...current, selectedTaskId: taskId });
  }

  setCreateOpen(projectId: string, open: boolean): void {
    const current = this.get(projectId);
    this.write(projectId, { ...current, createOpen: open });
  }

  updateEdit(
    projectId: string,
    taskId: string,
    patch: Partial<TaskEditDraft>,
  ): void {
    const current = this.get(projectId);
    const existing = current.edit[taskId];
    if (!existing) return;
    this.write(projectId, {
      ...current,
      edit: { ...current.edit, [taskId]: { ...existing, ...patch } },
    });
  }

  setEdit(projectId: string, taskId: string, draft: TaskEditDraft): void {
    const current = this.get(projectId);
    this.write(projectId, {
      ...current,
      edit: { ...current.edit, [taskId]: draft },
    });
  }

  /** Drop a task edit after the server accepted the restored row. */
  clearEdit(projectId: string, taskId: string): void {
    const current = this.get(projectId);
    if (!(taskId in current.edit)) return;
    const edit = { ...current.edit };
    delete edit[taskId];
    this.write(projectId, { ...current, edit });
  }

  confirmEdit(
    projectId: string,
    taskId: string,
    payload: unknown,
    original: Task,
    actorId: string,
  ): void {
    const current = this.get(projectId);
    const draft = current.edit[taskId];
    const matches =
      draft !== undefined &&
      samePayload(editTaskPayload(draft, original, actorId), payload);
    const edit = { ...current.edit };
    if (matches) delete edit[taskId];
    this.write(projectId, { ...current, edit });
  }

  clearProject(projectId: string): void {
    this.projectViews.get(projectId)?.dispose();
    this.projectViews.delete(projectId);
    this.projects.delete(projectId);
    const next = { ...this.snapshot };
    delete next[projectId];
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  clearAll(): void {
    for (const editor of this.projectViews.values()) editor.dispose();
    this.projectViews.clear();
    this.projects.clear();
    this.snapshot = {};
    for (const listener of this.listeners) listener();
  }
}

export function useProjectDrafts(
  store: DraftStore,
): Record<string, ProjectDrafts> {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

export function samePayload(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

export function newIdempotencyKey(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function')
    return cryptoObject.randomUUID();
  if (!cryptoObject || typeof cryptoObject.getRandomValues !== 'function')
    throw new Error('Secure randomness is unavailable.');
  const bytes = new Uint8Array(16);
  cryptoObject.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * One stable key per submitted intent. The same payload keeps its key across
 * double clicks, network retries and remounts; a changed payload gets a new one.
 */
export function intentFor(
  current: SubmittedIntent | null,
  payload: unknown,
): SubmittedIntent {
  if (current && samePayload(current.payload, payload)) return current;
  return { key: newIdempotencyKey(), payload };
}

export function taskActionPayload(task: Task): {
  task_id: string;
  expected_version: number;
} {
  return { task_id: task.id, expected_version: task.version };
}

/**
 * Stable execution intent. The command body is part of the intent, so a
 * network retry or remount resubmits the same version, claim generation and
 * authored text; a changed body or version deliberately gets a fresh key.
 */
export function taskExecutionIntent(
  current: TaskExecutionIntent | null,
  task: Task,
  kind: TaskExecutionKind,
  body: TaskExecutionBody,
): TaskExecutionIntent {
  const payload = {
    task_id: task.id,
    expected_version: task.version,
    kind,
    body,
  };
  if (
    current &&
    current.payload.task_id === payload.task_id &&
    current.payload.expected_version === payload.expected_version &&
    current.payload.kind === payload.kind &&
    samePayload(current.payload.body, payload.body)
  )
    return current;
  return { key: newIdempotencyKey(), payload };
}

/**
 * Stable trash/restore intent for a task. The expected version is part of the
 * intent, so retrying after a remount resubmits the same version while a
 * changed version gets a fresh key.
 */
export function taskActionIntent(
  current: TaskActionIntent | null,
  task: Task,
): TaskActionIntent {
  const payload = taskActionPayload(task);
  if (
    current &&
    current.payload.task_id === payload.task_id &&
    current.payload.expected_version === payload.expected_version
  )
    return current;
  return { key: newIdempotencyKey(), payload };
}

export function createProjectPayload(draft: ProjectCreateDraft): ProjectCreate {
  return projectCreateSchema.parse({
    name: draft.name,
    description: draft.description,
    objective: draft.objective,
    working_rules: draft.workingRules,
  });
}

export function createTaskPayload(
  draft: TaskCreateDraft,
  actorId: string,
  projectId: string,
): TaskCreate {
  return taskCreateSchema.parse({
    project_id: projectId,
    title: draft.title,
    description: draft.description,
    assignee_id: draft.assignToMe ? actorId : null,
  });
}

export function editTaskPayload(
  draft: TaskEditDraft,
  original: Task,
  actorId: string,
): TaskPatch {
  const patch: TaskPatch = {};
  if (draft.title !== original.title) patch.title = draft.title;
  if (draft.description !== original.description)
    patch.description = draft.description;
  if (draft.acceptanceCriteria !== original.acceptance_criteria)
    patch.acceptance_criteria = draft.acceptanceCriteria;
  if (draft.priority !== original.priority) patch.priority = draft.priority;
  const dueDate = draft.dueDate === '' ? null : draft.dueDate;
  if (dueDate !== original.due_date) patch.due_date = dueDate;
  // Never send a stale assignment draft through fields the current state protects.
  if (
    original.active_claim === null &&
    (original.lifecycle === 'open' || original.lifecycle === 'in_progress')
  ) {
    if (draft.pullEnabled !== original.pull_enabled)
      patch.pull_enabled = draft.pullEnabled;
    const assigneeId =
      draft.assigneeMode === 'me'
        ? actorId
        : draft.assigneeMode === 'unassigned'
          ? null
          : draft.assigneeMode === 'participant'
            ? draft.assigneeId
            : original.assignee_id;
    if (assigneeId !== original.assignee_id) patch.assignee_id = assigneeId;
  }
  return patch;
}

export function taskPatch(value: unknown): TaskPatch {
  return taskPatchSchema.parse(value);
}
