import type { AgentAction } from '@arkebraid/contracts';
import { agentActionSchema } from '@arkebraid/contracts';
import type { AccessPolicy } from './policies.js';

/**
 * The classification of one released JSON route for a named-agent credential.
 *
 * An {@link AgentAction} means the route reaches that domain action and is
 * gated by the locked capability grant. The marker classes describe routes an
 * agent credential can never reach as a shared write:
 * - `caller-scoped`: personal data, visible only to the same principal.
 * - `owner-only`: owner-session administration.
 * - `human-only`: a human-session domain decision (members, decisions,
 *   recovery, quick completion, inbox preview).
 * - `public`: unauthenticated.
 *
 * `read` is itself an {@link AgentAction}, so a read route is simply the
 * `read` action.
 */
export type AgentRouteClass =
  AgentAction | 'caller-scoped' | 'owner-only' | 'human-only' | 'public';

/** Classes that are not domain actions. */
export const ROUTE_CLASS_MARKERS: readonly AgentRouteClass[] = [
  'caller-scoped',
  'owner-only',
  'human-only',
  'public',
];

export function isRouteClassMarker(
  value: AgentRouteClass,
): value is 'caller-scoped' | 'owner-only' | 'human-only' | 'public' {
  return (ROUTE_CLASS_MARKERS as readonly AgentRouteClass[]).includes(value);
}

/**
 * Coarse policy defaults. `workspace` and every write/maintain policy have no
 * default on purpose: they must be classified explicitly so a new route can
 * never inherit agent write reach by accident.
 */
const DEFAULT_POLICY_CLASS: Partial<Record<AccessPolicy, AgentRouteClass>> = {
  public: 'public',
  ui: 'public',
  identity: 'caller-scoped',
  owner: 'owner-only',
  'project:read': 'read',
  'task:read': 'read',
  'idea:read': 'read',
  'question:read': 'read',
};

/**
 * The explicit classification for every route that is not a plain read. This
 * is the single place an agent-reachable write action is declared; the
 * startup registry asserts the map covers every released non-read route.
 */
