import type { Task, TaskTriageBucket } from '@arkebraid/contracts';

export interface TaskListSelector {
  projectId: string;
  actorId: string;
  limit: number;
  lifecycle?: '' | Task['lifecycle'];
  assignee?: '' | 'mine' | 'unassigned';
  labelId?: string;
  triage?: '' | TaskTriageBucket;
  trashed?: boolean;
  tree?: boolean;
  sort?: 'manual' | 'priority';
  cursor?: string;
}

/**
 * Canonical task-list selector encoding shared by the list, tree and board
 * surfaces. Keeping one builder prevents the surfaces from drifting apart on
 * lifecycle, assignee, trash, cursor and sort parameters.
 */
export function taskListQuery({
  projectId,
  actorId,
  limit,
  lifecycle = '',
  assignee = '',
  labelId = '',
  triage = '',
  trashed = false,
  tree = false,
  sort,
  cursor,
}: TaskListSelector): string {
  const params = new URLSearchParams({
    project_id: projectId,
    limit: String(limit),
    trashed: trashed ? 'true' : 'false',
  });
  if (lifecycle) params.set('lifecycle', lifecycle);
  if (assignee === 'mine') params.set('assignee_id', actorId);
  if (assignee === 'unassigned') params.set('assignee_id', 'unassigned');
  if (labelId) params.set('label_id', labelId);
  if (triage) params.set('triage', triage);
  if (tree) params.set('parent_id', 'root');
  if (sort) params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}
