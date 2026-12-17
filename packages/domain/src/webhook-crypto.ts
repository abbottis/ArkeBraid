import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

const WEBHOOK_SECRET_PREFIX = 'abwh_';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

/**
 * Resolve the configured server-side signing key. A raw 32-byte hex key is used
 * directly; any other sufficiently long passphrase is stretched with
 * HKDF-SHA-256 so AES-256-GCM always receives exactly 32 bytes.
 */
export function parseWebhookSecretKey(raw: string | undefined): Buffer | null {
  if (raw === undefined || raw.trim().length === 0) return null;
  if (/^[0-9a-f]{64}$/iu.test(raw)) return Buffer.from(raw, 'hex');
  if (Buffer.byteLength(raw, 'utf8') >= 32)
    return Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(raw, 'utf8'),
        Buffer.alloc(0),
        Buffer.from('arkebraid-secret-key-v1', 'utf8'),
        32,
      ),
    );
  throw new Error('invalid webhook secret key');
}

export function generateWebhookSecret(): { secret: string; prefix: string } {
  const secret = WEBHOOK_SECRET_PREFIX + randomBytes(32).toString('base64url');
  return { secret, prefix: secret.slice(0, 12) };
}

/** Encrypt a one-time webhook secret for at-rest storage under the server key. */
export function encryptWebhookSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join(':');
}

export function decryptWebhookSecret(ciphertext: string, key: Buffer): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1')
    throw new Error('invalid ciphertext');
  const iv = Buffer.from(parts[1]!, 'base64url');
  const tag = Buffer.from(parts[2]!, 'base64url');
  const data = Buffer.from(parts[3]!, 'base64url');
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES)
    throw new Error('invalid ciphertext');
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

/** Produce a Stripe-style signed payload header with optional secret rotation. */
export function signWebhookPayload(
  rawBody: string,
  timestampSec: number,
  primarySecret: string,
  previousSecret?: string | null,
): string {
  const signedContent = `${timestampSec}.${rawBody}`;
  const signature = (secret: string) =>
    createHmac('sha256', secret).update(signedContent).digest('hex');
  let header = `t=${timestampSec},v1=${signature(primarySecret)}`;
  if (previousSecret) header += `,v0=${signature(previousSecret)}`;
  return header;
}
