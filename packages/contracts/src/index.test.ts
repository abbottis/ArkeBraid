import { describe, expect, it } from 'vitest';
import {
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
  workspaceRoleSchema,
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
