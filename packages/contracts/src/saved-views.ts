import { z } from 'zod';
import { authoredTextSchema } from './core.js';
import { labelIdListSchema, taskTriageBucketSchema } from './labels.js';

/**
 * Personal saved views store only the supported filter and presentation
 * selections. They never persist task contents or a snapshot of results.
 */
export const savedViewLifecycleSchema = z.enum([
  'open',
  'in_progress',
  'done',
  'cancelled',
]);
export const savedViewAssigneeSchema = z.enum(['mine', 'unassigned']);
export const savedViewSurfaceSchema = z.enum(['list', 'board']);
export const savedViewListModeSchema = z.enum(['tree', 'flat']);
export const savedViewBoardOrderSchema = z.enum(['manual', 'priority']);

export const savedViewNameSchema = authoredTextSchema(80)
  .min(1)
  .refine((value) => /\S/u.test(value));

const positiveVersion = z.number().int().min(1).max(2_147_483_647);
const savedViewIdSchema = z.uuid();

const lifecycleOrNull = savedViewLifecycleSchema.nullable();
const assigneeOrNull = savedViewAssigneeSchema.nullable();

/** Editable filter selection; omitted entries keep their stored value. */
export const savedViewFiltersSchema = z.strictObject({
  lifecycle: lifecycleOrNull.optional(),
  assignee: assigneeOrNull.optional(),
  trashed: z.boolean().optional(),
  label_ids: labelIdListSchema.optional(),
  triage_bucket: taskTriageBucketSchema.nullable().optional(),
});

/** Filter state as stored and returned by the API. */
export const savedViewStoredFiltersSchema = z.strictObject({
  lifecycle: lifecycleOrNull,
  assignee: assigneeOrNull,
  trashed: z.boolean(),
  label_ids: labelIdListSchema.default([]),
  triage_bucket: taskTriageBucketSchema.nullable().default(null),
});

/** Editable presentation selection; omitted entries keep their stored value. */
export const savedViewPresentationSchema = z.strictObject({
  surface: savedViewSurfaceSchema.optional(),
  list_mode: savedViewListModeSchema.optional(),
  board_order: savedViewBoardOrderSchema.optional(),
});

/** Presentation state as stored and returned by the API. */
export const savedViewStoredPresentationSchema = z.strictObject({
  surface: savedViewSurfaceSchema,
  list_mode: savedViewListModeSchema,
  board_order: savedViewBoardOrderSchema,
});

export const savedViewSchema = z.strictObject({
  id: savedViewIdSchema,
  name: savedViewNameSchema,
  filters: savedViewStoredFiltersSchema,
  presentation: savedViewStoredPresentationSchema,
  version: positiveVersion,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const savedViewListResponseSchema = z.strictObject({
  views: z.array(savedViewSchema),
});

export const savedViewResponseSchema = z.strictObject({
  view: savedViewSchema,
});

export const savedViewCreateSchema = z.strictObject({
  name: savedViewNameSchema,
  filters: savedViewFiltersSchema.default({}),
  presentation: savedViewPresentationSchema.default({}),
});

export const savedViewPatchSchema = z
  .strictObject({
    name: savedViewNameSchema.optional(),
    filters: savedViewFiltersSchema.optional(),
    presentation: savedViewPresentationSchema.optional(),
  })
  .refine(
    (value) => Object.keys(value).length > 0,
    'A saved view update needs at least one field.',
  );

export type SavedView = z.infer<typeof savedViewSchema>;
export type SavedViewFilters = z.infer<typeof savedViewStoredFiltersSchema>;
export type SavedViewPresentation = z.infer<
  typeof savedViewStoredPresentationSchema
>;
export type SavedViewCreate = z.infer<typeof savedViewCreateSchema>;
export type SavedViewPatch = z.infer<typeof savedViewPatchSchema>;
