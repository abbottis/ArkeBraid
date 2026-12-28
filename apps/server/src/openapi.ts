import { z } from 'zod';
import type { FastifyPluginAsync } from 'fastify';
import {
  AUTH_LIMITS,
  acceptInviteRequestSchema,
  acceptInviteResponseSchema,
  agentCreateSchema,
  agentDetailResponseSchema,
  agentGrantCapabilitiesResponseSchema,
  agentGrantCapabilitiesSchema,
  agentGrantMetadataSchema,
  agentGrantResponseSchema,
  agentGrantRevokeResponseSchema,
  agentGrantSchema,
  agentIdSchema,
  agentListResponseSchema,
  agentResponseSchema,
  agentSummarySchema,
  agentTokenIdSchema,
  agentTokenIssueResponseSchema,
  agentTokenIssueSchema,
  agentTokenMetadataSchema,
  agentTokenRevokeResponseSchema,
  artifactReferenceCreateSchema,
  artifactReferenceIdSchema,
  artifactReferenceListQuerySchema,
  artifactReferenceListResponseSchema,
  artifactReferenceSchema,
  availableWorkspaceHumanSchema,
  activityListQuerySchema,
  contextHttpQuerySchema,
  activityListResponseSchema,
  answerListResponseSchema,
  answerRevisionSchema,
  commentCreateSchema,
  commentListQuerySchema,
  commentListResponseSchema,
  commentSchema,
  errorEnvelopeSchema,
  handoffReceiptSchema,
  idempotencyKeySchema,
  labelIdSchema,
  ideaConvertSchema,
  ideaCreateSchema,
  ideaIdSchema,
  ideaListQuerySchema,
  ideaListResponseSchema,
  ideaPatchSchema,
  ideaSchema,
  identityResponseSchema,
  inboxPreviewResponseSchema,
  loginRequestSchema,
  loginResponseSchema,
  loginSuccessResponseSchema,
  mfaCodeRequestSchema,
  mfaConfirmResponseSchema,
  mfaDisableResponseSchema,
  mfaEnrollResponseSchema,
  mfaStatusResponseSchema,
  notificationChannelSchema,
  notificationIdSchema,
  notificationInboxHttpQuerySchema,
  notificationReadHttpQuerySchema,
  notificationListResponseSchema,
  notificationDeliveryListQuerySchema,
  notificationDeliveryListResponseSchema,
  notificationDeliveryRetryResponseSchema,
  notificationPreferencePatchSchema,
  notificationPreferenceResponseSchema,
  notificationPreferencesResponseSchema,
  notificationReadResponseSchema,
  notificationVerificationConfirmSchema,
  notificationVerificationStartResponseSchema,
  notificationVerificationStartSchema,
  reminderPreferencesPatchSchema,
  reminderPreferencesResponseSchema,
  oidcCallbackRequestSchema,
  oidcConfigResponseSchema,
  oidcStartResponseSchema,
  oidcUnlinkResponseSchema,
  preferencePatchSchema,
  preferencesResponseSchema,
  projectContextResponseSchema,
  projectArtifactReferenceListQuerySchema,
  projectArtifactReferencePageSchema,
  projectCreateSchema,
  projectExportSchema,
  projectExportV2Schema,
  projectExportV3Schema,
  projectExportV4Schema,
  projectExportV5Schema,
  projectExportV6Schema,
  projectExportV7Schema,
  projectExportV8Schema,
  projectImportCreateRequestSchema,
  projectImportMergeRequestSchema,
  projectImportResponseSchema,
  projectImportV2ResponseSchema,
  projectImportV3ResponseSchema,
  projectImportV4ResponseSchema,
  projectImportV5ResponseSchema,
  projectImportV6ResponseSchema,
  projectImportV7ResponseSchema,
  projectImportV8ResponseSchema,
  portabilityExportRequestSchema,
  projectLabelCreateSchema,
  projectLabelListResponseSchema,
  projectLabelPatchSchema,
  projectLabelSchema,
  projectLifecycleActions,
  projectMemberGrantSchema,
  projectMemberListResponseSchema,
  projectMemberRevokeResponseSchema,
  projectMemberSchema,
  projectListQuerySchema,
  projectListResponseSchema,
  projectPatchSchema,
  projectSchema,
  projectUnarchiveSchema,
  projectViewPreferencesPatchSchema,
  projectViewPreferencesResponseSchema,
  savedViewCreateSchema,
  savedViewListResponseSchema,
  savedViewPatchSchema,
  savedViewResponseSchema,
  savedViewSchema,
  projectQuestionCreateSchema,
  questionAnswerSchema,
  questionHistoryQuerySchema,
  questionHistoryResponseSchema,
  questionHistorySchema,
  questionIdSchema,
  questionListQuerySchema,
  questionListResponseSchema,
  questionReasonSchema,
  questionReassignSchema,
  questionRecipientListResponseSchema,
  questionSchema,
  questionWriteResponseSchema,
  readyTaskQuerySchema,
  readyTaskResponseSchema,
  searchQuerySchema,
  searchResponseSchema,
  taskClaimSchema,
  taskCompleteSchema,
  taskCreateSchema,
  taskDependenciesQuerySchema,
  taskDependencyListResponseSchema,
  taskDependencyWriteSchema,
  taskExternalLinkCreateSchema,
  taskExternalLinkIdSchema,
  taskExternalLinkListResponseSchema,
  taskExternalLinkSchema,
  taskEvidenceContextPageSchema,
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceListResponseSchema,
  taskEvidenceObservationCreateSchema,
  taskEvidenceSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
  taskSubmissionListResponseSchema,
  taskSubmissionSchema,
  decisionActivityListResponseSchema,
  decisionActivityQuerySchema,
  decisionCreateSchema,
  decisionDetailSchema,
  decisionEditSchema,
  decisionHistoryQuerySchema,
  decisionHistoryResponseSchema,
  decisionIdSchema,
  decisionListQuerySchema,
  decisionListResponseSchema,
  decisionReasonSchema,
  decisionRevisionListQuerySchema,
  decisionRevisionListResponseSchema,
  decisionSupersedeSchema,
  decisionWriteResponseSchema,
  searchDecisionQuerySchema,
  searchDecisionResponseSchema,
  taskHandoffResponseSchema,
  taskHandoffSchema,
  taskLabelsWriteSchema,
  taskIdSchema,
  taskListQuerySchema,
  taskListResponseSchema,
  taskManualBlockerWriteSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskProgressListResponseSchema,
  taskProgressResponseSchema,
  taskProgressSchema,
  taskQuestionCreateSchema,
  taskRecoverSchema,
  taskReleaseSchema,
  taskResultSchema,
  taskSchema,
  projectReviewPolicyCommandSchema,
  projectReviewPolicySchema,
  contextPolicyCommandSchema,
  contextPolicySchema,
  contextSnapshotReadSchema,
  reviewHistoryQuerySchema,
  reviewQueueItemSchema,
  reviewQueueQuerySchema,
  reviewQueueSchema,
  taskReviewAcceptanceSchema,
  taskReviewChangeRequestSchema,
  taskReviewDecisionSchema,
  taskReviewHistorySchema,
  taskReviewRequestSchema,
  taskReviewSchema,
  taskReviewStatusViewSchema,
  taskReviewSubmitSchema,
  recurrenceCreateInputSchema,
  recurrenceEditInputSchema,
  recurrenceListQuerySchema,
  recurrencePreviewQuerySchema,
  recurrencePreviewResultSchema,
  recurrenceRevisionSchema,
  recurrenceSeriesDetailSchema,
  recurrenceSeriesListResponseSchema,
  recurrenceSeriesSchema,
  milestoneCreateInputSchema,
  milestoneDescriptionSchema,
  milestoneListQuerySchema,
  milestoneListResponseSchema,
  milestoneMembershipInputSchema,
  milestoneMembershipSchema,
  milestoneNameSchema,
  milestoneRecordSchema,
  milestoneSummarySchema,
  milestoneTargetDateSchema,
  taskPlanningSchema,
  taskPlanningPatchSchema,
  calendarListQuerySchema,
  calendarListResponseSchema,
  calendarTaskEntrySchema,
  calendarMilestoneEntrySchema,
  calendarEntrySchema,
  timelineListQuerySchema,
  timelineListResponseSchema,
  timelineTaskEntrySchema,
  timelineMilestoneEntrySchema,
  timelineEntrySchema,
  templateApplyResultSchema,
  templateArchiveInputSchema,
  templateDocumentSchema,
  templateImportInputSchema,
  templateListQuerySchema,
  templateListResponseSchema,
  templateProjectCaptureInputSchema,
  templateRecordSchema,
  templateSummarySchema,
  templateTaskCaptureInputSchema,
  authoredNameSchema,
  authoredTextSchema,
  webhookDeliveryListQuerySchema,
  webhookDeliveryListResponseSchema,
  webhookDeliveryRetryResponseSchema,
  webhookEndpointCreateSchema,
  webhookEndpointPatchSchema,
  webhookEndpointSchema,
  webhookIdSchema,
  webhookListResponseSchema,
  webhookPingResponseSchema,
  webhookSecretResponseSchema,
  userInvitationCreateSchema,
  userInvitationIssueResponseSchema,
  userInvitationSchema,
  workspaceUserListResponseSchema,
  workspaceUserSchema,
  workspaceUserStateResponseSchema,
} from '@arkebraid/contracts';
import { sessionCookieName, type AuthConfig } from './auth/config.js';

type Json = Record<string, unknown>;
interface Operation {
  operationId: string;
  summary: string;
  description?: string;
  security?: Json[];
  parameters?: Json[];
  requestBody?: Json;
  responses: Record<string, Json>;
  [extension: `x-${string}`]: unknown;
}
export interface OpenApiDocument {
  openapi: '3.1.0';
  info: { title: string; version: string; description: string };
  servers: { url: string }[];
  security: Json[];
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, Json>;
    securitySchemes: Record<string, Json>;
    parameters: Record<string, Json>;
  };
}

function jsonSchema(
  schema: z.ZodType,
  io: 'input' | 'output' = 'output',
): Json {
  const value = z.toJSONSchema(schema, { io, target: 'draft-2020-12' });
  delete value.$schema;
  return value;
}
const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const parameter = (name: string): Json => ({
  $ref: `#/components/parameters/${name}`,
});
const jsonBody = (name: string): Json => ({
  required: true,
  content: { 'application/json': { schema: ref(name) } },
});
const versionHeader = {
  description: 'The current strong quoted record version.',
  schema: { type: 'string', pattern: '^"[1-9][0-9]*"$' },
};
const projectViewVersionHeader = {
  description:
    'The current strong quoted preference version, including "0" for defaults that have not been saved.',
  schema: { type: 'string', pattern: '^"(?:0|[1-9][0-9]{0,9})"$' },
};
const replayHeader = {
  description:
    'True only when the stored result was replayed for the same key and normalized request.',
  schema: { type: 'string', enum: ['true', 'false'] },
};
function response(name: string, description: string, headers: Json = {}): Json {
  return {
    description,
    headers: {
      'Cache-Control': { schema: { type: 'string', const: 'no-store' } },
      ...headers,
    },
    content: { 'application/json': { schema: ref(name) } },
  };
}
function errors(conflict = false, body = false): Record<string, Json> {
  const descriptions: Record<number, string> = {
    400: 'Invalid request, selector, pagination, or idempotency key.',
    401: 'Missing, expired, revoked, or otherwise invalid credentials.',
    403: 'Access denied, mismatched Origin, or invalid CSRF protection.',
    404: 'Resource absent or outside the authenticated actor’s access.',
    409: 'Stale version, conflicting idempotency payload, existing/foreign claim, missing/invalid generation, hierarchy or dependency conflict, an already converted idea, a blocking question, an unsatisfied prerequisite, a manual blocker, or prohibited current state.',
    413: 'The request body exceeds the route limit.',
    429: 'A current IP or token rate limit was exceeded.',
    500: 'Unexpected operation failure; details are not exposed.',
    503: 'Authentication or transactional storage is temporarily unavailable.',
  };
  return Object.fromEntries(
    [
      400,
      401,
      403,
      404,
      ...(conflict ? [409] : []),
      ...(body ? [413] : []),
      429,
      500,
      503,
    ].map((code) => [
      String(code),
      response(
        'ErrorEnvelope',
        descriptions[code]!,
        code === 429
          ? {
              'Retry-After': {
                description:
                  'Remaining delay in seconds when provided by the limiter.',
                schema: { type: 'integer', minimum: 1 },
              },
            }
          : {},
      ),
    ]),
  );
}
function queryParameters(schema: z.ZodType, limitDefault = '25'): Json[] {
  const input = jsonSchema(schema, 'input');
  const properties = input.properties as Record<string, Json>;
  const required = input.required as string[] | undefined;
  return Object.entries(properties).map(([name, schema]) => ({
    name,
    in: 'query',
    required: required?.includes(name) ?? false,
    schema:
      name === 'limit'
        ? {
            type: 'string',
            pattern: '^(?:[1-9]|[1-9][0-9]|100)$',
            default: limitDefault,
          }
        : schema,
    ...(name === 'cursor'
      ? {
          description:
            'Opaque continuation returned by this list operation. Cursors are scoped to caller, operation, resource selectors and filters.',
        }
      : {}),
  }));
}
function operation(
  operationId: string,
  summary: string,
  success: Record<string, Json>,
  extra: Omit<Partial<Operation>, 'responses'> = {},
  conflict = false,
  body = false,
): Operation {
  return {
    operationId,
    summary,
    responses: { ...errors(conflict, body), ...success },
    ...extra,
  };
}

