import {
  activityListQuerySchema,
  activityListResponseSchema,
  answerListResponseSchema,
  authoredTextSchema,
  commentCreateSchema,
  commentListQuerySchema,
  commentListResponseSchema,
  commentSchema,
  ideaConvertSchema,
  ideaCreateSchema,
  ideaIdSchema,
  ideaListQuerySchema,
  ideaListResponseSchema,
  ideaPatchSchema,
  ideaSchema,
  idempotencyKeySchema,
  identityResponseSchema,
  preferencePatchSchema,
  preferencesResponseSchema,
  projectIdSchema,
  projectListResponseSchema,
  projectPatchSchema,
  projectQuestionCreateSchema,
  projectSchema,
  projectViewPreferencesPatchSchema,
  projectViewPreferencesResponseSchema,
  questionAnswerSchema,
  questionHistoryQuerySchema,
  questionIdSchema,
  questionListQuerySchema,
  questionListResponseSchema,
  questionHistoryResponseSchema,
  questionReasonSchema,
  questionReassignSchema,
  questionRecipientListResponseSchema,
  questionSchema,
  questionWriteResponseSchema,
  readyTaskQuerySchema,
  readyTaskResponseSchema,
  searchResponseSchema,
  taskCompleteSchema,
  taskCreateSchema,
  taskDependencyListResponseSchema,
  taskDependenciesQuerySchema,
  taskDependencyWriteSchema,
  taskHandoffResponseSchema,
  taskHandoffSchema,
  taskIdSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  taskManualBlockerWriteSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskProgressListResponseSchema,
  taskProgressResponseSchema,
  taskQuestionCreateSchema,
  taskReleaseSchema,
  taskResultSchema,
  taskSchema,
  type Question,
  type ReadyTask,
  type Task,
} from '@arkebraid/contracts';
import {
  ResourceTemplate,
  type McpServer,
  type ToolCallback,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ErrorCode,
  McpError,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ApiClientError, type ApiClient } from './client.js';

const limit = z.number().int().min(1).max(25).default(10);
const contextLimit = z.number().int().min(1).max(10).default(5);
const expectedVersion = z.number().int().min(1).max(2_147_483_647);
const taskSelector = z.strictObject({ task_id: taskIdSchema });
const projectSelector = z.strictObject({ project_id: projectIdSchema });
const questionSelector = z.strictObject({ question_id: questionIdSchema });
const writeFields = {
  expected_version: expectedVersion,
  idempotency_key: idempotencyKeySchema,
};
const taskWrite = taskSelector.extend(writeFields);
const questionWrite = questionSelector.extend(writeFields);
const contextQuery = projectSelector.extend({ limit: contextLimit });
const questionScope = {
  project_id: projectIdSchema.optional(),
  task_id: taskIdSchema.optional(),
};

const readyQuery = readyTaskQuerySchema.extend({ limit });
const assignedQuery = taskListQuerySchema
  .pick({ project_id: true, cursor: true, lifecycle: true })
  .extend({ limit });
const questionsQuery = questionListQuerySchema
  .extend({ ...questionScope, limit })
  .refine(
    ({ project_id, task_id }) =>
      (project_id === undefined) !== (task_id === undefined),
    'Provide exactly one project_id or task_id.',
  );
const askInput = taskQuestionCreateSchema
  .extend({
    ...questionScope,
    expected_version: expectedVersion.optional(),
    idempotency_key: idempotencyKeySchema,
  })
  .refine(
    ({ project_id, task_id, expected_version, blocking }) =>
      task_id !== undefined
        ? project_id === undefined && expected_version !== undefined
        : project_id !== undefined &&
          expected_version === undefined &&
          !blocking,
    'Task questions require task_id and expected_version. Project questions require project_id and cannot block a task.',
  );
const pageCursor = z.string().min(1).max(1024).optional();
const zeroVersion = z.number().int().min(0).max(2_147_483_647);
const commentScope = z
  .strictObject({
    task_id: taskIdSchema.optional(),
    question_id: questionIdSchema.optional(),
  })
  .refine(
    ({ task_id, question_id }) =>
      (task_id === undefined) !== (question_id === undefined),
    'Provide exactly one task_id or question_id.',
  );
