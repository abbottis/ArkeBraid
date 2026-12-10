import { describe, expect, it, vi } from 'vitest';
import argon2 from 'argon2';
import {
  PASSWORD_POLICY,
  PasswordCapacityError,
  PasswordOperationError,
  hashPassword,
  preparePasswordVerifier,
  verifyPassword,
} from './password.js';

const validPassword = 'correct horse battery';

describe('password hashing', () => {
  it('hashes with the documented Argon2id policy and verifies a round trip', async () => {
    const hash = await hashPassword(validPassword);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await verifyPassword(hash, validPassword)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword(validPassword);
    expect(await verifyPassword(hash, 'wrong horse battery')).toBe(false);
  });

  it('preserves whitespace and Unicode code points without normalization', async () => {
    const password = '  🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒  ';
    const hash = await hashPassword(password);
    expect(await verifyPassword(hash, password)).toBe(true);
    expect(await verifyPassword(hash, password.trim())).toBe(false);
  });

  it('accepts exactly 128 code points at the 512 UTF-8 byte boundary', async () => {
    const password = '😀'.repeat(128);
    expect(Array.from(password)).toHaveLength(128);
    expect(Buffer.byteLength(password, 'utf8')).toBe(512);
    const hash = await hashPassword(password);
    expect(await verifyPassword(hash, password)).toBe(true);
  });

  it('rejects fewer than 15 code points', async () => {
    await expect(hashPassword('a'.repeat(14))).rejects.toBeInstanceOf(
      PasswordOperationError,
    );
  });

  it('rejects more than 128 code points', async () => {
    await expect(hashPassword('a'.repeat(129))).rejects.toBeInstanceOf(
      PasswordOperationError,
    );
  });

  it('rejects unpaired surrogates', async () => {
    await expect(hashPassword('\uD800'.repeat(15))).rejects.toBeInstanceOf(
      PasswordOperationError,
    );
  });

  it('returns false for a malformed stored hash', async () => {
    expect(await verifyPassword('not-an-argon2-hash', validPassword)).toBe(
      false,
    );
  });

  it('propagates capacity overload instead of reporting a wrong password', async () => {
    const verify = vi
      .spyOn(argon2, 'verify')
      .mockRejectedValue(new PasswordCapacityError());
    await expect(
      verifyPassword('stored-hash', validPassword),
    ).rejects.toMatchObject({
      code: 'PASSWORD_CAPACITY_EXCEEDED',
    });
    verify.mockRestore();
  });

  it('uses the prepared dummy hash for an unknown account', async () => {
    await preparePasswordVerifier();
    expect(await verifyPassword(undefined, validPassword)).toBe(false);
  });

  it('bounds native work to two active and eight waiting operations', async () => {
    const pending: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const verify = vi.spyOn(argon2, 'verify').mockImplementation(() => {
      active++;
      peak = Math.max(peak, active);
      return new Promise<boolean>((resolve) =>
        pending.push(() => {
          active--;
          resolve(true);
        }),
      );
    });
    try {
      const operations = Array.from({ length: 10 }, () =>
        verifyPassword('stored-hash', validPassword),
      );
      await expect(
        verifyPassword('stored-hash', validPassword),
      ).rejects.toMatchObject({ code: 'PASSWORD_CAPACITY_EXCEEDED' });
      expect(active).toBe(2);
      for (let wave = 0; wave < 5; wave++) {
        for (const release of pending.splice(0)) release();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(await Promise.all(operations)).toEqual(Array(10).fill(true));
      expect(peak).toBe(2);
    } finally {
      for (const release of pending.splice(0)) release();
      verify.mockRestore();
    }
  });

  it('exposes the measured development policy', () => {
    expect(PASSWORD_POLICY).toEqual({
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
      maxConcurrent: 2,
    });
  });
});