export const ROUTE_CLASS_OVERRIDES: Readonly<Record<string, AgentRouteClass>> =
  {
    // Workspace routes.
    'GET /api/v1/projects': 'read',
    'GET /api/v1/search': 'read',
    // Reviewer queue is caller-scoped: it excludes the caller's own
    // submissions and only lists pending requests in projects where the
    // caller is a maintainer (or the workspace owner).
    'GET /api/v1/review-queue': 'caller-scoped',
    // Reminder opt-in settings are a human-only personal preference; the
    // domain additionally requires a live human session.
    'GET /api/v1/reminder-preferences': 'human-only',
    'PATCH /api/v1/reminder-preferences': 'human-only',
    // Policy activation is owner-only; the domain kernel re-checks the owner
    // session, so this class is a marker, not an agent grant.
    'PUT /api/v1/projects/:project_id/review-policy': 'owner-only',
    'POST /api/v1/projects': 'owner-only',
    'POST /api/v1/projects/import': 'owner-only',

    // Read-policy routes whose real behavior is not a shared read.
    'GET /api/v1/projects/:project_id/inbox-preview': 'human-only',
    'PATCH /api/v1/projects/:project_id/view-preferences': 'caller-scoped',
    'POST /api/v1/projects/:project_id/saved-views': 'caller-scoped',
    'PATCH /api/v1/projects/:project_id/saved-views/:view_id': 'caller-scoped',
    'DELETE /api/v1/projects/:project_id/saved-views/:view_id': 'caller-scoped',

    // project:maintain.
    'PATCH /api/v1/projects/:project_id': 'project.update',
    'GET /api/v1/projects/:project_id/members': 'human-only',
    'PUT /api/v1/projects/:project_id/members/:principal_id': 'human-only',
    'DELETE /api/v1/projects/:project_id/members/:principal_id': 'human-only',
    'POST /api/v1/projects/:project_id/pause': 'project.pause',
    'POST /api/v1/projects/:project_id/resume': 'project.resume',
    'POST /api/v1/projects/:project_id/archive': 'project.archive',
    'POST /api/v1/projects/:project_id/unarchive': 'project.unarchive',
    'POST /api/v1/projects/:project_id/labels': 'project.label.create',
    'PATCH /api/v1/projects/:project_id/labels/:label_id':
      'project.label.update',
    'DELETE /api/v1/projects/:project_id/labels/:label_id':
      'project.label.delete',
    'POST /api/v1/projects/:project_id/decisions/:decision_id/accept':
      'human-only',
    'POST /api/v1/projects/:project_id/decisions/:decision_id/reject':
      'human-only',
    'POST /api/v1/projects/:project_id/decisions/:decision_id/supersede':
      'human-only',
    // Recurring schedules are a human-session project write: a named agent or
    // an owner API token can never enable, edit, pause, resume, end or
    // reauthorise a schedule, and the domain kernel re-checks the session.
    'POST /api/v1/projects/:project_id/recurrence-series': 'human-only',
    'PATCH /api/v1/projects/:project_id/recurrence-series/:series_id':
      'human-only',
    'POST /api/v1/projects/:project_id/recurrence-series/:series_id/pause':
      'human-only',
    'POST /api/v1/projects/:project_id/recurrence-series/:series_id/resume':
      'human-only',
    'POST /api/v1/projects/:project_id/recurrence-series/:series_id/end':
      'human-only',
    'POST /api/v1/projects/:project_id/recurrence-series/:series_id/reauthorize':
      'human-only',

    // Templates are a human-session project write. The domain kernel re-checks
    // the live session, and application additionally requires the workspace
    // owner for a project clone.
    'POST /api/v1/projects/:project_id/templates/capture-task': 'human-only',
    'POST /api/v1/projects/:project_id/templates/capture-project': 'human-only',
    'POST /api/v1/projects/:project_id/templates/import': 'human-only',
    'PATCH /api/v1/projects/:project_id/templates/:template_id': 'human-only',
    'POST /api/v1/projects/:project_id/templates/:template_id/archive':
      'human-only',
    'POST /api/v1/projects/:project_id/templates/:template_id/apply':
      'human-only',

    // Milestones are a human-session project write, and task membership is a
    // human-session task write. The domain kernel re-checks the live session
    // before any mutation or replay, and the task ETag only advances when the
    // membership actually changes.
    'POST /api/v1/projects/:project_id/milestones': 'human-only',
    'PATCH /api/v1/projects/:project_id/milestones/:milestone_id': 'human-only',
    'POST /api/v1/projects/:project_id/milestones/:milestone_id/archive':
      'human-only',
    'PUT /api/v1/tasks/:task_id/milestone': 'human-only',

    // WP15 task estimate planning is an ordinary task edit, not a human-only
    // decision: the domain reuses `task.update` with the canonical task lock
    // and a current proof, so a named agent with the corresponding grant may
    // write. The task ETag advances only when the estimate actually changes.
    'PATCH /api/v1/tasks/:task_id/planning': 'task.update',

    // project:write.
    'POST /api/v1/projects/:project_id/ideas': 'idea.create',
    // The coarse project:write policy is only a precheck; the import command
    // re-checks owner authority and a session proof, so agents never reach it.
    'POST /api/v1/projects/:project_id/import': 'owner-only',
    'PATCH /api/v1/ideas/:idea_id': 'idea.update',
    'DELETE /api/v1/ideas/:idea_id': 'idea.trash',
    'POST /api/v1/ideas/:idea_id/convert': 'idea.convert',
    'POST /api/v1/ideas/:idea_id/restore': 'idea.restore',
    'POST /api/v1/tasks': 'task.create',
    // Visibility read: the write ACL only decides whether the caller may see
    // the ready queue; the route itself is read-only.
    'GET /api/v1/tasks/ready': 'read',
    'POST /api/v1/tasks/:task_id/comments': 'comment.create',
    'POST /api/v1/tasks/:task_id/links': 'link.create',
    'DELETE /api/v1/tasks/:task_id/links/:link_id': 'link.delete',
    'POST /api/v1/tasks/:task_id/links/:link_id/sync': 'link.sync',
    'POST /api/v1/tasks/:task_id/references': 'reference.add',
    'DELETE /api/v1/tasks/:task_id/references/:reference_id':
      'reference.remove',
    'PATCH /api/v1/tasks/:task_id': 'task.update',
    'DELETE /api/v1/tasks/:task_id': 'task.trash',
    'POST /api/v1/tasks/:task_id/dependencies': 'dependency.add',
    'DELETE /api/v1/tasks/:task_id/dependencies': 'dependency.remove',
    'PUT /api/v1/tasks/:task_id/blocker': 'dependency.add',
    'DELETE /api/v1/tasks/:task_id/blocker': 'dependency.remove',
    'PUT /api/v1/tasks/:task_id/labels': 'task.label.set',
    'POST /api/v1/tasks/:task_id/claim': 'claim',
    'POST /api/v1/tasks/:task_id/release': 'release',
    'POST /api/v1/tasks/:task_id/complete': 'complete',
    'POST /api/v1/tasks/:task_id/recover': 'human-only',
    'POST /api/v1/tasks/:task_id/restore': 'task.restore',
    'POST /api/v1/tasks/:task_id/move': 'task.move',
    'POST /api/v1/tasks/:task_id/cancel': 'task.cancel',
    'POST /api/v1/tasks/:task_id/reopen': 'task.reopen',
    // Bound submission reuses the existing execute capability; the domain
    // kernel still refuses quick mode for agent credentials.
    'POST /api/v1/tasks/:task_id/review/submit': 'evidence.submit',
    // Human review decisions are never agent-reachable.
    'POST /api/v1/tasks/:task_id/review/accept': 'human-only',
    'POST /api/v1/tasks/:task_id/review/changes': 'human-only',
    // Visibility read: write-ACL visibility, read-only route.
    'GET /api/v1/projects/:project_id/question-recipients': 'read',
    'POST /api/v1/projects/:project_id/questions': 'question.create',
    'POST /api/v1/projects/:project_id/decisions': 'decision.propose',
    'PATCH /api/v1/projects/:project_id/decisions/:decision_id':
      'decision.revise',
    'POST /api/v1/tasks/:task_id/questions': 'question.create',

    // question:write.
    'POST /api/v1/questions/:question_id/comments': 'question.comment',
    'POST /api/v1/questions/:question_id/answers': 'question.answer',
    'POST /api/v1/questions/:question_id/withdraw': 'question.withdraw',
    'POST /api/v1/questions/:question_id/reopen': 'question.reopen',
    'POST /api/v1/questions/:question_id/reassign': 'question.reassign',

    // task:write execution results.
    'POST /api/v1/tasks/:task_id/results': 'result',
    'POST /api/v1/tasks/:task_id/handoff': 'handoff',

    // task:write evidence commands. Submission and self-reported evidence are
    // worker actions; server-attributed observation is a reference read; local
    // verification stays human-only, exactly like `recover`.
    'POST /api/v1/tasks/:task_id/submissions': 'evidence.submit',
    'POST /api/v1/tasks/:task_id/evidence': 'evidence.record',
    'POST /api/v1/tasks/:task_id/evidence/observations': 'evidence.record',
    'POST /api/v1/tasks/:task_id/evidence/verifications': 'human-only',
  };

