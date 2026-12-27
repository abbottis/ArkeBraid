import {
  activityListQuerySchema,
  activityListResponseSchema,
  answerListResponseSchema,
  authoredTextSchema,
  commentCreateSchema,
  commentListQuerySchema,
  commentListResponseSchema,
  commentSchema,
  contextSnapshotReadSchema,
  decisionCreateSchema,
  decisionDetailSchema,
  decisionIdSchema,
  decisionListResponseSchema,
  decisionStateSchema,
  decisionWriteResponseSchema,
  ideaConvertSchema,
  ideaCreateSchema,
  ideaIdSchema,
  ideaListQuerySchema,
  ideaListResponseSchema,
  ideaPatchSchema,
  ideaSchema,
  idempotencyKeySchema,
  identityResponseSchema,
  labelIdSchema,
  milestoneListResponseSchema,
  milestoneMembershipSchema,
  milestoneRecordSchema,
  preferencePatchSchema,
  preferencesResponseSchema,
  projectIdSchema,
  projectContextResponseSchema,
  projectLabelListResponseSchema,
  projectLabelPatchSchema,
  projectLabelSchema,
  projectListResponseSchema,
  projectPatchSchema,
  projectQuestionCreateSchema,
  projectReviewPolicySchema,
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
  recurrencePreviewResultSchema,
  recurrenceSeriesDetailSchema,
  recurrenceSeriesListResponseSchema,
  recurrenceSeriesRefSchema,
  templateListResponseSchema,
  templateRecordSchema,
  reviewHistoryQuerySchema,
  searchResponseSchema,
  taskClaimSchema,
  taskCompleteSchema,
  taskCreateSchema,
  taskDependencyListResponseSchema,
  taskDependenciesQuerySchema,
  taskDependencyWriteSchema,
  taskExternalLinkCreateSchema,
  taskExternalLinkIdSchema,
  taskExternalLinkListResponseSchema,
  taskExternalLinkSchema,
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceListResponseSchema,
  taskEvidenceObservationCreateSchema,
  taskEvidenceSchema,
  taskSubmissionCreateSchema,
  taskSubmissionListResponseSchema,
  taskSubmissionSchema,
  artifactReferenceCreateSchema,
  artifactReferenceListResponseSchema,
  artifactReferenceSchema,
  artifactReferenceListQuerySchema,
  projectArtifactReferenceListQuerySchema,
  projectArtifactReferencePageSchema,
  taskHandoffResponseSchema,
  taskHandoffSchema,
  taskIdSchema,
  taskLabelsWriteSchema,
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
  taskReviewHistorySchema,
  taskReviewSchema,
  taskSchema,
  type ContextQuestion,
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
import { MCP_PROFILE_TOOLS, type McpProfile } from './profiles.js';

const limit = z.number().int().min(1).max(25).default(10);
const recurrencePreviewLimit = z.number().int().min(1).max(32).default(10);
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
const contextQuery = projectSelector.extend({
  limit: contextLimit,
  handoff_cursor: z.string().min(1).max(1024).optional(),
  evidence: z.boolean().optional(),
  evidence_cursor: z.string().min(1).max(1024).optional(),
  review: z.boolean().optional(),
  review_cursor: z.string().min(1).max(1024).optional(),
});
const questionScope = {
  project_id: projectIdSchema.optional(),
  task_id: taskIdSchema.optional(),
};

const readyQuery = readyTaskQuerySchema.extend({ limit });
const projectTasksQuery = taskListQuerySchema
  .pick({
    project_id: true,
    cursor: true,
    lifecycle: true,
    label_id: true,
    triage: true,
    parent_id: true,
    sort: true,
  })
  .extend({ limit });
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
const activityScopeInput = z
  .strictObject({
    project_id: projectIdSchema.optional(),
    task_id: taskIdSchema.optional(),
    // Evidence activity is a separate opt-in projection. The default MCP
    // request keeps its exact prior query shape, so `evidence` is deliberately
    // not part of this tool's input.
    limit,
    cursor: activityListQuerySchema.shape.cursor,
  })
  .refine(
    ({ project_id, task_id }) =>
      (project_id === undefined) !== (task_id === undefined),
    'Provide exactly one of project_id or task_id.',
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
const manageLabelInput = z
  .strictObject({
    project_id: projectIdSchema,
    action: z.enum(['create', 'update', 'delete']),
    label_id: labelIdSchema.optional(),
    expected_version: expectedVersion.optional(),
    idempotency_key: idempotencyKeySchema.optional(),
    name: projectLabelPatchSchema.shape.name,
    color: projectLabelPatchSchema.shape.color,
    description: projectLabelPatchSchema.shape.description,
  })
  .refine(
    ({
      action,
      label_id,
      expected_version,
      idempotency_key,
      name,
      color,
      description,
    }) => {
      if (action === 'create')
        return (
          label_id === undefined &&
          expected_version === undefined &&
          idempotency_key !== undefined &&
          name !== undefined
        );
      if (action === 'update')
        return (
          label_id !== undefined &&
          expected_version !== undefined &&
          idempotency_key === undefined &&
          (name !== undefined ||
            color !== undefined ||
            description !== undefined)
        );
      return (
        label_id !== undefined &&
        expected_version !== undefined &&
        idempotency_key !== undefined &&
        name === undefined &&
        color === undefined &&
        description === undefined
      );
    },
    'Create requires idempotency_key and name; update requires label_id, expected_version and at least one field; delete requires label_id, expected_version and idempotency_key.',
  );
const manageLinkInput = z
  .strictObject({
    task_id: taskIdSchema,
    action: z.enum(['add', 'remove']),
    expected_version: expectedVersion,
    idempotency_key: idempotencyKeySchema,
    ref: taskExternalLinkCreateSchema.shape.ref.optional(),
    progress_id: z.uuid().nullable().optional(),
    title: taskExternalLinkCreateSchema.shape.title.removeDefault().optional(),
    link_id: taskExternalLinkIdSchema.optional(),
  })
  .refine(
    ({ action, ref, link_id, progress_id, title }) =>
      action === 'add'
        ? ref !== undefined && link_id === undefined
        : link_id !== undefined &&
          ref === undefined &&
          progress_id === undefined &&
          title === undefined,
    'Add requires ref; remove requires link_id.',
  );

const taskReferenceSelector = taskSelector.extend({
  limit: artifactReferenceListQuerySchema.shape.limit.optional(),
  cursor: artifactReferenceListQuerySchema.shape.cursor,
});

const evidenceKeyFields = { idempotency_key: idempotencyKeySchema };
const evidenceListInput = taskSelector.extend({
  limit: taskEvidenceListQuerySchema.shape.limit.optional(),
});
const submissionCreateInput = taskSelector.extend({
  ...evidenceKeyFields,
  result: taskSubmissionCreateSchema.shape.result,
});
const evidenceCreateInput = taskSelector.extend({
  ...evidenceKeyFields,
  artifact_id: taskEvidenceCreateSchema.shape.artifact_id,
  progress_id: taskEvidenceCreateSchema.shape.progress_id.unwrap().optional(),
  submission_id: taskEvidenceCreateSchema.shape.submission_id
    .unwrap()
    .optional(),
  verdict: taskEvidenceCreateSchema.shape.verdict,
});
const observationCreateInput = taskSelector.extend({
  ...evidenceKeyFields,
  reference_id: taskEvidenceObservationCreateSchema.shape.reference_id,
});

const projectReferenceQuery = projectSelector.extend({
  limit: projectArtifactReferenceListQuerySchema.shape.limit.optional(),
  cursor: projectArtifactReferenceListQuerySchema.shape.cursor,
  kind: projectArtifactReferenceListQuerySchema.shape.kind,
  q: projectArtifactReferenceListQuerySchema.shape.q,
});

const manageReferenceInput = z
  .strictObject({
    task_id: taskIdSchema,
    action: z.enum(['add', 'remove']),
    expected_version: expectedVersion,
    idempotency_key: idempotencyKeySchema,
    kind: artifactReferenceCreateSchema.shape.kind.optional(),
    ref: artifactReferenceCreateSchema.shape.ref,
    url: artifactReferenceCreateSchema.shape.url,
    progress_id: artifactReferenceCreateSchema.shape.progress_id
      .unwrap()
      .optional(),
    title: artifactReferenceCreateSchema.shape.title.unwrap().optional(),
    label: artifactReferenceCreateSchema.shape.label.unwrap().optional(),
    source: artifactReferenceCreateSchema.shape.source.unwrap().optional(),
    revision: artifactReferenceCreateSchema.shape.revision.unwrap().optional(),
    commit: artifactReferenceCreateSchema.shape.commit.unwrap().optional(),
    version: artifactReferenceCreateSchema.shape.version.unwrap().optional(),
    reference_id: z.uuid().optional(),
  })
  .superRefine((value, context) => {
    if (value.action === 'add') {
      if (value.reference_id !== undefined)
        context.addIssue({
          code: 'custom',
          message: 'Add does not accept reference_id.',
          path: ['reference_id'],
        });
      if (value.kind === undefined)
        context.addIssue({
          code: 'custom',
          message: 'Add requires kind.',
          path: ['kind'],
        });
      if (value.ref === undefined && value.url === undefined)
        context.addIssue({
          code: 'custom',
          message: 'Add requires ref or url.',
          path: ['ref'],
        });
      return;
    }
    if (value.reference_id === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Remove requires reference_id.',
        path: ['reference_id'],
      });
    }
    for (const name of [
      'kind',
      'ref',
      'url',
      'progress_id',
      'title',
      'label',
      'source',
      'revision',
      'commit',
      'version',
    ] as const) {
      if (value[name] !== undefined)
        context.addIssue({
          code: 'custom',
          message: `Remove does not accept ${name}.`,
          path: [name],
        });
    }
  });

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
    labels,
    active_claim,
    blocking_question_count,
    blocking_prerequisite_count,
    external_link_count,
    manual_blocker,
    readiness,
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
    labels,
    active_claim,
    blocking_question_count,
    blocking_prerequisite_count,
    external_link_count,
    manual_blocker_active: manual_blocker !== null,
    readiness,
    ...('selection_reason' in task
      ? { selection_reason: task.selection_reason }
      : {}),
    detail: `arkebraid://task/${id}`,
    progress: { tool: 'list_task_progress', arguments: { task_id: id } },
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

