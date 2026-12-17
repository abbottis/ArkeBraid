import { z } from 'zod';
import { authoredTextSchema, taskSchema } from './core.js';

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);
const nonblank = (limit: number) =>
  authoredTextSchema(limit)
    .min(1)
    .refine((value) => /\S/u.test(value));
const text = nonblank(20_000);
const reason = nonblank(1_000);
const choices = z
  .array(nonblank(200))
  .max(20)
  .refine((value) => new Set(value).size === value.length);
const state = z.enum(['open', 'answered', 'withdrawn']);
const principal = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['human', 'agent']),
  display_name: z.string(),
});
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

export const questionIdSchema = z.uuid();
export const taskQuestionCreateSchema = z.strictObject({
  addressee_id: z.uuid(),
  text,
  choices: choices.default([]),
  blocking: z.boolean().default(false),
});
export const projectQuestionCreateSchema = z.strictObject({
  addressee_id: z.uuid(),
  text,
  choices: choices.default([]),
  blocking: z.literal(false).default(false),
});
export const questionAnswerSchema = z
  .strictObject({
    answer: authoredTextSchema(20_000).default(''),
    choice: integer.max(19).nullable().default(null),
  })
  .refine((value) => /\S/u.test(value.answer) || value.choice !== null);
export const questionReasonSchema = z.strictObject({ reason });
export const questionReassignSchema = z.strictObject({
  addressee_id: z.uuid(),
  reason,
});
export const taskResultSchema = z.strictObject({
  generation: z.uuid(),
  result: text,
});
export const handoffReceiptSchema = z.strictObject({
  summary: authoredTextSchema(2_000).default(''),
  open_items: z.array(nonblank(500)).max(20).default([]),
  blockers: z.array(nonblank(500)).max(20).default([]),
  suggested_next_actor_id: z.uuid().nullable().default(null),
});
export const taskHandoffSchema = z
  .strictObject({
    generation: z.uuid(),
    note: authoredTextSchema(20_000).default(''),
    release: z.boolean().default(true),
    question: taskQuestionCreateSchema.optional(),
    receipt: handoffReceiptSchema.optional(),
  })
  .refine(
    (value) =>
      /\S/u.test(value.note) ||
      value.question !== undefined ||
      value.receipt !== undefined,
  );

export const answerRevisionSchema = z
  .strictObject({
    id: z.uuid(),
    question_id: questionIdSchema,
    revision: positiveInteger,
    question_version: positiveInteger,
    author_id: z.uuid(),
    answer: authoredTextSchema(20_000),
    choice: integer.max(19).nullable(),
    choice_text: nonblank(200).nullable(),
    created_at: z.iso.datetime(),
  })
  .refine(
    (value) =>
      (value.choice === null) === (value.choice_text === null) &&
      (/\S/u.test(value.answer) || value.choice !== null),
  );
