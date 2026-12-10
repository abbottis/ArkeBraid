import { describe, expect, it } from 'vitest';
import {
  errorEnvelopeSchema,
  identityResponseSchema,
  loginRequestSchema,
  passwordSchema,
  principalSchema,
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
