import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_MS = 30_000;
const TOTP_DIGITS = 6;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const MFA_KEY_BYTES = 32;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** RFC 4648 Base32 encoding with canonical `=` padding. */
export function base32Encode(input: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let output = '';
  for (const byte of input) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(buffer >>> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 0x1f];
  }
  while (output.length % 8 !== 0) {
    output += '=';
  }
  return output;
}

/** RFC 4648 Base32 decoding; tolerates missing padding and lower case. */
export function base32Decode(encoded: string): Buffer {
  const cleaned = encoded.trim().replace(/=+$/u, '').toUpperCase();
  if (cleaned.length === 0) {
    return Buffer.alloc(0);
  }
  let buffer = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const character of cleaned) {
    const value = BASE32_ALPHABET.indexOf(character);
    if (value === -1) {
      throw new Error('invalid base32 input');
    }
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
    }
  }
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new Error('invalid base32 input');
  }
  return Buffer.from(bytes);
}

/** A fresh 20-byte TOTP secret encoded as 32 Base32 characters. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function buildOtpauthUri(input: {
  readonly issuer: string;
  readonly account: string;
  readonly secret: string;
}): string {
  const issuer = encodeURIComponent(input.issuer);
  const account = encodeURIComponent(input.account);
  return `otpauth://totp/${issuer}:${account}?secret=${input.secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

/** RFC 6238 / RFC 4226 HMAC-SHA1 code for a 30-second step. */
export function totpCodeForStep(secret: string, step: number): string {
  if (!Number.isSafeInteger(step) || step < 0) {
    throw new Error('invalid TOTP step');
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret))
    .update(counter)
    .digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return (binary % 1_000_000).toString().padStart(TOTP_DIGITS, '0');
}

export interface VerifyTotpCodeOptions {
  readonly nowMs?: number;
  readonly lastUsedStep?: number | null;
  readonly window?: number;
}

/**
 * Verify a six-digit TOTP code and return the matched step. Steps at or below
 * `lastUsedStep` are rejected so a captured code cannot be replayed.
 */
export function verifyTotpCode(
  secret: string,
  code: string,
  options: VerifyTotpCodeOptions = {},
): number | null {
  if (!/^\d{6}$/.test(code)) {
    return null;
  }
  const nowMs = options.nowMs ?? Date.now();
  const window = options.window ?? 1;
  if (!Number.isFinite(nowMs) || !Number.isInteger(window) || window < 0) {
    return null;
  }
  const currentStep = Math.floor(nowMs / TOTP_PERIOD_MS);
  const candidate = Buffer.from(code, 'utf8');
  for (let step = currentStep + window; step >= currentStep - window; step--) {
    const expected = Buffer.from(totpCodeForStep(secret, step), 'utf8');
    if (expected.length !== candidate.length) {
      continue;
    }
    if (!timingSafeEqual(expected, candidate)) {
      continue;
    }
    if (options.lastUsedStep !== null && options.lastUsedStep !== undefined) {
      if (step <= options.lastUsedStep) {
        return null;
      }
    }
    return step;
  }
  return null;
}

function generateRecoveryCode(): string {
  const characters: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    characters.push(
      RECOVERY_ALPHABET.charAt(randomInt(0, RECOVERY_ALPHABET.length)),
    );
  }
  return `${characters.slice(0, 5).join('')}-${characters.slice(5).join('')}`;
}

/** Unambiguous `XXXXX-XXXXX` recovery codes; `0/O/1/I` are excluded. */
export function generateRecoveryCodes(count = 8): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('invalid recovery code count');
  }
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(generateRecoveryCode());
  }
  return [...codes];
}

/** Normalize a recovery code and return its SHA-256 hex digest. */
export function hashRecoveryCode(code: string): string {
  const normalized = code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, '');
  return createHash('sha256').update(normalized).digest('hex');
}

function requireMfaKey(key: Buffer): Buffer {
  if (key.length !== MFA_KEY_BYTES) {
    throw new Error('MFA key must be exactly 32 bytes');
  }
  return key;
}

/**
 * Derive the AES key used for TOTP secrets. An explicit 32-byte key wins;
 * otherwise the session secret is stretched with HKDF-SHA-256.
 */
export function deriveMfaKey(
  sessionSecret: string,
  explicitKey?: Buffer | null,
): Buffer {
  if (explicitKey !== undefined && explicitKey !== null) {
    return requireMfaKey(explicitKey);
  }
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(sessionSecret, 'utf8'),
      Buffer.alloc(0),
      Buffer.from('arkebraid-mfa-totp-v1', 'utf8'),
      MFA_KEY_BYTES,
    ),
  );
}

/** AES-256-GCM encryption of a TOTP secret, encoded as `v1:iv:tag:ciphertext`. */
export function encryptTotpSecret(secret: string, key: Buffer): string {
  requireMfaKey(key);
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);
  return [
    'v1',
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    ciphertext.toString('hex'),
  ].join(':');
}

export function decryptTotpSecret(ciphertext: string, key: Buffer): string {
  requireMfaKey(key);
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('invalid ciphertext');
  }
  const iv = Buffer.from(parts[1]!, 'hex');
  const tag = Buffer.from(parts[2]!, 'hex');
  const data = Buffer.from(parts[3]!, 'hex');
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new Error('invalid ciphertext');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new Error('invalid ciphertext');
  }
}
