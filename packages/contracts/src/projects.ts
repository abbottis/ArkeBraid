import { z } from 'zod';
import { projectReadinessPolicySchema, repoUrlSchema } from './core.js';
import { effectiveProjectRoleSchema } from './roles.js';

export const projectIdSchema = z.uuid();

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
  // The idempotency ledger can replay project views recorded before P5.1.
  readiness_policy: projectReadinessPolicySchema.default({
    mode: 'advisory',
    require_description: true,
    require_acceptance_criteria: false,
  }),
  status: z.enum(['active', 'paused', 'archived']),
  // Optional so project projections recorded before member grants keep parsing.
  current_role: effectiveProjectRoleSchema.optional(),
  version: z.number().int().positive(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const projectListResponseSchema = z.strictObject({
  projects: z.array(projectSchema),
  returned: z.number().int().nonnegative(),
  next_cursor: projectIdSchema.nullable(),
});
