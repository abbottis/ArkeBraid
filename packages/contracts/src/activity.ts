import { z } from 'zod';
import { readyTaskQuerySchema } from './core.js';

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

export const activitySchema = z.strictObject({
  id: z.uuid(),
  project_id: z.uuid(),
  event: activityEventSchema,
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
export const activityListQuerySchema = z.strictObject({ limit, cursor });
export const activityListResponseSchema = z.strictObject({
  activity: z.array(activitySchema).max(100),
  returned: z.number().int().min(0).max(100),
  next_cursor: cursor.unwrap().nullable(),
});

export type Activity = z.infer<typeof activitySchema>;
export type ActivityListResponse = z.infer<typeof activityListResponseSchema>;
