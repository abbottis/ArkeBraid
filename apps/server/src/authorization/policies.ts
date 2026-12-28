import type { FastifyInstance } from 'fastify';
import { classifyAgentRoute } from './route-capabilities.js';

export type AccessPolicy =
  | 'public'
  | 'ui'
  | 'identity'
  | 'workspace'
  | 'owner'
  | 'project:read'
  | 'project:write'
  | 'project:maintain'
  | 'idea:read'
  | 'idea:write'
  | 'task:read'
  | 'task:write'
  | 'question:read'
  | 'question:write';
declare module 'fastify' {
  interface FastifyContextConfig {
    accessPolicy?: AccessPolicy;
  }
}
const policies = new Set<AccessPolicy>([
  'public',
  'ui',
  'identity',
  'workspace',
  'owner',
  'project:read',
  'project:write',
  'project:maintain',
  'idea:read',
  'idea:write',
  'task:read',
  'task:write',
  'question:read',
  'question:write',
]);

/** Released JSON operations; HEAD inherits its corresponding GET policy. */
export const JSON_API_ROUTE_POLICIES: Readonly<Record<string, AccessPolicy>> = {
  'GET /api/v1/auth/csrf': 'public',
  'POST /api/v1/auth/login': 'public',
  'POST /api/v1/auth/accept-invite': 'public',
  'POST /api/v1/auth/logout': 'identity',
  'GET /api/v1/me': 'identity',
  'GET /api/v1/auth/mfa': 'identity',
  'POST /api/v1/auth/mfa/enroll': 'identity',
  'POST /api/v1/auth/mfa/confirm': 'identity',
  'POST /api/v1/auth/mfa/disable': 'identity',
  'POST /api/v1/auth/mfa/verify': 'public',
  'GET /api/v1/auth/oidc/config': 'public',
  'POST /api/v1/auth/oidc/start': 'public',
  'POST /api/v1/auth/oidc/callback': 'public',
  'POST /api/v1/auth/oidc/unlink': 'identity',
  'GET /api/v1/users': 'owner',
  'POST /api/v1/users/invitations': 'owner',
  'POST /api/v1/users/invitations/:invitation_id/revoke': 'owner',
  'POST /api/v1/users/:principal_id/disable': 'owner',
  'GET /api/v1/preferences': 'identity',
  'PATCH /api/v1/preferences': 'identity',
  'GET /api/v1/notifications': 'identity',
  'PUT /api/v1/notifications/:notification_id/read': 'identity',
  'GET /api/v1/notification-preferences': 'identity',
  'PATCH /api/v1/notification-preferences/:channel': 'identity',
  'GET /api/v1/reminder-preferences': 'identity',
  'PATCH /api/v1/reminder-preferences': 'identity',
  'GET /api/v1/notification-deliveries': 'identity',
  'POST /api/v1/notification-deliveries/:delivery_id/retry': 'identity',
  'DELETE /api/v1/notification-preferences/:channel/binding': 'identity',
  'POST /api/v1/notification-preferences/:channel/verify': 'identity',
  'POST /api/v1/notification-preferences/:channel/verify/confirm': 'identity',
  'GET /api/v1/projects': 'workspace',
  'GET /api/v1/search': 'workspace',
  'POST /api/v1/projects': 'workspace',
  'GET /api/v1/projects/:project_id': 'project:read',
  'PATCH /api/v1/projects/:project_id': 'project:maintain',
  'GET /api/v1/projects/:project_id/members': 'project:maintain',
  'PUT /api/v1/projects/:project_id/members/:principal_id': 'project:maintain',
  'DELETE /api/v1/projects/:project_id/members/:principal_id':
    'project:maintain',
  'GET /api/v1/projects/:project_id/view-preferences': 'project:read',
  'PATCH /api/v1/projects/:project_id/view-preferences': 'project:read',
  'GET /api/v1/projects/:project_id/saved-views': 'project:read',
  'POST /api/v1/projects/:project_id/saved-views': 'project:read',
  'GET /api/v1/projects/:project_id/saved-views/:view_id': 'project:read',
  'PATCH /api/v1/projects/:project_id/saved-views/:view_id': 'project:read',
  'DELETE /api/v1/projects/:project_id/saved-views/:view_id': 'project:read',
  'POST /api/v1/projects/:project_id/pause': 'project:maintain',
  'POST /api/v1/projects/:project_id/resume': 'project:maintain',
  'POST /api/v1/projects/:project_id/archive': 'project:maintain',
  'POST /api/v1/projects/:project_id/unarchive': 'project:maintain',
  'GET /api/v1/projects/:project_id/activity': 'project:read',
  'GET /api/v1/tasks/:task_id/activity': 'task:read',
  'GET /api/v1/projects/:project_id/context': 'project:read',
  'GET /api/v1/projects/:project_id/review-policy': 'project:read',
  'PUT /api/v1/projects/:project_id/review-policy': 'owner',
  'GET /api/v1/projects/:project_id/context-policy': 'project:read',
  'PUT /api/v1/projects/:project_id/context-policy': 'owner',
  'GET /api/v1/tasks/:task_id/claim-context/:generation': 'task:read',
  'GET /api/v1/projects/:project_id/ideas': 'project:read',
  'POST /api/v1/projects/:project_id/ideas': 'project:write',
  'GET /api/v1/projects/:project_id/labels': 'project:read',
  'POST /api/v1/projects/:project_id/labels': 'project:maintain',
  'PATCH /api/v1/projects/:project_id/labels/:label_id': 'project:maintain',
  'DELETE /api/v1/projects/:project_id/labels/:label_id': 'project:maintain',
  'GET /api/v1/projects/:project_id/export': 'project:read',
  'POST /api/v1/projects/import': 'workspace',
  'POST /api/v1/projects/:project_id/import': 'project:write',
  'GET /api/v1/ideas/:idea_id': 'idea:read',
  'PATCH /api/v1/ideas/:idea_id': 'idea:write',
  'DELETE /api/v1/ideas/:idea_id': 'idea:write',
  'POST /api/v1/ideas/:idea_id/convert': 'idea:write',
  'POST /api/v1/ideas/:idea_id/restore': 'idea:write',
  'GET /api/v1/tasks': 'task:read',
  'POST /api/v1/tasks': 'task:write',
  'GET /api/v1/tasks/ready': 'task:write',
  'GET /api/v1/review-queue': 'workspace',
  'GET /api/v1/tasks/:task_id': 'task:read',
  'GET /api/v1/tasks/:task_id/comments': 'task:read',
  'POST /api/v1/tasks/:task_id/comments': 'task:write',
  'GET /api/v1/tasks/:task_id/links': 'task:read',
  'POST /api/v1/tasks/:task_id/links': 'task:write',
  'DELETE /api/v1/tasks/:task_id/links/:link_id': 'task:write',
  'POST /api/v1/tasks/:task_id/links/:link_id/sync': 'task:write',
  'GET /api/v1/tasks/:task_id/references': 'task:read',
  'POST /api/v1/tasks/:task_id/references': 'task:write',
  'DELETE /api/v1/tasks/:task_id/references/:reference_id': 'task:write',
  'GET /api/v1/projects/:project_id/references': 'project:read',
  'PATCH /api/v1/tasks/:task_id': 'task:write',
  'DELETE /api/v1/tasks/:task_id': 'task:write',
  'GET /api/v1/tasks/:task_id/dependencies': 'task:read',
  'POST /api/v1/tasks/:task_id/dependencies': 'task:write',
  'DELETE /api/v1/tasks/:task_id/dependencies': 'task:write',
  'PUT /api/v1/tasks/:task_id/blocker': 'task:write',
  'DELETE /api/v1/tasks/:task_id/blocker': 'task:write',
  'PUT /api/v1/tasks/:task_id/labels': 'task:write',
  'POST /api/v1/tasks/:task_id/claim': 'task:write',
  'POST /api/v1/tasks/:task_id/release': 'task:write',
  'POST /api/v1/tasks/:task_id/complete': 'task:write',
  'POST /api/v1/tasks/:task_id/recover': 'task:write',
  'POST /api/v1/tasks/:task_id/restore': 'task:write',
  'POST /api/v1/tasks/:task_id/move': 'task:write',
  'POST /api/v1/tasks/:task_id/cancel': 'task:write',
  'POST /api/v1/tasks/:task_id/reopen': 'task:write',
  'GET /api/v1/tasks/:task_id/review': 'task:read',
  'GET /api/v1/tasks/:task_id/review/status': 'task:read',
  'GET /api/v1/tasks/:task_id/review/history': 'task:read',
  'POST /api/v1/tasks/:task_id/review/submit': 'task:write',
  'POST /api/v1/tasks/:task_id/review/accept': 'task:write',
  'POST /api/v1/tasks/:task_id/review/changes': 'task:write',
  'GET /api/v1/projects/:project_id/question-recipients': 'project:write',
  'GET /api/v1/projects/:project_id/inbox-preview': 'project:read',
  'GET /api/v1/projects/:project_id/questions': 'project:read',
  'POST /api/v1/projects/:project_id/questions': 'project:write',
  'GET /api/v1/projects/:project_id/decisions': 'project:read',
  'POST /api/v1/projects/:project_id/decisions': 'project:write',
  'GET /api/v1/projects/:project_id/decisions/:decision_id': 'project:read',
  'PATCH /api/v1/projects/:project_id/decisions/:decision_id': 'project:write',
  'GET /api/v1/projects/:project_id/decisions/:decision_id/history':
    'project:read',
  'GET /api/v1/projects/:project_id/decisions/:decision_id/revisions':
    'project:read',
  'POST /api/v1/projects/:project_id/decisions/:decision_id/accept':
    'project:maintain',
  'POST /api/v1/projects/:project_id/decisions/:decision_id/reject':
    'project:maintain',
  'POST /api/v1/projects/:project_id/decisions/:decision_id/supersede':
    'project:maintain',
  'GET /api/v1/projects/:project_id/decision-activity': 'project:read',
  'GET /api/v1/projects/:project_id/decision-search': 'project:read',
  // Recurring series: project-scoped reads and human-session writes.
  'GET /api/v1/projects/:project_id/recurrence-series': 'project:read',
  'POST /api/v1/projects/:project_id/recurrence-series': 'project:write',
  'GET /api/v1/projects/:project_id/recurrence-series/:series_id':
    'project:read',
  'GET /api/v1/projects/:project_id/recurrence-series/:series_id/preview':
    'project:read',
  'PATCH /api/v1/projects/:project_id/recurrence-series/:series_id':
    'project:write',
  'POST /api/v1/projects/:project_id/recurrence-series/:series_id/pause':
    'project:write',
  'POST /api/v1/projects/:project_id/recurrence-series/:series_id/resume':
    'project:write',
  'POST /api/v1/projects/:project_id/recurrence-series/:series_id/end':
    'project:write',
  'POST /api/v1/projects/:project_id/recurrence-series/:series_id/reauthorize':
    'project:write',
  // Reusable templates: project-scoped reads, human-session writes.
  'GET /api/v1/projects/:project_id/templates': 'project:read',
  'GET /api/v1/projects/:project_id/templates/:template_id': 'project:read',
  'GET /api/v1/projects/:project_id/templates/:template_id/export':
    'project:read',
  'POST /api/v1/projects/:project_id/templates/capture-task': 'project:write',
  'POST /api/v1/projects/:project_id/templates/capture-project':
    'project:write',
  'POST /api/v1/projects/:project_id/templates/import': 'project:write',
  'PATCH /api/v1/projects/:project_id/templates/:template_id': 'project:write',
  'POST /api/v1/projects/:project_id/templates/:template_id/archive':
    'project:write',
  'POST /api/v1/projects/:project_id/templates/:template_id/apply':
    'project:write',
  // Milestones: project-scoped reads, human-session writes, one optional
  // membership per task.
  'GET /api/v1/projects/:project_id/milestones': 'project:read',
  'POST /api/v1/projects/:project_id/milestones': 'project:write',
  'GET /api/v1/projects/:project_id/milestones/:milestone_id': 'project:read',
  'PATCH /api/v1/projects/:project_id/milestones/:milestone_id':
    'project:write',
  'POST /api/v1/projects/:project_id/milestones/:milestone_id/archive':
    'project:write',
  'GET /api/v1/tasks/:task_id/milestone': 'task:read',
  'PUT /api/v1/tasks/:task_id/milestone': 'task:write',
  // WP15: one optional authored effort estimate per task. A strict,
  // minimal, HTTP-only planning projection; the default task routes are
  // unchanged and the write reuses the ordinary task update authority.
  'GET /api/v1/tasks/:task_id/planning': 'task:read',
  'PATCH /api/v1/tasks/:task_id/planning': 'task:write',
  // Calendar: one read-only projection of existing task due dates and
  // active milestone targets. No write route exists.
  'GET /api/v1/projects/:project_id/calendar': 'project:read',
  // Timeline: a second read-only projection of the same authored days, with a
  // bounded same-project dependency hint. No write route exists.
  'GET /api/v1/projects/:project_id/timeline': 'project:read',
  'GET /api/v1/tasks/:task_id/questions': 'task:read',
  'POST /api/v1/tasks/:task_id/questions': 'task:write',
  'GET /api/v1/questions/:question_id': 'question:read',
  'GET /api/v1/questions/:question_id/comments': 'question:read',
  'POST /api/v1/questions/:question_id/comments': 'question:write',
  'GET /api/v1/questions/:question_id/answers': 'question:read',
  'POST /api/v1/questions/:question_id/answers': 'question:write',
  'GET /api/v1/questions/:question_id/history': 'question:read',
  'POST /api/v1/questions/:question_id/withdraw': 'question:write',
  'POST /api/v1/questions/:question_id/reopen': 'question:write',
  'POST /api/v1/questions/:question_id/reassign': 'question:write',
  'POST /api/v1/tasks/:task_id/results': 'task:write',
  'POST /api/v1/tasks/:task_id/handoff': 'task:write',
  'GET /api/v1/tasks/:task_id/progress': 'task:read',
  'GET /api/v1/tasks/:task_id/submissions': 'task:read',
  'POST /api/v1/tasks/:task_id/submissions': 'task:write',
  'GET /api/v1/tasks/:task_id/evidence': 'task:read',
  'POST /api/v1/tasks/:task_id/evidence': 'task:write',
  'POST /api/v1/tasks/:task_id/evidence/observations': 'task:write',
  'POST /api/v1/tasks/:task_id/evidence/verifications': 'task:write',
  'GET /api/v1/openapi.json': 'identity',
  'GET /api/v1/agents': 'owner',
  'POST /api/v1/agents': 'owner',
  'GET /api/v1/agents/:agent_id': 'owner',
  'POST /api/v1/agents/:agent_id/tokens': 'owner',
  'POST /api/v1/agents/:agent_id/tokens/:token_id/revoke': 'owner',
  'PUT /api/v1/projects/:project_id/grants/:agent_id': 'owner',
  'GET /api/v1/projects/:project_id/grants/:agent_id': 'owner',
  'DELETE /api/v1/projects/:project_id/grants/:agent_id': 'owner',
  'GET /api/v1/webhooks': 'owner',
  'POST /api/v1/webhooks': 'owner',
  'PATCH /api/v1/webhooks/:webhook_id': 'owner',
  'DELETE /api/v1/webhooks/:webhook_id': 'owner',
  'POST /api/v1/webhooks/:webhook_id/rotate-secret': 'owner',
  'POST /api/v1/webhooks/:webhook_id/ping': 'owner',
  'GET /api/v1/webhook-deliveries': 'owner',
  'POST /api/v1/webhook-deliveries/:delivery_id/retry': 'owner',
};
export function isUiPath(path: string): boolean {
  return (
    ['/', '/bootstrap.js', '/favicon.svg'].includes(path) ||
    /^\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|svg|woff2)$/.test(
      path,
    )
  );
}
const publicRoutes = new Set([
  'GET /health/live',
  'HEAD /health/live',
  'GET /health/ready',
  'HEAD /health/ready',
  'GET /api/v1/auth/csrf',
  'HEAD /api/v1/auth/csrf',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/accept-invite',
  'POST /api/v1/auth/mfa/verify',
  'GET /api/v1/auth/oidc/config',
  'HEAD /api/v1/auth/oidc/config',
  'POST /api/v1/auth/oidc/start',
  'POST /api/v1/auth/oidc/callback',
]);

