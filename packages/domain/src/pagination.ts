import { createHash } from 'node:crypto';
import {
  DomainError,
  positiveVersion,
  record,
  uuid,
  type Actor,
} from './context.js';
import { parsed } from './core.js';

export type Page = { limit: number; cursor?: string | undefined };
export function pageInput<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false };
  },
  supplied: unknown,
): T {
  if (!record(supplied)) throw new DomainError('validation_failed');
  const value = { ...supplied };
  if (typeof value.limit === 'number') value.limit = String(value.limit);
  return parsed(schema, value);
}
export function fingerprint(
  actor: Actor,
  projectId: string,
  kind: string,
  selector: unknown,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        actor.workspaceId,
        actor.principalId,
        projectId,
        kind,
        selector,
      ]),
    )
    .digest('hex');
}
export function cursor(
  input: string | undefined,
  bound: string,
  order: 'time' | 'number' | 'id',
): { id: string; at: string } | { n: number } | { id: string } | null {
  if (input === undefined) return null;
  try {
    const decoded = Buffer.from(input, 'base64url');
    if (decoded.toString('base64url') !== input) throw new Error('encoding');
    const value: unknown = JSON.parse(decoded.toString('utf8'));
    if (!record(value) || value.f !== bound) throw new Error('scope');
    if (
      order === 'id' &&
      Object.keys(value).length === 2 &&
      typeof value.id === 'string'
    )
      return { id: uuid(value.id) };
    if (
      order === 'number' &&
      Object.keys(value).length === 2 &&
      positiveVersion(value.n)
    )
      return { n: value.n };
    if (
      order === 'time' &&
      Object.keys(value).length === 3 &&
      typeof value.at === 'string' &&
      /^(?!0000-)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.at) &&
      Number.isFinite(Date.parse(value.at)) &&
      new Date(value.at).toISOString() ===
        value.at.replace(/\.(\d{3})\d{3}Z$/, '.$1Z') &&
      typeof value.id === 'string'
    )
      return { id: uuid(value.id), at: value.at };
  } catch {
    /* A cursor is a bounded selector, never authority. */
  }
  throw new DomainError('validation_failed');
}
export function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
