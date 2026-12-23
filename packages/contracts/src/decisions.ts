import { z } from 'zod';
import { authoredTextSchema } from './core.js';

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);
const nonblank = (limit: number) =>
  authoredTextSchema(limit)
    .min(1)
    .refine((value) => /\S/u.test(value));
const cursor = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));
const limit = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .refine((value) => !/\s/u.test(value))
  .transform(Number)
  .pipe(z.number().int().min(1).max(100))
  .default(25);

export const decisionIdSchema = z.uuid();

export const decisionStateSchema = z.enum([
  'proposed',
  'accepted',
  'rejected',
  'superseded',
]);
export const decisionOriginKindSchema = z.enum(['prose', 'question', 'answer']);
export const decisionEventSchema = z.enum([
  'proposed',
  'revised',
  'accepted',
  'rejected',
  'superseded',
  'restored',
]);

export const decisionActorSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});

export const decisionOriginSchema = z.strictObject({
  origin_kind: decisionOriginKindSchema,
  origin_question_id: z.uuid().nullable(),
  origin_answer_revision: positiveInteger.nullable(),
});

export const decisionOriginInputSchema = z.discriminatedUnion('origin_kind', [
  z.strictObject({ origin_kind: z.literal('prose') }),
  z.strictObject({
    origin_kind: z.literal('question'),
    origin_question_id: z.uuid(),
  }),
  z.strictObject({
    origin_kind: z.literal('answer'),
    origin_question_id: z.uuid(),
    origin_answer_revision: positiveInteger,
  }),
]);

export const decisionLinkSchema = z.strictObject({ task_id: z.uuid() });
export const decisionLinkInputSchema = z.strictObject({ task_id: z.uuid() });

export const decisionDetailSchema = z
  .strictObject({
    id: z.uuid(),
    workspace_id: z.uuid(),
    project_id: z.uuid(),
    revision: positiveInteger,
    state: decisionStateSchema,
    title: authoredTextSchema(400),
    body: authoredTextSchema(20_000),
    origin: decisionOriginSchema,
    predecessor_id: z.uuid().nullable(),
    successor_id: z.uuid().nullable(),
    version: positiveInteger,
    created_by_id: z.uuid(),
    created_by: decisionActorSchema,
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
    links: z.array(decisionLinkSchema).max(100),
  })
  .refine(
    (value) =>
      (value.state === 'superseded') === (value.successor_id !== null) &&
      (value.predecessor_id === null || value.predecessor_id !== value.id) &&
      (value.successor_id === null || value.successor_id !== value.id),
  );

export const decisionCreateSchema = z.strictObject({
  title: nonblank(400),
  body: authoredTextSchema(20_000).default(''),
  origin: decisionOriginInputSchema.default({ origin_kind: 'prose' }),
  links: z.array(decisionLinkInputSchema).max(10).default([]),
});

export const decisionEditSchema = z
  .strictObject({
    title: nonblank(400).optional(),
    body: authoredTextSchema(20_000).optional(),
    origin: decisionOriginInputSchema.optional(),
    links: z.array(decisionLinkInputSchema).max(10).optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.body !== undefined ||
      value.origin !== undefined ||
      value.links !== undefined,
  );

export const decisionReasonSchema = z.strictObject({
  reason: nonblank(1_000),
});

export const decisionSupersedeSchema = z.strictObject({
  title: nonblank(400),
  body: authoredTextSchema(20_000).default(''),
  origin: decisionOriginInputSchema.default({ origin_kind: 'prose' }),
  links: z.array(decisionLinkInputSchema).max(10).default([]),
  reason: nonblank(1_000),
});

export const decisionListQuerySchema = z.strictObject({
  limit,
  cursor: cursor.optional(),
  state: decisionStateSchema.optional(),
  task_id: z.uuid().optional(),
});

export const decisionListResponseSchema = z.strictObject({
  decisions: z.array(decisionDetailSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});

export const decisionHistoryItemSchema = z.strictObject({
  id: z.uuid(),
  decision_id: z.uuid(),
  event: decisionEventSchema,
  revision: positiveInteger,
  state: decisionStateSchema,
  actor_id: z.uuid(),
  actor: decisionActorSchema.nullable(),
  reason: authoredTextSchema(1_000),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
});

export const decisionHistoryQuerySchema = z.strictObject({
  limit,
  cursor: cursor.optional(),
});

export const decisionHistoryResponseSchema = z.strictObject({
  decision_id: z.uuid(),
  history: z.array(decisionHistoryItemSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});

export const decisionRevisionSchema = z.strictObject({
  id: z.uuid(),
  decision_id: z.uuid(),
  revision: positiveInteger,
  title: authoredTextSchema(400),
  body: authoredTextSchema(20_000),
  origin: decisionOriginSchema,
  author_id: z.uuid(),
  author: decisionActorSchema,
  created_at: z.iso.datetime(),
  links: z.array(decisionLinkSchema).max(100),
});

export const decisionRevisionListQuerySchema = z.strictObject({
  limit,
  cursor: cursor.optional(),
});

export const decisionRevisionListResponseSchema = z.strictObject({
  decision_id: z.uuid(),
  revisions: z.array(decisionRevisionSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});

export const decisionWriteResponseSchema = z.strictObject({
  decision: decisionDetailSchema,
});

export const decisionRestoredSchema = z.strictObject({
  decision: decisionDetailSchema,
  restored: z.boolean(),
});

export type Decision = z.infer<typeof decisionDetailSchema>;
export type DecisionState = z.infer<typeof decisionStateSchema>;
export type DecisionOrigin = z.infer<typeof decisionOriginSchema>;
export type DecisionHistoryItem = z.infer<typeof decisionHistoryItemSchema>;
export type DecisionRevision = z.infer<typeof decisionRevisionSchema>;