function toolContinuation(
  nextCursor: string | null,
  tool: string,
  args: Record<string, string | number | boolean>,
  cursorKey = 'cursor',
) {
  return nextCursor === null
    ? null
    : { tool, arguments: { ...args, [cursorKey]: nextCursor } };
}

function contextQuestionSummary(
  question: ContextQuestion,
  workspaceId: string,
) {
  const text = preview(question.text);
  const answer = question.current_answer
    ? preview(question.current_answer.answer)
    : null;
  return {
    id: question.id,
    version: question.version,
    state: question.state,
    task_id: question.task_id,
    requester: { ...question.requester, workspace_id: workspaceId },
    addressee: { ...question.addressee, workspace_id: workspaceId },
    blocking: question.blocking,
    answer_revision: question.answer_revision,
    question: {
      text: text.text,
      truncated: question.text_truncated || text.truncated,
    },
    current_answer: question.current_answer &&
      answer && {
        revision: question.current_answer.revision,
        question_version: question.current_answer.question_version,
        author_id: question.current_answer.author_id,
        choice: question.current_answer.choice,
        choice_text: question.current_answer.choice_text,
        answer: answer.text,
        truncated: question.current_answer.truncated || answer.truncated,
        created_at: question.current_answer.created_at,
      },
    detail: `arkebraid://question/${question.id}`,
  };
}

