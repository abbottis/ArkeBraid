import { describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';

describe('createDatabase', () => {
  it('rejects non-PostgreSQL and malformed URLs with generic errors', () => {
    expect(() => createDatabase('')).toThrow(/PostgreSQL/);
    expect(() => createDatabase('not a url')).toThrow(/PostgreSQL/);
    expect(() => createDatabase('postgres://')).toThrow(/PostgreSQL/);
    expect(() => createDatabase('mysql://localhost/db')).toThrow(/PostgreSQL/);
    expect(() => createDatabase('http://localhost/db')).toThrow(/PostgreSQL/);
    expect(() => createDatabase('postgres://localhost:5432')).toThrow(
      /database name/,
    );
    expect(() => createDatabase('postgres://localhost:5432/')).toThrow(
      /database name/,
    );
  });

  it('never exposes credentials in validation errors', () => {
    const secret = 'sup3rsecret';
    try {
      createDatabase(`mysql://user:${secret}@localhost/db`);
      expect.unreachable('createDatabase should reject a non-PostgreSQL URL');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(secret);
      expect(message).not.toContain('mysql://');
    }
  });

  it('creates a bounded pool and closes it without connecting', async () => {
    const database = createDatabase('postgres://user:pass@127.0.0.1:5432/db');
    expect(database.pool.options.max).toBe(10);
    expect(database.pool.options.connectionTimeoutMillis).toBe(5_000);
    expect(database.orm).toBeDefined();
    await expect(database.close()).resolves.toBeUndefined();
  });
});
