import { z } from 'zod';
import { authoredTextSchema, readyTaskQuerySchema } from './core.js';
import { decisionStateSchema } from './decisions.js';

export const searchKindSchema = z.enum(['project', 'task', 'question', 'idea']);
const { limit, cursor } = readyTaskQuerySchema.shape;

export const searchQuerySchema = z.strictObject({
  q: authoredTextSchema(128)
    .refine((text) => text.trim().length > 0)
    .transform((text) => text.trim()),
  limit,
  cursor,
});

export const searchResponseSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        kind: searchKindSchema,
        id: z.uuid(),
        project_id: z.uuid(),
        project_title: z.string(),
        title: z.string(),
      }),
    )
    .max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: cursor.unwrap().nullable(),
});

export type SearchResponse = z.infer<typeof searchResponseSchema>;

/**
 * Decision search is a separate explicit projection with its own query and
 * cursor fingerprint. The default `searchKindSchema` and default result set
 * are unchanged.
 */
export const searchDecisionQuerySchema = z.strictObject({
  q: authoredTextSchema(128)
    .refine((text) => text.trim().length > 0)
    .transform((text) => text.trim()),
  limit,
  cursor,
  state: decisionStateSchema.optional(),
});

export const searchDecisionResponseSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        kind: z.literal('decision'),
        id: z.uuid(),
        project_id: z.uuid(),
        project_title: z.string(),
        title: z.string(),
        state: decisionStateSchema,
        revision: z.number().int().min(1).max(2_147_483_647),
        detail: z.string(),
      }),
    )
    .max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: cursor.unwrap().nullable(),
});

export type SearchDecisionResponse = z.infer<
  typeof searchDecisionResponseSchema
>;