/** A missing or wrongly scoped policy is a startup error, including on child plugins. */
export function installRoutePolicies(app: FastifyInstance): void {
  app.addHook('onRoute', function (route) {
    const policy = route.config?.accessPolicy;
    if (!policy || !policies.has(policy))
      throw new Error('Every route requires an explicit access policy');
    if (
      policy !== 'public' &&
      policy !== 'ui' &&
      !this.hasDecorator('authenticatedScope')
    )
      throw new Error('Protected routes must inherit the authentication hooks');
    for (const method of Array.isArray(route.method)
      ? route.method
      : [route.method]) {
      if (policy === 'public' && !publicRoutes.has(`${method} ${route.url}`))
        throw new Error('Public access is not allowed on this route');
      if (
        policy === 'ui' &&
        (!['GET', 'HEAD'].includes(method) || !isUiPath(route.url))
      )
        throw new Error('UI access requires an explicit static GET/HEAD path');
      if (route.url.startsWith('/api/v1/')) {
        const operation = `${method === 'HEAD' ? 'GET' : method} ${route.url}`;
        if (JSON_API_ROUTE_POLICIES[operation] !== policy)
          throw new Error(
            'JSON API routes require their released access policy',
          );
        // Every released route must classify without a silent default.
        classifyAgentRoute(operation, policy);
      }
      if (
        policy !== 'public' &&
        policy !== 'ui' &&
        !route.url.startsWith('/api/v1/')
      )
        throw new Error(
          'Protected routes must use the authenticated API scope',
        );
    }
  });
}
