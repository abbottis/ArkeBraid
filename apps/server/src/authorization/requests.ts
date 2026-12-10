import type { FastifyRequest } from 'fastify';
import type { Actor } from '@arkebraid/domain';
import { idempotencyKeySchema } from '@arkebraid/contracts';
import { AuthHttpError } from '../auth/errors.js';

export function authenticatedActor(request: FastifyRequest): Actor {
  if (!request.authActor)
    throw new AuthHttpError(401, 'unauthenticated', 'Authentication required.');
  return request.authActor;
}

export function idempotencyKey(value: unknown): string {
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success)
    throw new AuthHttpError(
      400,
      'validation_failed',
      'A valid Idempotency-Key is required.',
    );
  return parsed.data;
}

export function requireEmptyBody(body: unknown): void {
  if (
    body !== undefined &&
    (typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length !== 0)
  )
    throw new AuthHttpError(
      400,
      'validation_failed',
      'The request body must be absent or an empty object.',
    );
}