const ideaSelector = z.strictObject({
  project_id: projectIdSchema,
  idea_id: ideaIdSchema,
});
const commentTarget = ({
  task_id,
  question_id,
}: {
  task_id?: string | undefined;
  question_id?: string | undefined;
}) => (task_id === undefined) !== (question_id === undefined);
const taskMoveInput = taskMoveSchema
  .extend(taskWrite.shape)
  .refine(
    ({ parent_id, parent_version }) =>
      (parent_id === null) === (parent_version === undefined),
  )
  .refine(
    ({ position, relative }) =>
      position === undefined || relative === undefined,
  );
const commentListInput = commentListQuerySchema
  .extend({ ...commentScope.shape, limit })
  .refine(commentTarget, 'Provide exactly one task_id or question_id.');
const commentCreateInput = commentCreateSchema
  .extend({ ...commentScope.shape, idempotency_key: idempotencyKeySchema })
  .refine(commentTarget, 'Provide exactly one task_id or question_id.');
const dependencyQuery = taskDependenciesQuerySchema.extend({
  ...taskSelector.shape,
  limit,
});
const projectTransitionInput = z
  .strictObject({
    ...projectSelector.shape,
    action: z.enum(['pause', 'resume', 'archive', 'unarchive']),
    status: z.enum(['active', 'paused']).optional(),
    expected_version: expectedVersion,
    idempotency_key: idempotencyKeySchema,
  })
  .refine(
    ({ action, status }) => action !== 'unarchive' || status !== undefined,
    'Unarchiving requires an active or paused target status.',
  )
  .refine(
    ({ action, status }) => action === 'unarchive' || status === undefined,
    'Only unarchive accepts a status.',
  );

const contextualTextLimit = 600;
const mimeType = 'application/json';

type AdapterClient = Pick<ApiClient, 'request'>;
type ToolSuccess = { data: unknown; replayed: boolean | null };

function queryPath(
  path: string,
  query: Record<string, string | number | undefined>,
): string {
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) parameters.set(name, String(value));
  }
  return `${path}?${parameters}`;
}

function versionedWrite(
  {
    expected_version: version,
    idempotency_key: idempotencyKey,
  }: z.output<typeof taskWrite> | z.output<typeof questionWrite>,
  body: unknown,
) {
  return { method: 'POST' as const, body, version, idempotencyKey };
}

function errorData(error: unknown) {
  if (error instanceof ApiClientError) return error.toJSON();
  if (error instanceof z.ZodError)
    return { code: 'validation_failed', status: null };
  return { code: 'internal_error', status: null };
}

function toolResult(
  payload: Record<string, unknown>,
  isError = false,
): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function preview(text: string) {
  const points = Array.from(text);
  const truncated = points.length > contextualTextLimit;
  return {
    text: truncated ? points.slice(0, contextualTextLimit).join('') : text,
    truncated,
  };
}

function taskSummary(task: Task | ReadyTask) {
  const {
    id,
    version,
    number,
    title,
    lifecycle,
    priority,
    due_date,
    origin_idea_id,
    assignee_id,
    active_claim,
    blocking_question_count,
    blocking_prerequisite_count,
    manual_blocker,
  } = task;
  return {
    id,
    version,
    number,
    title,
    lifecycle,
    priority,
    due_date,
    origin_idea_id,
    assignee_id,
    active_claim,
    blocking_question_count,
    blocking_prerequisite_count,
    manual_blocker_active: manual_blocker !== null,
    ...('selection_reason' in task
      ? { selection_reason: task.selection_reason }
      : {}),
    detail: `arkebraid://task/${id}`,
    progress: { tool: 'list_task_progress', arguments: { task_id: id } },
  };
}

