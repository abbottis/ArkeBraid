import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  optionalRepositoryMetadata,
  projectReadinessPolicySchema,
} from './core.js';
import { projectIdSchema } from './projects.js';
import { workspaceRoleSchema } from './roles.js';

const unpairedSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const utf8 = new TextEncoder();

// Passwords are opaque: preserve whitespace and their original Unicode form.
export const passwordSchema = z
  .string()
  .refine((value) => {
    const codePoints = Array.from(value).length;
    return codePoints >= 15 && codePoints <= 128;
  })
  .refine((value) => !unpairedSurrogate.test(value))
  .refine((value) => utf8.encode(value).byteLength <= 512);

export const loginRequestSchema = z.strictObject({
  login: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(128)
    .regex(/^[a-z0-9._@+-]+$/),
  password: passwordSchema,
});

export const acceptInviteRequestSchema = z.strictObject({
  token: z.string().trim().min(16).max(256),
  password: passwordSchema,
  display_name: authoredNameSchema.optional(),
});

export const principalSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});

export const identityResponseSchema = z.strictObject({
  principal: principalSchema,
  // Optional so pre-milestone identity projections keep parsing.
  workspace_role: workspaceRoleSchema.optional(),
});

export const errorEnvelopeSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum([
      'validation_failed',
      'unauthenticated',
      'forbidden',
      'not_found',
      'notification_binding_unavailable',
      'rate_limited',
      'internal_error',
      'service_unavailable',
      'conflict_stale_version',
      'project_archived',
      'project_paused',
      'idempotency_conflict',
      'task_trashed',
      'idea_trashed',
      'conflict_idea_converted',
      'invalid_transition',
      'conflict_existing_claim',
      'conflict_foreign_claim',
      'claim_required',
      'claim_invalid_generation',
      'blocked_question',
      'blocked_prerequisite',
      'blocked_manual',
      'not_ready_for_handoff',
      'conflict_dependency_cycle',
      'conflict_dependency_exists',
      'conflict_cross_project_dependency',
      'task_grouping',
      'conflict_open_children',
      'conflict_hierarchy',
      'conflict_label_exists',
      'conflict_link_exists',
      'webhook_not_configured',
      // WP09: review-required completion is refused, and a decision without a
      // live pending request is rejected.
      'review_required',
      'review_not_pending',
      'review_not_required',
      'review_stale_criterion',
    ]),
    message: z.string(),
    request_id: z.string(),
  }),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type AcceptInviteRequest = z.infer<typeof acceptInviteRequestSchema>;
export type Principal = z.infer<typeof principalSchema>;
export type IdentityResponse = z.infer<typeof identityResponseSchema>;

export const acceptInviteResponseSchema = z.strictObject({
  principal: principalSchema,
  workspace_role: workspaceRoleSchema,
});
export type AcceptInviteResponse = z.infer<typeof acceptInviteResponseSchema>;

export const loginSuccessResponseSchema = z.strictObject({
  principal: principalSchema,
  workspace_role: workspaceRoleSchema.optional(),
  csrf_token: z.string().min(1),
});

export const loginChallengeResponseSchema = z.strictObject({
  mfa_required: z.literal(true),
  csrf_token: z.string().min(1),
});

export const loginResponseSchema = z.union([
  loginSuccessResponseSchema,
  loginChallengeResponseSchema,
]);

export type LoginSuccessResponse = z.infer<typeof loginSuccessResponseSchema>;
export type LoginChallengeResponse = z.infer<
  typeof loginChallengeResponseSchema
>;
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const AUTH_LIMITS = {
  loginIpMax: 10,
  loginWindowMs: 60_000,
  csrfMax: 30,
  agentTokenMax: 120,
  agentWindowMs: 60_000,
} as const;

const projectSimpleLifecycleActions = ['pause', 'resume', 'archive'] as const;
export const projectLifecycleActions = [
  ...projectSimpleLifecycleActions,
  'unarchive',
] as const;
export const projectUnarchiveSchema = z.strictObject({
  status: z.enum(['active', 'paused']),
});
export const projectLifecycleCommandSchema = z.union([
  z.strictObject({ action: z.enum(projectSimpleLifecycleActions) }),
  projectUnarchiveSchema.extend({ action: z.literal('unarchive') }),
]);
export type ProjectLifecycleCommand = z.infer<
  typeof projectLifecycleCommandSchema
>;

export const projectPatchSchema = z
  .strictObject({
    name: authoredNameSchema.optional(),
    description: authoredTextSchema(20_000).optional(),
    objective: authoredTextSchema(20_000).optional(),
    working_rules: authoredTextSchema(20_000).optional(),
    readiness_policy: projectReadinessPolicySchema.optional(),
    ...optionalRepositoryMetadata,
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export const projectListQuerySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .default(25),
  cursor: projectIdSchema.optional(),
});

export type ProjectPatch = z.infer<typeof projectPatchSchema>;

export * from './agents.js';
export * from './agent-capabilities.js';
export * from './preferences.js';
export * from './project-view-preferences.js';
export * from './saved-views.js';
export * from './core.js';
export * from './links.js';
export * from './artifacts.js';
export * from './projects.js';
export * from './roles.js';
export * from './context.js';
export * from './ideas.js';
export * from './activity.js';
export * from './comments.js';
export * from './search.js';
export * from './questions.js';
export * from './decisions.js';
export * from './notifications.js';
export * from './reminders.js';
export * from './recurrence.js';
export * from './labels.js';
export * from './portability.js';
export * from './templates.js';
export * from './milestones.js';
export * from './task-planning.js';
export * from './calendar.js';
export * from './timeline.js';
export * from './evidence.js';
export * from './reviews.js';
export * from './webhooks.js';
export * from './security.js';
export * from './context-snapshots.js';
