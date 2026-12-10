import { z } from 'zod';
import {
  authoredNameSchema,
  authoredTextSchema,
  readyTaskQuerySchema,
  taskCreateSchema,
  taskIdSchema,
} from './core.js';

const description = authoredTextSchema(20_000);
const count = z.number().int().min(0).max(2_147_483_647);
const version = count.min(1);
const instant = z.iso.datetime();

export const ideaIdSchema = z.uuid();
export const ideaCreateSchema = z.strictObject({
  title: authoredNameSchema,
  description: description.default(''),
});
export const ideaPatchSchema = z
  .strictObject({
    title: authoredNameSchema.optional(),
    description: description.optional(),
  })
  .refine(
    ({ title, description }) =>
      title !== undefined || description !== undefined,
  );
export const ideaConvertSchema = z.strictObject({
  priority: taskCreateSchema.shape.priority,
  due_date: taskCreateSchema.shape.due_date,
});
export const ideaListQuerySchema = z.strictObject({
  limit: readyTaskQuerySchema.shape.limit,
  cursor: readyTaskQuerySchema.shape.cursor,
  state: z.enum(['open', 'converted', 'trashed']).default('open'),
});
export const ideaSchema = z
  .strictObject({
    id: ideaIdSchema,
    workspace_id: z.uuid(),
    project_id: z.uuid(),
    title: authoredNameSchema,
    description,
    created_by_id: z.uuid(),
    version,
    created_at: instant,
    updated_at: instant,
    converted_at: instant.nullable(),
    converted_by_id: z.uuid().nullable(),
    converted_task_id: taskIdSchema.nullable(),
    trashed_at: instant.nullable(),
    trashed_by_id: z.uuid().nullable(),
  })
  .refine(
    (idea) =>
      (idea.converted_at === null) === (idea.converted_by_id === null) &&
      (idea.trashed_at === null) === (idea.trashed_by_id === null) &&
      (idea.converted_task_id === null || idea.converted_at !== null) &&
      (idea.trashed_at === null || idea.converted_at === null),
  );
export const ideaListResponseSchema = z.strictObject({
  ideas: z.array(ideaSchema),
  returned: count,
  next_cursor: readyTaskQuerySchema.shape.cursor.unwrap().nullable(),
});

export type Idea = z.infer<typeof ideaSchema>;
export type IdeaCreate = z.infer<typeof ideaCreateSchema>;
export type IdeaPatch = z.infer<typeof ideaPatchSchema>;
export type IdeaConvert = z.infer<typeof ideaConvertSchema>;
export type IdeaListQuery = z.infer<typeof ideaListQuerySchema>;
export type IdeaListResponse = z.infer<typeof ideaListResponseSchema>;