/**
 * Classify one released JSON route. Fails closed: a non-read policy without an
 * explicit override is a startup error, never an implicit agent grant, and a
 * mutating route never inherits the read class.
 */
export function classifyAgentRoute(
  operation: string,
  policy: AccessPolicy,
): AgentRouteClass {
  const override = ROUTE_CLASS_OVERRIDES[operation];
  if (override !== undefined) return override;
  const [method] = operation.split(' ');
  const fallback = DEFAULT_POLICY_CLASS[policy];
  if (method !== 'GET' && method !== 'HEAD') {
    // Only GET/HEAD inherit a read class. A mutating route under a read policy
    // (or any other policy) must be classified explicitly so a newly
    // registered write can never inherit agent read reach or a marker.
    if (fallback === undefined || fallback === 'read')
      throw new Error(`Unclassified mutating JSON route: ${operation}`);
    return fallback;
  }
  if (fallback === undefined)
    throw new Error(`Unclassified non-read JSON route: ${operation}`);
  return fallback;
}

/** Resolve the class of every route in a released policy registry. */
export function resolveAgentRouteClasses(
  registry: Readonly<Record<string, AccessPolicy>>,
): Record<string, AgentRouteClass> {
  const resolved: Record<string, AgentRouteClass> = {};
  for (const [operation, policy] of Object.entries(registry))
    resolved[operation] = classifyAgentRoute(operation, policy);
  return resolved;
}

/** Whether a route class is a domain action an agent credential can reach. */
export function isAgentActionClass(
  value: AgentRouteClass,
): value is AgentAction {
  return (
    !isRouteClassMarker(value) && agentActionSchema.safeParse(value).success
  );
}
