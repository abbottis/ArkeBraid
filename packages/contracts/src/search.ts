import { z } from 'zod';
import { authoredTextSchema, readyTaskQuerySchema } from './core.js';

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