function questionSummary(question: Question) {
  const {
    id,
    version,
    state,
    task_id,
    requester,
    addressee,
    blocking,
    current_answer,
    answer_revision,
  } = question;
  const answer = current_answer ? preview(current_answer.answer) : null;
  return {
    id,
    version,
    state,
    task_id,
    requester,
    addressee,
    blocking,
    answer_revision,
    question: preview(question.text),
    current_answer: current_answer &&
      answer && {
        revision: current_answer.revision,
        question_version: current_answer.question_version,
        author_id: current_answer.author_id,
        choice: current_answer.choice,
        choice_text: current_answer.choice_text,
        answer: answer.text,
        truncated: answer.truncated,
        created_at: current_answer.created_at,
      },
    detail: `arkebraid://question/${id}`,
  };
}

function summaryPage<Item, Summary>(
  page: { returned: number; next_cursor: string | null },
  items: Item[],
  map: (item: Item) => Summary,
  continuation: { tool: string; arguments: Record<string, string | number> },
) {
  return {
    items: items.map(map),
    returned: page.returned,
    truncated: page.next_cursor !== null,
    continuation:
      page.next_cursor === null
        ? null
        : {
            tool: continuation.tool,
            arguments: { ...continuation.arguments, cursor: page.next_cursor },
          },
  };
}

async function assignedTasks(
  client: AdapterClient,
  query: z.output<typeof assignedQuery>,
) {
  const { data } = await client.request('/me', identityResponseSchema);
  return client.request(
    queryPath('/tasks', {
      ...query,
      assignee_id: data.principal.id,
      trashed: 'false',
    }),
    taskListResponseSchema,
  );
}

async function projectContext(
  client: AdapterClient,
  { project_id, limit }: z.output<typeof contextQuery>,
) {
  const readStartedAt = new Date().toISOString();
  const { data: identity } = await client.request(
    '/me',
    identityResponseSchema,
  );
  const { data: project } = await client.request(
    `/projects/${project_id}`,
    projectSchema,
  );
  const scope = { project_id, limit };
  const questionsPath = `/projects/${project_id}/questions`;
  const [assigned, ready, requested, addressed] = await Promise.all([
    client.request(
      queryPath('/tasks', {
        ...scope,
        assignee_id: identity.principal.id,
        trashed: 'false',
      }),
      taskListResponseSchema,
    ),
    client
      .request(queryPath('/tasks/ready', scope), readyTaskResponseSchema)
      .catch((error: unknown) => {
        // In this case authorised readers can still reload their assigned and question sections.
        if (
          error instanceof ApiClientError &&
          error.status === 403 &&
          error.code === 'forbidden'
        )
          return null;
        throw error;
      }),
    client.request(
      queryPath(questionsPath, { limit, requester_id: 'me' }),
      questionListResponseSchema,
    ),
    client.request(
      queryPath(questionsPath, { limit, addressee_id: 'me' }),
      questionListResponseSchema,
    ),
  ]);

  return {
    consistency: 'independent_current_reads',
    read_started_at: readStartedAt,
    read_finished_at: new Date().toISOString(),
    limits: {
      items_per_section: limit,
      preview_code_points: contextualTextLimit,
    },
    identity,
    project: {
      id: project.id,
      name: project.name,
      status: project.status,
      version: project.version,
      updated_at: project.updated_at,
      description: preview(project.description),
      objective: preview(project.objective),
      working_rules: preview(project.working_rules),
      detail: { tool: 'get_project', arguments: { project_id } },
    },
    assigned_tasks: summaryPage(
      assigned.data,
      assigned.data.tasks,
      taskSummary,
      { tool: 'list_assigned_tasks', arguments: scope },
    ),
    ready_tasks: ready
      ? {
          status: 'available',
          scope: ready.data.scope,
          ...summaryPage(ready.data, ready.data.tasks, taskSummary, {
            tool: 'list_ready_tasks',
            arguments: scope,
          }),
        }
      : { status: 'forbidden' },
    requested_questions: summaryPage(
      requested.data,
      requested.data.questions,
      questionSummary,
      {
        tool: 'list_questions',
        arguments: { ...scope, requester_id: 'me' },
      },
    ),
    addressed_questions: summaryPage(
      addressed.data,
      addressed.data.questions,
      questionSummary,
      {
        tool: 'list_questions',
        arguments: { ...scope, addressee_id: 'me' },
      },
    ),
  };
}

