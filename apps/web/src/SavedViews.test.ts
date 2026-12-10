import { describe, expect, it } from 'vitest';
import {
  savedViewCreateSchema,
  type SavedViewCreate,
} from '@arkebraid/contracts';
import { savedViewSubmission } from './SavedViews.js';

function body(name: string): SavedViewCreate {
  return savedViewCreateSchema.parse({
    name,
    filters: { lifecycle: 'open' },
    presentation: { surface: 'list', list_mode: 'tree', board_order: 'manual' },
  });
}

describe('saved view submission intent', () => {
  it('starts a fresh intent for the first submission', () => {
    const { intent } = savedViewSubmission(null, body('Weekly'));
    expect(intent.key).not.toBe('');
    expect(intent.payload).toEqual(body('Weekly'));
  });

  it('reuses the exact key and body for an unchanged retry', () => {
    const first = savedViewSubmission(null, body('Weekly'));
    const retry = savedViewSubmission(first.intent, body('Weekly'));
    expect(retry.intent.key).toBe(first.intent.key);
    expect(retry.body).toEqual(first.intent.payload);
  });

  it('forms a new intent when the authored payload changes', () => {
    const first = savedViewSubmission(null, body('Weekly'));
    const changed = savedViewSubmission(first.intent, body('Weekly review'));
    expect(changed.intent.key).not.toBe(first.intent.key);
  });
});
