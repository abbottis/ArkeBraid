import { z } from 'zod';
import { readyTaskQuerySchema } from './core.js';
import { decisionStateSchema } from './decisions.js';

export const activityEventSchema = z.enum([
  'project_created',
  'project_updated',
  'project_paused',
  'project_resumed',
  'project_archived',
  'project_unarchived',
  'project_exported',
  'project_imported',
  'task_created',
  'task_updated',
  'task_claimed',
  'task_released',
  'task_completed',
  'task_recovered',
  'task_moved',
  'task_reopened',
  'task_cancelled',
  'task_trashed',
  'task_restored',
  'task_result_saved',
  'task_handed_off',
  'task_dependency_added',
  'task_dependency_removed',
  'task_blocker_set',
  'task_blocker_cleared',
  'task_link_added',
  'task_link_removed',
  'task_comment_created',
  'idea_created',
  'idea_updated',
  'idea_converted',
  'idea_trashed',
  'idea_restored',
  'question_created',
  'question_answered',
  'question_revised',
  'question_withdrawn',
  'question_reopened',
  'question_reassigned',
  'question_comment_created',
  'label_created',
  'label_updated',
  'label_deleted',
  'task_labels_updated',
  'idea_labels_updated',
  'webhook_created',
  'webhook_updated',
  'webhook_deleted',
  'webhook_secret_rotated',
  'webhook_delivery_retried',
  'webhook_pinged',
]);

/**
 * Evidence activity is a separate projection. It is never part of the default
 * activity event set, so the legacy activity response and cursor keep their
 * exact prior shape and scope.
 */
export const evidenceActivityEventSchema = z.enum([
  'task_submission_recorded',
  'task_evidence_recorded',
  'task_evidence_observed',
  'task_evidence_verified',
]);

export const activitySchema = z.strictObject({
  id: z.uuid(),
  project_id: z.uuid(),
  event: z.union([activityEventSchema, evidenceActivityEventSchema]),
  subject_id: z.uuid(),
  subject_kind: z.enum([
    'project',
    'task',
    'idea',
    'question',
    'label',
    'webhook',
  ]),
  actor: z
    .strictObject({
      id: z.uuid(),
      kind: z.enum(['human', 'agent']),
      display_name: z.string(),
    })
    .nullable(),
  created_at: z.iso.datetime(),
});

const { limit, cursor } = readyTaskQuerySchema.shape;

const activityFlagSchema = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((value) => value === 'true'),
]);

export const activityListQuerySchema = z.strictObject({
  limit,
  cursor,
  /**
   * Strictly opt-in evidence activity. The flag is absent by default so the
   * released default query and its parsed shape stay byte-identical; only an
   * explicit selection adds the evidence event set and its own cursor domain.
   */
  evidence: activityFlagSchema.optional(),
});
export const activityListResponseSchema = z.strictObject({
  activity: z.array(activitySchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: cursor.unwrap().nullable(),
});

export const decisionActivityEventSchema = z.enum([
  'decision_proposed',
  'decision_revised',
  'decision_accepted',
  'decision_rejected',
  'decision_superseded',
  'decision_restored',
]);

/**
 * Explicitly selected, bounded project decision activity projection. The
 * default activity route keeps its event enum and wire shape.
 */
export const decisionActivitySchema = z.strictObject({
  id: z.uuid(),
  project_id: z.uuid(),
  decision_id: z.uuid(),
  event: decisionActivityEventSchema,
  revision: z.number().int().min(1).max(2_147_483_647),
  state: decisionStateSchema,
  actor: z
    .strictObject({
      id: z.uuid(),
      kind: z.enum(['human', 'agent']),
      display_name: z.string(),
    })
    .nullable(),
  reason: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.iso.datetime(),
});

export const decisionActivityQuerySchema = z.strictObject({
  limit,
  cursor,
  state: decisionStateSchema.optional(),
  event: decisionActivityEventSchema.optional(),
});

export const decisionActivityListResponseSchema = z.strictObject({
  activity: z.array(decisionActivitySchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: cursor.unwrap().nullable(),
});

export type Activity = z.infer<typeof activitySchema>;
export type ActivityListResponse = z.infer<typeof activityListResponseSchema>;
export type DecisionActivity = z.infer<typeof decisionActivitySchema>;
export type DecisionActivityListResponse = z.infer<
  typeof decisionActivityListResponseSchema
>;