export function registerArkeBraidTools(
  server: McpServer,
  client: AdapterClient,
): void {
  const register = <S extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: S,
    kind: 'read' | 'keyed-write' | 'write',
    action: (input: z.output<S>) => Promise<ToolSuccess>,
  ) => {
    const read = kind === 'read';
    server.registerTool(
      name,
      {
        description:
          kind === 'keyed-write'
            ? `${description} Retry the same operation with the same idempotency key, version and payload.`
            : description,
        inputSchema,
        annotations: {
          readOnlyHint: read,
          destructiveHint: !read,
          idempotentHint: kind !== 'write',
          openWorldHint: false,
        },
      },
      (async (input: z.output<S>) => {
        try {
          return toolResult(await action(input));
        } catch (error) {
          return toolResult({ error: errorData(error) }, true);
        }
      }) as ToolCallback<S>,
    );
  };

  register(
    'get_me',
    'Read the authenticated ArkeBraid identity.',
    z.strictObject({}),
    'read',
    () => client.request('/me', identityResponseSchema),
  );
  register(
    'get_project',
    'Read the full project metadata and working rules.',
    projectSelector,
    'read',
    ({ project_id }) =>
      client.request(`/projects/${project_id}`, projectSchema),
  );
  register(
    'get_project_context',
    'Read a bounded project summary with the caller’s assigned work, ready work and relevant question previews. Follow the detail and continuation references for full records. These reads do not acknowledge questions or change execution.',
    contextQuery,
    'read',
    async (query) => ({
      data: await projectContext(client, query),
      replayed: null,
    }),
  );
  register(
    'list_assigned_tasks',
    'List live tasks assigned to the current identity in one project.',
    assignedQuery,
    'read',
    (query) => assignedTasks(client, query),
  );
  register(
    'list_ready_tasks',
    'List tasks the current agent can consider claiming in one project.',
    readyQuery,
    'read',
    (query) =>
      client.request(queryPath('/tasks/ready', query), readyTaskResponseSchema),
  );
  register(
    'get_task',
    'Read current task metadata, claim generation and completion result.',
    taskSelector,
    'read',
    ({ task_id }) => client.request(`/tasks/${task_id}`, taskSchema),
  );
  register(
    'create_task',
    'Create a task in a project with write access. To create a subtask, send its parent_id and the current parent_version.',
    taskCreateSchema.safeExtend({ idempotency_key: idempotencyKeySchema }),
    'keyed-write',
    ({ idempotency_key: idempotencyKey, ...body }) =>
      client.request('/tasks', taskSchema, {
        method: 'POST',
        body,
        idempotencyKey,
      }),
  );
  register(
    'update_task',
    'Patch editable task fields using the current task version. Reload after an ambiguous outcome before attempting another edit.',
    taskSelector.extend({
      expected_version: expectedVersion,
      patch: taskPatchSchema,
    }),
    'write',
    ({ task_id, expected_version: version, patch: body }) =>
      client.request(`/tasks/${task_id}`, taskSchema, {
        method: 'PATCH',
        body,
        version,
      }),
  );
  register(
    'start_task',
    'Claim eligible work and obtain the current execution generation.',
    taskWrite,
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/claim`,
        taskSchema,
        versionedWrite(input, {}),
      ),
  );
  register(
    'release_task',
    'Release the current generation while retaining the task assignment.',
    taskReleaseSchema.extend(taskWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/release`,
        taskSchema,
        versionedWrite(input, { generation: input.generation }),
      ),
  );
  register(
    'complete_task',
    'Complete a task with the current owned execution generation and optional final result.',
    taskCompleteSchema.options[0].omit({ mode: true }).extend(taskWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/complete`,
        taskSchema,
        versionedWrite(input, {
          mode: 'claimed',
          generation: input.generation,
          result: input.result,
        }),
      ),
  );

  register(
    'complete_grouping_task',
    'Complete a grouping task claim-free after its live children are closed or moved.',
    taskCompleteSchema.options[2].omit({ mode: true }).extend(taskWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/complete`,
        taskSchema,
        versionedWrite(input, { mode: 'grouping', result: input.result }),
      ),
  );

  register(
    'list_questions',
    'List questions in one project or task. Supply exactly one of project_id and task_id. Optional requester and addressee filters accept me.',
    questionsQuery,
    'read',
    ({ project_id, task_id, ...query }) =>
      client.request(
        queryPath(
          task_id
            ? `/tasks/${task_id}/questions`
            : `/projects/${project_id}/questions`,
          query,
        ),
        questionListResponseSchema,
      ),
  );
  register(
    'get_question',
    'Read the current question and its complete latest answer.',
    questionSelector,
    'read',
    ({ question_id }) =>
      client.request(`/questions/${question_id}`, questionSchema),
  );
  register(
    'list_question_answers',
    'Read a page of durable answer revisions, oldest first.',
    questionHistoryQuerySchema.extend({ ...questionSelector.shape, limit }),
    'read',
    ({ question_id, ...query }) =>
      client.request(
        queryPath(`/questions/${question_id}/answers`, query),
        answerListResponseSchema,
      ),
  );
  register(
    'ask_question',
    'Ask a question in a project or task. Only task questions can block work, and task questions require the current task version.',
    askInput,
    'keyed-write',
    ({
      project_id,
      task_id,
      expected_version: version,
      idempotency_key: idempotencyKey,
      ...input
    }) => {
      const path = task_id
        ? `/tasks/${task_id}/questions`
        : `/projects/${project_id}/questions`;
      const body = (
        task_id ? taskQuestionCreateSchema : projectQuestionCreateSchema
      ).parse(input);
      return client.request(path, questionWriteResponseSchema, {
        method: 'POST',
        body,
        idempotencyKey,
        ...(version === undefined ? {} : { version }),
      });
    },
  );
  register(
    'answer_question',
    'Answer or revise a question using the current question version. Use text, a zero-based choice index, or both.',
    questionAnswerSchema.safeExtend(questionWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/questions/${input.question_id}/answers`,
        questionWriteResponseSchema,
        versionedWrite(input, { answer: input.answer, choice: input.choice }),
      ),
  );
  register(
    'withdraw_question',
    'Withdraw an unanswered question with a reason and the current question version.',
    questionReasonSchema.extend(questionWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/questions/${input.question_id}/withdraw`,
        questionWriteResponseSchema,
        versionedWrite(input, { reason: input.reason }),
      ),
  );

  register(
    'list_task_progress',
    'Read a page of durable intermediate results and handoffs for a task.',
    questionHistoryQuerySchema.extend({ ...taskSelector.shape, limit }),
    'read',
    ({ task_id, ...query }) =>
      client.request(
        queryPath(`/tasks/${task_id}/progress`, query),
        taskProgressListResponseSchema,
      ),
  );
  register(
    'save_result',
    'Save intermediate progress for the current execution generation while retaining the claim.',
    taskResultSchema.extend(taskWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/results`,
        taskProgressResponseSchema,
        versionedWrite(input, {
          generation: input.generation,
          result: input.result,
        }),
      ),
  );
  register(
    'handoff',
    'Atomically record progress, an optional blocking question and optional claim release. Release defaults to true.',
    taskHandoffSchema.safeExtend(taskWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/handoff`,
        taskHandoffResponseSchema,
        versionedWrite(input, {
          generation: input.generation,
          note: input.note,
          release: input.release,
          ...(input.question ? { question: input.question } : {}),
        }),
      ),
  );

  register(
    'search_workspace',
    'Search visible projects, tasks, questions and ideas across the workspace.',
    z.strictObject({ q: authoredTextSchema(128), limit, cursor: pageCursor }),
    'read',
    (query) =>
      client.request(queryPath('/search', query), searchResponseSchema),
  );

  register(
    'list_projects',
    'List projects visible to the caller in the workspace.',
    z.strictObject({ limit, cursor: pageCursor }),
    'read',
    (query) =>
      client.request(queryPath('/projects', query), projectListResponseSchema),
  );

  register(
    'update_project',
    'Update project metadata using the current project version.',
    projectSelector.extend({
      expected_version: expectedVersion,
      patch: projectPatchSchema,
    }),
    'write',
    ({ project_id, expected_version: version, patch }) =>
      client.request(`/projects/${project_id}`, projectSchema, {
        method: 'PATCH',
        body: patch,
        version,
      }),
  );

  register(
    'transition_project',
    'Pause, resume, archive or unarchive a project using its current version. Unarchive also chooses an active or paused status.',
    projectTransitionInput,
    'keyed-write',
    ({
      project_id,
      action,
      status,
      expected_version: version,
      idempotency_key: idempotencyKey,
    }) =>
      client.request(`/projects/${project_id}/${action}`, projectSchema, {
        method: 'POST',
        body: action === 'unarchive' ? { status } : undefined,
        version,
        idempotencyKey,
      }),
  );

  register(
    'delete_task',
    'Move a task to trash using its current version.',
    taskWrite,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: idempotencyKey }) =>
      client.request(`/tasks/${task_id}`, taskSchema, {
        method: 'DELETE',
        version,
        idempotencyKey,
      }),
  );

  register(
    'restore_task',
    'Restore a trashed task using its current version.',
    taskWrite,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: idempotencyKey }) =>
      client.request(`/tasks/${task_id}/restore`, taskSchema, {
        method: 'POST',
        version,
        idempotencyKey,
      }),
  );

  register(
    'cancel_task',
    'Cancel a task using its current version without deleting it.',
    taskWrite,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: idempotencyKey }) =>
      client.request(`/tasks/${task_id}/cancel`, taskSchema, {
        method: 'POST',
        version,
        idempotencyKey,
      }),
  );

  register(
    'reopen_task',
    'Reopen a closed task using its current version.',
    taskWrite,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: idempotencyKey }) =>
      client.request(`/tasks/${task_id}/reopen`, taskSchema, {
        method: 'POST',
        version,
        idempotencyKey,
      }),
  );

  register(
    'move_task',
    'Move a task under a new parent or beside another task using its current version.',
    taskMoveInput,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: key, ...move }) =>
      client.request(`/tasks/${task_id}/move`, taskSchema, {
        method: 'POST',
        body: move,
        version,
        idempotencyKey: key,
      }),
  );

  register(
    'add_task_dependency',
    'Add a prerequisite task using the dependent task version and dependency version.',
    taskDependencyWriteSchema.extend(taskWrite.shape),
    'keyed-write',
    ({
      task_id,
      expected_version: version,
      idempotency_key: idempotencyKey,
      ...dependency
    }) =>
      client.request(`/tasks/${task_id}/dependencies`, taskSchema, {
        method: 'POST',
        body: dependency,
        version,
        idempotencyKey,
      }),
  );

  register(
    'remove_task_dependency',
    'Remove a prerequisite or dependent link using both current task versions.',
    taskDependencyWriteSchema.extend(taskWrite.shape),
    'keyed-write',
    ({
      task_id,
      expected_version: version,
      idempotency_key: idempotencyKey,
      ...dependency
    }) =>
      client.request(`/tasks/${task_id}/dependencies`, taskSchema, {
        method: 'DELETE',
        body: dependency,
        version,
        idempotencyKey,
      }),
  );

  register(
    'list_task_dependencies',
    'Read a page of prerequisite or dependent tasks for one task.',
    dependencyQuery,
    'read',
    ({ task_id, ...query }) =>
      client.request(
        queryPath(`/tasks/${task_id}/dependencies`, query),
        taskDependencyListResponseSchema,
      ),
  );

  register(
    'set_task_blocker',
    'Set a manual blocker reason while retaining the current claim.',
    taskManualBlockerWriteSchema.extend(taskWrite.shape),
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: key, reason }) =>
      client.request(`/tasks/${task_id}/blocker`, taskSchema, {
        method: 'PUT',
        body: { reason },
        version,
        idempotencyKey: key,
      }),
  );

  register(
    'clear_task_blocker',
    'Clear a manual blocker using the current task version.',
    taskWrite,
    'keyed-write',
    ({ task_id, expected_version: version, idempotency_key: idempotencyKey }) =>
      client.request(`/tasks/${task_id}/blocker`, taskSchema, {
        method: 'DELETE',
        version,
        idempotencyKey,
      }),
  );

  register(
    'list_question_history',
    'Read a page of recorded question states, oldest first.',
    questionHistoryQuerySchema.extend({ ...questionSelector.shape, limit }),
    'read',
    ({ question_id, ...query }) =>
      client.request(
        queryPath(`/questions/${question_id}/history`, query),
        questionHistoryResponseSchema,
      ),
  );

  register(
    'reopen_question',
    'Reopen an answered question with a reason and the current question version.',
    questionReasonSchema.extend(questionWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/questions/${input.question_id}/reopen`,
        questionWriteResponseSchema,
        versionedWrite(input, { reason: input.reason }),
      ),
  );

  register(
    'reassign_question',
    'Assign a question to another eligible recipient with a reason and the current question version.',
    questionReassignSchema.extend(questionWrite.shape),
    'keyed-write',
    (input) =>
      client.request(
        `/questions/${input.question_id}/reassign`,
        questionWriteResponseSchema,
        versionedWrite(input, {
          addressee_id: input.addressee_id,
          reason: input.reason,
        }),
      ),
  );

  register(
    'list_project_question_recipients',
    'List principals eligible to receive questions in a project.',
    z.strictObject({
      project_id: projectIdSchema,
      limit,
      cursor: pageCursor,
    }),
    'read',
    ({ project_id, ...query }) =>
      client.request(
        queryPath(`/projects/${project_id}/question-recipients`, query),
        questionRecipientListResponseSchema,
      ),
  );

  register(
    'list_comments',
    'Read a page of comments on one task or question.',
    commentListInput,
    'read',
    ({ task_id, question_id, ...query }) =>
      client.request(
        queryPath(
          task_id !== undefined
            ? `/tasks/${task_id}/comments`
            : `/questions/${question_id}/comments`,
          query,
        ),
        commentListResponseSchema,
      ),
  );

  register(
    'add_comment',
    'Add a comment to one task or question.',
    commentCreateInput,
    'keyed-write',
    ({ task_id, question_id, idempotency_key: key, text }) =>
      client.request(
        task_id !== undefined
          ? `/tasks/${task_id}/comments`
          : `/questions/${question_id}/comments`,
        commentSchema,
        { method: 'POST', body: { text }, idempotencyKey: key },
      ),
  );

  register(
    'list_activity',
    'Read a bounded page of workspace activity for one project.',
    projectSelector.extend({ ...activityListQuerySchema.shape, limit }),
    'read',
    ({ project_id, ...query }) =>
      client.request(
        queryPath(`/projects/${project_id}/activity`, query),
        activityListResponseSchema,
      ),
  );

  register(
    'list_ideas',
    'List open, converted or trashed ideas in one project.',
    projectSelector.extend({ ...ideaListQuerySchema.shape, limit }),
    'read',
    ({ project_id, ...query }) =>
      client.request(
        queryPath(`/projects/${project_id}/ideas`, query),
        ideaListResponseSchema,
      ),
  );

  register(
    'create_idea',
    'Capture a project idea before scheduling work.',
    ideaCreateSchema.extend({
      ...projectSelector.shape,
      idempotency_key: idempotencyKeySchema,
    }),
    'keyed-write',
    ({ project_id, idempotency_key: key, title, description }) =>
      client.request(`/projects/${project_id}/ideas`, ideaSchema, {
        method: 'POST',
        body: { title, description },
        idempotencyKey: key,
      }),
  );

  register(
    'get_idea',
    'Read one idea with its conversion state.',
    ideaSelector,
    'read',
    ({ idea_id }) => client.request(`/ideas/${idea_id}`, ideaSchema),
  );

  register(
    'update_idea',
    'Update an idea title or description using its current version.',
    z.strictObject({
      ...ideaSelector.shape,
      expected_version: expectedVersion,
      patch: ideaPatchSchema,
    }),
    'write',
    ({ idea_id, expected_version: version, patch }) =>
      client.request(`/ideas/${idea_id}`, ideaSchema, {
        method: 'PATCH',
        body: patch,
        version,
      }),
  );

  register(
    'delete_idea',
    'Move an idea to trash using its current version.',
    ideaSelector.extend(writeFields),
    'keyed-write',
    ({ idea_id, expected_version: version, idempotency_key: key }) =>
      client.request(`/ideas/${idea_id}`, ideaSchema, {
        method: 'DELETE',
        version,
        idempotencyKey: key,
      }),
  );

  register(
    'restore_idea',
    'Restore a trashed idea using its current version.',
    ideaSelector.extend(writeFields),
    'keyed-write',
    ({ idea_id, expected_version: version, idempotency_key: key }) =>
      client.request(`/ideas/${idea_id}/restore`, ideaSchema, {
        method: 'POST',
        version,
        idempotencyKey: key,
      }),
  );

  register(
    'convert_idea',
    'Convert an open idea into a task with optional priority and due date.',
    ideaConvertSchema.extend({
      ...ideaSelector.shape,
      idempotency_key: idempotencyKeySchema,
    }),
    'keyed-write',
    ({ idea_id, idempotency_key: key, priority, due_date }) =>
      client.request(`/ideas/${idea_id}/convert`, taskSchema, {
        method: 'POST',
        body: { priority, due_date },
        idempotencyKey: key,
      }),
  );

  register(
    'get_preferences',
    'Read the authenticated identity preferences.',
    z.strictObject({}),
    'read',
    () => client.request('/preferences', preferencesResponseSchema),
  );

  register(
    'update_preferences',
    'Update locale, theme or timezone using the current preference version.',
    z.strictObject({
      expected_version: expectedVersion,
      patch: preferencePatchSchema,
    }),
    'write',
    ({ expected_version: version, patch }) =>
      client.request('/preferences', preferencesResponseSchema, {
        method: 'PATCH',
        body: patch,
        version,
      }),
  );

  register(
    'get_project_view_preferences',
    'Read project list, ordering and expanded-task preferences.',
    projectSelector,
    'read',
    ({ project_id }) =>
      client.request(
        `/projects/${project_id}/view-preferences`,
        projectViewPreferencesResponseSchema,
      ),
  );

  register(
    'update_project_view_preferences',
    'Update project view preferences using the current version, including version zero for initial creation.',
    projectSelector.extend({
      expected_version: zeroVersion,
      patch: projectViewPreferencesPatchSchema,
    }),
    'write',
    ({ project_id, expected_version: version, patch }) =>
      client.request(
        `/projects/${project_id}/view-preferences`,
        projectViewPreferencesResponseSchema,
        { method: 'PATCH', body: patch, version },
      ),
  );
}

export function registerArkeBraidResources(
  server: McpServer,
  client: AdapterClient,
): void {
  const register = (
    name: string,
    template: string,
    description: string,
    run: (
      uri: URL,
      variables: Record<string, string | string[]>,
    ) => Promise<unknown>,
  ) => {
    server.registerResource(
      name,
      new ResourceTemplate(template, { list: undefined }),
      { description, mimeType },
      async (uri, variables) => {
        try {
          return {
            contents: [
              {
                uri: uri.href,
                mimeType,
                text: JSON.stringify(await run(uri, variables)),
              },
            ],
          };
        } catch (error) {
          const data = errorData(error);
          const code =
            data.status === 404 || data.status === 403
              ? -32002
              : data.code === 'validation_failed'
                ? ErrorCode.InvalidParams
                : ErrorCode.InternalError;
          throw new McpError(code, data.code, data);
        }
      },
    );
  };
  register(
    'project-context',
    'arkebraid://context/summary{?project_id}',
    'Bounded startup summary for one project.',
    (uri) =>
      projectContext(
        client,
        contextQuery.parse({ project_id: uri.searchParams.get('project_id') }),
      ),
  );
  register(
    'task',
    'arkebraid://task/{id}',
    'Current task record.',
    async (_, { id }) =>
      (await client.request(`/tasks/${taskIdSchema.parse(id)}`, taskSchema))
        .data,
  );
  register(
    'question',
    'arkebraid://question/{id}',
    'Current question record and full latest answer.',
    async (_, { id }) =>
      (
        await client.request(
          `/questions/${questionIdSchema.parse(id)}`,
          questionSchema,
        )
      ).data,
  );
}
