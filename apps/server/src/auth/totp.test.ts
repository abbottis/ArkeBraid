import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  decryptTotpSecret,
  deriveMfaKey,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  totpCodeForStep,
  verifyTotpCode,
} from './totp.js';

const RFC_SECRET = '12345678901234567890';
const RFC_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('base32', () => {
  it('matches RFC 4648 vectors and round-trips arbitrary bytes', () => {
    expect(base32Encode(Buffer.from('Hello'))).toBe('JBSWY3DP');
    expect(base32Encode(Buffer.from(RFC_SECRET))).toBe(RFC_SECRET_BASE32);
    const raw = Buffer.from([0x00, 0x01, 0x02, 0xfd, 0xfe, 0xff]);
    expect(base32Decode(base32Encode(raw))).toEqual(raw);
  });

  it('accepts unpadded and lower-case input and rejects invalid characters', () => {
    expect(base32Decode('jbswy3dp')).toBeInstanceOf(Buffer);
    expect(base32Decode('JBSWY3DP')).toEqual(Buffer.from('Hello'));
    expect(base32Decode('AA')).toEqual(Buffer.from([0x00]));
    expect(() => base32Decode('JBSWY3D*')).toThrow('invalid base32 input');
  });

  it('generates an unpadded 32-character TOTP secret', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
  });
});

describe('TOTP', () => {
  it('reproduces RFC 6238 SHA-1 test vectors truncated to six digits', () => {
    expect(totpCodeForStep(RFC_SECRET_BASE32, 1)).toBe('287082');
    expect(totpCodeForStep(RFC_SECRET_BASE32, 37037036)).toBe('081804');
    expect(totpCodeForStep(RFC_SECRET_BASE32, 37037037)).toBe('050471');
    expect(totpCodeForStep(RFC_SECRET_BASE32, 66666666)).toBe('279037');
  });

  it('builds an otpauth URI with encoded issuer and account', () => {
    expect(
      buildOtpauthUri({
        issuer: 'ArkeBraid',
        account: 'user@example.com',
        secret: RFC_SECRET_BASE32,
      }),
    ).toBe(
      `otpauth://totp/ArkeBraid:user%40example.com?secret=${RFC_SECRET_BASE32}&issuer=ArkeBraid&algorithm=SHA1&digits=6&period=30`,
    );
  });

  it('accepts the current step and a ±1 window', () => {
    const nowMs = 59_000;
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 1), {
        nowMs,
      }),
    ).toBe(1);
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 0), {
        nowMs,
      }),
    ).toBe(0);
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 2), {
        nowMs,
      }),
    ).toBe(2);
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 3), {
        nowMs,
      }),
    ).toBeNull();
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 0), {
        nowMs,
        window: 0,
      }),
    ).toBeNull();
  });

  it('rejects replayed steps at or below the last used step', () => {
    const nowMs = 59_000;
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 1), {
        nowMs,
        lastUsedStep: 1,
      }),
    ).toBeNull();
    expect(
      verifyTotpCode(RFC_SECRET_BASE32, totpCodeForStep(RFC_SECRET_BASE32, 2), {
        nowMs,
        lastUsedStep: 1,
      }),
    ).toBe(2);
  });

  it('rejects malformed codes without deriving a step', () => {
    expect(verifyTotpCode(RFC_SECRET_BASE32, '12345', {})).toBeNull();
    expect(verifyTotpCode(RFC_SECRET_BASE32, '1234567', {})).toBeNull();
    expect(verifyTotpCode(RFC_SECRET_BASE32, 'abcdef', {})).toBeNull();
  });
});

describe('recovery codes', () => {
  it('generates unique unambiguous codes in XXXXX-XXXXX format', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) {
      expect(code).toMatch(
        /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/,
      );
    }
    expect(generateRecoveryCodes(3)).toHaveLength(3);
  });

  it('normalizes case, whitespace and separators before hashing', () => {
    const normalized = 'ABCDEFGHIJ';
    expect(hashRecoveryCode('ABCDE-FGHIJ')).toBe(
      createHash('sha256').update(normalized).digest('hex'),
    );
    expect(hashRecoveryCode('  abcde-fghij  ')).toBe(
      hashRecoveryCode('ABCDEFGHIJ'),
    );
  });
});

describe('TOTP secret encryption', () => {
  const key = Buffer.alloc(32, 7);

  it('derives a deterministic 32-byte key from the session secret', () => {
    const derived = deriveMfaKey('a'.repeat(64));
    expect(derived).toHaveLength(32);
    expect(deriveMfaKey('a'.repeat(64))).toEqual(derived);
    expect(deriveMfaKey('b'.repeat(64))).not.toEqual(derived);
    expect(deriveMfaKey('a'.repeat(64), key)).toBe(key);
  });

  it('rejects an explicit key of the wrong length', () => {
    expect(() => deriveMfaKey('a'.repeat(64), Buffer.alloc(16))).toThrow(
      'MFA key must be exactly 32 bytes',
    );
  });

  it('round-trips a secret and rejects tampered ciphertext', () => {
    const encrypted = encryptTotpSecret(RFC_SECRET_BASE32, key);
    expect(encrypted).toMatch(/^v1:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(decryptTotpSecret(encrypted, key)).toBe(RFC_SECRET_BASE32);

    const parts = encrypted.split(':');
    const ciphertext = Buffer.from(parts[3]!, 'hex');
    ciphertext[0] = (ciphertext[0]! + 1) % 256;
    const tampered = [
      parts[0]!,
      parts[1]!,
      parts[2]!,
      ciphertext.toString('hex'),
    ].join(':');
    expect(() => decryptTotpSecret(tampered, key)).toThrow(
      'invalid ciphertext',
    );
    expect(() => decryptTotpSecret(encrypted, Buffer.alloc(32, 8))).toThrow(
      'invalid ciphertext',
    );
    expect(() => decryptTotpSecret('v1:aa:bb:cc', key)).toThrow(
      'invalid ciphertext',
    );
  });
});
