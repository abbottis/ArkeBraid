import { z } from 'zod';
import {
  agentCapabilitySchema,
  agentPresetSchema,
} from './agent-capabilities.js';
import { authoredNameSchema, authoredTextSchema } from './core.js';
import { projectIdSchema } from './projects.js';

export const agentIdSchema = z.uuid();
export const agentTokenIdSchema = z.uuid();
export const agentNameSchema = authoredNameSchema;
export const agentTokenLabelSchema = authoredTextSchema(200);
export const agentGrantLevelSchema = z.enum(['read', 'write']);

export const agentSummarySchema = z.strictObject({
  id: agentIdSchema,
  name: agentNameSchema,
  status: z.enum(['active', 'disabled']),
  created_at: z.iso.datetime(),
});

export const agentTokenMetadataSchema = z.strictObject({
  id: agentTokenIdSchema,
  agent_id: agentIdSchema,
  label: agentTokenLabelSchema,
  expires_at: z.iso.datetime(),
  revoked_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});

export const agentGrantMetadataSchema = z.strictObject({
  project_id: projectIdSchema,
  project_name: authoredNameSchema,
  level: agentGrantLevelSchema,
  pull_enabled: z.boolean(),
});

export const agentCreateSchema = z.strictObject({
  name: agentNameSchema,
});

export const agentListResponseSchema = z.strictObject({
  agents: z.array(agentSummarySchema),
  api_origin: z.url(),
});

export const agentResponseSchema = z.strictObject({
  agent: agentSummarySchema,
});

export const agentDetailResponseSchema = z.strictObject({
  agent: agentSummarySchema,
  tokens: z.array(agentTokenMetadataSchema),
  grants: z.array(agentGrantMetadataSchema),
});

export const agentTokenIssueSchema = z.strictObject({
  label: agentTokenLabelSchema.default(''),
  expires_at: z.iso.datetime(),
});

export const agentTokenIssueResponseSchema = z.strictObject({
  token: agentTokenMetadataSchema,
  token_value: z.string().min(1),
  api_origin: z.url(),
});

export const agentTokenRevokeResponseSchema = z.strictObject({
  token_id: agentTokenIdSchema,
  revoked: z.boolean(),
});

export const agentGrantSchema = z
  .strictObject({
    level: agentGrantLevelSchema,
    pull_enabled: z.boolean(),
    // Omitted keeps the stored preset (legacy for a new grant); an explicit
    // null is the owner's authorized clear. Null is allowed on a read grant
    // so a dormant preset survives a downgrade.
    preset: agentPresetSchema.nullish(),
  })
  .refine((value) => value.level === 'write' || !value.pull_enabled, {
    message: 'Pull access requires write.',
  });

export const agentGrantResponseSchema = z.strictObject({
  grant: agentGrantMetadataSchema,
  changed: z.boolean(),
});

/**
 * Explicit owner-session read of one agent's grant, including the stored
 * preset (`null` is legacy) and the capability set it currently grants.
 * Distinct from the legacy grant metadata shape, which never carries a
 * preset.
 */
export const agentGrantCapabilitiesSchema = z.strictObject({
  project_id: projectIdSchema,
  project_name: authoredNameSchema,
  level: agentGrantLevelSchema,
  pull_enabled: z.boolean(),
  preset: agentPresetSchema.nullable(),
  capabilities: z.array(agentCapabilitySchema),
});

export const agentGrantCapabilitiesResponseSchema = z.strictObject({
  grant: agentGrantCapabilitiesSchema,
});

export const agentGrantRevokeResponseSchema = z.strictObject({
  project_id: projectIdSchema,
  agent_id: agentIdSchema,
  revoked: z.boolean(),
});
