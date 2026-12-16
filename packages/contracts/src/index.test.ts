import { describe, expect, it } from 'vitest';
import {
  acceptInviteRequestSchema,
  acceptInviteResponseSchema,
  effectiveProjectRoleSchema,
  errorEnvelopeSchema,
  identityResponseSchema,
  loginRequestSchema,
  passwordSchema,
  principalSchema,
  projectMemberGrantSchema,
  projectMemberListResponseSchema,
  projectRoleSchema,
  projectSchema,
  userInvitationCreateSchema,
  userInvitationIssueResponseSchema,
  userInvitationSchema,
  workspaceRoleSchema,
  workspaceUserListResponseSchema,
  workspaceUserSchema,
  workspaceUserStateResponseSchema,
} from './index.js';

const validLogin = { login: 'owner@example.test', password: 'a'.repeat(15) };
const principal = {
  id: '00000000-0000-4000-8000-000000000001',
  workspace_id: '00000000-0000-4000-8000-000000000002',
  kind: 'human',
  display_name: 'Owner',
};

describe('passwordSchema', () => {
  it.each([
    [14, false],
    [15, true],
    [128, true],
    [129, false],
  ] as const)(
    'uses the same Unicode policy for standalone and login validation at %i code points',
    (length, accepted) => {
      const password = '😀'.repeat(length);
      expect(password.length).toBe(length * 2);
      expect(passwordSchema.safeParse(password).success).toBe(accepted);
      expect(
        loginRequestSchema.safeParse({ ...validLogin, password }).success,
      ).toBe(accepted);
      if (accepted) expect(passwordSchema.parse(password)).toBe(password);
    },
  );
});

describe('loginRequestSchema', () => {
  it('canonicalizes only the login', () => {
    const password = '  mot de passe e\u0301 😀  ';
    expect(
      loginRequestSchema.parse({ login: '  OWNER@Example.Test  ', password }),
    ).toEqual({ login: 'owner@example.test', password });
  });

  it.each([
    'ab',
    'a'.repeat(129),
    'has space',
    'ärger',
    'owner/test',
    'owner\nname',
  ])('rejects invalid login %j', (login) => {
    expect(loginRequestSchema.safeParse({ ...validLogin, login }).success).toBe(
      false,
    );
  });

  it.each(['abc', 'a'.repeat(128), 'a._@+-0123'])(
    'accepts the login boundary and character set %j',
    (login) => {
      expect(loginRequestSchema.parse({ ...validLogin, login }).login).toBe(
        login,
      );
    },
  );

  it('counts password Unicode code points and permits the full UTF-8 bound', () => {
    for (const password of ['😀'.repeat(15), '😀'.repeat(128)]) {
      expect(
        loginRequestSchema.parse({ ...validLogin, password }).password,
      ).toBe(password);
    }
    expect(new TextEncoder().encode('😀'.repeat(128)).byteLength).toBe(512);
  });

  it.each([
    'a'.repeat(14),
    '😀'.repeat(14),
    'a'.repeat(129),
    '😀'.repeat(129),
    `${'a'.repeat(15)}\uD800`,
    `${'a'.repeat(15)}\uDC00`,
  ])('rejects a password outside its character/encoding bounds', (password) => {
    expect(
      loginRequestSchema.safeParse({ ...validLogin, password }).success,
    ).toBe(false);
  });

  it('does not normalize canonically equivalent passwords', () => {
    const decomposed = 'e\u0301'.repeat(15);
    const composed = decomposed.normalize('NFC');
    expect(
      loginRequestSchema.parse({ ...validLogin, password: decomposed })
        .password,
    ).toBe(decomposed);
    expect(
      loginRequestSchema.parse({ ...validLogin, password: composed }).password,
    ).toBe(composed);
    expect(decomposed).not.toBe(composed);
  });

  it.each([
    null,
    [],
    {},
    { login: validLogin.login, password: 12345 },
    { login: 12345, password: validLogin.password },
    { ...validLogin, principalId: principal.id },
  ])('rejects malformed or unexpected login fields', (input) => {
    expect(loginRequestSchema.safeParse(input).success).toBe(false);
  });
});