/** Describes only the implemented JSON API; health and build assets are separate. */
export function createOpenApiDocument(config: AuthConfig): OpenApiDocument {
  // The response has already canonicalized its timezone; a transform has no JSON Schema output type.
  const savedPreferences = preferencesResponseSchema.extend({
    preferences: preferencesResponseSchema.shape.preferences.extend({
      timezone: z
        .string()
        .max(128)
        .describe(
          'Canonical IANA time zone, or UTC when a legacy unsupported value needs presentation fallback.',
        ),
    }),
  });
  const projectViewPatch = jsonSchema(
    projectViewPreferencesPatchSchema,
    'input',
  );
  // A recurring schedule stores an already canonicalized time zone; a transform
  // has no JSON Schema output type, so the documented revision shape uses a
  // plain string while the wire contract keeps the validating schema.
  const recurrenceTimezone = z
    .string()
    .max(128)
    .describe('Canonical IANA time zone of the recurring schedule.');
  const recurrenceRevisionJson = recurrenceRevisionSchema.extend({
    timezone: recurrenceTimezone,
  });
  const recurrenceDetailJson = recurrenceSeriesDetailSchema.extend({
    revision: recurrenceRevisionJson,
  });
  const projectViewFields = projectViewPatch.properties as Record<string, Json>;
  const schemas: Record<string, Json> = {
    Principal: jsonSchema(identityResponseSchema.shape.principal),
    IdentityResponse: jsonSchema(identityResponseSchema),
    LoginRequest: jsonSchema(loginRequestSchema, 'input'),
    CsrfResponse: {
      type: 'object',
      additionalProperties: false,
      required: ['csrf_token'],
      properties: { csrf_token: { type: 'string', minLength: 1 } },
    },
    LoginResponse: jsonSchema(loginResponseSchema),
    LoginSuccessResponse: jsonSchema(loginSuccessResponseSchema),
    MfaStatusResponse: jsonSchema(mfaStatusResponseSchema),
    MfaEnrollResponse: jsonSchema(mfaEnrollResponseSchema),
    MfaCodeRequest: jsonSchema(mfaCodeRequestSchema, 'input'),
    MfaConfirmResponse: jsonSchema(mfaConfirmResponseSchema),
    MfaDisableResponse: jsonSchema(mfaDisableResponseSchema),
    OidcConfigResponse: jsonSchema(oidcConfigResponseSchema),
    OidcStartResponse: jsonSchema(oidcStartResponseSchema),
    OidcCallbackRequest: jsonSchema(oidcCallbackRequestSchema, 'input'),
    OidcUnlinkResponse: jsonSchema(oidcUnlinkResponseSchema),
    PreferencesResponse: jsonSchema(savedPreferences),
    PreferencesPatch: {
      ...jsonSchema(preferencePatchSchema, 'input'),
      minProperties: 1,
    },
    ProjectViewPreferencesResponse: jsonSchema(
      projectViewPreferencesResponseSchema,
    ),
    ProjectViewPreferencesPatch: {
      ...projectViewPatch,
      minProperties: 1,
      properties: {
        ...projectViewFields,
        expanded_task_ids: {
          ...projectViewFields.expanded_task_ids,
          uniqueItems: true,
        },
      },
    },
    SavedView: jsonSchema(savedViewSchema),
    SavedViewListResponse: jsonSchema(savedViewListResponseSchema),
    SavedViewResponse: jsonSchema(savedViewResponseSchema),
    SavedViewCreate: jsonSchema(savedViewCreateSchema, 'input'),
    SavedViewPatch: {
      ...jsonSchema(savedViewPatchSchema, 'input'),
      minProperties: 1,
    },
    Project: jsonSchema(projectSchema),
    ProjectCreate: jsonSchema(projectCreateSchema, 'input'),
    ProjectPatch: {
      ...jsonSchema(projectPatchSchema, 'input'),
      minProperties: 1,
    },
    ProjectLifecycleEmpty: jsonSchema(taskClaimSchema, 'input'),
    ProjectUnarchive: jsonSchema(projectUnarchiveSchema, 'input'),
    ProjectListResponse: jsonSchema(projectListResponseSchema),
    ProjectContextResponse: jsonSchema(projectContextResponseSchema),
    ProjectExport: jsonSchema(projectExportSchema),
    ProjectExportV2: jsonSchema(projectExportV2Schema),
    ProjectExportV3: jsonSchema(projectExportV3Schema),
    ProjectExportV4: jsonSchema(projectExportV4Schema),
    ProjectExportV5: jsonSchema(projectExportV5Schema),
    ProjectExportV6: jsonSchema(projectExportV6Schema),
    ProjectExportV7: jsonSchema(projectExportV7Schema),
    ProjectExportV8: jsonSchema(projectExportV8Schema),
    ProjectExportVersioned: {
      anyOf: [
        ref('ProjectExport'),
        ref('ProjectExportV2'),
        ref('ProjectExportV3'),
        ref('ProjectExportV4'),
        ref('ProjectExportV5'),
        ref('ProjectExportV6'),
        ref('ProjectExportV7'),
        ref('ProjectExportV8'),
      ],
    },
    ProjectImportCreateRequest: jsonSchema(
      projectImportCreateRequestSchema,
      'input',
    ),
    ProjectImportMergeRequest: jsonSchema(
      projectImportMergeRequestSchema,
      'input',
    ),
    ProjectImportResponse: jsonSchema(projectImportResponseSchema),
    ProjectImportResponseV2: jsonSchema(projectImportV2ResponseSchema),
    ProjectImportResponseV3: jsonSchema(projectImportV3ResponseSchema),
    ProjectImportResponseV4: jsonSchema(projectImportV4ResponseSchema),
    ProjectImportResponseV5: jsonSchema(projectImportV5ResponseSchema),
    ProjectImportResponseV6: jsonSchema(projectImportV6ResponseSchema),
    ProjectImportResponseV7: jsonSchema(projectImportV7ResponseSchema),
    ProjectImportResponseV8: jsonSchema(projectImportV8ResponseSchema),
    ProjectImportResponseVersioned: {
      anyOf: [
        ref('ProjectImportResponse'),
        ref('ProjectImportResponseV2'),
        ref('ProjectImportResponseV3'),
        ref('ProjectImportResponseV4'),
        ref('ProjectImportResponseV5'),
        ref('ProjectImportResponseV6'),
        ref('ProjectImportResponseV7'),
        ref('ProjectImportResponseV8'),
      ],
    },
    ProjectLabel: jsonSchema(projectLabelSchema),
    ProjectLabelCreate: jsonSchema(projectLabelCreateSchema, 'input'),
    ProjectLabelPatch: {
      ...jsonSchema(projectLabelPatchSchema, 'input'),
      minProperties: 1,
    },
    ProjectLabelListResponse: jsonSchema(projectLabelListResponseSchema),
    ActivityListResponse: jsonSchema(activityListResponseSchema),
    SearchResponse: jsonSchema(searchResponseSchema),
    Comment: jsonSchema(commentSchema),
    CommentCreate: jsonSchema(commentCreateSchema, 'input'),
    CommentListResponse: jsonSchema(commentListResponseSchema),
    Idea: jsonSchema(ideaSchema),
    IdeaCreate: jsonSchema(ideaCreateSchema, 'input'),
    IdeaPatch: { ...jsonSchema(ideaPatchSchema, 'input'), minProperties: 1 },
    IdeaConvert: jsonSchema(ideaConvertSchema, 'input'),
    IdeaListResponse: jsonSchema(ideaListResponseSchema),
    Task: jsonSchema(taskSchema),
    TaskCreate: {
      ...jsonSchema(taskCreateSchema, 'input'),
      dependentRequired: {
        parent_id: ['parent_version'],
        parent_version: ['parent_id'],
      },
    },
    TaskPatch: { ...jsonSchema(taskPatchSchema, 'input'), minProperties: 1 },
    TaskMove: {
      ...jsonSchema(taskMoveSchema, 'input'),
      if: { properties: { parent_id: { type: 'null' } } },
      then: { not: { required: ['parent_version'] } },
      else: { required: ['parent_version'] },
      not: { required: ['position', 'relative'] },
    },
    TaskClaim: jsonSchema(taskClaimSchema, 'input'),
    TaskRelease: jsonSchema(taskReleaseSchema, 'input'),
    TaskComplete: jsonSchema(taskCompleteSchema, 'input'),
    TaskRecover: jsonSchema(taskRecoverSchema, 'input'),
    ProjectReviewPolicy: jsonSchema(projectReviewPolicySchema),
    ProjectReviewPolicyCommand: jsonSchema(
      projectReviewPolicyCommandSchema,
      'input',
    ),
    ContextPolicy: jsonSchema(contextPolicySchema),
    ContextPolicyCommand: jsonSchema(contextPolicyCommandSchema, 'input'),
    ContextSnapshotRead: jsonSchema(contextSnapshotReadSchema),
    TaskReviewRequest: jsonSchema(taskReviewRequestSchema),
    TaskReviewDecision: jsonSchema(taskReviewDecisionSchema),
    TaskReview: jsonSchema(taskReviewSchema),
    TaskReviewStatusView: jsonSchema(taskReviewStatusViewSchema),
    TaskReviewHistory: jsonSchema(taskReviewHistorySchema),
    TaskReviewAcceptance: jsonSchema(taskReviewAcceptanceSchema, 'input'),
    TaskReviewChangeRequest: jsonSchema(taskReviewChangeRequestSchema, 'input'),
    TaskReviewSubmit: jsonSchema(taskReviewSubmitSchema, 'input'),
    ReviewQueueItem: jsonSchema(reviewQueueItemSchema),
    ReviewQueue: jsonSchema(reviewQueueSchema),
    TaskListResponse: jsonSchema(taskListResponseSchema),
    TaskLabelsWrite: jsonSchema(taskLabelsWriteSchema, 'input'),
    TaskDependencyWrite: jsonSchema(taskDependencyWriteSchema, 'input'),
    TaskDependencyListResponse: jsonSchema(taskDependencyListResponseSchema),
    TaskExternalLink: jsonSchema(taskExternalLinkSchema),
    TaskExternalLinkCreate: jsonSchema(taskExternalLinkCreateSchema, 'input'),
    TaskExternalLinkListResponse: jsonSchema(
      taskExternalLinkListResponseSchema,
    ),
    ArtifactReference: jsonSchema(artifactReferenceSchema),
    ArtifactReferenceCreate: jsonSchema(artifactReferenceCreateSchema, 'input'),
    ArtifactReferenceListResponse: jsonSchema(
      artifactReferenceListResponseSchema,
    ),
    ProjectArtifactReferencePage: jsonSchema(
      projectArtifactReferencePageSchema,
    ),
    Decision: jsonSchema(decisionDetailSchema),
    DecisionCreate: jsonSchema(decisionCreateSchema, 'input'),
    DecisionEdit: jsonSchema(decisionEditSchema, 'input'),
    DecisionReason: jsonSchema(decisionReasonSchema, 'input'),
    DecisionSupersede: jsonSchema(decisionSupersedeSchema, 'input'),
    DecisionWriteResponse: jsonSchema(decisionWriteResponseSchema),
    DecisionListResponse: jsonSchema(decisionListResponseSchema),
    DecisionHistoryResponse: jsonSchema(decisionHistoryResponseSchema),
    DecisionRevisionListResponse: jsonSchema(
      decisionRevisionListResponseSchema,
    ),
    DecisionActivityListResponse: jsonSchema(
      decisionActivityListResponseSchema,
    ),
    SearchDecisionResponse: jsonSchema(searchDecisionResponseSchema),
    RecurrenceSeries: jsonSchema(recurrenceSeriesSchema),
    RecurrenceRevision: jsonSchema(recurrenceRevisionJson),
    RecurrenceSeriesDetail: jsonSchema(recurrenceDetailJson),
    RecurrenceSeriesListResponse: jsonSchema(
      recurrenceSeriesListResponseSchema,
    ),
    RecurrencePreviewResult: jsonSchema(recurrencePreviewResultSchema),
    RecurrenceCreate: jsonSchema(recurrenceCreateInputSchema, 'input'),
    RecurrenceEdit: jsonSchema(recurrenceEditInputSchema, 'input'),
    TemplateSummary: jsonSchema(templateSummarySchema),
    TemplateRecord: jsonSchema(templateRecordSchema),
    TemplateListResponse: jsonSchema(templateListResponseSchema),
    TemplateExport: jsonSchema(templateDocumentSchema),
    TemplateApplyResult: jsonSchema(templateApplyResultSchema),
    TemplateTaskCapture: jsonSchema(templateTaskCaptureInputSchema, 'input'),
    TemplateProjectCapture: jsonSchema(
      templateProjectCaptureInputSchema,
      'input',
    ),
    TemplateImport: jsonSchema(templateImportInputSchema, 'input'),
    // The route owns the optimistic version through If-Match; the body carries
    // only the authored metadata fields.
    TemplatePatch: {
      ...jsonSchema(
        z
          .strictObject({
            name: authoredNameSchema.optional(),
            description: authoredTextSchema(2_000).optional(),
          })
          .refine(
            (patch) =>
              patch.name !== undefined || patch.description !== undefined,
          ),
        'input',
      ),
      minProperties: 1,
    },
    TemplateArchive: jsonSchema(templateArchiveInputSchema, 'input'),
    MilestoneSummary: jsonSchema(milestoneSummarySchema),
    MilestoneRecord: jsonSchema(milestoneRecordSchema),
    MilestoneListResponse: jsonSchema(milestoneListResponseSchema),
    MilestoneCreate: jsonSchema(milestoneCreateInputSchema, 'input'),
    CalendarTaskEntry: jsonSchema(calendarTaskEntrySchema),
    CalendarMilestoneEntry: jsonSchema(calendarMilestoneEntrySchema),
    CalendarEntry: jsonSchema(calendarEntrySchema),
    CalendarListResponse: jsonSchema(calendarListResponseSchema),
    TimelineTaskEntry: jsonSchema(timelineTaskEntrySchema),
    TimelineMilestoneEntry: jsonSchema(timelineMilestoneEntrySchema),
    TimelineEntry: jsonSchema(timelineEntrySchema),
    TimelineListResponse: jsonSchema(timelineListResponseSchema),
    // The route owns the optimistic version through If-Match; the body carries
    // only the authored fields, and `target_date: null` clears a target.
    MilestonePatch: {
      ...jsonSchema(
        z
          .strictObject({
            name: milestoneNameSchema.optional(),
            description: milestoneDescriptionSchema.optional(),
            target_date: milestoneTargetDateSchema.nullable().optional(),
          })
          .refine(
            (patch) =>
              patch.name !== undefined ||
              patch.description !== undefined ||
              patch.target_date !== undefined,
          ),
        'input',
      ),
      minProperties: 1,
    },
    MilestoneArchive: jsonSchema(
      z.strictObject({ archived: z.boolean() }),
      'input',
    ),
    MilestoneMembership: jsonSchema(milestoneMembershipSchema),
    MilestoneMembershipWrite: jsonSchema(
      milestoneMembershipInputSchema,
      'input',
    ),
    TaskPlanning: jsonSchema(taskPlanningSchema),
    TaskPlanningPatch: jsonSchema(taskPlanningPatchSchema, 'input'),
    TaskManualBlockerWrite: jsonSchema(taskManualBlockerWriteSchema, 'input'),
    TaskQuestionCreate: jsonSchema(taskQuestionCreateSchema, 'input'),
    ProjectQuestionCreate: jsonSchema(projectQuestionCreateSchema, 'input'),
    QuestionAnswer: {
      ...jsonSchema(questionAnswerSchema, 'input'),
      anyOf: [
        {
          required: ['answer'],
          properties: { answer: { type: 'string', pattern: '\\S' } },
        },
        { required: ['choice'], properties: { choice: { type: 'integer' } } },
      ],
    },
    QuestionReason: jsonSchema(questionReasonSchema, 'input'),
    QuestionReassign: jsonSchema(questionReassignSchema, 'input'),
    TaskResult: jsonSchema(taskResultSchema, 'input'),
    TaskHandoff: {
      ...jsonSchema(taskHandoffSchema, 'input'),
      anyOf: [
        {
          required: ['note'],
          properties: { note: { type: 'string', pattern: '\\S' } },
        },
        { required: ['question'] },
        { required: ['receipt'] },
      ],
    },
    Question: jsonSchema(questionSchema),
    AnswerRevision: jsonSchema(answerRevisionSchema),
    QuestionHistory: jsonSchema(questionHistorySchema),
    HandoffReceipt: jsonSchema(handoffReceiptSchema),
    TaskProgress: jsonSchema(taskProgressSchema),
    TaskSubmission: jsonSchema(taskSubmissionSchema),
    TaskSubmissionCreate: jsonSchema(taskSubmissionCreateSchema, 'input'),
    TaskSubmissionListResponse: jsonSchema(taskSubmissionListResponseSchema),
    TaskEvidence: jsonSchema(taskEvidenceSchema),
    TaskEvidenceCreate: jsonSchema(taskEvidenceCreateSchema, 'input'),
    TaskEvidenceObservationCreate: jsonSchema(
      taskEvidenceObservationCreateSchema,
      'input',
    ),
    TaskEvidenceVerificationCreate: jsonSchema(
      taskEvidenceVerificationCreateSchema,
      'input',
    ),
    TaskEvidenceListResponse: jsonSchema(taskEvidenceListResponseSchema),
    TaskEvidenceContextPage: jsonSchema(taskEvidenceContextPageSchema),
    QuestionWriteResponse: jsonSchema(questionWriteResponseSchema),
    TaskProgressResponse: jsonSchema(taskProgressResponseSchema),
    TaskHandoffResponse: jsonSchema(taskHandoffResponseSchema),
    QuestionListResponse: jsonSchema(questionListResponseSchema),
    QuestionRecipientListResponse: jsonSchema(
      questionRecipientListResponseSchema,
    ),
    InboxPreviewResponse: jsonSchema(inboxPreviewResponseSchema),
    NotificationListResponse: jsonSchema(notificationListResponseSchema),
    NotificationReadResponse: jsonSchema(notificationReadResponseSchema),
    NotificationDeliveryListResponse: jsonSchema(
      notificationDeliveryListResponseSchema,
    ),
    NotificationDeliveryRetryResponse: jsonSchema(
      notificationDeliveryRetryResponseSchema,
    ),
    NotificationPreferencesResponse: jsonSchema(
      notificationPreferencesResponseSchema,
    ),
    NotificationPreferenceResponse: jsonSchema(
      notificationPreferenceResponseSchema,
    ),
    NotificationPreferencePatch: jsonSchema(
      notificationPreferencePatchSchema,
      'input',
    ),
    ReminderPreferencesResponse: jsonSchema(reminderPreferencesResponseSchema),
    ReminderPreferencesPatch: jsonSchema(
      reminderPreferencesPatchSchema,
      'input',
    ),
    AnswerListResponse: jsonSchema(answerListResponseSchema),
    QuestionHistoryResponse: jsonSchema(questionHistoryResponseSchema),
    TaskProgressListResponse: jsonSchema(taskProgressListResponseSchema),
    ReadyTaskResponse: jsonSchema(readyTaskResponseSchema),
    EmptyCommand: {
      type: 'object',
      maxProperties: 0,
      additionalProperties: false,
    },
    AgentSummary: jsonSchema(agentSummarySchema),
    AgentTokenMetadata: jsonSchema(agentTokenMetadataSchema),
    AgentGrantMetadata: jsonSchema(agentGrantMetadataSchema),
    AgentListResponse: jsonSchema(agentListResponseSchema),
    AgentResponse: jsonSchema(agentResponseSchema),
    AgentDetailResponse: jsonSchema(agentDetailResponseSchema),
    AgentCreate: jsonSchema(agentCreateSchema, 'input'),
    AgentTokenIssue: jsonSchema(agentTokenIssueSchema, 'input'),
    AgentTokenIssueResponse: jsonSchema(agentTokenIssueResponseSchema),
    AgentTokenRevokeResponse: jsonSchema(agentTokenRevokeResponseSchema),
    AgentGrant: jsonSchema(agentGrantSchema, 'input'),
    AgentGrantCapabilities: jsonSchema(agentGrantCapabilitiesSchema),
    AgentGrantCapabilitiesResponse: jsonSchema(
      agentGrantCapabilitiesResponseSchema,
    ),
    AgentGrantResponse: jsonSchema(agentGrantResponseSchema),
    AgentGrantRevokeResponse: jsonSchema(agentGrantRevokeResponseSchema),
    ProjectMember: jsonSchema(projectMemberSchema),
    AvailableWorkspaceHuman: jsonSchema(availableWorkspaceHumanSchema),
    ProjectMemberListResponse: jsonSchema(projectMemberListResponseSchema),
    ProjectMemberGrant: jsonSchema(projectMemberGrantSchema, 'input'),
    ProjectMemberRevokeResponse: jsonSchema(projectMemberRevokeResponseSchema),
    WebhookEndpoint: jsonSchema(webhookEndpointSchema),
    WebhookEndpointCreate: jsonSchema(webhookEndpointCreateSchema, 'input'),
    WebhookEndpointPatch: jsonSchema(webhookEndpointPatchSchema, 'input'),
    WebhookSecretResponse: jsonSchema(webhookSecretResponseSchema),
    WebhookListResponse: jsonSchema(webhookListResponseSchema),
    WebhookDeliveryListResponse: jsonSchema(webhookDeliveryListResponseSchema),
    WebhookDeliveryRetryResponse: jsonSchema(
      webhookDeliveryRetryResponseSchema,
    ),
    WebhookPingResponse: jsonSchema(webhookPingResponseSchema),
    AcceptInviteRequest: jsonSchema(acceptInviteRequestSchema, 'input'),
    AcceptInviteResponse: jsonSchema(acceptInviteResponseSchema),
    UserInvitationCreate: jsonSchema(userInvitationCreateSchema, 'input'),
    UserInvitation: jsonSchema(userInvitationSchema),
    UserInvitationIssueResponse: jsonSchema(userInvitationIssueResponseSchema),
    WorkspaceUser: jsonSchema(workspaceUserSchema),
    WorkspaceUserListResponse: jsonSchema(workspaceUserListResponseSchema),
    WorkspaceUserStateResponse: jsonSchema(workspaceUserStateResponseSchema),
    NotificationVerificationStart: jsonSchema(
      notificationVerificationStartSchema,
      'input',
    ),
    NotificationVerificationConfirm: jsonSchema(
      notificationVerificationConfirmSchema,
      'input',
    ),
    NotificationVerificationStartResponse: jsonSchema(
      notificationVerificationStartResponseSchema,
    ),
    ErrorEnvelope: jsonSchema(errorEnvelopeSchema),
    OpenApiDocument: {
      type: 'object',
      required: ['openapi', 'info', 'servers', 'paths', 'components'],
      properties: {
        openapi: { const: '3.1.0' },
        info: { type: 'object' },
        servers: { type: 'array', items: { type: 'object' } },
        paths: { type: 'object' },
        components: { type: 'object' },
      },
    },
  };
  // JSON Schema cannot encode post-trim login bounds or byte/codepoint refinements.
  const loginProperties = schemas.LoginRequest!.properties as Record<
    string,
    Json
  >;
  loginProperties.login = {
    type: 'string',
    description:
      'Trimmed and lowercased before validation; the result must contain 3..128 ASCII letters/digits or . _ @ + -.',
  };
  loginProperties.password = {
    type: 'string',
    format: 'password',
    writeOnly: true,
    minLength: 15,
    maxLength: 128,
    description:
      '15..128 Unicode code points, at most 512 UTF-8 bytes. Whitespace and Unicode normalization are preserved; malformed Unicode is rejected.',
    'x-max-utf8-bytes': 512,
  };
  for (const name of [
    'ProjectCreate',
    'ProjectPatch',
    'IdeaCreate',
    'IdeaPatch',
    'TaskCreate',
    'TaskPatch',
  ])
    schemas[name]!.description =
      'Strict authored fields only. Text preserves whitespace and Unicode; NUL/unpaired surrogates are rejected. Names/titles must contain non-whitespace text. Authored text limits count Unicode code points. Server-managed identity, lifecycle, claim, audit and version fields are rejected.';
  for (const name of [
    'ProjectCreate',
    'ProjectPatch',
    'Idea',
    'IdeaCreate',
    'IdeaPatch',
    'TaskCreate',
    'TaskPatch',
    'Task',
  ]) {
    const properties = schemas[name]!.properties as Record<string, Json>;
    for (const field of [
      'name',
      'title',
      'description',
      'objective',
      'working_rules',
      'acceptance_criteria',
    ]) {
      if (properties[field])
        properties[field]!.description =
          `At most ${field === 'name' || field === 'title' ? 200 : 20_000} Unicode code points, preserved without trimming or normalization; NUL and unpaired surrogates are rejected.`;
    }
  }
  schemas.TaskCreate!.description +=
    ' Supply parent_id and parent_version together to create a child under an existing task in the selected project. Omit both for a root task.';
  schemas.TaskMove!.description =
    'Use a destination parent UUID and its current version to attach or move a task. Use null and omit parent_version for the project root. Optionally supply an absolute position or relative placement before/after a live same-lifecycle sibling at its current version.';
  schemas.TaskDependencyWrite!.description =
    'Strict dependency command naming the prerequisite task and its current version. The path selects the dependent task; If-Match supplies its current version.';
  schemas.TaskDependencyListResponse!.description =
    'A page of scoped dependency edges. Each task projection represents the counterpart in the requested direction. An edge is satisfied only when its prerequisite is done and outside the trash.';
  schemas.TaskManualBlockerWrite!.description =
    'A nonblank reason of at most 1000 Unicode code points. Authored text is preserved exactly; NUL and unpaired surrogates are rejected.';
  schemas.TaskClaim!.description =
    'Strict empty object. An omitted request body is normalized to the same empty intent.';
  schemas.TaskRelease!.description =
    'Strict command requiring the caller’s current claim generation UUID.';
  schemas.TaskComplete!.description =
    'Strict mode union. Claimed completion requires a generation UUID. Human quick completion and grouping completion omit generation. Result defaults to the empty string and preserves authored text exactly, up to 20000 Unicode code points; NUL and unpaired surrogates are rejected.';
  schemas.TaskRecover!.description =
    'Strict action union. Release requires an active generation UUID. Start/complete require the expected generation UUID or explicit null for no active claim. Reason must contain non-whitespace text, at most 1000 Unicode code points. Complete result defaults to the empty string, at most 20000 Unicode code points. Authored text is preserved exactly; NUL and unpaired surrogates are rejected.';

  schemas.TaskQuestionCreate!.description =
    'Strict task-scoped planning question. Addressee must be an active authorised project writer or the human owner. Text is nonblank, at most 20000 Unicode code points; choices are at most 20 distinct nonblank strings of at most 200 code points. Blocking defaults false. No caller-supplied author, task/project, state, claim or generation fields.';
  schemas.ProjectQuestionCreate!.description =
    'Strict project-level question with no originating task. Blocking can only be false; task_id and managed fields are rejected. Authored text and choice limits match task questions.';
  schemas.QuestionAnswer!.description =
    'Explicit answer or append-only revision. Supply nonblank answer text (at most 20000 Unicode code points), a valid zero-based choice index from the question, or both. Empty text without a choice is rejected. The selected choice label is retained with the revision.';
  schemas.QuestionReason!.description =
    'A nonblank reason of at most 1000 Unicode code points, preserved in question history.';
  schemas.QuestionReassign!.description =
    'A different currently authorised addressee and a nonblank reason of at most 1000 Unicode code points. Reassignment preserves the question state and prior answers.';
  schemas.TaskResult!.description =
    'Current claim generation and nonblank result text of at most 20000 Unicode code points. Stores intermediate progress without completing or releasing the task.';
  schemas.TaskHandoff!.description =
    'Current generation and a nonblank note or a nested task question are required. Note defaults empty; release defaults true. Progress, optional question/blocker, inbox/channel obligations and requested release commit together with one task version increment, preserving assignment/in_progress. Authored text preserves whitespace/Unicode; NUL and unpaired surrogates are rejected.';
  schemas.Question!.description =
    'Current durable question, participant projections and full latest answer. Reopening retains the latest answer/revision but leaves state open. All answer revisions and question changes remain available through the bounded answers and history routes.';
  schemas.Task!.description =
    'Current task, active execution, completion, parent_id (null for root), live direct child_count and unfinished live direct open_child_count. A grouping completion has a null generation. Open blocking questions and unsatisfied prerequisites have independent counts. manual_blocker contains the active blocker and its attribution, or null. origin_idea_id is the server-managed source of a converted task. Historical cached task projections default missing counts to zero and missing parent/blocker/origin fields to null. They cannot authorise a new mutation.';
  schemas.Idea!.description =
    'A stored project idea with server-managed author and version. Conversion records the converter and conversion time and retains the original text. converted_task_id identifies the originating task even after task trash. Trash and conversion have separate, mutually exclusive attribution markers.';
  schemas.IdeaConvert!.description =
    'Strict conversion options. Priority defaults to normal and due_date defaults to null. An omitted request body normalizes to the same defaults. Task title and description come from the idea.';

  const cookie = [{ cookieAuth: [] }];
  const csrf = [parameter('CsrfToken')];
  const keyed = [parameter('IdempotencyKey'), ...csrf];
  const projectId = parameter('ProjectId');
  const savedViewId = parameter('SavedViewId');
  const ideaId = parameter('IdeaId');
  const taskId = parameter('TaskId');
  const generation = parameter('Generation');
  const decisionId = parameter('DecisionId');
  const seriesId = parameter('SeriesId');
  const templateId = parameter('TemplateId');
  const milestoneId = parameter('MilestoneId');
  const questionId = parameter('QuestionId');
  const notificationChannel = {
    name: 'channel',
    in: 'path',
    required: true,
    schema: jsonSchema(notificationChannelSchema),
  };
  const versioned = [parameter('IfMatch'), ...csrf];
  const etag = { ETag: versionHeader };
  const projectViewEtag = { ETag: projectViewVersionHeader };
  const lifecycleDescription = {
    pause:
      'Active to paused. Keeps existing claims. Planning, answering, saving progress, handing off and releasing remain available. Starting and completing work are blocked.',
    resume:
      'Paused to active. Work still requires current task versions and eligibility.',
    archive:
      'Active or paused to archived. Rejects with conflict_existing_claim while any active claim remains. Project content becomes read-only.',
    unarchive:
      'Archived to the explicitly chosen active or paused status. Closed claim generations remain closed.',
  };
  const creation = (name: string) =>
    response(
      name,
      'Created result, or the identical stored result on replay. Both return HTTP 201.',
      {
        ...etag,
        Location: { schema: { type: 'string', format: 'uri-reference' } },
        'Idempotency-Replayed': replayHeader,
      },
    );
  const command = response(
    'Task',
    'Updated task with its strong version, or the stored successful result on replay.',
    { ...etag, 'Idempotency-Replayed': replayHeader },
  );
  const execution = response(
    'Task',
    'Execution result with the incremented version, or the original historical result/version on replay.',
    { ...etag, 'Idempotency-Replayed': replayHeader },
  );
  const commandBody = {
    required: false,
    content: { 'application/json': { schema: ref('EmptyCommand') } },
  };
  const mutation = { 'x-csrf-required-for-cookie-auth': true };
  const idempotency =
    'Idempotency-Key is scoped to the authenticated caller and operation and retained for 24 hours. Reuse with a different normalized request conflicts. Versioned command intent includes the resource/project, expected version and parsed body. Replays recheck current credentials and resource access; they return the original result/version before current state, version or generation checks.';

  const comments = (kind: 'Task' | 'Question', selector: Json) => ({
    get: operation(
      `list${kind}Comments`,
      `List comments on a ${kind.toLowerCase()}`,
      {
        200: response(
          'CommentListResponse',
          'Scoped comment page ordered newest first.',
        ),
      },
      {
        parameters: [selector, ...queryParameters(commentListQuerySchema)],
        description:
          'Project read access required. Comment history remains readable in archived projects and on trashed tasks.',
      },
    ),
    post: operation(
      `create${kind}Comment`,
      `Add a comment to a ${kind.toLowerCase()}`,
      {
        201: response(
          'Comment',
          'Stored comment, or the original historical comment on replay.',
          { 'Idempotency-Replayed': replayHeader },
        ),
      },
      {
        parameters: [selector, ...keyed],
        requestBody: jsonBody('CommentCreate'),
        ...mutation,
        description: `${idempotency} A new comment requires project write access and a live target in an active or paused project. Writer attribution comes from authentication. No If-Match or execution generation is required. The comment leaves target versions, claims and question state intact. Body limit: 262144 bytes.`,
      },
      true,
      true,
    ),
  });

  const questionWrite = response(
    'QuestionWriteResponse',
    'Current question plus its updated originating task, or the historical recorded envelope on replay. ETag is the question version.',
    { ...etag, 'Idempotency-Replayed': replayHeader },
  );
  const questionAction = (
    operationId: string,
    summary: string,
    schema: string,
    description: string,
  ) =>
    operation(
      operationId,
      summary,
      { 200: questionWrite },
      {
        parameters: [questionId, parameter('IfMatch'), ...keyed],
        requestBody: jsonBody(schema),
        ...mutation,
        description: `${idempotency} Write ACL and current question version required. ${description}`,
      },
      true,
      true,
    );

  const decisionWrite = response(
    'DecisionWriteResponse',
    'Current decision with its strong version, or the stored successful result on replay.',
    { ...etag, 'Idempotency-Replayed': replayHeader },
  );
  const decisionCommand = (
    operationId: string,
    summary: string,
    description: string,
  ) =>
    operation(
      operationId,
      summary,
      { 200: decisionWrite },
      {
        parameters: [projectId, decisionId, parameter('IfMatch'), ...keyed],
        requestBody: jsonBody('DecisionReason'),
        ...mutation,
        description: `${idempotency} ${description}`,
      },
      true,
      true,
    );

  const seriesWrite = response(
    'RecurrenceSeries',
    'Current recurring series with its strong version, or the stored successful result on replay.',
    { ...etag, 'Idempotency-Replayed': replayHeader },
  );
  const seriesCommand = (
    operationId: string,
    summary: string,
    description: string,
  ) =>
    operation(
      operationId,
      summary,
      { 200: seriesWrite },
      {
        parameters: [projectId, seriesId, parameter('IfMatch'), ...keyed],
        ...mutation,
        description: `${idempotency} ${description}`,
      },
      true,
      false,
    );

  return {
    openapi: '3.1.0',
    info: {
      title: 'ArkeBraid JSON API',
      version: '0.0.0',
      description: `Implemented surface under /api/v1. Ordinary task and question comments and project activity are scoped to current access. Trashed ideas and tasks have explicit restore commands. Every GET also supports an automatic HEAD with the same access checks and no response body. HEAD operations are omitted here. Browser sessions require X-CSRF-Token for mutations; bearer tokens do not. An Authorization header always takes precedence and never falls back to a cookie. Declared collection queries and authored JSON bodies reject unknown fields. Leaf execution includes claim/release/complete/recover, current-generation results and atomic question/handoff/release. Project-scoped hierarchy supports child creation, moves, claim-free grouping completion, cancellation and reopening. Project-scoped dependencies and attributed manual blockers participate in the same project transaction as execution. Unsatisfied prerequisites, active manual blockers and open blocking questions gate ready selection, claims and completion. Project ideas support explicit, single-task conversion with source attribution. Durable task/project questions have explicit answers, revision history and withdraw/reopen/reassign actions. The human inbox stores question events and direct assignments, with an explicit opt-in projection for the two human task-review events. Current per-channel preferences and verified bindings govern independent email/Telegram obligations stored in the same transaction. Listing never marks items read. The human owner can explicitly mark an inbox record read. Delivery is a later package. The global IP limit is 300/minute; login is ${AUTH_LIMITS.loginIpMax}/minute per client IP (IPv6 grouped by /64), CSRF setup is ${AUTH_LIMITS.csrfMax}/minute per IP, and agent reads/writes are ${AUTH_LIMITS.agentTokenMax}/minute per token. Health endpoints and static build assets are documented separately.`,
    },
    servers: [{ url: config.origin }],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    components: {
      schemas,
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Separately named, expiring, revocable agent credential. Project access remains explicit.',
        },
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: sessionCookieName(config),
          description:
            'Signed server-side session cookie; Secure in production, HttpOnly, SameSite=Lax and Path=/. Obtain an anonymous session and CSRF token before login. Anonymous sessions last at most 10 minutes; authenticated sessions at most 12 hours from creation.',
        },
      },
      parameters: {
        ProjectId: {
          name: 'project_id',
          in: 'path',
          required: true,
          schema: jsonSchema(taskIdSchema),
          description:
            'Selector only; foreign/inaccessible identifiers are indistinguishable from missing records.',
        },
        TaskId: {
          name: 'task_id',
          in: 'path',
          required: true,
          schema: jsonSchema(taskIdSchema),
        },
        Generation: {
          name: 'generation',
          in: 'path',
          required: true,
          schema: jsonSchema(z.uuid()),
          description:
            'Selector only; a generation that is not a claim of this task is indistinguishable from a missing record.',
        },
        DecisionId: {
          name: 'decision_id',
          in: 'path',
          required: true,
          schema: jsonSchema(decisionIdSchema),
          description:
            'Selector only; foreign or inaccessible decisions are indistinguishable from missing records.',
        },
        SeriesId: {
          name: 'series_id',
          in: 'path',
          required: true,
          schema: jsonSchema(taskIdSchema),
          description:
            'Selector only; foreign or inaccessible series are indistinguishable from missing records.',
        },
        TemplateId: {
          name: 'template_id',
          in: 'path',
          required: true,
          schema: jsonSchema(z.uuid()),
          description:
            'Selector only; foreign or inaccessible templates are indistinguishable from missing records.',
        },
        MilestoneId: {
          name: 'milestone_id',
          in: 'path',
          required: true,
          schema: jsonSchema(z.uuid()),
          description:
            'Selector only; foreign or inaccessible milestones are indistinguishable from missing records.',
        },
        IdeaId: {
          name: 'idea_id',
          in: 'path',
          required: true,
          schema: jsonSchema(ideaIdSchema),
          description:
            'Selector only. Current access is checked against the stored project of the idea.',
        },
        LabelId: {
          name: 'label_id',
          in: 'path',
          required: true,
          schema: jsonSchema(labelIdSchema),
          description:
            'Selector only; foreign or inaccessible labels are indistinguishable from missing records.',
        },
        LinkId: {
          name: 'link_id',
          in: 'path',
          required: true,
          schema: jsonSchema(taskExternalLinkIdSchema),
        },
        ReferenceId: {
          name: 'reference_id',
          in: 'path',
          required: true,
          schema: jsonSchema(artifactReferenceIdSchema),
          description:
            'Selector only; foreign or inaccessible references are indistinguishable from missing records.',
        },
        QuestionId: {
          name: 'question_id',
          in: 'path',
          required: true,
          schema: jsonSchema(questionIdSchema),
          description:
            'Selector only; current project rights are checked for the stored question.',
        },
        SavedViewId: {
          name: 'view_id',
          in: 'path',
          required: true,
          schema: jsonSchema(taskIdSchema),
          description:
            'Selector only; foreign or inaccessible views are indistinguishable from missing records.',
        },
        AgentId: {
          name: 'agent_id',
          in: 'path',
          required: true,
          schema: jsonSchema(agentIdSchema),
          description:
            'Selector only; foreign or missing agents are indistinguishable from missing records.',
        },
        AgentTokenId: {
          name: 'token_id',
          in: 'path',
          required: true,
          schema: jsonSchema(agentTokenIdSchema),
          description:
            'Selector only; foreign, missing or already revoked tokens are indistinguishable.',
        },
        WebhookId: {
          name: 'webhook_id',
          in: 'path',
          required: true,
          schema: jsonSchema(webhookIdSchema),
        },
        WebhookDeliveryId: {
          name: 'delivery_id',
          in: 'path',
          required: true,
          schema: jsonSchema(webhookIdSchema),
        },
        PrincipalId: {
          name: 'principal_id',
          in: 'path',
          required: true,
          description: 'The workspace human member UUID.',
          schema: jsonSchema(z.uuid()),
        },
        InvitationId: {
          name: 'invitation_id',
          in: 'path',
          required: true,
          description: 'The invitation UUID.',
          schema: jsonSchema(z.uuid()),
        },
        IfMatch: {
          name: 'If-Match',
          in: 'header',
          required: true,
          schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' },
          description:
            'One strong quoted positive decimal version, at most 2147483647. Missing, weak, wildcard, malformed, multi-valued or stale preconditions return 409 conflict_stale_version.',
        },
        ProjectViewIfMatch: {
          ...projectViewVersionHeader,
          name: 'If-Match',
          in: 'header',
          required: true,
          description:
            'One strong quoted decimal version, at most 2147483647. Version "0" creates the caller’s first saved project preferences. Missing, weak, wildcard, malformed, multi-valued or stale preconditions return 409 conflict_stale_version.',
        },
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: jsonSchema(idempotencyKeySchema, 'input'),
          description:
            '8..128 ASCII letters/digits or . _ : -. Required for project/task/question/idea creation, idea conversion, trash, restore and all execution, question and progress commands. Retained for 24 hours. Different input under the same caller/operation/key returns 409 idempotency_conflict.',
        },
        CsrfToken: {
          name: 'X-CSRF-Token',
          in: 'header',
          required: false,
          schema: { type: 'string', minLength: 1 },
          description:
            'Required for cookie-authenticated mutations, including login/logout. Obtain from GET /auth/csrf or successful login. Bearer-authenticated mutations are exempt.',
          'x-required-for-cookie-auth': true,
        },
      },
    },
    paths: {
      '/api/v1/auth/csrf': {
        get: operation(
          'getCsrf',
          'Obtain session-bound CSRF protection',
          {
            200: response(
              'CsrfResponse',
              'Anonymous/current session CSRF token; may set the session cookie.',
            ),
          },
          {
            security: [],
            description:
              'Does not authenticate an owner. Public registration is disabled.',
          },
        ),
      },
      '/api/v1/auth/login': {
        post: operation(
          'login',
          'Sign in to the existing owner account',
          {
            200: response(
              'LoginResponse',
              'Owner identity and a fresh CSRF token; the public session generation rotates.',
            ),
          },
          {
            security: cookie,
            parameters: [{ ...createCsrfParameter(), required: true }],
            requestBody: jsonBody('LoginRequest'),
            ...mutation,
            description:
              'Cookie/CSRF only; Authorization is rejected. Login and its audit event commit atomically. Body limit: 4096 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/accept-invite': {
        post: operation(
          'acceptInvite',
          'Accept a workspace invitation and create the human account',
          {
            201: response(
              'AcceptInviteResponse',
              'Invitation accepted; the new human principal is authenticated.',
            ),
          },
          {
            security: [],
            parameters: [{ ...createCsrfParameter(), required: true }],
            requestBody: jsonBody('AcceptInviteRequest'),
            ...mutation,
            description:
              'Public invite acceptance. Cookie/CSRF protection only; Authorization is rejected. The one-time invite token is consumed atomically with the new principal and its audit record. Body limit: 4096 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/logout': {
        post: operation(
          'logout',
          'Revoke the authenticated browser session',
          {
            204: {
              description:
                'Session revoked atomically with its audit record; the browser cookie is cleared.',
            },
          },
          {
            security: cookie,
            parameters: [{ ...createCsrfParameter(), required: true }],
            ...mutation,
            description:
              'Cookie/CSRF only; Authorization is rejected. Revocation prevents stale request saves from restoring the session.',
          },
        ),
      },
      '/api/v1/auth/mfa': {
        get: operation(
          'getMfaStatus',
          'Read the current MFA and OIDC link status',
          {
            200: response(
              'MfaStatusResponse',
              'Current MFA enrollment, recovery code count and OIDC link status.',
            ),
          },
          {
            security: cookie,
            description:
              'Requires a live human owner session. Agent principals and project-domain access are forbidden.',
          },
        ),
      },
      '/api/v1/auth/mfa/enroll': {
        post: operation(
          'enrollMfa',
          'Start TOTP enrollment for the owner account',
          {
            200: response(
              'MfaEnrollResponse',
              'New TOTP secret and otpauth URI; a valid code is required to confirm.',
            ),
          },
          {
            security: cookie,
            parameters: [...csrf],
            ...mutation,
            description:
              'Requires a live human owner session. Enrollment stays pending until confirmed with a valid code; enrolling again replaces the pending secret.',
          },
          true,
        ),
      },
      '/api/v1/auth/mfa/confirm': {
        post: operation(
          'confirmMfaEnrollment',
          'Confirm TOTP enrollment and issue recovery codes',
          {
            200: response(
              'MfaConfirmResponse',
              'MFA enabled; the recovery codes are disclosed once.',
            ),
          },
          {
            security: cookie,
            parameters: [...csrf],
            requestBody: jsonBody('MfaCodeRequest'),
            ...mutation,
            description:
              'Requires a live human owner session and a pending enrollment. Recovery codes are returned once and never stored in readable form. Body limit: 1024 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/mfa/disable': {
        post: operation(
          'disableMfa',
          'Disable MFA for the owner account',
          {
            200: response(
              'MfaDisableResponse',
              'MFA disabled; recovery codes are revoked.',
            ),
          },
          {
            security: cookie,
            parameters: [...csrf],
            requestBody: jsonBody('MfaCodeRequest'),
            ...mutation,
            description:
              'Requires a live human owner session and a valid current TOTP or recovery code. Body limit: 1024 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/mfa/verify': {
        post: operation(
          'verifyMfa',
          'Complete sign-in with a TOTP or recovery code',
          {
            200: response(
              'LoginSuccessResponse',
              'Owner identity and a fresh CSRF token; the public session generation rotates.',
            ),
          },
          {
            security: [],
            parameters: [{ ...createCsrfParameter(), required: true }],
            requestBody: jsonBody('MfaCodeRequest'),
            ...mutation,
            description:
              'Public MFA challenge completion. Cookie/CSRF protection only; Authorization is rejected. The pending challenge is bound to the anonymous session and expires. Body limit: 1024 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/oidc/config': {
        get: operation(
          'getOidcConfig',
          'Read whether OIDC sign-in is available',
          {
            200: response(
              'OidcConfigResponse',
              'Whether OIDC sign-in is configured for this deployment.',
            ),
          },
          {
            security: [],
            description:
              'Public deployment capability flag; no account or identity disclosure.',
          },
        ),
      },
      '/api/v1/auth/oidc/start': {
        post: operation(
          'startOidc',
          'Start the OIDC authorization code flow',
          {
            200: response(
              'OidcStartResponse',
              'Provider authorization URL; the pending state is bound to the session.',
            ),
          },
          {
            security: [],
            parameters: [{ ...createCsrfParameter(), required: true }],
            ...mutation,
            description:
              'Public OIDC start. Cookie/CSRF protection only; Authorization is rejected. The pending state is single-use and expires.',
          },
        ),
      },
      '/api/v1/auth/oidc/callback': {
        post: operation(
          'completeOidc',
          'Complete OIDC sign-in with the provider code',
          {
            200: response(
              'LoginResponse',
              'Owner identity and a fresh CSRF token, or an MFA challenge.',
            ),
          },
          {
            security: [],
            parameters: [{ ...createCsrfParameter(), required: true }],
            requestBody: jsonBody('OidcCallbackRequest'),
            ...mutation,
            description:
              'Public OIDC callback. Cookie/CSRF protection only; Authorization is rejected. A pending MFA challenge returns the login challenge response. Body limit: 4096 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/auth/oidc/unlink': {
        post: operation(
          'unlinkOidc',
          'Unlink the OIDC identity from the owner account',
          {
            200: response(
              'OidcUnlinkResponse',
              'OIDC identity unlinked; password sign-in remains available.',
            ),
          },
          {
            security: cookie,
            parameters: [...csrf],
            ...mutation,
            description:
              'Requires a live human owner session. Unlinking preserves the local password credential.',
          },
        ),
      },
      '/api/v1/me': {
        get: operation(
          'getIdentity',
          'Read the current authenticated identity',
          {
            200: response('IdentityResponse', 'Public authenticated identity.'),
          },
        ),
      },
      '/api/v1/users': {
        get: operation(
          'listWorkspaceUsers',
          'List the human owner workspace users and pending invitations',
          {
            200: response(
              'WorkspaceUserListResponse',
              'Workspace members and invitations visible to the owner.',
            ),
          },
          {
            security: cookie,
            description:
              'Requires a live human owner session. Agent principals and project-domain access are forbidden.',
          },
        ),
      },
      '/api/v1/users/invitations': {
        post: operation(
          'issueUserInvitation',
          'Invite a human to the workspace or a project',
          {
            201: response(
              'UserInvitationIssueResponse',
              'Issued invitation and its one-time invite token.',
            ),
          },
          {
            security: cookie,
            parameters: [...csrf],
            requestBody: jsonBody('UserInvitationCreate'),
            ...mutation,
            description:
              'Workspace owner session required. Issues a one-time invitation token; client must not retry on ambiguous delivery.',
          },
          false,
          true,
        ),
      },
      '/api/v1/users/invitations/{invitation_id}/revoke': {
        post: operation(
          'revokeUserInvitation',
          'Revoke a pending workspace invitation',
          { 200: response('UserInvitation', 'Revoked invitation.') },
          {
            security: cookie,
            parameters: [parameter('InvitationId'), ...csrf],
            ...mutation,
            description:
              'Requires a live human owner session. Revocation preserves the invitation history.',
          },
          true,
        ),
      },
      '/api/v1/users/{principal_id}/disable': {
        post: operation(
          'disableWorkspaceUser',
          'Disable a workspace human member',
          {
            200: response(
              'WorkspaceUserStateResponse',
              'Updated member status.',
            ),
          },
          {
            security: cookie,
            parameters: [parameter('PrincipalId'), ...csrf],
            ...mutation,
            description:
              'Requires a live human owner session. Disabling revokes the member’s active sessions and preserves audit history.',
          },
        ),
      },
      '/api/v1/agents': {
        get: operation(
          'listAgents',
          'List agent principals in the owner workspace',
          {
            200: response(
              'AgentListResponse',
              'Agents visible to the owner, with the canonical API origin.',
            ),
          },
          {
            security: cookie,
            description:
              'Requires a live human owner session. API-token callers are forbidden; project-domain access does not grant agent administration.',
          },
        ),
        post: operation(
          'createAgent',
          'Create an agent principal without issuing a token',
          {
            200: response('AgentResponse', 'The created agent principal.'),
          },
          {
            security: cookie,
            parameters: [{ ...createCsrfParameter(), required: true }],
            requestBody: jsonBody('AgentCreate'),
            ...mutation,
            description:
              'Creates the principal only. Issue a token separately so the raw value is disclosed once. Body limit: 1024 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/agents/{agent_id}': {
        get: operation(
          'getAgent',
          'Read one agent with token metadata and project grants',
          {
            200: response(
              'AgentDetailResponse',
              'Agent summary, token metadata (never raw values) and project grants.',
            ),
          },
          {
            security: cookie,
            parameters: [parameter('AgentId')],
            description:
              'Requires a live human owner session. Token metadata excludes secret values.',
          },
        ),
      },
      '/api/v1/agents/{agent_id}/tokens': {
        post: operation(
          'issueAgentToken',
          'Issue one agent token and disclose its raw value once',
          {
            200: response(
              'AgentTokenIssueResponse',
              'Token metadata, the raw value for one-time disclosure, and the canonical API origin. The raw value is never stored, logged or retrievable again.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('AgentId'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('AgentTokenIssue'),
            ...mutation,
            description:
              'Requires a live human owner session. The response is no-store; the client must not retry the mutation because a retry would issue a second token. Ambiguous delivery is resolved by reloading token metadata and revoking the unwanted token. Body limit: 1024 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/agents/{agent_id}/tokens/{token_id}/revoke': {
        post: operation(
          'revokeAgentToken',
          'Revoke an agent token immediately',
          {
            200: response(
              'AgentTokenRevokeResponse',
              'Revocation result; revoked is false when the token was already revoked.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('AgentId'),
              parameter('AgentTokenId'),
              { ...createCsrfParameter(), required: true },
            ],
            ...mutation,
            description:
              'Requires a live human owner session. Revocation is immediate for subsequent requests.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/grants/{agent_id}': {
        get: operation(
          'getProjectGrant',
          'Read one agent’s project grant including its stored capability preset',
          {
            200: response(
              'AgentGrantCapabilitiesResponse',
              'The stored grant with its preset (null is legacy) and the capability set currently reachable. A read-level grant leaves a stored preset dormant, so only read is listed.',
            ),
          },
          {
            security: cookie,
            parameters: [parameter('ProjectId'), parameter('AgentId')],
            description:
              'Requires a live human owner session. Distinguishes a missing grant (not_found) from an existing one without guessing.',
          },
        ),
        put: operation(
          'setProjectGrant',
          'Grant an agent explicit project read/write/pull access',
          {
            200: response(
              'AgentGrantResponse',
              'The stored grant; changed is false when the identical grant already existed.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('ProjectId'),
              parameter('AgentId'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('AgentGrant'),
            ...mutation,
            description:
              'Requires a live human owner session. Pull access requires write. New agents start with no project access.',
          },
          true,
          true,
        ),
        delete: operation(
          'revokeProjectGrant',
          'Revoke an agent’s project access',
          {
            200: response(
              'AgentGrantRevokeResponse',
              'Revocation result; revoked is false when no grant existed.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('ProjectId'),
              parameter('AgentId'),
              { ...createCsrfParameter(), required: true },
            ],
            ...mutation,
            description:
              'Requires a live human owner session. Removal is immediate for subsequent requests.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/members': {
        get: operation(
          'listProjectMembers',
          'List human members granted access to a project',
          {
            200: response(
              'ProjectMemberListResponse',
              'Human members and available workspace humans for this project.',
            ),
          },
          {
            security: cookie,
            parameters: [parameter('ProjectId')],
            description:
              'Requires a live human project maintainer or workspace owner session.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/members/{principal_id}': {
        put: operation(
          'setProjectMemberRole',
          'Grant or update a human member’s project role',
          {
            200: response(
              'ProjectMember',
              'The updated project membership role.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('ProjectId'),
              parameter('PrincipalId'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('ProjectMemberGrant'),
            ...mutation,
            description:
              'Requires a live human project maintainer or workspace owner session. Agents are managed via /grants/{agent_id}.',
          },
          false,
          true,
        ),
        delete: operation(
          'removeProjectMember',
          'Revoke a human member’s access to a project',
          {
            200: response(
              'ProjectMemberRevokeResponse',
              'Revocation result; revoked is false when no grant existed.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('ProjectId'),
              parameter('PrincipalId'),
              { ...createCsrfParameter(), required: true },
            ],
            ...mutation,
            description:
              'Requires a live human project maintainer or workspace owner session.',
          },
        ),
      },
      '/api/v1/preferences': {
        get: operation(
          'getPreferences',
          'Read only the authenticated actor’s preferences',
          {
            200: response(
              'PreferencesResponse',
              'Saved preferences with an honest legacy timezone fallback flag.',
              etag,
            ),
          },
          {
            description:
              'No selectors or query fields. Unsupported legacy timezones are presented as UTC without rewriting storage.',
          },
        ),
        patch: operation(
          'updatePreferences',
          'Update the authenticated actor’s preferences',
          {
            200: response(
              'PreferencesResponse',
              'Updated preferences and incremented version.',
              etag,
            ),
          },
          {
            parameters: versioned,
            requestBody: jsonBody('PreferencesPatch'),
            ...mutation,
            description:
              'No client identity selectors. Locale/theme changes preserve a legacy raw timezone unless timezone is explicitly supplied. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/notifications': {
        get: operation(
          'listNotifications',
          'List the human owner’s private workspace inbox',
          { 200: response('NotificationListResponse', 'Visible inbox page.') },
          {
            security: cookie,
            parameters: queryParameters(notificationInboxHttpQuerySchema),
            description:
              'Current owner session only. Filtering precedes pagination. GET and HEAD leave read state unchanged.',
          },
        ),
      },
      '/api/v1/notifications/{notification_id}/read': {
        put: operation(
          'markNotificationRead',
          'Mark one notification read for the current human owner',
          {
            200: response(
              'NotificationReadResponse',
              'Inbox record with its first read timestamp.',
            ),
          },
          {
            security: cookie,
            parameters: [
              {
                name: 'notification_id',
                in: 'path',
                required: true,
                schema: jsonSchema(notificationIdSchema),
              },
              { ...createCsrfParameter(), required: true },
              ...queryParameters(notificationReadHttpQuerySchema),
            ],
            ...mutation,
            description:
              'Accepts no body. Repeating the command preserves the first read timestamp. A review event is reachable and returned only through the explicit `review=true` selector, so an unchanged legacy parser never receives one. A read marker does not answer a question or alter external delivery.',
          },
        ),
      },
      '/api/v1/notification-preferences': {
        get: operation(
          'getNotificationPreferences',
          'Read the human owner’s independent channel preferences',
          {
            200: response(
              'NotificationPreferencesResponse',
              'Channel choices and verification status.',
            ),
          },
          {
            security: cookie,
            description:
              'An absent channel returns enabled=false, verified=false and version zero. Destination values and binding IDs stay private.',
          },
        ),
      },
      '/api/v1/notification-preferences/{channel}': {
        patch: operation(
          'updateNotificationPreference',
          'Set the human owner’s preference for one notification channel',
          {
            200: response(
              'NotificationPreferenceResponse',
              'Saved channel with incremented version.',
              projectViewEtag,
            ),
          },
          {
            security: cookie,
            parameters: [
              {
                name: 'channel',
                in: 'path',
                required: true,
                schema: jsonSchema(notificationChannelSchema),
              },
              {
                ...projectViewVersionHeader,
                name: 'If-Match',
                in: 'header',
                required: true,
                description:
                  'Single strong quoted version up to 2147483647. Use "0" before the channel has a saved setting.',
              },
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('NotificationPreferencePatch'),
            ...mutation,
            description:
              'Only the enabled choice is writable. Separate verified destination attestation is required before jobs are created. The other channel is unaffected.',
          },
          true,
          true,
        ),
      },
      '/api/v1/notification-preferences/{channel}/binding': {
        delete: operation(
          'deleteNotificationBinding',
          'Remove the verified destination binding for one notification channel',
          {
            200: response(
              'NotificationPreferenceResponse',
              'Channel preference with the binding removed and version incremented.',
              projectViewEtag,
            ),
          },
          {
            security: cookie,
            parameters: [notificationChannel, ...csrf],
            ...mutation,
            description:
              'Requires a live human owner session. Removing the binding leaves the channel disabled and unverified.',
          },
          true,
        ),
      },
      '/api/v1/notification-preferences/{channel}/verify': {
        post: operation(
          'startNotificationVerification',
          'Start destination verification for one notification channel',
          {
            200: response(
              'NotificationVerificationStartResponse',
              'Verification expiry for the supplied destination.',
            ),
          },
          {
            security: cookie,
            parameters: [notificationChannel, ...csrf],
            requestBody: jsonBody('NotificationVerificationStart'),
            ...mutation,
            description:
              'Requires a live human owner session. Sends a one-time code to the destination; the code is never returned. Body limit: 1024 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/notification-preferences/{channel}/verify/confirm': {
        post: operation(
          'confirmNotificationVerification',
          'Confirm destination verification for one notification channel',
          {
            200: response(
              'NotificationPreferenceResponse',
              'Verified channel with incremented version.',
              projectViewEtag,
            ),
          },
          {
            security: cookie,
            parameters: [notificationChannel, ...csrf],
            requestBody: jsonBody('NotificationVerificationConfirm'),
            ...mutation,
            description:
              'Requires a live human owner session. A valid code marks the channel verified atomically with its preference version. Body limit: 1024 bytes.',
          },
          false,
          true,
        ),
      },
      '/api/v1/reminder-preferences': {
        get: operation(
          'getReminderPreferences',
          'Read the current human’s reminder opt-in',
          {
            200: response(
              'ReminderPreferencesResponse',
              'Per-category reminder choices and version.',
            ),
          },
          {
            security: cookie,
            description:
              'Human session only. An absent row returns all false and version zero. The inbox reminder projection is not enabled by this read.',
          },
        ),
        patch: operation(
          'updateReminderPreferences',
          'Set the current human’s reminder opt-in',
          {
            200: response(
              'ReminderPreferencesResponse',
              'Saved categories with incremented version.',
              projectViewEtag,
            ),
          },
          {
            security: cookie,
            parameters: [
              {
                ...projectViewVersionHeader,
                name: 'If-Match',
                in: 'header',
                required: true,
                description:
                  'One strong quoted decimal version, at most 2147483647. Version "0" creates the caller’s first saved reminder preferences. Missing, weak, wildcard, malformed, multi-valued or stale preconditions return 409 conflict_stale_version.',
              },
              parameter('CsrfToken'),
            ],
            requestBody: jsonBody('ReminderPreferencesPatch'),
            ...mutation,
            description:
              'Human session only. Only the four boolean categories are writable; an omitted category keeps its previous value. The first save uses If-Match "0" and creates version one. No audit payload is created; only an opted-in verified channel queues a system-attributed delivery.',
          },
          true,
          true,
        ),
      },
      '/api/v1/notification-deliveries': {
        get: operation(
          'listNotificationDeliveries',
          'List the human owner’s notification delivery attempts',
          {
            200: response(
              'NotificationDeliveryListResponse',
              'Delivery state without destination or provider content.',
            ),
          },
          {
            security: cookie,
            parameters: queryParameters(
              notificationDeliveryListQuerySchema,
              '100',
            ),
            description:
              'Terminal failures and dead-letter jobs remain visible. Destination values, binding IDs and message bodies are never exposed.',
          },
        ),
      },
      '/api/v1/notification-deliveries/{delivery_id}/retry': {
        post: operation(
          'retryNotificationDelivery',
          'Manually retry one terminal delivery with its captured binding',
          {
            200: response(
              'NotificationDeliveryRetryResponse',
              'Revived pending delivery with attempts reset.',
            ),
          },
          {
            security: cookie,
            parameters: [
              {
                name: 'delivery_id',
                in: 'path',
                required: true,
                schema: jsonSchema(notificationIdSchema),
              },
              { ...createCsrfParameter(), required: true },
            ],
            ...mutation,
            description:
              'Only failed or dead-letter deliveries are eligible, and only when the exact verified binding captured for the job is still current. The stored locale and template version are preserved; a destination change is never silently followed.',
          },
          true,
        ),
      },
      '/api/v1/webhooks': {
        get: operation(
          'listWebhooks',
          'List workspace outgoing webhook endpoints',
          {
            200: response(
              'WebhookListResponse',
              'Configured webhook endpoints without secret ciphertexts.',
            ),
          },
          {
            security: cookie,
            parameters: [
              {
                name: 'project_id',
                in: 'query',
                required: false,
                schema: jsonSchema(taskIdSchema),
              },
            ],
            description:
              'Workspace owner session required. Secret ciphertexts are never returned.',
          },
        ),
        post: operation(
          'createWebhook',
          'Create an outgoing webhook endpoint and return its signing secret once',
          { 201: creation('WebhookSecretResponse') },
          {
            security: cookie,
            parameters: [
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('WebhookEndpointCreate'),
            ...mutation,
            description: `${idempotency} Workspace owner session required. Returns the generated signing secret once. Fails closed with 503 webhook_not_configured when WEBHOOK_SECRET_KEY is not set. Body limit: 16384 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/webhooks/{webhook_id}': {
        patch: operation(
          'updateWebhook',
          'Update webhook destination, events or enabled status',
          {
            200: response('WebhookEndpoint', 'Updated webhook endpoint.', etag),
          },
          {
            security: cookie,
            parameters: [
              parameter('WebhookId'),
              parameter('IfMatch'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('WebhookEndpointPatch'),
            ...mutation,
            description:
              'Workspace owner session and current webhook version required. Enabling fails closed with 503 webhook_not_configured when WEBHOOK_SECRET_KEY is not set. Body limit: 16384 bytes.',
          },
          true,
          true,
        ),
        delete: operation(
          'deleteWebhook',
          'Delete an outgoing webhook endpoint and its deliveries',
          {
            200: response(
              'WebhookEndpoint',
              'Deleted webhook endpoint, or the stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('WebhookId'),
              parameter('IfMatch'),
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Workspace owner session and current webhook version required. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/webhooks/{webhook_id}/rotate-secret': {
        post: operation(
          'rotateWebhookSecret',
          'Rotate a webhook signing secret with a 24-hour dual-signing window',
          {
            200: response(
              'WebhookSecretResponse',
              'New signing secret returned once.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('WebhookId'),
              parameter('IfMatch'),
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Workspace owner session and current webhook version required. Fails closed with 503 webhook_not_configured when WEBHOOK_SECRET_KEY is not set. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/webhooks/{webhook_id}/ping': {
        post: operation(
          'pingWebhook',
          'Queue a synthetic ping delivery to a webhook endpoint',
          {
            200: response('WebhookPingResponse', 'Queued ping delivery.', {
              'Idempotency-Replayed': replayHeader,
            }),
          },
          {
            security: cookie,
            parameters: [
              parameter('WebhookId'),
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Workspace owner session required. Fails closed with 503 webhook_not_configured when WEBHOOK_SECRET_KEY is not set. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/webhook-deliveries': {
        get: operation(
          'listWebhookDeliveries',
          'List outgoing webhook delivery attempts and states',
          {
            200: response(
              'WebhookDeliveryListResponse',
              'Webhook delivery ledger.',
            ),
          },
          {
            security: cookie,
            parameters: queryParameters(webhookDeliveryListQuerySchema),
            description:
              'Workspace owner session required. Signing secrets and full payloads are never exposed here.',
          },
        ),
      },
      '/api/v1/webhook-deliveries/{delivery_id}/retry': {
        post: operation(
          'retryWebhookDelivery',
          'Manually requeue a failed or dead-letter webhook delivery',
          {
            200: response(
              'WebhookDeliveryRetryResponse',
              'Requeued pending webhook delivery.',
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('WebhookDeliveryId'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: commandBody,
            ...mutation,
            description:
              'Workspace owner session required. Only failed or dead-letter deliveries on an enabled endpoint can be retried. Fails closed with 503 webhook_not_configured when WEBHOOK_SECRET_KEY is not set. Body must be absent or a strict empty object. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects': {
        get: operation(
          'listProjects',
          'List projects filtered by workspace and access before pagination',
          { 200: response('ProjectListResponse', 'Accessible project page.') },
          { parameters: queryParameters(projectListQuerySchema) },
        ),
        post: operation(
          'createProject',
          'Create a project as the active owner',
          { 201: creation('Project') },
          {
            parameters: keyed,
            requestBody: jsonBody('ProjectCreate'),
            ...mutation,
            description: `${idempotency} Active owner only; named agents cannot create projects. Optional repository fields are descriptive data and cause no remote access. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/search': {
        get: operation(
          'searchWorkspace',
          'Search readable projects, tasks, ideas and questions',
          {
            200: response(
              'SearchResponse',
              'Bounded results with an opaque continuation.',
            ),
          },
          {
            parameters: queryParameters(searchQuerySchema),
            description:
              'Literal case-insensitive substring search up to 128 code points. Project read scope and recoverable trash are filtered before pagination. Uses kind and ID ordering. Cursors bind the caller and query.',
          },
        ),
      },
      '/api/v1/projects/{project_id}': {
        get: operation(
          'getProject',
          'Read accessible project metadata',
          { 200: response('Project', 'Accessible project.', etag) },
          { parameters: [projectId] },
        ),
        patch: operation(
          'updateProject',
          'Edit ordinary project metadata with write access',
          {
            200: response(
              'Project',
              'Updated project with incremented version.',
              etag,
            ),
          },
          {
            parameters: [projectId, ...versioned],
            requestBody: jsonBody('ProjectPatch'),
            ...mutation,
            description:
              'Paused planning is allowed; archived projects reject metadata writes. Optional repository fields accept null to clear. Lifecycle and access fields are managed separately. Body limit: 1048576 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/context': {
        get: operation(
          'getProjectContext',
          'Read a bounded, access-filtered startup context snapshot',
          {
            200: response(
              'ProjectContextResponse',
              'Bounded identity, project, work, question, blocker and handoff sections.',
              etag,
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(contextHttpQuerySchema, '5').map(
                (parameter) =>
                  parameter.name === 'limit'
                    ? {
                        ...parameter,
                        schema: {
                          type: 'string',
                          pattern: '^(?:[1-9]|10)$',
                          default: '5',
                        },
                      }
                    : parameter,
              ),
            ],
            description:
              'Project read ACL required. One REPEATABLE READ transaction that performs no writes supplies a single as-of time for every section, count, item version and cursor. Each section carries its limit, returned count, optional cheap total, truncation flag, next cursor and a safe continuation reference. Authored text is previewed at 600 code points; truncated text keeps a stable detail reference and answer revision. Ready work is present only with project write access; read-only callers receive an explicit forbidden section. This read never acknowledges notifications, changes inbox state, resolves questions, claims or executes work. Concurrent commits after as_of are not reflected; detail reads and mutations revalidate current versions server-side.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/export': {
        get: operation(
          'exportProject',
          'Export one project as a versioned JSON snapshot',
          {
            200: response(
              'ProjectExportVersioned',
              'Versioned project export bundle: V1 (default), V2 with format=v2, V3 with format=v3, V4 with format=v4, V5 with format=v5, V6 with format=v6, V7 with format=v7, or V8 with format=v8.',
              {
                'Content-Disposition': {
                  description: 'Attachment filename for the JSON export.',
                  schema: { type: 'string' },
                },
              },
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(portabilityExportRequestSchema, '1'),
            ],
            description:
              'Read ACL required. Runs in a repeatable-read snapshot transaction and omits credentials, tokens, sessions and notification bindings. `format=v1` (default) returns the frozen V1 bundle with the original participant projection and legacy GitHub PR/commit links; `format=v2` additionally carries the project decision graph and the participants derived from it; `format=v3` replaces the legacy external link collection with the full-fidelity artifact reference collection (all reference kinds and linked progress) while keeping the V2 decision arrays; `format=v4` adds the immutable submission and evidence graph; `format=v5` adds the immutable review policy, request and decision history with source actor, source time and the original source ordinal preserved per row; `format=v6` additionally carries the bounded recurrence graph (every series with its source lifecycle and creation instant, every immutable revision with its source author and source instant, and every materialised occurrence with its addressed revision and resolved task); `format=v7` additionally carries the bounded project milestones with their authored name, description, date-only target and archived state, and the optional one-per-task memberships; `format=v8` additionally carries every V7 collection plus the optional task estimate in minutes on each task, where null is an explicitly unknown estimate and zero is a known zero; Export never writes or acknowledges anything.',
          },
        ),
      },
      '/api/v1/projects/import': {
        post: operation(
          'importProjectCreate',
          'Import a versioned JSON export bundle as a new project',
          {
            200: response(
              'ProjectImportResponseVersioned',
              'Import result or dry-run preview. The report version matches the bundle schema_version (V1 through V8).',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('ProjectImportCreateRequest'),
            ...mutation,
            description: `${idempotency} Workspace owner required; V2 and later also require a current human owner cookie session, while a V1 bundle keeps the established owner-token semantics. Validates graph integrity before starting a transaction. Supports dry_run preview and deterministic UUID remapping without activating historical claims. Every V2 or later bundle requires the restore_decisions consent flag and each later format adds exactly one more required flag: a V5 bundle additionally requires restore_reviews: true, a V6 bundle additionally requires restore_recurrence: true, a V7 bundle additionally requires restore_milestones: true, and a V8 bundle additionally requires restore_estimates: true, so a V8 bundle requires all five and a V1 bundle accepts none of them. A restore flag naming a scope the bundle cannot carry is rejected as an unknown scope. Malformed reference identity/progress links, a malformed review graph (ambiguous links, a task matched by number only, a submission that was not resolved exactly, an ordinal already held by another row) and a malformed recurrence graph (a series whose current revision is absent, an inconsistent cursor pair, an occurrence addressed to a missing revision or a non-slot date, a task matched by number only, or a conflicting task assignment) are rejected with validation_failed before any effect; an exact or canonical duplicate whose immutable meaning changed is rejected with conflict_link_exists. Restored recurrence series never activate local scheduling: a non-ended series is imported paused and revision-bound parked, and only an explicit local reauthorisation followed by a separate resume can make it schedulable. A V8 estimate is attached only to a task the bundle named by its own id or a deterministic id; a task matched by number alone never receives one and is reported, and a differing value already established on a matched target task is kept and reported rather than overwritten. Body limit: 10485760 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/import': {
        post: operation(
          'importProjectMerge',
          'Merge a versioned JSON export bundle into an existing project conservatively',
          {
            200: response(
              'ProjectImportResponseVersioned',
              'Conservative merge result or dry-run preview. The report version matches the bundle schema_version (V1 through V8).',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              projectId,
              parameter('IdempotencyKey'),
              { ...createCsrfParameter(), required: true },
            ],
            requestBody: jsonBody('ProjectImportMergeRequest'),
            ...mutation,
            description: `${idempotency} Workspace owner required; V2 and later also require a current human owner cookie session, while a V1 bundle keeps the established owner-token semantics. Writable target project required. Conservative merge_append_only strategy skips existing entities without overwriting fields and appends only missing append-only history records. Restore consent is cumulative and identical to create: every V2 or later bundle requires restore_decisions, a V5 bundle additionally requires restore_reviews, a V6 bundle additionally requires restore_recurrence, a V7 bundle additionally requires restore_milestones, and a V8 bundle additionally requires restore_estimates, so a V8 bundle requires all five and a V1 bundle accepts none of them; a flag naming a scope the bundle cannot carry is rejected as an unknown scope. Restored review rows are appended as history only: they never create a live pending pointer, claim, active policy revision or review authority, and they never promote a local pending task. Restored recurrence series never activate local scheduling: a non-ended series is merged paused and revision-bound parked, and only an explicit local reauthorisation followed by a separate resume can make it schedulable; an ended series stays ended. Existing references are matched by exact id, deterministic id, then canonical key; a matched row with changed immutable meaning (including linked progress) is rejected with validation_failed rather than rewritten. A merge that would attach a new child, prerequisite or active blocker to a local task with a live review request is refused with review_required, exactly like the guarded task and dependency commands, and a dry run refuses it too. A V8 estimate is attached only to a task the bundle named by its own id or a deterministic id; a task matched by number alone never receives one and is reported as unmapped, an equal value on a matched target task is reported as unchanged, and a differing value already established on a matched target task is kept and reported as conflicted rather than overwritten. Body limit: 10485760 bytes.`,
          },
          true,
          true,
        ),
      },
      ...Object.fromEntries(
        projectLifecycleActions.map((action) => [
          `/api/v1/projects/{project_id}/${action}`,
          {
            post: operation(
              `${action}Project`,
              `${action[0]!.toUpperCase()}${action.slice(1)} a project`,
              {
                200: response(
                  'Project',
                  'Updated project with incremented version.',
                  etag,
                ),
              },
              {
                parameters: [projectId, ...versioned],
                requestBody:
                  action === 'unarchive'
                    ? jsonBody('ProjectUnarchive')
                    : { ...jsonBody('ProjectLifecycleEmpty'), required: false },
                ...mutation,
                description: `${lifecycleDescription[action]} The project and all its task versions advance together. Project write access required. Body limit: 4096 bytes.`,
              },
              true,
              true,
            ),
          },
        ]),
      ),
      '/api/v1/projects/{project_id}/ideas': {
        get: operation(
          'listIdeas',
          'List project ideas by state',
          { 200: response('IdeaListResponse', 'Scoped page of ideas.') },
          {
            parameters: [projectId, ...queryParameters(ideaListQuerySchema)],
            description:
              'Project read ACL required. state=open is the default inbox. Use converted or trashed to inspect either history. Ideas themselves do not enter the task queue.',
          },
        ),
        post: operation(
          'createIdea',
          'Save a new idea in the project inbox',
          { 201: creation('Idea') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('IdeaCreate'),
            ...mutation,
            description: `${idempotency} Project write ACL required. The author comes from current authentication. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/activity': {
        get: operation(
          'listProjectActivity',
          'List attributable project activity',
          {
            200: response(
              'ActivityListResponse',
              'Scoped domain activity ordered newest first.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(activityListQuerySchema),
            ],
            description:
              'Project read access required. This history includes public domain events and excludes authentication, access administration and raw audit metadata.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/view-preferences': {
        get: operation(
          'getProjectViewPreferences',
          'Read the caller’s view preferences for one project',
          {
            200: response(
              'ProjectViewPreferencesResponse',
              'Saved preferences, or defaults with version zero.',
              projectViewEtag,
            ),
          },
          {
            parameters: [projectId],
            description:
              'Project read access is required, including for archived projects. The authenticated caller selects the personal preferences. Query fields are rejected.',
          },
        ),
        patch: operation(
          'updateProjectViewPreferences',
          'Save the caller’s view preferences for one project',
          {
            200: response(
              'ProjectViewPreferencesResponse',
              'Saved preferences with an incremented version.',
              projectViewEtag,
            ),
          },
          {
            parameters: [projectId, parameter('ProjectViewIfMatch'), ...csrf],
            requestBody: jsonBody('ProjectViewPreferencesPatch'),
            ...mutation,
            description:
              'Project read access suffices, including for archived projects. Only the authenticated caller’s preferences are changed. Query fields are rejected. Expanded task IDs must be unique and belong to the selected project. Body limit: 32768 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/saved-views': {
        get: operation(
          'listSavedViews',
          'List personal saved views for one project',
          {
            200: response(
              'SavedViewListResponse',
              'Personal views ordered by most recent update.',
            ),
          },
          {
            parameters: [projectId],
            description:
              'Project read access is required, including for archived projects. Only the authenticated caller’s views are returned. Query fields are rejected.',
          },
        ),
        post: operation(
          'createSavedView',
          'Save a named personal view of supported task filters and presentation',
          {
            201: response('SavedViewResponse', 'Created view.', {
              ...etag,
              Location: {
                description: 'Canonical URL of the saved view.',
                schema: { type: 'string' },
              },
              'Idempotency-Replayed': replayHeader,
            }),
          },
          {
            parameters: [projectId, parameter('IdempotencyKey'), ...csrf],
            requestBody: jsonBody('SavedViewCreate'),
            ...mutation,
            description: `${idempotency} Project read access suffices, including for archived projects. Names are unique per caller and project case-insensitively; duplicates return validation_failed. Stored filters are limited to the supported lifecycle, assignee (mine/unassigned) and trash selections plus list/board presentation. Task contents and result snapshots are never stored. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/saved-views/{view_id}': {
        get: operation(
          'getSavedView',
          'Read one accessible personal saved view',
          { 200: response('SavedViewResponse', 'The saved view.', etag) },
          { parameters: [projectId, savedViewId] },
        ),
        patch: operation(
          'updateSavedView',
          'Rename or change the filters and presentation of a saved view',
          {
            200: response(
              'SavedViewResponse',
              'Updated view with an incremented version.',
              etag,
            ),
          },
          {
            parameters: [projectId, savedViewId, ...versioned],
            requestBody: jsonBody('SavedViewPatch'),
            ...mutation,
            description:
              'Project read access suffices, including for archived projects. Only the authenticated caller’s view can be changed. Omitted filter or presentation entries retain their stored values. Unknown fields are rejected. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
        delete: operation(
          'deleteSavedView',
          'Remove one personal saved view',
          { 204: { description: 'View removed; no content is returned.' } },
          {
            parameters: [projectId, savedViewId, ...versioned],
            requestBody: commandBody,
            ...mutation,
            description:
              'Project read access suffices, including for archived projects. Only the authenticated caller’s view can be removed. Body must be absent or a strict empty object. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/labels': {
        get: operation(
          'listProjectLabels',
          'List labels defined in one project',
          {
            200: response(
              'ProjectLabelListResponse',
              'Project labels ordered by name.',
            ),
          },
          { parameters: [projectId], description: 'Read ACL required.' },
        ),
        post: operation(
          'createProjectLabel',
          'Create a label in one project',
          { 201: creation('ProjectLabel') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('ProjectLabelCreate'),
            ...mutation,
            description: `${idempotency} Write ACL required. Label names are unique case-insensitively per project; duplicates return 409 conflict_label_exists. Archived projects reject writes. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/labels/{label_id}': {
        patch: operation(
          'updateProjectLabel',
          'Update a project label name, color or description',
          {
            200: response(
              'ProjectLabel',
              'Updated label with incremented version.',
              etag,
            ),
          },
          {
            parameters: [projectId, parameter('LabelId'), ...versioned],
            requestBody: jsonBody('ProjectLabelPatch'),
            ...mutation,
            description:
              'Write ACL and current label version required. Duplicate names return 409 conflict_label_exists. Archived projects reject writes. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
        delete: operation(
          'deleteProjectLabel',
          'Delete a project label and remove its task and idea assignments',
          {
            200: response(
              'ProjectLabel',
              'Deleted label record, or the stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [
              projectId,
              parameter('LabelId'),
              parameter('IfMatch'),
              ...keyed,
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL and current label version required. Removes assignments from tasks and ideas in the same transaction. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/labels': {
        put: operation(
          'setTaskLabels',
          'Replace the label set on a live task',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskLabelsWrite'),
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. All label IDs must belong to the task’s project; unknown or foreign-project label IDs return 404 not_found. Increments the task version atomically and preserves active claims. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/links': {
        get: operation(
          'listTaskLinks',
          'List GitHub PR and commit links attached to a task',
          {
            200: response(
              'TaskExternalLinkListResponse',
              'GitHub PR and commit links attached to the task.',
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read ACL required. Links are informational references and never affect execution, claims or readiness.',
          },
        ),
        post: operation(
          'addTaskLink',
          'Attach a GitHub PR or commit link to a task',
          {
            201: response(
              'TaskExternalLink',
              'Attached GitHub link, or the stored link on replay.',
              {
                Location: {
                  description: 'Canonical URL of the link resource.',
                  schema: { type: 'string' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskExternalLinkCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL and current task version required. Normalizes GitHub PR and commit URLs or resolves #number/SHA against project.repo_url. Duplicates return 409 conflict_link_exists. Increments task.version atomically while preserving active claims. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/links/{link_id}': {
        delete: operation(
          'removeTaskLink',
          'Remove a GitHub PR or commit link from a task',
          {
            200: response(
              'TaskExternalLink',
              'Removed GitHub link, or the stored result on replay.',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [
              taskId,
              parameter('LinkId'),
              parameter('IfMatch'),
              ...keyed,
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Task write ACL and current task version required. Removes the reference and increments task.version atomically. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/links/{link_id}/sync': {
        post: operation(
          'syncTaskLinkStatus',
          'Refresh the cached GitHub state of a task link',
          {
            200: response(
              'TaskExternalLink',
              'Link with refreshed cached GitHub state.',
            ),
          },
          {
            parameters: [taskId, parameter('LinkId')],
            requestBody: commandBody,
            ...mutation,
            description:
              'Task write ACL required. Explicit on-demand status check against GitHub REST API; updates cached_state and cached_synced_at only, without changing task version, lifecycle, claims or readiness. Body must be absent or a strict empty object. Body limit: 4096 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/references': {
        get: operation(
          'listTaskArtifactReferences',
          'List structured artifact references attached to a task',
          {
            200: response(
              'ArtifactReferenceListResponse',
              'Bounded artifact reference page ordered newest first.',
            ),
          },
          {
            parameters: [
              taskId,
              ...queryParameters(artifactReferenceListQuerySchema, '10'),
            ],
            description:
              'Task read ACL required. References are informational and never affect execution, claims or readiness. Pages are keyset-bounded and deduplicated by reference identity before the limit is applied.',
          },
        ),
        post: operation(
          'addTaskArtifactReference',
          'Attach a structured artifact reference to a task',
          {
            201: response(
              'ArtifactReference',
              'Stored reference, or the identical stored result on replay.',
              {
                Location: {
                  description: 'Canonical URL of the reference resource.',
                  schema: { type: 'string' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('ArtifactReferenceCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL and current task version required. Supports GitHub PR/commit/CI-run references (normalized from URL, owner/name#number or SHA against project.repo_url) and HTTPS document/report/generic references (validated offline, never fetched or uploaded). Generic references reject credentials, query strings and fragments. Duplicates return 409 conflict_link_exists. Increments task.version atomically while preserving active claims. Body limit: 8192 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/references/{reference_id}': {
        delete: operation(
          'removeTaskArtifactReference',
          'Remove a structured artifact reference from a task',
          {
            200: response(
              'ArtifactReference',
              'Removed reference, or the stored result on replay.',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [
              taskId,
              parameter('ReferenceId'),
              parameter('IfMatch'),
              ...keyed,
            ],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Task write ACL and current task version required. Removes any reference kind and increments task.version atomically. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/submissions': {
        get: operation(
          'listTaskSubmissions',
          'List immutable submissions recorded for a task',
          {
            200: response(
              'TaskSubmissionListResponse',
              'Immutable submissions ordered newest first.',
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read ACL required. A submission is an immutable snapshot of the acceptance criteria at the task version it was recorded; recording one never changes task version, lifecycle, claims or completion.',
          },
        ),
        post: operation(
          'recordTaskSubmission',
          'Record an immutable submission for a task',
          {
            201: response(
              'TaskSubmission',
              'Stored submission, or the identical stored result on replay.',
              {
                Location: {
                  description:
                    'Canonical URL of the task submission collection.',
                  schema: { type: 'string' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [taskId, ...keyed],
            requestBody: jsonBody('TaskSubmissionCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL required. The server attributes the submitter, snapshots the locked task's authoritative acceptance criteria (or marks them missing), the task version and the caller-supplied result annotation. Criteria, digest and version are never caller-supplied. Does not change task version, lifecycle, claims or completion. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/evidence': {
        get: operation(
          'listTaskEvidence',
          'List evidence recorded for a task',
          {
            200: response(
              'TaskEvidenceListResponse',
              'Bounded evidence page ordered newest first.',
            ),
          },
          {
            parameters: [
              taskId,
              ...queryParameters(taskEvidenceListQuerySchema, '20'),
            ],
            description:
              'Task read ACL required. Evidence rows are append-only and ordered newest first; contradictory observations are preserved rather than deduplicated. Pages are bounded by the limit and never change task state.',
          },
        ),
        post: operation(
          'recordTaskEvidence',
          'Record self-reported evidence for a task',
          {
            201: response(
              'TaskEvidence',
              'Stored evidence, or the identical stored result on replay.',
              {
                Location: {
                  description: 'Canonical URL of the task evidence collection.',
                  schema: { type: 'string' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [taskId, ...keyed],
            requestBody: jsonBody('TaskEvidenceCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL required. Resolves the caller-supplied artifact reference by exact scoped id under the project lock, then snapshots its canonical identity and source; reporter-supplied source fields and cached provider state are never used. Provenance is always self_report. An optional submission link adopts that immutable submission's criterion and version; otherwise the locked task's current criteria are snapshotted. Does not change task version, lifecycle, claims or completion. Body limit: 8192 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/evidence/observations': {
        post: operation(
          'observeTaskEvidence',
          'Record a bounded server-attributed GitHub observation',
          {
            201: response(
              'TaskEvidence',
              'Stored observation, or the identical stored result on replay.',
              {
                Location: {
                  description: 'Canonical URL of the task evidence collection.',
                  schema: { type: 'string' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [taskId, ...keyed],
            requestBody: jsonBody('TaskEvidenceObservationCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL required. Accepts only an exact scoped GitHub pull request or commit reference already attached to the task, then reads its status through the existing GitHub status primitive outside any transaction and re-checks actor, source identity, version and scope under the canonical lock afterwards. Cached or imported provider state is never treated as a server observation, no caller-supplied URL is fetched, and the observation attaches no acceptance criterion; a missing, unknown or stale status is preserved as recorded. Does not change task version, lifecycle, claims or completion. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/evidence/verifications': {
        post: operation(
          'verifyTaskEvidence',
          "Record a local human verification of another principal's submission",
          {
            200: response(
              'TaskEvidence',
              'Stored verification, or the stored result on replay.',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, ...keyed],
            requestBody: jsonBody('TaskEvidenceVerificationCreate'),
            ...mutation,
            description: `${idempotency} Requires an active authenticated human session that is the current workspace owner or a maintainer of the affected project, checked under the canonical project lock inside the same transaction before replay. The evidence row must reference the supplied submission and match its immutable criterion and version; the verifier must be a different principal from the submitter. Verification is separately typed from self-report and external observation, never derives local authority from either, and has no lifecycle, claim or approval effect. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/references': {
        get: operation(
          'listProjectArtifactReferences',
          'List and summarize project artifact references',
          {
            200: response(
              'ProjectArtifactReferencePage',
              'Bounded project reference page with a project-wide summary.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(projectArtifactReferenceListQuerySchema, '10'),
            ],
            description:
              'Project read ACL required. The optional kind and q selectors filter the same keyset listing used by scoped search; q matches title, label, source and URL case-insensitively. Cursors are bound to caller, project and the exact selector combination. The summary counts every stored reference in the project.',
          },
        ),
      },
      '/api/v1/ideas/{idea_id}': {
        get: operation(
          'getIdea',
          'Read an accessible idea and any conversion attribution',
          { 200: response('Idea', 'Accessible idea.', etag) },
          { parameters: [ideaId] },
        ),
        patch: operation(
          'updateIdea',
          'Update the title or description of an open idea',
          {
            200: response(
              'Idea',
              'Updated idea with its strong version.',
              etag,
            ),
          },
          {
            parameters: [ideaId, ...versioned],
            requestBody: jsonBody('IdeaPatch'),
            ...mutation,
            description:
              'Project write ACL and current idea version required. Converted ideas retain their source text and reject new edits. Ideas in trash or archived projects reject new edits. Body limit: 262144 bytes.',
          },
          true,
          true,
        ),
        delete: operation(
          'trashIdea',
          'Move an open idea to the trash',
          {
            200: response(
              'Idea',
              'Trashed idea with its new version, or the stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [ideaId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Project write ACL and current idea version required. A new trash operation on a converted idea returns conflict_idea_converted. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/ideas/{idea_id}/convert': {
        post: operation(
          'convertIdea',
          'Convert an open idea to exactly one task in its project',
          { 201: creation('Task') },
          {
            parameters: [ideaId, parameter('IfMatch'), ...keyed],
            requestBody: { ...jsonBody('IdeaConvert'), required: false },
            ...mutation,
            description: `${idempotency} Project write ACL and current idea version required for a new conversion. The transaction copies the idea text to one open task and links the source idea with durable authorship. Location and ETag describe the created task. A fresh intent on an already converted idea returns conflict_idea_converted, including when the task is in the trash. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/ideas/{idea_id}/restore': {
        post: operation(
          'restoreIdea',
          'Restore an unconverted idea from the trash',
          {
            200: response(
              'Idea',
              'Restored idea with its new version, or the stored original result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [ideaId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Project write access and a current idea version are required. Restores the text and original attribution as an open idea. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/comments': comments('Task', taskId),
      '/api/v1/questions/{question_id}/comments': comments(
        'Question',
        questionId,
      ),
      '/api/v1/tasks': {
        get: operation(
          'listTasks',
          'List accessible tasks in one selected project',
          {
            200: response(
              'TaskListResponse',
              'Task page with an opaque, scope-bound continuation cursor.',
            ),
          },
          {
            parameters: queryParameters(taskListQuerySchema),
            description:
              'Read ACL required. Trash is excluded by default; trashed=true selects trashed records for recovery. Use parent_id=root for top-level tasks or a task UUID for its direct children. Omit parent_id to list all levels. Default sort is priority, then position, creation time and ID. Use sort=manual to omit priority from ordering. Continuation cursors bind the selected order. Filters and pagination never grant access.',
          },
        ),
        post: operation(
          'createTask',
          'Create an open task with project write access',
          { 201: creation('Task') },
          {
            parameters: keyed,
            requestBody: jsonBody('TaskCreate'),
            ...mutation,
            description: `${idempotency} Title is required. Optional parent_id and parent_version select a live parent in the same project with current version and unfinished ancestors. Adding a child increments the parent version. Adding the first live child conflicts with an active claim. Task lifecycle/version/creator/audit/claim fields are server-managed. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/ready': {
        get: operation(
          'listReadyTasks',
          'Read the current actor’s eligible unclaimed leaf tasks',
          {
            200: response(
              'ReadyTaskResponse',
              'Eligible open or own resumable in-progress tasks in an active project, including selection reasons.',
            ),
          },
          {
            parameters: queryParameters(readyTaskQuerySchema),
            description:
              'Write ACL required. An inactive project returns an empty page. The compatible scope label eligible_flat_leaf covers eligible unclaimed leaves. Grouping tasks, active claims, foreign assignments, exhausted task versions and tasks with unsatisfied prerequisites, manual blockers or open blocking questions are excluded before ordering and pagination. In a project whose readiness policy is strict, a candidate is eligible only when its description and acceptance criteria satisfy that policy. Own assigned open/resumable work is eligible with either pull flag disabled. An unassigned open task is eligible for human self-assignment or for an agent with both task.pull_enabled and the current project write grant’s pull_enabled. Ordering is priority, position, exact creation time and ID. This read does not claim work.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}': {
        get: operation(
          'getTask',
          'Read an accessible task, including authorized trashed detail',
          { 200: response('Task', 'Accessible current task.', etag) },
          { parameters: [taskId] },
        ),
        patch: operation(
          'updateTask',
          'Edit only ordinary task planning fields',
          {
            200: response(
              'Task',
              'Updated task with incremented version.',
              etag,
            ),
          },
          {
            parameters: [taskId, ...versioned],
            requestBody: jsonBody('TaskPatch'),
            ...mutation,
            description:
              'Write ACL required. Workspace/project/lifecycle/creator/version/claim/completion/hierarchy/audit/trash fields are rejected. Descriptive edits preserve claims; active claims prevent assignee/pull changes. Body limit: 262144 bytes.',
          },
          true,
          true,
        ),
        delete: operation(
          'trashTask',
          'Move an accessible task to recoverable trash',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL required. Active claims, in-progress state and live children prevent trash. Children must be moved or individually trashed before trashing a parent. Body must be absent or a strict empty object; no cascade or physical deletion occurs. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/dependencies': {
        get: operation(
          'listTaskDependencies',
          'Read current prerequisites or dependents in the task’s project',
          {
            200: response(
              'TaskDependencyListResponse',
              'Scoped dependency page.',
            ),
          },
          {
            parameters: [
              taskId,
              ...queryParameters(taskDependenciesQuerySchema),
            ],
            description:
              'Read ACL required. Default direction prerequisites lists what this task requires; dependents lists tasks that require this task. The task projection is the counterpart in that direction. Rows are ordered by counterpart ID with a direction- and task-scoped continuation. Existing edges retain a trashed counterpart. Only a done prerequisite outside the trash satisfies its dependents.',
          },
        ),
        post: operation(
          'addTaskDependency',
          'Add a prerequisite to unfinished work in the same project',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskDependencyWrite'),
            ...mutation,
            description: `${idempotency} Write ACL and both current task versions required. Write ACL on the dependent project and at least read ACL on the prerequisite project within the same workspace are required; unknown or inaccessible targets return not_found (404). Cross-project prerequisites are permitted under canonical multi-project locking and workspace-wide cycle detection, while archived prerequisite projects remain immutable. The dependent is live and unfinished. The prerequisite may be open, in progress, done or cancelled but must be outside the trash. Edges that already exist return conflict_dependency_exists. Self-dependencies, cycles and hierarchy completion deadlocks return conflict_dependency_cycle. Both task versions increment atomically and active claims are preserved. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
        delete: operation(
          'removeTaskDependency',
          'Remove an existing prerequisite in the same project from unfinished work',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskDependencyWrite'),
            ...mutation,
            description: `${idempotency} Write ACL and both current task versions required. Write ACL on the dependent project and at least read ACL on the prerequisite project within the same workspace are required; unknown or inaccessible targets return not_found (404). Archived prerequisite projects remain immutable. The dependent is live and unfinished. An existing edge to a trashed prerequisite can be removed. Both task versions increment atomically and active claims are preserved. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/blocker': {
        put: operation(
          'setTaskManualBlocker',
          'Set or replace the active manual blocker on unfinished work',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskManualBlockerWrite'),
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. The task is live and unfinished. Setting a blocker clears the previous active record if present and stores an attributed reason. It increments the task version and preserves active claims. Body limit: 16384 bytes.`,
          },
          true,
          true,
        ),
        delete: operation(
          'clearTaskManualBlocker',
          'Clear the active manual blocker and retain its history',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. Clearing records the current actor and time and increments the task version. A new command without an active blocker returns invalid_transition. Other blockers and active claims are preserved. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/restore': {
        post: operation(
          'restoreTask',
          'Restore an accessible trashed task',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL required. Restore the ancestors first if they are in trash. Unfinished tasks require unfinished ancestors. Bringing back the first live child is incompatible with an active parent claim. Restoration rechecks the dependency and hierarchy completion graph. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/move': {
        post: operation(
          'moveTask',
          'Move a task within its project',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskMove'),
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. Use parent_id with parent_version to attach the subtree to a live destination in this project, or parent_id null to move to the root. A versioned relative placement uses a live sibling in the destination parent and the subject’s lifecycle. It can adjust nearby positions while preserving the other siblings’ order. Cycles, dependency deadlocks, invalid ancestors and active claims on tasks whose positions would change prevent the move. Adding the first live child conflicts with an active claim. A move increments the task, affected parent and adjusted sibling versions. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/cancel': {
        post: operation(
          'cancelTask',
          'Cancel an unfinished unclaimed task',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. Close or move unfinished children first. Cancellation needs no generation and can proceed with unresolved blockers or prerequisites. Cancelling a prerequisite leaves its dependents blocked. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/reopen': {
        post: operation(
          'reopenTask',
          'Reopen a done or cancelled task',
          { 200: command },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} Write ACL and current task version required. Reopen closed ancestors before reopening a child. Reopening moves the task to open after checking the dependency and hierarchy completion graph. It preserves assignment and historical results without creating a claim. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/claim': {
        post: operation(
          'claimTask',
          'Start or resume eligible own or unassigned leaf work',
          { 200: execution },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: { ...jsonBody('TaskClaim'), required: false },
            ...mutation,
            description: `${idempotency} Write ACL required. Requires an active project and live open or own unclaimed in-progress leaf with satisfied prerequisites and no manual or open question blockers. A task with live children rejects execution with task_grouping. Humans may explicitly self-assign unassigned work; agents require task and write-access pull permission. No foreign assignment takeover. Creates a fresh active generation, sets assignee/in_progress and increments the task version once. Concurrent acquisition losers receive conflict_existing_claim. Body must be absent or a strict empty object. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/release': {
        post: operation(
          'releaseTask',
          'Release the caller’s current execution generation',
          { 200: execution },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskRelease'),
            ...mutation,
            description: `${idempotency} Write ACL required. Requires the caller’s current generation and task version. Invalidates that generation, preserves assignee/in_progress and increments the task version once. Paused projects permit release; archived projects reject new writes. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/complete': {
        post: operation(
          'completeTask',
          'Complete a claimed leaf, a human quick leaf or a grouping task',
          { 200: execution },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskComplete'),
            ...mutation,
            description: `${idempotency} Write ACL required. Active project and live eligible task with satisfied prerequisites and no manual or open question blockers required. Claimed mode requires the caller’s current generation and an in-progress leaf. Quick leaf mode requires a human session and unclaimed own/unassigned open or own resumable work; agents receive 403 forbidden and must claim first. Foreign leaf assignments/claims require explicit owner recovery. Grouping mode requires all live direct children done or cancelled. It preserves assignment and stores an immutable completion with null generation. Every successful mode sets done and increments the task version atomically. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/recover': {
        post: operation(
          'recoverTask',
          'Explicitly recover execution as the owner',
          { 200: execution },
          {
            security: cookie,
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskRecover'),
            ...mutation,
            description: `${idempotency} Owner session only; even full-write agents receive 403 forbidden. Requires a nonblank reason and explicit expected generation (or null for no active claim) plus the current task version. Invalidates the old generation and records the actual owner/reason. Release requires an active claim, preserves assignee/in_progress and permits paused projects. Start/complete require a leaf in an active project with satisfied prerequisites and no manual or open question blockers. They assign the owner and create a fresh generation. Complete stores a result and closes it immediately. All actions increment the task version once. Recovery does not stop an external process. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/review-policy': {
        get: operation(
          'getProjectReviewPolicy',
          'Read the current optional task-review policy',
          {
            200: response(
              'ProjectReviewPolicy',
              'Current policy revision, or direct mode with null revision fields.',
            ),
          },
          {
            parameters: [projectId],
            description:
              'Project read ACL required. Absent state is direct mode with null revision_id/revision_version/actor_id/changed_at. Returns the latest append-only policy revision and never exposes historical revisions.',
          },
        ),
        put: operation(
          'setProjectReviewPolicy',
          'Activate or deactivate the optional task-review policy',
          {
            200: response(
              'ProjectReviewPolicy',
              'Stored policy revision, or the identical stored result on replay.',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              projectId,
              {
                name: 'If-Match',
                in: 'header',
                required: false,
                schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' },
                description:
                  'The current policy revision_version. Omit only to create the first revision from direct mode; a stale or absent version for an existing revision returns 409 conflict_stale_version.',
              },
              ...keyed,
            ],
            requestBody: jsonBody('ProjectReviewPolicyCommand'),
            ...mutation,
            description: `${idempotency} Workspace owner session only; project maintainers and agents receive 403 forbidden. The current owner session and strong version fence the append-only revision. Toggling never rewrites history, does not change project-lifecycle ETag behavior, and keeps an existing review-bound claim or rework series review-bound until reviewed. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/context-policy': {
        get: operation(
          'getContextPolicy',
          'Read the opt-in context-retention policy',
          {
            200: response(
              'ContextPolicy',
              'Current policy revision, or disabled with null revision fields.',
            ),
          },
          {
            parameters: [projectId],
            description:
              'Project read ACL required. Absent state is disabled with null revision_id/revision_version/actor_id/changed_at. Turning the policy off never removes an existing copy; turning it on never backfills historical claims.',
          },
        ),
        put: operation(
          'setContextPolicy',
          'Enable or disable opt-in context retention',
          {
            200: response(
              'ContextPolicy',
              'Stored policy revision, or the identical stored result on replay.',
              { 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [
              projectId,
              {
                name: 'If-Match',
                in: 'header',
                required: false,
                schema: { type: 'string', pattern: '^"[1-9][0-9]{0,9}"$' },
                description:
                  'The current policy revision_version. Omit only to create the first revision from disabled; a stale or absent version for an existing revision returns 409 conflict_stale_version.',
              },
              ...keyed,
            ],
            requestBody: jsonBody('ContextPolicyCommand'),
            ...mutation,
            description: `${idempotency} Workspace owner session only; project maintainers and agents receive 403 forbidden. The current owner session and strong version fence the append-only revision. Changing the policy affects only new captures and never rewrites existing history. Body limit: 4096 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/claim-context/{generation}': {
        get: operation(
          'getClaimContext',
          'Read one claim generation context snapshot',
          {
            200: response(
              'ContextSnapshotRead',
              'A captured snapshot with its bounded metadata and, for an entitled reader, the retained text; or a legacy claim with no snapshot.',
            ),
          },
          {
            parameters: [taskId, generation],
            description:
              'Task read ACL required. A real claim without a snapshot is legacy. The retained text is returned only to the current claimant with task access, a live human workspace owner, or a live human maintainer of this exact project; every other reader receives a restricted text state with no size or content. A generation that is not a claim of this task returns 404 not_found.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}/review': {
        get: operation(
          'getTaskReview',
          'Read the latest review request and its decision for one task',
          {
            200: response(
              'TaskReview',
              'Latest review request with its decision and status.',
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read ACL required. Returns 404 not_found when the task has never been submitted for review. The request is the immutable server-attributed submission binding (criterion reference/version/digest and generation); the decision is the at-most-one immutable human outcome. Pending means the request has no decision yet.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}/review/status': {
        get: operation(
          'getTaskReviewStatus',
          'Read the task-scoped review binding and the caller eligibility',
          {
            200: response(
              'TaskReviewStatusView',
              'Current binding, pending request with its immutable result, latest decision and the caller eligibility.',
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read ACL required. The binding is the server decision for this task: a pending request, a claim pinned to review or a retained rework obligation. The request detail carries the immutable submitted result and criterion text a reviewer must decide on; can_decide is the authority half only and the decision kernel re-checks every mutable precondition under the project lock.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}/review/history': {
        get: operation(
          'listTaskReviewHistory',
          'List bounded append-only review history for one task',
          {
            200: response(
              'TaskReviewHistory',
              'Bounded review history page ordered oldest or newest.',
            ),
          },
          {
            parameters: [
              taskId,
              ...queryParameters(reviewHistoryQuerySchema, '20').map((entry) =>
                entry.name === 'limit'
                  ? {
                      ...entry,
                      schema: {
                        type: 'string',
                        pattern: '^(?:[1-9]|[1-4][0-9]|50)$',
                        default: '20',
                      },
                    }
                  : entry,
              ),
            ],
            description:
              'Task read ACL required. Oldest or newest first with a caller-, task- and order-scoped continuation. Each item carries its immutable request and at-most-one decision; history is never rewritten or deleted.',
          },
        ),
      },
      '/api/v1/review-queue': {
        get: operation(
          'listReviewQueue',
          'List pending reviews the caller may decide',
          {
            200: response(
              'ReviewQueue',
              'Principal-scoped pending review queue page.',
            ),
          },
          {
            parameters: [
              ...queryParameters(reviewQueueQuerySchema, '20').map((entry) =>
                entry.name === 'limit'
                  ? {
                      ...entry,
                      schema: {
                        type: 'string',
                        pattern: '^(?:[1-9]|[1-4][0-9]|50)$',
                        default: '20',
                      },
                    }
                  : entry,
              ),
            ],
            description:
              'Workspace member read. Lists only active-project pending requests the caller may actually decide: the caller’s own submissions are excluded and a non-owner must be a project maintainer. Each item discloses the project, the caller’s role there, the frozen criterion and the mode. Ordered oldest or newest first with a caller-scoped continuation. This read never acknowledges, decides or claims anything.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}/review/submit': {
        post: operation(
          'submitTaskReview',
          'Submit the current task state for human review',
          {
            200: response(
              'TaskReview',
              'Pending review request, or the identical stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskReviewSubmit'),
            ...mutation,
            description: `${idempotency} Write ACL required. Requires the current strong task version and current eligibility: claimed mode needs the caller’s live claim and generation, quick mode needs a human session with the existing quick eligibility and mints then closes a generation, grouping mode needs a finished grouping task and keeps assignment. Records the exact server-attributed WP08 submission (criterion reference/version/digest) and one pending request atomically, closes any claim without writing a completion, keeps the assignee and bumps the task version. The returned ETag is the new task version. A review-required task refuses ordinary completion. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/review/accept': {
        post: operation(
          'acceptTaskReview',
          'Accept a pending review and complete the task',
          {
            200: response(
              'TaskReview',
              'Accepted decision, or the identical stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskReviewAcceptance'),
            ...mutation,
            description: `${idempotency} A different current active human Workspace Owner or human Maintainer of the submission’s project only; the submitter and agents receive 403 forbidden. Rechecks the still-current request, frozen submission/criterion identity and current eligibility inside the lock before recording the immutable decision, then completes the task and re-version/readies accessible dependents exactly once. Acceptance reason is optional. The returned ETag is the new task version. Body limit: 8192 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/review/changes': {
        post: operation(
          'requestTaskReviewChanges',
          'Request changes on a pending review and return the task to rework',
          {
            200: response(
              'TaskReview',
              'Changes-requested decision, or the identical stored result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            security: cookie,
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskReviewChangeRequest'),
            ...mutation,
            description: `${idempotency} A different current active human Workspace Owner or human Maintainer of the submission’s project only; the submitter and agents receive 403 forbidden. Requires a nonblank reason. Rechecks the still-current request, frozen submission/criterion identity and current eligibility inside the lock before recording the immutable decision, ends the pending pointer, preserves submission/decision history and returns the task to eligible rework with the existing assignee. The task stays review-bound. The returned ETag is the new task version. Body limit: 8192 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/question-recipients': {
        get: operation(
          'listQuestionRecipients',
          'List eligible recipients for a project question',
          {
            200: response(
              'QuestionRecipientListResponse',
              'Page of recipient identities available for question creation and reassignment.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(questionHistoryQuerySchema),
            ],
            description:
              'Project write ACL required. Returns the active human workspace owner and active agent members with a project write grant. Ordered by principal ID with a caller- and project-scoped continuation. Writes recheck the selected recipient.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/inbox-preview': {
        get: operation(
          'listInboxPreview',
          'Preview the owner’s own question notifications in an accessible project',
          {
            200: response(
              'InboxPreviewResponse',
              'Stored question notification references and creation times.',
            ),
          },
          {
            security: cookie,
            parameters: [
              projectId,
              ...queryParameters(questionHistoryQuerySchema),
            ],
            description:
              'Current human owner session and project read access required. Returns only notifications addressed to the caller, newest first, using a caller- and project-scoped continuation. Reading preserves notification read state. Items include question and optional task references. Agents with project access receive 403 forbidden.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/questions': {
        get: operation(
          'listProjectQuestions',
          'List accessible project and task questions with addressed/requester filters',
          {
            200: response(
              'QuestionListResponse',
              'Scoped question page with a full latest answer per question.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(questionListQuerySchema),
            ],
            description:
              'Read ACL required. Includes project-level and task-linked questions. addressee_id=me provides the project-scoped addressed-to-me view. Current access and filters precede ordering/limit; cursors preserve exact creation-time precision and grant no authority.',
          },
        ),
        post: operation(
          'createProjectQuestion',
          'Create an informative project question without an originating task',
          { 201: creation('QuestionWriteResponse') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('ProjectQuestionCreate'),
            ...mutation,
            description: `${idempotency} Project write ACL required. No existing task is selected and no If-Match is required for this creation. Blocking=true and task_id are rejected. Paused planning is permitted; archived new writes are rejected. The response task is null and ETag is question.version. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/decisions': {
        get: operation(
          'listDecisions',
          'List accessible project decision records',
          {
            200: response(
              'DecisionListResponse',
              'Scoped decision page with immutable revision/version metadata.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(decisionListQuerySchema),
            ],
            description:
              'Project read access required. Includes proposed, accepted, rejected and superseded decisions. Current state, revision and links precede ordering/limit; cursors are scoped to caller, project and state filter. Superseded records are retained and remain readable.',
          },
        ),
        post: operation(
          'createDecision',
          'Propose a project decision record',
          { 201: creation('DecisionWriteResponse') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('DecisionCreate'),
            ...mutation,
            description: `${idempotency} Project write access required: any human project writer and any named agent with a project write grant may propose. No task version, claim or generation is involved. The record starts as proposed with revision 1. Origin question/answer references and task links are validated in-project; the originating answer itself is not modified. Paused planning is permitted; archived new writes are rejected. Body limit: 65536 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}': {
        get: operation(
          'getDecision',
          'Read one accessible decision record',
          {
            200: response(
              'Decision',
              'Current decision state, revision, immutable origin and revision-linked task links.',
              etag,
            ),
          },
          { parameters: [projectId, decisionId] },
        ),
        patch: operation(
          'updateDecision',
          'Revise a proposed decision authored by the caller',
          { 200: decisionWrite },
          {
            parameters: [projectId, decisionId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('DecisionEdit'),
            ...mutation,
            description: `${idempotency} Project write access and current DECISION version required, plus attribution: only the original author may revise, and only while the record is proposed. Author and live write checks precede replay; the proposed-state and version checks run in the execution callback so an authorized retry after a successful revision replays. The revision increments and a new immutable revision is stored; accepted, rejected and superseded records are immutable. Body limit: 65536 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}/history': {
        get: operation(
          'listDecisionHistory',
          'Read immutable decision events in ascending order',
          {
            200: response(
              'DecisionHistoryResponse',
              'Attributed, append-only decision history including the authored accept/reject reason.',
            ),
          },
          {
            parameters: [
              projectId,
              decisionId,
              ...queryParameters(decisionHistoryQuerySchema),
            ],
          },
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}/revisions': {
        get: operation(
          'listDecisionRevisions',
          'Read immutable decision content revisions in ascending order',
          {
            200: response(
              'DecisionRevisionListResponse',
              'Bounded, scoped revision history; each revision is append-only and retains its own origin and links.',
            ),
          },
          {
            parameters: [
              projectId,
              decisionId,
              ...queryParameters(decisionRevisionListQuerySchema),
            ],
          },
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}/accept': {
        post: decisionCommand(
          'acceptDecision',
          'Bind a proposed decision as accepted',
          'Only an active human workspace owner or human project maintainer may bind, and the same project-locked transaction re-checks that human session and current maintain access before the change and again before an idempotent replay. Accept requires the current proposed decision version. The decision becomes accepted, immutable and visible to the opt-in startup decisions projection. No task version or claim is involved.',
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}/reject': {
        post: decisionCommand(
          'rejectDecision',
          'Reject a proposed decision with a reason',
          'Only an active human workspace owner or human project maintainer may bind, and the same project-locked transaction re-checks that human session and current maintain access before the change and again before an idempotent replay. Reject requires the current proposed decision version. The authored reason is retained in the append-only history; the decision becomes rejected and immutable.',
        ),
      },
      '/api/v1/projects/{project_id}/decisions/{decision_id}/supersede': {
        post: decisionCommand(
          'supersedeDecision',
          'Replace an accepted decision with one new accepted successor',
          'Only an active human workspace owner or human project maintainer may bind, and the same project-locked transaction re-checks that human session and current maintain access before the change and again before an idempotent replay. Supersede requires an accepted decision and its current version. Atomically creates exactly one accepted successor, links it to the same project, marks the predecessor superseded once, and retains both histories; self-links, cross-project targets and competing successors are rejected. Body limit: 65536 bytes.',
        ),
      },
      '/api/v1/projects/{project_id}/decision-activity': {
        get: operation(
          'listDecisionActivity',
          'Read a bounded project decision activity projection',
          {
            200: response(
              'DecisionActivityListResponse',
              'Scoped decision events ordered newest first; state and event filters precede ordering/limit.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(decisionActivityQuerySchema),
            ],
            description:
              'Project read access required. This is an explicitly selected projection: the legacy default project activity route and its cursor are unchanged, and no decision event is injected into the default activity feed.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/decision-search': {
        get: operation(
          'searchProjectDecisions',
          'Search decisions within one accessible project',
          {
            200: response(
              'SearchDecisionResponse',
              'Decision matches scoped to the project, with a decision-specific cursor.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(searchDecisionQuerySchema),
            ],
            description:
              'Project read access required. Decision results appear only through this explicitly selected projection; the legacy global search default result set, cursor fingerprint and shape are unchanged.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series': {
        get: operation(
          'listRecurrenceSeries',
          'List recurring series in one accessible project',
          {
            200: response(
              'RecurrenceSeriesListResponse',
              'Scoped recurring series page ordered by creation; the continuation is project- and principal-scoped.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(recurrenceListQuerySchema),
            ],
            description:
              'Project read access required. Current project and caller access are decided before ordering and limit; the project-pinned bounded cursor carries the exact continuation and never hides valid older series. A named agent read credential may list. A cursor minted for another project or principal is refused as validation_failed.',
          },
        ),
        post: operation(
          'createRecurrenceSeries',
          'Create a recurring series in one accessible project',
          { 201: creation('RecurrenceSeries') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('RecurrenceCreate'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required; a named agent or an owner API token is refused. The project comes from the route, never the body. The response carries the current series version and the created revision. Paused planning is permitted; archived new writes are rejected. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}': {
        get: operation(
          'getRecurrenceSeries',
          'Read one recurring series with its current revision',
          {
            200: response(
              'RecurrenceSeriesDetail',
              'Current series state plus its immutable current revision.',
              etag,
            ),
          },
          {
            parameters: [projectId, seriesId],
            description:
              'Project read access required. Returns the exact current revision and state; the calendar preview is a separate projection. The strong ETag is the exact current series version so an ordinary conditional edit can send If-Match with the value just read.',
          },
        ),
        patch: operation(
          'editRecurrenceSeries',
          'Edit a recurring series and append a new revision',
          { 200: seriesWrite },
          {
            parameters: [projectId, seriesId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('RecurrenceEdit'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required. The current series version is required via If-Match. Revisions are immutable, so the edit appends a new revision; a paused series stays paused. A combined invalid prospective state is refused as validation_failed, never a generic failure. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}/preview': {
        get: operation(
          'previewRecurrenceSeries',
          'Preview upcoming recurrence dates for one series',
          {
            200: response(
              'RecurrencePreviewResult',
              'Upcoming local dates derived from the current revision.',
            ),
          },
          {
            parameters: [
              projectId,
              seriesId,
              ...queryParameters(recurrencePreviewQuerySchema),
            ],
            description:
              'Project read access required. The preview is a pure calendar projection of the current revision and creates no tasks.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}/pause': {
        post: seriesCommand(
          'pauseRecurrenceSeries',
          'Pause an active recurring series',
          'Pauses an active series so the pass ignores it; the state and current revision are preserved.',
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}/resume': {
        post: seriesCommand(
          'resumeRecurrenceSeries',
          'Resume a paused recurring series',
          'Requires the current revision authoriser to still hold in-project write; a series parked by an authority loss stays parked until an explicit reauthorisation.',
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}/end': {
        post: seriesCommand(
          'endRecurrenceSeries',
          'End a recurring series permanently',
          'Ends an active or paused series; it never reactivates implicitly and its cursor is cleared.',
        ),
      },
      '/api/v1/projects/{project_id}/recurrence-series/{series_id}/reauthorize':
        {
          post: seriesCommand(
            'reauthorizeRecurrenceSeries',
            'Re-stake authority on a recurring series',
            'Appends an identical revision authored by the current permitted human so a series can recover after its authoriser lost in-project write.',
          ),
        },
      '/api/v1/projects/{project_id}/templates': {
        get: operation(
          'listProjectTemplates',
          'List reusable templates in one accessible project',
          {
            200: response(
              'TemplateListResponse',
              'Project-scoped template summaries ordered by creation; archived rows are strictly opt-in and the continuation is project- and principal-scoped.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(templateListQuerySchema, '20').map((item) =>
                item.name === 'limit'
                  ? {
                      ...item,
                      schema: {
                        type: 'string',
                        pattern: '^(?:[1-9]|[1-4][0-9]|50)$',
                        default: '20',
                      },
                    }
                  : item,
              ),
            ],
            description:
              'Project read access required. Current project and caller access are decided before ordering, limit and cursor lookup. The keyset cursor is bound to the project, principal and archived selector rather than carrying record data, and a cursor minted for another scope is refused as validation_failed. Summaries never include the portable payload; use detail or export for that.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/templates/{template_id}': {
        get: operation(
          'getProjectTemplate',
          'Read one reusable template and its immutable portable payload',
          {
            200: response(
              'TemplateRecord',
              'Current metadata plus the exact stored portable document.',
              etag,
            ),
          },
          {
            parameters: [projectId, templateId],
            description:
              'Project read access required. The strong ETag is the exact current metadata version, so an ordinary conditional metadata edit can send If-Match with the value just read. The payload is the immutable document captured or imported at creation; metadata edits never rewrite it.',
          },
        ),
        patch: operation(
          'updateProjectTemplate',
          'Edit only reusable-template metadata',
          {
            200: response('TemplateRecord', 'Updated template metadata.', etag),
          },
          {
            parameters: [projectId, templateId, parameter('IfMatch')],
            requestBody: jsonBody('TemplatePatch'),
            ...mutation,
            description:
              'A live human project writer session is required; a named agent or an owner API token is refused. The current metadata version is required via If-Match. Only name and description change; the immutable payload, identity, kind, scope, creator and archive state are never rewritten. An exported document that would exceed the portable limits after the edit is refused as validation_failed. Body limit: 262144 bytes.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/templates/{template_id}/export': {
        get: operation(
          'exportProjectTemplate',
          'Export the standalone portable template document',
          {
            200: response(
              'TemplateExport',
              'The immutable v1 payload overlaid with current name and description, strictly revalidated before return.',
            ),
          },
          {
            parameters: [projectId, templateId],
            description:
              'Project read access required, including a named agent read credential. Returns the `arkebraid.template` v1 document only: no task, project, workspace or principal identifiers, history, ownership or authority. Current metadata is overlaid and validated, but the export never writes. This standalone export is HTTP-only and has no MCP tool.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/templates/capture-task': {
        post: operation(
          'captureProjectTaskTemplate',
          'Capture one task subtree as a reusable task template',
          { 201: creation('TemplateRecord') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('TemplateTaskCapture'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required. The selected task must be in this project and the project writable; the planned subtree is bounded before materialisation, its local keys are remapped deterministically, and external dependency markers carry only local node and direction. Only planned task content and label metadata are captured; runtime identifiers, claims, history, review, recurrence, decisions and authority are never copied. The response is the immutable stored template. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/templates/capture-project': {
        post: operation(
          'captureProjectProjectTemplate',
          'Capture an accessible project plan as a reusable project template',
          { 201: creation('TemplateRecord') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('TemplateProjectCapture'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required. The project plan is bounded before materialisation and copies only planned project metadata, tasks and local label metadata; governance/readiness policies, settings, bindings, sources, actual actors and history are never copied. An empty forest is a valid project template. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/templates/import': {
        post: operation(
          'importProjectTemplate',
          'Import a standalone portable template document',
          { 201: creation('TemplateRecord') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('TemplateImport'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required. The wrapper is bounded and the document is strictly validated, including its compact UTF-8 size, field shape, kind-specific rooting, bounded graph and wait-cycle rules. Import is inert: it never creates tasks or applies the plan. Body limit: 1179648 bytes (the 1 MiB document plus a small wrapper).`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/templates/{template_id}/archive': {
        post: operation(
          'archiveProjectTemplate',
          'Archive or restore a reusable template',
          {
            200: response(
              'TemplateRecord',
              'Updated template metadata and archive state.',
              etag,
            ),
          },
          {
            parameters: [projectId, templateId, parameter('IfMatch')],
            requestBody: jsonBody('TemplateArchive'),
            ...mutation,
            description:
              'A live human project writer session is required. The current metadata version is required via If-Match. The immutable payload and identity are never changed; archiving and restoring update only the archive metadata and version. Archived templates cannot be applied but remain readable.',
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/templates/{template_id}/apply': {
        post: operation(
          'applyProjectTemplate',
          'Apply or clone one stored template into its scoped target',
          {
            201: response(
              'TemplateApplyResult',
              'The created target identifier plus created task and label mappings and reviewable warnings, or the stored identical result on replay.',
              {
                Location: {
                  schema: { type: 'string', format: 'uri-reference' },
                },
                'Idempotency-Replayed': replayHeader,
              },
            ),
          },
          {
            parameters: [projectId, templateId, parameter('IfMatch'), ...keyed],
            requestBody: commandBody,
            ...mutation,
            description: `${idempotency} A live human project writer session is required, and the current template version is required via If-Match; the body must be absent or an empty object. The route dispatches by the stored, immutable template kind. A task template applies only into its owning project and creates ordinary open, unassigned tasks with copied authored pull intent, date-only due dates, sibling order, mapped same-project labels, internal dependency refs, and warning-only external markers. A project template creates one wholly new project under the existing workspace-owner session fence with ordinary defaults, recreates bounded project-local labels, and never copies grants, settings, bindings or history. Readiness delivery is deferred until the final graph so no parent or blocked dependent is advertised early. An archived, stale or foreign template is refused before any effect, and replay rechecks current access.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/milestones': {
        get: operation(
          'listProjectMilestones',
          'List project milestones with bounded pagination and derived progress',
          {
            200: response(
              'MilestoneListResponse',
              'Active (or explicitly archived) milestones with one page of derived progress.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(milestoneListQuerySchema, '20').map((item) =>
                item.name === 'limit'
                  ? {
                      ...item,
                      schema: {
                        type: 'string',
                        pattern: '^(?:[1-9]|[1-4][0-9]|50)$',
                        default: '20',
                      },
                    }
                  : item,
              ),
            ],
            description:
              'Project read access required. Archived milestones are strictly opt-in via archived=true; the default list is active only. Progress counts assigned non-trashed tasks, reports cancelled separately, and never reports a group complete for an empty denominator.',
          },
        ),
        post: operation(
          'createProjectMilestone',
          'Create an optional project milestone',
          { 201: creation('MilestoneRecord') },
          {
            parameters: [projectId, ...keyed],
            requestBody: jsonBody('MilestoneCreate'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required. Name and description are authored Unicode text; the target is an optional date-only day. A new milestone starts active with version 1 and no assigned tasks.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/milestones/{milestone_id}': {
        get: operation(
          'getProjectMilestone',
          'Read one project milestone with its current revision and derived progress',
          {
            200: response(
              'MilestoneRecord',
              'Milestone record with derived progress and its strong version.',
              etag,
            ),
          },
          {
            parameters: [projectId, milestoneId],
            description:
              'Project read access required. Archived milestones remain readable with their retained history.',
          },
        ),
        patch: operation(
          'updateProjectMilestone',
          'Edit an optional milestone’s authored metadata or target',
          {
            200: response(
              'MilestoneRecord',
              'Updated milestone with its incremented version.',
              etag,
            ),
          },
          {
            parameters: [projectId, milestoneId, parameter('IfMatch')],
            requestBody: jsonBody('MilestonePatch'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required, and the current milestone version is required via If-Match. Omitted fields are unchanged; target_date null clears a target. Archived milestones keep their history but reject new authored changes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/milestones/{milestone_id}/archive': {
        post: operation(
          'archiveProjectMilestone',
          'Archive or restore a milestone without changing task state',
          {
            200: response(
              'MilestoneRecord',
              'Milestone with its new state and incremented version.',
              etag,
            ),
          },
          {
            parameters: [projectId, milestoneId, parameter('IfMatch')],
            requestBody: jsonBody('MilestoneArchive'),
            ...mutation,
            description: `${idempotency} A live human project writer session is required, and the current milestone version is required via If-Match. Archiving keeps milestone identity and history and refuses new task additions; it never changes task lifecycle, claims, dependencies or reviews. Restoring is the inverse. An already-matching state is a version-preserving no-op.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/projects/{project_id}/calendar': {
        get: operation(
          'listProjectCalendar',
          'List dated tasks and active milestone targets in an inclusive date range',
          {
            200: response(
              'CalendarListResponse',
              'One page of calendar entries in ascending day, milestone-before-task, id order.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(calendarListQuerySchema, '50'),
            ],
            description:
              'Project read access required. from_date and to_date are inclusive date-only selectors spanning at most 366 days. The projection is read-only: non-trashed tasks with a due date (terminal tasks keep their lifecycle) and active milestones with a target date. Archived milestones stay in their own view. No audit event, notification, write or lifecycle change occurs, and the cursor is bound to caller, project, range and projection.',
          },
        ),
      },
      '/api/v1/projects/{project_id}/timeline': {
        get: operation(
          'listProjectTimeline',
          'List dated tasks and active milestone targets in ascending chronological order',
          {
            200: response(
              'TimelineListResponse',
              'One page of timeline entries in ascending day, milestone-before-task, id order, with a bounded same-project dependency hint.',
            ),
          },
          {
            parameters: [
              projectId,
              ...queryParameters(timelineListQuerySchema, '50'),
            ],
            description:
              'Project read access required. from_date and to_date are inclusive date-only selectors spanning at most 366 days. The projection is read-only: non-trashed tasks with a due date (terminal tasks keep their lifecycle) and active milestones with a target date. The optional lifecycle filter reuses the existing task lifecycle vocabulary. Each task entry lists only same-project prerequisites that are on the current page; dependencies_incomplete reports that at least one visible task has a same-project prerequisite outside the page (or that the edge set was clipped) without disclosing any off-page identifier. undated_tasks is reported as the boolean has_undated_tasks: it is true when at least one in-scope task has no due date and is therefore absent from the projection, and it costs one bounded existence check rather than a project aggregate. It covers tasks only; a milestone with no target date is not reported by this hint. No audit event, notification, write, schedule or lifecycle change occurs, and the cursor is bound to caller, project, range and lifecycle filter.',
          },
        ),
      },
      '/api/v1/tasks/{task_id}/milestone': {
        get: operation(
          'getTaskMilestone',
          'Read the optional milestone membership of one accessible task',
          {
            200: response(
              'MilestoneMembership',
              'Membership with the task version from the same locked snapshot.',
              etag,
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read access required. Returns milestone_id null when the task is unassigned.',
          },
        ),
        put: operation(
          'setTaskMilestone',
          'Assign a task to one project milestone, or clear the membership',
          {
            200: response(
              'MilestoneMembership',
              'Membership with the task version, or the stored identical result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('MilestoneMembershipWrite'),
            ...mutation,
            description: `${idempotency} A live human session with current task write access is required, and the current task version is required via If-Match. milestone_id null clears the membership. A foreign, archived or missing milestone is refused before any effect. Only a genuine change advances the task ETag; task lifecycle, claims, dependencies, reviews and readiness are unchanged.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/planning': {
        get: operation(
          'getTaskPlanning',
          'Read the optional authored effort estimate of one accessible task',
          {
            200: response(
              'TaskPlanning',
              'Strict planning projection with the task version from the same locked snapshot.',
              etag,
            ),
          },
          {
            parameters: [taskId],
            description:
              'Task read access required. estimate_minutes null means unknown; an authored zero is a distinct value. The projection carries no scheduling, readiness, priority or elapsed-time semantics and changes nothing.',
          },
        ),
        patch: operation(
          'updateTaskPlanning',
          'Set or clear the authored effort estimate of one task',
          {
            200: response(
              'TaskPlanning',
              'Planning projection with the task version, or the stored identical result on replay.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskPlanningPatch'),
            ...mutation,
            description: `${idempotency} Ordinary current task write access is required, and the current task version is required via If-Match. estimate_minutes is a whole number of minutes from 0 to 1000000, or null to clear; an absent field is refused. Only a genuine change advances the task ETag and records one audit row naming the changed field. Task lifecycle, claims, reviews and readiness are unchanged, and a pending review or a held claim does not block the write.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/questions': {
        get: operation(
          'listTaskQuestions',
          'List questions for the accessible originating task',
          {
            200: response(
              'QuestionListResponse',
              'Task-scoped question page with durable latest answers.',
            ),
          },
          { parameters: [taskId, ...queryParameters(questionListQuerySchema)] },
        ),
        post: operation(
          'createTaskQuestion',
          'Ask a task question and optionally block its execution',
          { 201: creation('QuestionWriteResponse') },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskQuestionCreate'),
            ...mutation,
            description: `${idempotency} Task write ACL and current TASK version required. This is a planning action: no generation is accepted and it cannot save execution progress or release a claim. A blocker requires live unfinished work and may be added during an active claim without revoking it. The task version increments once; response ETag is question.version, and the envelope contains the updated task. Paused planning is permitted; archived new writes are rejected. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/questions/{question_id}': {
        get: operation(
          'getQuestion',
          'Read an accessible question and its full latest answer',
          {
            200: response(
              'Question',
              'Current question including retained latest answer/revision.',
              etag,
            ),
          },
          { parameters: [questionId] },
        ),
      },
      '/api/v1/questions/{question_id}/answers': {
        get: operation(
          'listQuestionAnswers',
          'Read immutable answer revisions in ascending revision order',
          {
            200: response(
              'AnswerListResponse',
              'Bounded, scoped answer history; next_cursor continues old answers explicitly.',
            ),
          },
          {
            parameters: [
              questionId,
              ...queryParameters(questionHistoryQuerySchema),
            ],
          },
        ),
        post: questionAction(
          'answerQuestion',
          'Answer explicitly or append an answer revision',
          'QuestionAnswer',
          'Only the CURRENT addressed participant or human owner may answer/revise, including before replay. Open becomes answered; answered appends a revision; withdrawn rejects. Revisions are never overwritten. Linked task version increments once. Body limit: 262144 bytes.',
        ),
      },
      '/api/v1/questions/{question_id}/history': {
        get: operation(
          'listQuestionHistory',
          'Read attributed question changes and reasons in ascending question-version order',
          {
            200: response(
              'QuestionHistoryResponse',
              'Immutable scoped question history including withdraw/reopen/reassign reasons.',
            ),
          },
          {
            parameters: [
              questionId,
              ...queryParameters(questionHistoryQuerySchema),
            ],
          },
        ),
      },
      '/api/v1/questions/{question_id}/withdraw': {
        post: questionAction(
          'withdrawQuestion',
          'Withdraw an open question with a reason',
          'QuestionReason',
          'Only the current requester or human owner may withdraw, including before replay. Open becomes withdrawn and only this question blocker is removed. Other blockers remain. Linked task version increments once. Body limit: 16384 bytes.',
        ),
      },
      '/api/v1/questions/{question_id}/reopen': {
        post: questionAction(
          'reopenQuestion',
          'Reopen an answered or withdrawn question with a reason',
          'QuestionReason',
          'Only the current requester or human owner may reopen, including before replay. The latest answer remains traceable while state becomes open; reopening a blocker requires a live unfinished originating task. No old generation is restored. Linked task version increments once. Body limit: 16384 bytes.',
        ),
      },
      '/api/v1/questions/{question_id}/reassign': {
        post: questionAction(
          'reassignQuestion',
          'Deliberately readdress a question with a reason',
          'QuestionReassign',
          'Only the current requester or human owner may reassign, including before replay. The target must be a different currently authorised participant; existing state/answer history is preserved and answer authority follows the current addressee. Linked task version increments once. Body limit: 16384 bytes.',
        ),
      },
      '/api/v1/tasks/{task_id}/results': {
        post: operation(
          'saveTaskResult',
          'Save intermediate execution progress without completion or release',
          {
            200: response(
              'TaskProgressResponse',
              'Durable attributed progress and updated task, or the recorded historical envelope.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskResult'),
            ...mutation,
            description: `${idempotency} Current task version, assignment, in-progress lifecycle and caller-bound active generation are required. Paused and newly question-blocked work permit progress; archived/trashed work rejects new writes. The task version increments once and ETag is task.version. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/handoff': {
        post: operation(
          'handoffTask',
          'Save progress, optionally ask a blocking question and release atomically',
          {
            200: response(
              'TaskHandoffResponse',
              'Durable progress, optional new question and updated task, or the historical recorded envelope.',
              { ...etag, 'Idempotency-Replayed': replayHeader },
            ),
          },
          {
            parameters: [taskId, parameter('IfMatch'), ...keyed],
            requestBody: jsonBody('TaskHandoff'),
            ...mutation,
            description: `${idempotency} Current task version, assignment, in-progress lifecycle and caller-bound active generation are required. A nonblank note or nested question is required. Progress/question/blocker/human inbox/two independent channel obligations/requested release commit together with one task version increment. Release preserves assignment/in_progress; it does not renew the generation. Paused/newly blocked work permits handoff; archived/trashed work rejects new writes. No external message or agent execution is started. ETag is task.version. Body limit: 262144 bytes.`,
          },
          true,
          true,
        ),
      },
      '/api/v1/tasks/{task_id}/progress': {
        get: operation(
          'listTaskProgress',
          'Read durable execution progress and handoffs for an accessible task',
          {
            200: response(
              'TaskProgressListResponse',
              'Bounded task-scoped progress in descending exact creation-time/ID order.',
            ),
          },
          {
            parameters: [
              taskId,
              ...queryParameters(questionHistoryQuerySchema),
            ],
          },
        ),
      },
      '/api/v1/tasks/{task_id}/activity': {
        get: operation(
          'listTaskActivity',
          'Read bounded append-only audit activity for one task',
          {
            200: response(
              'ActivityListResponse',
              'Bounded task activity timeline ordered newest first.',
            ),
          },
          {
            parameters: [taskId, ...queryParameters(activityListQuerySchema)],
            description:
              'Task read ACL required. Returns server-attributed append-only events for the task without private metadata.',
          },
        ),
      },
      '/api/v1/openapi.json': {
        get: operation(
          'getOpenApi',
          'Read the implemented authenticated API description',
          { 200: response('OpenApiDocument', 'This OpenAPI 3.1 document.') },
        ),
      },
    },
  };
}

function createCsrfParameter(): Json {
  return {
    name: 'X-CSRF-Token',
    in: 'header',
    schema: { type: 'string', minLength: 1 },
    description: 'Session-bound token obtained from GET /api/v1/auth/csrf.',
  };
}

export const openApiRoutes: FastifyPluginAsync<{ config: AuthConfig }> = async (
  app,
  { config },
) => {
  const document = createOpenApiDocument(config);
  app.get(
    '/openapi.json',
    { config: { accessPolicy: 'identity' } },
    async () => document,
  );
};
