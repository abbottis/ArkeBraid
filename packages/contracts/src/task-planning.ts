import { z } from 'zod';

/**
 * WP15: optional task estimate planning contracts.
 *
 * An estimate is an authored, finite effort figure in whole minutes. It is
 * deliberately not part of the task table's existing wire shape and not a
 * task PATCH field: the default task projection, the ready/context/legacy MCP
 * projections and the generic task PATCH schema stay byte-identical. It lives
 * in its own nullable column and its own strict read/write projection, so an
 * unknown estimate is `null` and an authored zero is a distinct, meaningful
 * value.
 *
 * These schemas are additive and transport-neutral: the domain validates the
 * same objects before any SQL, and the HTTP planning route reuses them without
 * changing an existing contract.
 */

/**
 * The single conservative finite bound for an authored estimate. Whole
 * minutes only; the bound is generous for authored planning and keeps the
 * column an ordinary PostgreSQL `integer`.
 */
export const ESTIMATE_MINUTES_MAX = 1_000_000;

/** Same inclusive bounds as every other optimistic version in the API. */
const estimateVersionSchema = z.number().int().min(1).max(2_147_483_647);

/**
 * An authored estimate in minutes, or `null` for unknown. `null` and `0` are
 * distinct: `null` means nobody has authored an estimate, `0` is an explicit
 * zero-effort authoring.
 */
export const estimateMinutesSchema = z
  .number()
  .int()
  .min(0)
  .max(ESTIMATE_MINUTES_MAX)
  .nullable();

/**
 * The strict minimal planning projection. It never repeats the task body and
 * never implies scheduling, readiness, priority or elapsed-time measurement.
 * `task_version` is the task's optimistic version from the same locked
 * snapshot, so an HTTP layer can emit the task ETag without an unlocked
 * reread.
 */
export const taskPlanningSchema = z.strictObject({
  task_id: z.uuid(),
  project_id: z.uuid(),
  estimate_minutes: estimateMinutesSchema,
  task_version: estimateVersionSchema,
});

/**
 * The strict planning write body. The task is the command selector, so it is
 * not repeated here, and the route owns the expected version through If-Match.
 * `estimate_minutes` is required and nullable so `null` explicitly clears an
 * authored estimate; an absent key is rejected rather than treated as a no-op.
 */
export const taskPlanningPatchSchema = z.strictObject({
  estimate_minutes: estimateMinutesSchema,
});

export type TaskPlanning = z.infer<typeof taskPlanningSchema>;
export type TaskPlanningPatch = z.infer<typeof taskPlanningPatchSchema>;
