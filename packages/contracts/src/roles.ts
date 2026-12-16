import { z } from 'zod';

export const workspaceRoleSchema = z.enum(['owner', 'member']);
export const projectRoleSchema = z.enum([
  'viewer',
  'contributor',
  'maintainer',
]);
export const effectiveProjectRoleSchema = z.enum([
  'owner',
  'maintainer',
  'contributor',
  'viewer',
]);

export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type ProjectRole = z.infer<typeof projectRoleSchema>;
export type EffectiveProjectRole = z.infer<typeof effectiveProjectRoleSchema>;

// Human subusers can be granted a project role without becoming workspace owners.
export const projectMemberSchema = z.strictObject({
  principal_id: z.uuid(),
  display_name: z.string(),
  status: z.enum(['active', 'disabled']),
  role: projectRoleSchema,
});

export const availableWorkspaceHumanSchema = z.strictObject({
  principal_id: z.uuid(),
  display_name: z.string(),
});

export const projectMemberListResponseSchema = z.strictObject({
  members: z.array(projectMemberSchema),
  available_humans: z.array(availableWorkspaceHumanSchema),
  returned: z.number().int().nonnegative(),
});

export const projectMemberGrantSchema = z.strictObject({
  role: projectRoleSchema,
});

export const projectMemberRevokeResponseSchema = z.strictObject({
  project_id: z.uuid(),
  principal_id: z.uuid(),
  revoked: z.boolean(),
});

export type ProjectMember = z.infer<typeof projectMemberSchema>;
export type AvailableWorkspaceHuman = z.infer<
  typeof availableWorkspaceHumanSchema
>;
export type ProjectMemberListResponse = z.infer<
  typeof projectMemberListResponseSchema
>;
export type ProjectMemberGrant = z.infer<typeof projectMemberGrantSchema>;
export type ProjectMemberRevokeResponse = z.infer<
  typeof projectMemberRevokeResponseSchema
>;
