import { z } from 'zod';
import { taskIdSchema } from './core.js';

export const MAX_EXPANDED_TASK_IDS = 500;

const projectViewFields = {
  surface: z.enum(['list', 'board']),
  list_mode: z.enum(['tree', 'flat']),
  board_order: z.enum(['manual', 'priority']),
  expanded_task_ids: z
    .array(taskIdSchema.toLowerCase())
    .max(MAX_EXPANDED_TASK_IDS)
    .refine((ids) => new Set(ids).size === ids.length),
};

export const projectViewPreferencesPatchSchema = z
  .strictObject(projectViewFields)
  .partial()
  .refine((patch) => Object.values(patch).some((field) => field !== undefined));

export const projectViewPreferencesSchema = z.strictObject({
  ...projectViewFields,
  version: z.number().int().min(0).max(2_147_483_647),
});

export const projectViewPreferencesResponseSchema = z.strictObject({
  preferences: projectViewPreferencesSchema,
});

export type ProjectViewPreferences = z.infer<
  typeof projectViewPreferencesSchema
>;
export type ProjectViewPreferencesPatch = z.infer<
  typeof projectViewPreferencesPatchSchema
>;

export const defaultProjectViewPreferences: ProjectViewPreferences = {
  surface: 'list',
  list_mode: 'tree',
  board_order: 'manual',
  expanded_task_ids: [],
  version: 0,
};