async function projectContext(
  client: AdapterClient,
  {
    project_id,
    limit,
    handoff_cursor,
    evidence,
    evidence_cursor,
    review,
    review_cursor,
  }: z.output<typeof contextQuery>,
) {
  const readStartedAt = new Date().toISOString();
  const { data: context } = await client.request(
    queryPath(`/projects/${project_id}/context`, {
      limit,
      handoff_cursor,
      evidence: evidence === true ? 'true' : undefined,
      evidence_cursor,
      review: review === true ? 'true' : undefined,
      review_cursor,
    }),
    projectContextResponseSchema,
  );
  const readFinishedAt = new Date().toISOString();
  const workspaceId = context.identity.principal.workspace_id;
  const { assigned_work: assigned, ready_work: ready } = context;
  const { addressed_questions: addressed, requested_questions: requested } =
    context;
  const { recent_handoffs: handoffs, prerequisites_blockers: blockers } =
    context;
  return {
    consistency: context.freshness.consistency,
    read_started_at: readStartedAt,
    read_finished_at: readFinishedAt,
    limits: {
      items_per_section: limit,
      preview_code_points: contextualTextLimit,
    },
    identity: { principal: context.identity.principal },
    project: {
      id: context.project.id,
      name: context.project.name,
      status: context.project.status,
      version: context.project.version,
      updated_at: context.project.updated_at,
      description: preview(context.project.description),
      objective: preview(context.project.objective),
      working_rules: preview(context.project.working_rules),
      detail: { tool: 'get_project', arguments: { project_id } },
    },
    assigned_tasks: {
      items: assigned.items.map(taskSummary),
      returned: assigned.returned,
      truncated: assigned.truncated,
      continuation: toolContinuation(
        assigned.next_cursor,
        'list_assigned_tasks',
        { project_id, limit },
      ),
    },
    ready_tasks:
      ready.status === 'available'
        ? {
            status: 'available' as const,
            scope: ready.scope,
            items: ready.items.map(taskSummary),
            returned: ready.returned,
            truncated: ready.truncated,
            continuation: toolContinuation(
              ready.next_cursor,
              'list_ready_tasks',
              { project_id, limit },
            ),
          }
        : { status: 'forbidden' as const },
    requested_questions: {
      items: requested.items.map((question) =>
        contextQuestionSummary(question, workspaceId),
      ),
      returned: requested.returned,
      truncated: requested.truncated,
      continuation: toolContinuation(requested.next_cursor, 'list_questions', {
        project_id,
        limit,
        requester_id: 'me',
      }),
    },
    addressed_questions: {
      items: addressed.items.map((question) =>
        contextQuestionSummary(question, workspaceId),
      ),
      returned: addressed.returned,
      truncated: addressed.truncated,
      continuation: toolContinuation(addressed.next_cursor, 'list_questions', {
        project_id,
        limit,
        addressee_id: 'me',
      }),
    },
    recent_handoffs: {
      items: handoffs.items,
      returned: handoffs.returned,
      truncated: handoffs.truncated,
      continuation: toolContinuation(
        handoffs.next_cursor,
        'get_project_context',
        { project_id, limit },
        'handoff_cursor',
      ),
    },
    prerequisites_blockers: {
      items: blockers.items,
      returned: blockers.returned,
      truncated: blockers.truncated,
      continuation: null,
    },
    // Evidence stays a strictly opt-in projection: without the flag the key is
    // absent, so the default tool result keeps its exact prior shape.
    ...(context.evidence === undefined
      ? {}
      : {
          evidence: {
            status: 'available' as const,
            scope: context.evidence.scope,
            items: context.evidence.items,
            returned: context.evidence.returned,
            truncated: context.evidence.truncated,
            continuation: toolContinuation(
              context.evidence.next_cursor,
              'get_project_context',
              { project_id, limit, evidence: true },
              'evidence_cursor',
            ),
          },
        }),
    // Review is likewise a strictly opt-in projection; without the flag the
    // key is absent and the legacy default shape is unchanged.
    ...(context.review === undefined
      ? {}
      : {
          review:
            context.review.status === 'available'
              ? {
                  status: 'available' as const,
                  scope: context.review.scope,
                  items: context.review.items,
                  returned: context.review.returned,
                  truncated: context.review.truncated,
                  continuation: toolContinuation(
                    context.review.next_cursor,
                    'get_project_context',
                    { project_id, limit, review: true },
                    'review_cursor',
                  ),
                }
              : { status: 'forbidden' as const },
        }),
    truncation: context.truncation,
    freshness: context.freshness,
  };
}

