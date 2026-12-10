import { z } from 'zod';
import { authoredTextSchema, readyTaskQuerySchema } from './core.js';

const text = authoredTextSchema(20_000)
  .min(1)
  .refine((value) => /\S/u.test(value));

export const commentCreateSchema = z.strictObject({ text });
export const commentTargetSchema = z.strictObject({
  kind: z.enum(['task', 'question']),
  id: z.uuid(),
});

export const commentSchema = z
  .strictObject({
    id: z.uuid(),
    project_id: z.uuid(),
    task_id: z.uuid().nullable(),
    question_id: z.uuid().nullable(),
    author_id: z.uuid(),
    author: z.strictObject({
      id: z.uuid(),
      kind: z.enum(['human', 'agent']),
      display_name: z.string(),
    }),
    text,
    created_at: z.iso.datetime(),
  })
  .refine(
    (comment) =>
      (comment.task_id === null) !== (comment.question_id === null) &&
      comment.author.id === comment.author_id,
  );

export const commentListQuerySchema = z.strictObject({
  limit: readyTaskQuerySchema.shape.limit,
  cursor: readyTaskQuerySchema.shape.cursor,
});

export const commentListResponseSchema = z.strictObject({
  comments: z.array(commentSchema),
  returned: z.number().int().min(0).max(100),
  next_cursor: readyTaskQuerySchema.shape.cursor.unwrap().nullable(),
});

export type CommentCreate = z.infer<typeof commentCreateSchema>;
export type CommentTarget = z.infer<typeof commentTargetSchema>;
export type Comment = z.infer<typeof commentSchema>;
export type CommentListQuery = z.infer<typeof commentListQuerySchema>;
export type CommentListResponse = z.infer<typeof commentListResponseSchema>;
