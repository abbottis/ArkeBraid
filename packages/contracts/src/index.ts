import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  optionalRepositoryMetadata,
  repoUrlSchema,
} from './core.js';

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

export const principalSchema = z.strictObject({
  id: z.uuid(),
  workspace_id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});

export const identityResponseSchema = z.strictObject({
  principal: principalSchema,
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
      'conflict_dependency_cycle',
      'conflict_dependency_exists',
      'task_grouping',
      'conflict_open_children',
      'conflict_hierarchy',
    ]),
    message: z.string(),
    request_id: z.string(),
  }),
});

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type Principal = z.infer<typeof principalSchema>;
export type IdentityResponse = z.infer<typeof identityResponseSchema>;

export const AUTH_LIMITS = {
  loginIpMax: 10,
  loginAccountMax: 10,
  loginWindowMs: 60_000,
  csrfMax: 30,
  agentTokenMax: 120,
  agentWindowMs: 60_000,
} as const;

export const projectIdSchema = z.uuid();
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

export const projectSchema = z.strictObject({
  id: projectIdSchema,
  workspace_id: z.uuid(),
  name: z.string(),
  description: z.string(),
  objective: z.string(),
  working_rules: z.string(),
  // The idempotency ledger can replay project views recorded before P3.4.
  repo_url: repoUrlSchema.nullable().default(null),
  repo_default_branch: z.string().nullable().default(null),
  repo_monorepo_dir: z.string().nullable().default(null),
  status: z.enum(['active', 'paused', 'archived']),
  version: z.number().int().positive(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export const projectListResponseSchema = z.strictObject({
  projects: z.array(projectSchema),
  returned: z.number().int().nonnegative(),
  next_cursor: projectIdSchema.nullable(),
});
export type ProjectPatch = z.infer<typeof projectPatchSchema>;

export * from './preferences.js';
export * from './project-view-preferences.js';
export * from './core.js';
export * from './ideas.js';
export * from './activity.js';
export * from './comments.js';
export * from './search.js';
export * from './questions.js';
export * from './notifications.js';