export function registerArkeBraidTools(
  server: McpServer,
  client: AdapterClient,
  options?: { profile?: McpProfile },
): void {
  const allowed = MCP_PROFILE_TOOLS[options?.profile ?? 'full'];
  const register = <S extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: S,
    kind: 'read' | 'keyed-write' | 'write',
    action: (input: z.output<S>) => Promise<ToolSuccess>,
  ) => {
    if (!MCP_PROFILE_TOOLS.full.has(name))
      throw new Error(`Unknown MCP tool profile assignment: ${name}`);
    if (!allowed.has(name)) return;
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
    'get_project_review_policy',
    'Read the project’s current optional task-review policy. Direct mode returns null revision fields.',
    projectSelector,
    'read',
    ({ project_id }) =>
      client.request(
        `/projects/${project_id}/review-policy`,
        projectReviewPolicySchema,
      ),
  );
  register(
    'get_task_review',
    'Read the latest review request and its decision for a task.',
    taskSelector,
    'read',
    ({ task_id }) =>
      client.request(`/tasks/${task_id}/review`, taskReviewSchema),
  );
  register(
    'list_task_review_history',
    'List bounded append-only review history for a task, oldest or newest first.',
    taskSelector.extend({ ...reviewHistoryQuerySchema.shape, limit }),
    'read',
    ({ task_id, limit: pageSize, cursor, order }) =>
      client.request(
        queryPath(`/tasks/${task_id}/review/history`, {
          limit: pageSize,
          ...(cursor === undefined ? {} : { cursor }),
          ...(order === undefined ? {} : { order }),
        }),
        taskReviewHistorySchema,
      ),
  );
  register(
    'list_project_tasks',
    'List live tasks in a project you can read, including work outside your assignments and ready queue. Use the same filters with next_cursor.',
    projectTasksQuery,
    'read',
    (query) =>
      client.request(queryPath('/tasks', query), taskListResponseSchema),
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
    'Read current task metadata, claim generation and completion result. Pass claim_generation to read the bounded historical observation for exactly that past claim instead of the current task; the response states legacy, captured or not-found, and whether retained text is captured, disabled, at capacity or restricted.',
    taskSelector.extend({ claim_generation: z.uuid().optional() }),
    'read',
    ({ task_id, claim_generation: claimGeneration }) =>
      claimGeneration === undefined
        ? client.request(`/tasks/${task_id}`, taskSchema)
        : client.request(
            `/tasks/${task_id}/claim-context/${claimGeneration}`,
            contextSnapshotReadSchema,
          ),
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
    taskWrite.extend({
      acknowledged_handoff_id: taskClaimSchema.shape.acknowledged_handoff_id,
    }),
    'keyed-write',
    (input) =>
      client.request(
        `/tasks/${input.task_id}/claim`,
        taskSchema,
        versionedWrite(input, {
          ...(input.acknowledged_handoff_id === undefined
            ? {}
            : { acknowledged_handoff_id: input.acknowledged_handoff_id }),
        }),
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
          ...(input.receipt ? { receipt: input.receipt } : {}),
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
    'Add a prerequisite task in the same project using the dependent task version and prerequisite task version.',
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
    'Remove a prerequisite link in the same project using both current task versions.',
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
    'Read a bounded page of workspace activity for one project or task.',
    activityScopeInput,
    'read',
    ({ project_id, task_id, ...query }) =>
      client.request(
        queryPath(
          task_id !== undefined
            ? `/tasks/${task_id}/activity`
            : `/projects/${project_id}/activity`,
          query,
        ),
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
    ({ project_id, idempotency_key: key, title, description, label_ids }) =>
      client.request(`/projects/${project_id}/ideas`, ideaSchema, {
        method: 'POST',
        body: { title, description, label_ids },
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

  register(
    'list_project_labels',
    'List labels defined in one project.',
    projectSelector,
    'read',
    ({ project_id }) =>
      client.request(
        `/projects/${project_id}/labels`,
        projectLabelListResponseSchema,
      ),
  );

  register(
    'manage_project_label',
    'Create, update or delete a project label. Create and delete require the caller idempotency key; update uses the current label version.',
    manageLabelInput,
    'write',
    ({
      project_id,
      action,
      label_id,
      expected_version: version,
      idempotency_key: idempotencyKey,
      name,
      color,
      description,
    }) => {
      if (action === 'create')
        return client.request(
          `/projects/${project_id}/labels`,
          projectLabelSchema,
          {
            method: 'POST',
            body: {
              name,
              ...(color !== undefined ? { color } : {}),
              ...(description !== undefined ? { description } : {}),
            },
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          },
        );
      if (action === 'update')
        return client.request(
          `/projects/${project_id}/labels/${label_id}`,
          projectLabelSchema,
          {
            method: 'PATCH',
            body: projectLabelPatchSchema.parse({
              ...(name !== undefined ? { name } : {}),
              ...(color !== undefined ? { color } : {}),
              ...(description !== undefined ? { description } : {}),
            }),
            ...(version === undefined ? {} : { version }),
          },
        );
      return client.request(
        `/projects/${project_id}/labels/${label_id}`,
        projectLabelSchema,
        {
          method: 'DELETE',
          ...(version === undefined ? {} : { version }),
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        },
      );
    },
  );

  register(
    'set_task_labels',
    'Replace the labels on a task using its current version.',
    taskLabelsWriteSchema.extend(taskWrite.shape),
    'keyed-write',
    ({
      task_id,
      expected_version: version,
      idempotency_key: idempotencyKey,
      label_ids,
    }) =>
      client.request(`/tasks/${task_id}/labels`, taskSchema, {
        method: 'PUT',
        body: { label_ids },
        version,
        idempotencyKey,
      }),
  );

  register(
    'list_task_links',
    'List the external GitHub links recorded on a task.',
    taskSelector,
    'read',
    ({ task_id }) =>
      client.request(
        `/tasks/${task_id}/links`,
        taskExternalLinkListResponseSchema,
      ),
  );

  register(
    'manage_task_link',
    'Add or remove an external GitHub link on a task using its current version.',
    manageLinkInput,
    'keyed-write',
    ({
      task_id,
      action,
      expected_version: version,
      idempotency_key: idempotencyKey,
      ref,
      progress_id,
      title,
      link_id,
    }) => {
      if (action === 'add')
        return client.request(
          `/tasks/${task_id}/links`,
          taskExternalLinkSchema,
          {
            method: 'POST',
            body: {
              ref,
              ...(progress_id !== undefined ? { progress_id } : {}),
              ...(title !== undefined ? { title } : {}),
            },
            version,
            idempotencyKey,
          },
        );
      return client.request(
        `/tasks/${task_id}/links/${link_id}`,
        taskExternalLinkSchema,
        { method: 'DELETE', version, idempotencyKey },
      );
    },
  );

  register(
    'list_task_references',
    'List the structured artifact references recorded on a task, newest first. Follow next_cursor for the next page.',
    taskReferenceSelector,
    'read',
    ({ task_id, limit, cursor }) =>
      client.request(
        queryPath(`/tasks/${task_id}/references`, {
          ...(limit === undefined ? {} : { limit }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
        artifactReferenceListResponseSchema,
      ),
  );

  register(
    'manage_task_reference',
    'Add or remove a structured artifact reference on a task using its current version.',
    manageReferenceInput,
    'keyed-write',
    ({
      task_id,
      action,
      expected_version: version,
      idempotency_key: idempotencyKey,
      kind,
      ref,
      url,
      progress_id,
      title,
      label,
      source,
      revision,
      commit,
      version: referenceVersion,
      reference_id,
    }) => {
      if (action === 'add')
        return client.request(
          `/tasks/${task_id}/references`,
          artifactReferenceSchema,
          {
            method: 'POST',
            body: {
              kind,
              ...(ref !== undefined ? { ref } : {}),
              ...(url !== undefined ? { url } : {}),
              progress_id,
              title,
              label,
              source,
              revision,
              commit,
              version: referenceVersion,
            },
            version,
            idempotencyKey,
          },
        );
      return client.request(
        `/tasks/${task_id}/references/${reference_id}`,
        artifactReferenceSchema,
        { method: 'DELETE', version, idempotencyKey },
      );
    },
  );

  register(
    'list_task_submissions',
    'List the immutable submissions recorded on a task, newest first.',
    taskSelector,
    'read',
    ({ task_id }) =>
      client.request(
        `/tasks/${task_id}/submissions`,
        taskSubmissionListResponseSchema,
      ),
  );

  register(
    'record_task_submission',
    'Record an immutable submission for a task. The server attributes the submitter and snapshots the locked task acceptance criteria, version and the result annotation.',
    submissionCreateInput,
    'keyed-write',
    ({ task_id, idempotency_key: idempotencyKey, result }) =>
      client.request(`/tasks/${task_id}/submissions`, taskSubmissionSchema, {
        method: 'POST',
        body: { result },
        idempotencyKey,
      }),
  );

  register(
    'submit_task_review',
    'Submit the current task state for human review with the current strong task version and idempotency key. A review-required task then refuses ordinary completion; accepting and requesting changes stay outside the agent surface.',
    taskSelector.extend({
      mode: z.enum(['claimed', 'quick', 'grouping']),
      generation: z.uuid().optional(),
      result: z.string().min(1).max(20_000),
      expected_version: expectedVersion,
      idempotency_key: idempotencyKeySchema,
    }),
    'keyed-write',
    ({
      task_id,
      mode,
      generation,
      result,
      expected_version: version,
      idempotency_key: idempotencyKey,
    }) =>
      client.request(`/tasks/${task_id}/review/submit`, taskReviewSchema, {
        method: 'POST',
        body: {
          mode,
          ...(generation === undefined ? {} : { generation }),
          result,
        },
        version,
        idempotencyKey,
      }),
  );

  register(
    'list_task_evidence',
    'List the append-only evidence recorded on a task, newest first.',
    evidenceListInput,
    'read',
    ({ task_id, limit }) =>
      client.request(
        queryPath(`/tasks/${task_id}/evidence`, {
          ...(limit === undefined ? {} : { limit }),
        }),
        taskEvidenceListResponseSchema,
      ),
  );

  register(
    'record_task_evidence',
    'Record self-reported evidence for a task from an exact scoped artifact reference. The server snapshots the reference identity and source.',
    evidenceCreateInput,
    'keyed-write',
    ({
      task_id,
      idempotency_key: idempotencyKey,
      artifact_id,
      progress_id,
      submission_id,
      verdict,
    }) =>
      client.request(`/tasks/${task_id}/evidence`, taskEvidenceSchema, {
        method: 'POST',
        body: {
          artifact_id,
          progress_id,
          submission_id,
          verdict,
        },
        idempotencyKey,
      }),
  );

  register(
    'observe_task_evidence',
    'Record a bounded server-attributed GitHub observation for an exact scoped pull request or commit reference already attached to a task.',
    observationCreateInput,
    'keyed-write',
    ({ task_id, idempotency_key: idempotencyKey, reference_id }) =>
      client.request(
        `/tasks/${task_id}/evidence/observations`,
        taskEvidenceSchema,
        {
          method: 'POST',
          body: { reference_id },
          idempotencyKey,
        },
      ),
  );

  register(
    'list_project_references',
    'List and summarize project artifact references with optional kind and q filters. Follow next_cursor for the next page.',
    projectReferenceQuery,
    'read',
    ({ project_id, limit, cursor, kind, q }) =>
      client.request(
        queryPath(`/projects/${project_id}/references`, {
          ...(limit === undefined ? {} : { limit }),
          ...(cursor === undefined ? {} : { cursor }),
          ...(kind === undefined ? {} : { kind }),
          ...(q === undefined ? {} : { q }),
        }),
        projectArtifactReferencePageSchema,
      ),
  );

  register(
    'list_decisions',
    'List project decisions with bounded pagination. Follow next_cursor for the next page.',
    projectSelector.extend({
      limit,
      cursor: z.string().min(1).max(1024).optional(),
      state: decisionStateSchema.optional(),
    }),
    'read',
    (query) =>
      client.request(
        queryPath(`/projects/${query.project_id}/decisions`, {
          limit: query.limit,
          cursor: query.cursor,
          state: query.state,
        }),
        decisionListResponseSchema,
      ),
  );

  register(
    'get_decision',
    'Read one project decision with its current revision, links and origin.',
    z.strictObject({
      project_id: projectIdSchema,
      decision_id: decisionIdSchema,
    }),
    'read',
    ({ project_id, decision_id }) =>
      client.request(
        `/projects/${project_id}/decisions/${decision_id}`,
        decisionDetailSchema,
      ),
  );

  register(
    'propose_decision',
    'Propose a new decision in a project. Binding accept, reject and supersede remain outside the agent surface by default.',
    decisionCreateSchema.extend({
      project_id: projectIdSchema,
      idempotency_key: idempotencyKeySchema,
    }),
    'keyed-write',
    async ({ project_id, idempotency_key, ...body }) => {
      const result = await client.request(
        `/projects/${project_id}/decisions`,
        decisionWriteResponseSchema,
        {
          method: 'POST',
          body,
          idempotencyKey: idempotency_key,
        },
      );
      return { data: result.data.decision, replayed: result.replayed };
    },
  );

  register(
    'list_recurrence_series',
    'List recurring series in a project with bounded pagination. Follow next_cursor for the next page.',
    projectSelector.extend({
      limit,
      cursor: z.string().min(1).max(1024).optional(),
    }),
    'read',
    (query) =>
      client.request(
        queryPath(`/projects/${query.project_id}/recurrence-series`, {
          limit: query.limit,
          cursor: query.cursor,
        }),
        recurrenceSeriesListResponseSchema,
      ),
  );

  register(
    'get_recurrence_series',
    'Read one recurring series with its current revision, state and strong version.',
    recurrenceSeriesRefSchema,
    'read',
    ({ project_id, series_id }) =>
      client.request(
        `/projects/${project_id}/recurrence-series/${series_id}`,
        recurrenceSeriesDetailSchema,
      ),
  );

  register(
    'list_project_templates',
    'List reusable templates in a project with bounded pagination. Follow next_cursor for the next page.',
    projectSelector.extend({
      limit,
      cursor: z.string().min(1).max(1024).optional(),
      archived: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    }),
    'read',
    (query) =>
      client.request(
        queryPath(`/projects/${query.project_id}/templates`, {
          limit: query.limit,
          cursor: query.cursor,
          archived:
            query.archived === undefined ? undefined : String(query.archived),
        }),
        templateListResponseSchema,
      ),
  );

  register(
    'get_project_template',
    'Read one reusable template with its immutable portable payload and strong version.',
    projectSelector.extend({ template_id: z.uuid() }),
    'read',
    ({ project_id, template_id }) =>
      client.request(
        `/projects/${project_id}/templates/${template_id}`,
        templateRecordSchema,
      ),
  );

  register(
    'list_project_milestones',
    'List active (or explicitly archived) project milestones with bounded pagination; each summary carries its identity, state and target but not derived progress, which the detail read returns. Follow next_cursor for the next page.',
    projectSelector.extend({
      limit,
      cursor: z.string().min(1).max(1024).optional(),
      archived: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    }),
    'read',
    (query) =>
      client.request(
        queryPath(`/projects/${query.project_id}/milestones`, {
          limit: query.limit,
          cursor: query.cursor,
          archived:
            query.archived === undefined ? undefined : String(query.archived),
        }),
        milestoneListResponseSchema,
      ),
  );
  register(
    'get_project_milestone',
    'Read one project milestone with its current revision, target and derived progress.',
    projectSelector.extend({ milestone_id: z.uuid() }),
    'read',
    ({ project_id, milestone_id }) =>
      client.request(
        `/projects/${project_id}/milestones/${milestone_id}`,
        milestoneRecordSchema,
      ),
  );
  register(
    'get_task_milestone',
    'Read the optional milestone membership of one task as an envelope whose milestone_id is null when the task is unassigned.',
    taskSelector,
    'read',
    ({ task_id }) =>
      client.request(`/tasks/${task_id}/milestone`, milestoneMembershipSchema),
  );
  register(
    'list_milestone_tasks',
    'List non-trashed tasks assigned to one required project milestone with bounded pagination; done and cancelled tasks remain normal planning members. The milestone selector is scoped to the same project.',
    projectSelector.extend({
      milestone_id: z.uuid(),
      limit,
      cursor: z.string().min(1).max(1024).optional(),
    }),
    'read',
    (query) =>
      client.request(
        queryPath('/tasks', {
          project_id: query.project_id,
          milestone_id: query.milestone_id,
          limit: query.limit,
          cursor: query.cursor,
        }),
        taskListResponseSchema,
      ),
  );

  register(
    'preview_recurrence_series',
    'Preview upcoming recurrence dates for one series without creating tasks.',
    recurrenceSeriesRefSchema.extend({ limit: recurrencePreviewLimit }),
    'read',
    ({ project_id, series_id, limit }) =>
      client.request(
        queryPath(
          `/projects/${project_id}/recurrence-series/${series_id}/preview`,
          { limit },
        ),
        recurrencePreviewResultSchema,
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
    'task-review',
    'arkebraid://task/{id}/review',
    'Latest review request and decision for one task.',
    async (_, { id }) =>
      (
        await client.request(
          `/tasks/${taskIdSchema.parse(id)}/review`,
          taskReviewSchema,
        )
      ).data,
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
