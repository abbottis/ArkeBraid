import { z } from 'zod';
import { authoredNameSchema } from './core.js';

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

export const userInvitationCreateSchema = z
  .strictObject({
    login: z
      .string()
      .trim()
      .toLowerCase()
      .min(3)
      .max(128)
      .regex(/^[a-z0-9._@+-]+$/),
    display_name: authoredNameSchema,
    project_id: z.uuid().optional(),
    project_role: projectRoleSchema.optional(),
  })
  .refine(
    (value) =>
      (value.project_id === undefined) === (value.project_role === undefined),
    'project_id and project_role must be provided together.',
  );

export const userInvitationSchema = z.strictObject({
  id: z.uuid(),
  login: z.string(),
  display_name: z.string(),
  project_id: z.uuid().nullable(),
  project_role: projectRoleSchema.nullable(),
  state: z.enum(['pending', 'accepted', 'revoked', 'expired']),
  expires_at: z.iso.datetime(),
  accepted_at: z.iso.datetime().nullable(),
  revoked_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});

export const userInvitationIssueResponseSchema = z.strictObject({
  invitation: userInvitationSchema,
  invite_token: z.string().min(1),
});

export const workspaceUserSchema = z.strictObject({
  principal_id: z.uuid(),
  display_name: z.string(),
  status: z.enum(['active', 'disabled']),
  workspace_role: workspaceRoleSchema,
  login: z.string().nullable(),
  project_count: z.number().int().nonnegative(),
  created_at: z.iso.datetime(),
});

export const workspaceUserListResponseSchema = z.strictObject({
  users: z.array(workspaceUserSchema),
  invitations: z.array(userInvitationSchema),
  returned: z.number().int().nonnegative(),
});

export const workspaceUserStateResponseSchema = z.strictObject({
  principal_id: z.uuid(),
  status: z.enum(['active', 'disabled']),
});

export type UserInvitationCreate = z.infer<typeof userInvitationCreateSchema>;
export type UserInvitation = z.infer<typeof userInvitationSchema>;
export type UserInvitationIssueResponse = z.infer<
  typeof userInvitationIssueResponseSchema
>;
export type WorkspaceUser = z.infer<typeof workspaceUserSchema>;
export type WorkspaceUserListResponse = z.infer<
  typeof workspaceUserListResponseSchema
>;
export type WorkspaceUserStateResponse = z.infer<
  typeof workspaceUserStateResponseSchema
>;