describe('identity contracts', () => {
  it('accepts only the public human or agent identity', () => {
    for (const kind of ['human', 'agent']) {
      const value = { principal: { ...principal, kind } };
      expect(identityResponseSchema.parse(value)).toEqual(value);
    }
  });

  it.each([
    { ...principal, id: 'not-a-uuid' },
    { ...principal, workspace_id: 'foreign-selector' },
    { ...principal, kind: 'owner' },
    { ...principal, display_name: null },
    { ...principal, password_hash: 'must-not-escape' },
  ])('rejects malformed identities and private fields', (value) => {
    expect(principalSchema.safeParse(value).success).toBe(false);
  });

  it('rejects unknown envelope fields', () => {
    expect(
      identityResponseSchema.safeParse({ principal, token: 'private' }).success,
    ).toBe(false);
  });
});

describe('role contracts', () => {
  it.each(['owner', 'member'] as const)('accepts workspace role %s', (role) => {
    expect(workspaceRoleSchema.parse(role)).toBe(role);
  });

  it.each(['viewer', 'contributor', 'maintainer'] as const)(
    'accepts project role %s',
    (role) => {
      expect(projectRoleSchema.parse(role)).toBe(role);
    },
  );

  it.each(['owner', 'maintainer', 'contributor', 'viewer'] as const)(
    'accepts effective project role %s',
    (role) => {
      expect(effectiveProjectRoleSchema.parse(role)).toBe(role);
    },
  );

  it.each([
    ['workspaceRoleSchema', workspaceRoleSchema, 'viewer'],
    ['projectRoleSchema', projectRoleSchema, 'owner'],
    ['effectiveProjectRoleSchema', effectiveProjectRoleSchema, 'admin'],
  ] as const)('rejects a foreign %s value', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});

describe('identityResponseSchema workspace role', () => {
  it('parses identities recorded before workspace roles existed', () => {
    expect(identityResponseSchema.parse({ principal })).toEqual({ principal });
    expect(identityResponseSchema.parse({ principal })).not.toHaveProperty(
      'workspace_role',
    );
  });

  it.each(['owner', 'member'] as const)(
    'attaches workspace role %s without altering the principal',
    (workspace_role) => {
      expect(
        identityResponseSchema.parse({ principal, workspace_role }),
      ).toEqual({ principal, workspace_role });
    },
  );

  it.each(['viewer', 'admin', null])(
    'rejects an invalid workspace role %j',
    (workspace_role) => {
      expect(
        identityResponseSchema.safeParse({ principal, workspace_role }).success,
      ).toBe(false);
    },
  );
});

describe('projectSchema current role', () => {
  const baseProject = {
    id: '00000000-0000-4000-8000-000000000003',
    workspace_id: principal.workspace_id,
    name: 'Plan',
    description: '',
    objective: '',
    working_rules: '',
    status: 'active',
    version: 1,
    created_at: '2026-11-19T12:00:00.000Z',
    updated_at: '2026-11-19T12:00:00.000Z',
  };

  it('parses project projections recorded before member grants', () => {
    expect(projectSchema.parse(baseProject)).toMatchObject(baseProject);
    expect(projectSchema.parse(baseProject)).not.toHaveProperty('current_role');
  });

  it.each(['owner', 'maintainer', 'contributor', 'viewer'] as const)(
    'preserves current role %s',
    (current_role) => {
      expect(
        projectSchema.parse({ ...baseProject, current_role }).current_role,
      ).toBe(current_role);
    },
  );

  it.each(['admin', 'member', 1])(
    'rejects an invalid current role %j',
    (current_role) => {
      expect(
        projectSchema.safeParse({ ...baseProject, current_role }).success,
      ).toBe(false);
    },
  );
});

describe('project member contracts', () => {
  const member = {
    principal_id: '00000000-0000-4000-8000-000000000004',
    display_name: 'Maya',
    status: 'active',
    role: 'contributor',
  };
  const availableHuman = {
    principal_id: '00000000-0000-4000-8000-000000000005',
    display_name: 'Noor',
  };

  it('accepts a grant for a project role only', () => {
    for (const role of ['viewer', 'contributor', 'maintainer']) {
      expect(projectMemberGrantSchema.parse({ role })).toEqual({ role });
    }
    expect(projectMemberGrantSchema.safeParse({ role: 'owner' }).success).toBe(
      false,
    );
    expect(
      projectMemberGrantSchema.safeParse({ role: 'contributor', force: true })
        .success,
    ).toBe(false);
  });

  it('round-trips a member list with available humans', () => {
    const response = {
      members: [member],
      available_humans: [availableHuman],
      returned: 1,
    };
    expect(projectMemberListResponseSchema.parse(response)).toEqual(response);
  });

  it.each([
    {
      members: [{ ...member, role: 'owner' }],
      available_humans: [],
      returned: 1,
    },
    {
      members: [{ ...member, status: 'invited' }],
      available_humans: [],
      returned: 1,
    },
    { members: [], available_humans: [], returned: -1 },
    { members: [], available_humans: [], returned: 1.5 },
    { members: [], available_humans: [], returned: 1, extra: true },
    {
      members: [],
      available_humans: [{ ...availableHuman, id: 'forged' }],
      returned: 1,
    },
  ])('rejects malformed member lists', (value) => {
    expect(projectMemberListResponseSchema.safeParse(value).success).toBe(
      false,
    );
  });
});

describe('errorEnvelopeSchema', () => {
  const error = {
    code: 'unauthenticated',
    message: 'errors.unauthenticated',
    request_id: 'request-1',
  };

  it('accepts stable machine codes with a request reference', () => {
    expect(errorEnvelopeSchema.parse({ error })).toEqual({ error });
    expect(
      errorEnvelopeSchema.parse({
        error: { ...error, code: 'notification_binding_unavailable' },
      }).error.code,
    ).toBe('notification_binding_unavailable');
  });

  it.each([
    { error: { ...error, code: 'database_secret' } },
    { error: { ...error, request_id: 1 } },
    { error: { ...error, cause: 'sensitive details' } },
    { error, debug: 'sensitive details' },
    { code: error.code, message: error.message, request_id: error.request_id },
  ])('rejects malformed errors and unexpected detail', (value) => {
    expect(errorEnvelopeSchema.safeParse(value).success).toBe(false);
  });
});

describe('user invitation contracts', () => {
  const projectId = '00000000-0000-4000-8000-000000000006';

  it('accepts an invitation without a project grant and canonicalizes the login', () => {
    expect(
      userInvitationCreateSchema.parse({
        login: '  New.User@Example.Test  ',
        display_name: 'New User',
      }),
    ).toEqual({ login: 'new.user@example.test', display_name: 'New User' });
  });

  it.each(['viewer', 'contributor', 'maintainer'] as const)(
    'accepts an invitation with a %s project grant',
    (project_role) => {
      expect(
        userInvitationCreateSchema.parse({
          login: 'new.user@example.test',
          display_name: 'New User',
          project_id: projectId,
          project_role,
        }),
      ).toEqual({
        login: 'new.user@example.test',
        display_name: 'New User',
        project_id: projectId,
        project_role,
      });
    },
  );

  it.each([
    {
      login: 'new.user@example.test',
      display_name: 'New User',
      project_id: projectId,
    },
    {
      login: 'new.user@example.test',
      display_name: 'New User',
      project_role: 'viewer',
    },
    {
      login: 'new.user@example.test',
      display_name: 'New User',
      project_id: projectId,
      project_role: 'owner',
    },
    { login: 'no', display_name: 'New User' },
    { login: 'new.user@example.test', display_name: '' },
    {
      login: 'new.user@example.test',
      display_name: 'New User',
      extra: true,
    },
  ])('rejects an incomplete or malformed invitation %j', (value) => {
    expect(userInvitationCreateSchema.safeParse(value).success).toBe(false);
  });

  const invitation = {
    id: '00000000-0000-4000-8000-000000000010',
    login: 'invited@example.test',
    display_name: 'Invited',
    project_id: null,
    project_role: null,
    state: 'pending',
    expires_at: '2026-12-17T12:00:00.000Z',
    accepted_at: null,
    revoked_at: null,
    created_at: '2026-12-16T12:00:00.000Z',
  };

  it('round-trips a pending invitation and its issue response', () => {
    expect(userInvitationSchema.parse(invitation)).toEqual(invitation);
    const issued = { invitation, invite_token: 'invite-token' };
    expect(userInvitationIssueResponseSchema.parse(issued)).toEqual(issued);
  });

  it.each(['pending', 'accepted', 'revoked', 'expired'] as const)(
    'accepts invitation state %s',
    (state) => {
      expect(userInvitationSchema.parse({ ...invitation, state }).state).toBe(
        state,
      );
    },
  );

  it.each([
    { ...invitation, state: 'declined' },
    { ...invitation, project_role: 'owner' },
    { ...invitation, expires_at: 'not-a-date' },
  ])('rejects malformed invitation projections %j', (value) => {
    expect(userInvitationSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    { invitation, invite_token: '' },
    { invitation: { ...invitation, state: 'declined' }, invite_token: 'token' },
    { invitation, invite_token: 'token', token: 'private' },
  ])('rejects malformed invitation issue responses %j', (value) => {
    expect(userInvitationIssueResponseSchema.safeParse(value).success).toBe(
      false,
    );
  });
});

describe('workspace user contracts', () => {
  const workspaceUser = {
    principal_id: '00000000-0000-4000-8000-000000000011',
    display_name: 'Maya',
    status: 'active',
    workspace_role: 'member',
    login: 'maya@example.test',
    project_count: 2,
    created_at: '2026-12-16T12:00:00.000Z',
  };
  const invitation = {
    id: '00000000-0000-4000-8000-000000000010',
    login: 'invited@example.test',
    display_name: 'Invited',
    project_id: null,
    project_role: null,
    state: 'pending',
    expires_at: '2026-12-17T12:00:00.000Z',
    accepted_at: null,
    revoked_at: null,
    created_at: '2026-12-16T12:00:00.000Z',
  };

  it('round-trips a workspace user list with invitations', () => {
    const response = {
      users: [workspaceUser],
      invitations: [invitation],
      returned: 1,
    };
    expect(workspaceUserListResponseSchema.parse(response)).toEqual(response);
    expect(workspaceUserSchema.parse(workspaceUser)).toEqual(workspaceUser);
  });

  it('accepts a disabled user without a login and a zero project count', () => {
    expect(
      workspaceUserSchema.parse({
        ...workspaceUser,
        status: 'disabled',
        login: null,
        project_count: 0,
      }).status,
    ).toBe('disabled');
  });

  it('returns the workspace role bound to the principal', () => {
    expect(
      acceptInviteResponseSchema.parse({
        principal,
        workspace_role: 'member',
      }),
    ).toEqual({ principal, workspace_role: 'member' });
    expect(
      acceptInviteResponseSchema.safeParse({
        principal,
        workspace_role: 'viewer',
      }).success,
    ).toBe(false);
  });

  it.each([
    { ...workspaceUser, status: 'invited' },
    { ...workspaceUser, workspace_role: 'viewer' },
    { ...workspaceUser, project_count: -1 },
    { ...workspaceUser, project_count: 1.5 },
    { ...workspaceUser, login: 7 },
    { ...workspaceUser, created_at: 'not-a-date' },
  ])('rejects malformed workspace users %j', (value) => {
    expect(workspaceUserSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    { users: [], invitations: [], returned: -1 },
    { users: [], invitations: [], returned: 1.5 },
    { users: [workspaceUser], invitations: [], returned: 1, extra: true },
    {
      users: [],
      invitations: [{ ...invitation, state: 'declined' }],
      returned: 0,
    },
  ])('rejects malformed workspace user lists %j', (value) => {
    expect(workspaceUserListResponseSchema.safeParse(value).success).toBe(
      false,
    );
  });

  it.each(['active', 'disabled'] as const)(
    'accepts workspace user state %s',
    (status) => {
      expect(
        workspaceUserStateResponseSchema.parse({
          principal_id: workspaceUser.principal_id,
          status,
        }).status,
      ).toBe(status);
    },
  );

  it('rejects a workspace user state response without a principal binding', () => {
    expect(
      workspaceUserStateResponseSchema.safeParse({ status: 'active' }).success,
    ).toBe(false);
  });
});

describe('acceptInviteRequestSchema', () => {
  const valid = { token: 'a'.repeat(16), password: 'a'.repeat(15) };

  it('accepts a bounded invite token and a policy-compliant password', () => {
    expect(acceptInviteRequestSchema.parse(valid)).toEqual(valid);
    expect(
      acceptInviteRequestSchema.parse({ ...valid, display_name: 'New User' }),
    ).toEqual({ ...valid, display_name: 'New User' });
  });

  it.each(['a'.repeat(15), 'a'.repeat(257), '  short  '])(
    'rejects an invite token outside its bounds',
    (token) => {
      expect(
        acceptInviteRequestSchema.safeParse({ ...valid, token }).success,
      ).toBe(false);
    },
  );

  it.each([
    ['a'.repeat(14), false],
    ['a'.repeat(15), true],
    ['😀'.repeat(14), false],
    ['😀'.repeat(15), true],
    ['a'.repeat(129), false],
  ] as const)('enforces the password policy at %j', (password, accepted) => {
    expect(
      acceptInviteRequestSchema.safeParse({ ...valid, password }).success,
    ).toBe(accepted);
  });

  it.each([
    { ...valid, password: 12345 },
    { ...valid, token: 12345 },
    { ...valid, extra: true },
    { token: valid.token },
  ])('rejects malformed accept invite payloads %j', (value) => {
    expect(acceptInviteRequestSchema.safeParse(value).success).toBe(false);
  });
});