export const questionSchema = z
  .strictObject({
    id: questionIdSchema,
    workspace_id: z.uuid(),
    project_id: z.uuid(),
    task_id: z.uuid().nullable(),
    requester_id: z.uuid(),
    requester: principal,
    addressee_id: z.uuid(),
    addressee: principal,
    text,
    choices,
    blocking: z.boolean(),
    state,
    version: positiveInteger,
    answer_revision: integer,
    current_answer: answerRevisionSchema.nullable(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
  })
  .refine(
    (value) =>
      (!value.blocking || value.task_id !== null) &&
      value.requester.id === value.requester_id &&
      value.addressee.id === value.addressee_id &&
      (value.answer_revision === 0
        ? value.current_answer === null && value.state !== 'answered'
        : value.current_answer !== null &&
          value.current_answer.question_id === value.id &&
          value.current_answer.revision === value.answer_revision &&
          value.current_answer.question_version <= value.version),
  );
export const questionHistorySchema = z.strictObject({
  id: z.uuid(),
  question_id: questionIdSchema,
  question_version: positiveInteger,
  event: z.enum([
    'created',
    'answered',
    'revised',
    'withdrawn',
    'reopened',
    'reassigned',
  ]),
  author_id: z.uuid(),
  reason: authoredTextSchema(1_000),
  state,
  addressee_id: z.uuid(),
  created_at: z.iso.datetime(),
});
export const taskProgressSchema = z
  .strictObject({
    id: z.uuid(),
    task_id: z.uuid(),
    generation: z.uuid(),
    author_id: z.uuid(),
    kind: z.enum(['result', 'handoff']),
    note: authoredTextSchema(20_000),
    question_id: questionIdSchema.nullable(),
    released: z.boolean(),
    created_at: z.iso.datetime(),
    handoff_receipt: handoffReceiptSchema.nullable().default(null),
  })
  .refine((value) =>
    value.kind === 'result'
      ? /\S/u.test(value.note) && value.question_id === null && !value.released
      : /\S/u.test(value.note) ||
        value.question_id !== null ||
        value.handoff_receipt !== null,
  );

export const questionListQuerySchema = z.strictObject({
  limit,
  cursor: cursor.optional(),
  state: state.optional(),
  addressee_id: z.union([z.uuid(), z.literal('me')]).optional(),
  requester_id: z.union([z.uuid(), z.literal('me')]).optional(),
});
export const questionHistoryQuerySchema = z.strictObject({
  limit,
  cursor: cursor.optional(),
});
export const questionWriteResponseSchema = z.strictObject({
  question: questionSchema,
  task: taskSchema.nullable(),
});
export const taskProgressResponseSchema = z.strictObject({
  task: taskSchema,
  progress: taskProgressSchema,
});
export const taskHandoffResponseSchema = z.strictObject({
  task: taskSchema,
  progress: taskProgressSchema,
  question: questionSchema.nullable(),
});
export const questionListResponseSchema = z.strictObject({
  questions: z.array(questionSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const answerListResponseSchema = z.strictObject({
  answers: z.array(answerRevisionSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const questionHistoryResponseSchema = z.strictObject({
  history: z.array(questionHistorySchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const taskProgressListResponseSchema = z.strictObject({
  progress: z.array(taskProgressSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const questionRecipientListResponseSchema = z.strictObject({
  recipients: z.array(principal).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});
export const inboxPreviewItemSchema = z.strictObject({
  id: z.uuid(),
  question_id: questionIdSchema,
  task_id: z.uuid().nullable(),
  event: z.enum([
    'question_created',
    'question_reopened',
    'question_reassigned',
    'question_answered',
  ]),
  created_at: z.iso.datetime(),
});
export const inboxPreviewResponseSchema = z.strictObject({
  notifications: z.array(inboxPreviewItemSchema).max(100),
  returned: integer,
  next_cursor: cursor.nullable(),
});

export type TaskQuestionCreate = z.infer<typeof taskQuestionCreateSchema>;
export type ProjectQuestionCreate = z.infer<typeof projectQuestionCreateSchema>;
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;
export type QuestionReason = z.infer<typeof questionReasonSchema>;
export type QuestionReassign = z.infer<typeof questionReassignSchema>;
export type TaskResult = z.infer<typeof taskResultSchema>;
export type HandoffReceipt = z.infer<typeof handoffReceiptSchema>;
export type TaskHandoff = z.infer<typeof taskHandoffSchema>;
export type AnswerRevision = z.infer<typeof answerRevisionSchema>;
export type Question = z.infer<typeof questionSchema>;
export type QuestionHistory = z.infer<typeof questionHistorySchema>;
export type TaskProgress = z.infer<typeof taskProgressSchema>;
export type QuestionListQuery = z.infer<typeof questionListQuerySchema>;
export type QuestionHistoryQuery = z.infer<typeof questionHistoryQuerySchema>;
export type QuestionWriteResponse = z.infer<typeof questionWriteResponseSchema>;
export type TaskProgressResponse = z.infer<typeof taskProgressResponseSchema>;
export type TaskHandoffResponse = z.infer<typeof taskHandoffResponseSchema>;
export type QuestionListResponse = z.infer<typeof questionListResponseSchema>;
export type AnswerListResponse = z.infer<typeof answerListResponseSchema>;
export type QuestionHistoryResponse = z.infer<
  typeof questionHistoryResponseSchema
>;
export type TaskProgressListResponse = z.infer<
  typeof taskProgressListResponseSchema
>;
export type QuestionRecipient = z.infer<typeof principal>;
export type QuestionRecipientListResponse = z.infer<
  typeof questionRecipientListResponseSchema
>;
export type InboxPreviewItem = z.infer<typeof inboxPreviewItemSchema>;
export type InboxPreviewResponse = z.infer<typeof inboxPreviewResponseSchema>;
