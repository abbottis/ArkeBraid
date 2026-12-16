import { z } from 'zod';

const invalidSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const supportedText = (value: string) =>
  !value.includes('\0') && !invalidSurrogate.test(value);

/** Counts Unicode code points to match PostgreSQL `char_length`. */
const codePointText = (limit: number) =>
  z
    .string()
    .refine(
      (value) => supportedText(value) && Array.from(value).length <= limit,
    );

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

export const labelIdSchema = z.uuid();

export const labelColorSchema = z.enum([
  'slate',
  'blue',
  'teal',
  'green',
  'amber',
  'orange',
  'red',
  'purple',
]);

export const labelNameSchema = codePointText(40).refine((value) =>
  /\S/u.test(value),
);

export const labelDescriptionSchema = codePointText(200);

export const taskTriageBucketSchema = z.enum([
  'ready_for_handoff',
  'waiting_clarification',
  'blocked',
]);

export const labelIdListSchema = z
  .array(labelIdSchema)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length);

export const taskLabelSummarySchema = z.strictObject({
  id: labelIdSchema,
  name: labelNameSchema,
  color: labelColorSchema,
});

export const projectLabelSchema = z.strictObject({
  id: labelIdSchema,
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  name: labelNameSchema,
  color: labelColorSchema,
  description: labelDescriptionSchema,
  version: positiveInteger,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const projectLabelCreateSchema = z.strictObject({
  name: labelNameSchema,
  color: labelColorSchema.default('slate'),
  description: labelDescriptionSchema.default(''),
});

export const projectLabelPatchSchema = z
  .strictObject({
    name: labelNameSchema.optional(),
    color: labelColorSchema.optional(),
    description: labelDescriptionSchema.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined));

export const projectLabelListResponseSchema = z.strictObject({
  labels: z.array(projectLabelSchema),
  returned: integer,
});

export const taskLabelsWriteSchema = z.strictObject({
  label_ids: labelIdListSchema,
});

export type LabelColor = z.infer<typeof labelColorSchema>;
export type TaskTriageBucket = z.infer<typeof taskTriageBucketSchema>;
export type TaskLabelSummary = z.infer<typeof taskLabelSummarySchema>;
export type ProjectLabel = z.infer<typeof projectLabelSchema>;
export type ProjectLabelCreate = z.infer<typeof projectLabelCreateSchema>;
export type ProjectLabelPatch = z.infer<typeof projectLabelPatchSchema>;
export type ProjectLabelListResponse = z.infer<
  typeof projectLabelListResponseSchema
>;
export type TaskLabelsWrite = z.infer<typeof taskLabelsWriteSchema>;
