import { describe, expect, it } from 'vitest';
import { AuthHttpError } from '../auth/errors.js';
import { expectedVersion } from './projects.js';
import { idempotencyKey, requireEmptyBody } from './requests.js';

function failure(operation: () => unknown, status: number, code: string): void {
  expect(operation).toThrow(AuthHttpError);
  try {
    operation();
  } catch (error) {
    expect(error).toMatchObject({ statusCode: status, code });
  }
}

describe('versioned and idempotent HTTP commands', () => {
  it('accepts only the released positive strong numeric version range', () => {
    expect(expectedVersion('"1"')).toBe(1);
    expect(expectedVersion('"2147483647"')).toBe(2_147_483_647);
    for (const value of [
      undefined,
      '1',
      '*',
      'W/"1"',
      '"1", "2"',
      '"0"',
      '"01"',
      '"-1"',
      '"2147483648"',
    ]) {
      failure(() => expectedVersion(value), 409, 'conflict_stale_version');
    }
  });
  it('rejects missing, ambiguous, oversized, or non-ASCII keys without echoing values', () => {
    expect(idempotencyKey('planning:task-001')).toBe('planning:task-001');
    for (const value of [
      undefined,
      ['planning:task-001', 'planning:task-002'],
      'short',
      'a'.repeat(129),
      'private/key',
      'café-001',
      'hidden\r\nvalue',
    ]) {
      failure(() => idempotencyKey(value), 400, 'validation_failed');
    }
    expect(() => idempotencyKey('fixture-private-value!')).toThrow(
      'A valid Idempotency-Key is required.',
    );
  });
  it('permits absent or strict empty JSON command bodies only', () => {
    expect(() => requireEmptyBody(undefined)).not.toThrow();
    expect(() => requireEmptyBody({})).not.toThrow();
    for (const body of [
      null,
      [],
      '',
      0,
      false,
      { version: 1 },
      { actor: { id: 'fixture' } },
      { lifecycle: 'done' },
      { project_id: 'fixture' },
    ]) {
      failure(() => requireEmptyBody(body), 400, 'validation_failed');
    }
  });
});
