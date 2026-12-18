import type { Question, Task } from '@arkebraid/contracts';
import type { PoolClient } from 'pg';
import { DomainError, type Actor } from './context.js';

type QuestionEvent =
  | 'question_created'
  | 'question_reopened'
  | 'question_reassigned'
  | 'question_answered';

type NotificationSource = {
  projectId: string;
} & (
  | {
      event: QuestionEvent;
      questionId: string;
      questionVersion: number;
      taskId: string | null;
      taskVersion: null;
    }
  | {
      event: 'task_assigned';
      questionId: null;
      questionVersion: null;
      taskId: string;
      taskVersion: number;
    }
);

/** Runs inside the source mutation's transaction and project lock. */
async function writeNotification(
  client: PoolClient,
  actor: Actor,
  recipient: string,
  source: NotificationSource,
): Promise<void> {
  if (recipient === actor.principalId) return;
  const found = await client.query<{ locale: string }>(
    `SELECT COALESCE(f.locale,'en') AS locale FROM public.principals p
      JOIN public.memberships m ON m.workspace_id=p.workspace_id AND m.principal_id=p.id
      LEFT JOIN public.preferences f ON f.workspace_id=p.workspace_id AND f.principal_id=p.id
    WHERE p.workspace_id=$1 AND p.id=$2 AND p.kind='human' AND p.status='active'
      AND m.role IN ('owner','member')
      AND (m.role='owner' OR EXISTS (SELECT 1 FROM public.project_access pa
          WHERE pa.workspace_id=p.workspace_id AND pa.project_id=$3
            AND pa.principal_id=p.id))
    FOR SHARE OF p,m`,
    [actor.workspaceId, recipient, source.projectId],
  );
  const person = found.rows[0];
  if (!person) return;

  // Capture the rendering snapshot in the same transaction that creates the
  // delivery, so every retry renders identical content.
  const names = await client.query<{
    projectName: string;
    actorName: string;
    taskNumber: number | null;
    taskTitle: string | null;
  }>(
    `SELECT p.name AS "projectName", a.display_name AS "actorName",
            t.number AS "taskNumber", t.title AS "taskTitle"
      FROM public.projects p
      JOIN public.principals a ON a.workspace_id=p.workspace_id AND a.id=$2
      LEFT JOIN public.tasks t ON t.workspace_id=p.workspace_id
        AND t.project_id=p.id AND t.id=$3
      WHERE p.workspace_id=$1 AND p.id=$4`,
    [actor.workspaceId, actor.principalId, source.taskId, source.projectId],
  );
  const captured = names.rows[0];
  if (!captured) throw new DomainError('service_unavailable');
  const payload = {
    projectName: captured.projectName,
    actorName: captured.actorName,
    taskId: source.taskId,
    taskNumber: captured.taskNumber,
    taskTitle: captured.taskTitle,
    questionId: source.questionId,
  };

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.notifications(workspace_id,project_id,question_id,task_id,recipient_id,actor_id,
      event,question_version,task_version,locale,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()) RETURNING id`,
    [
      actor.workspaceId,
      source.projectId,
      source.questionId,
      source.taskId,
      recipient,
      actor.principalId,
      source.event,
      source.questionVersion,
      source.taskVersion,
      person.locale,
    ],
  );
  const id = inserted.rows[0]?.id;
  if (!id) throw new DomainError('service_unavailable');

  // Hold current eligible bindings stable until the notification commits.
  await client.query(
    `WITH eligible AS (
      SELECT channel,binding_id FROM public.notification_channels
      WHERE workspace_id=$1 AND principal_id=$5 AND enabled
        AND verified_at IS NOT NULL AND binding_id IS NOT NULL AND destination IS NOT NULL
      ORDER BY channel FOR SHARE
    )
    INSERT INTO public.notification_deliveries(workspace_id,project_id,notification_id,channel,state,
      locale,template_version,binding_id,payload,created_at)
    SELECT $1,$2,$3,eligible.channel,'pending',$4,1,eligible.binding_id,$6::jsonb,clock_timestamp()
      FROM eligible`,
    [
      actor.workspaceId,
      source.projectId,
      id,
      person.locale,
      recipient,
      JSON.stringify(payload),
    ],
  );
}

export function writeQuestionNotification(
  client: PoolClient,
  actor: Actor,
  question: Question,
  event: QuestionEvent,
  recipient: string,
): Promise<void> {
  return writeNotification(client, actor, recipient, {
    event,
    projectId: question.project_id,
    questionId: question.id,
    questionVersion: question.version,
    taskId: question.task_id,
    taskVersion: null,
  });
}

export async function writeTaskAssignmentNotification(
  client: PoolClient,
  actor: Actor,
  task: Task,
): Promise<void> {
  if (task.assignee?.kind !== 'human') return;
  await writeNotification(client, actor, task.assignee.id, {
    event: 'task_assigned',
    projectId: task.project_id,
    questionId: null,
    questionVersion: null,
    taskId: task.id,
    taskVersion: task.version,
  });
}
