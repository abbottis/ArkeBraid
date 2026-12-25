import { describe, expect, it } from 'vitest';
import { JSON_API_ROUTE_POLICIES } from './policies.js';
import {
  ROUTE_CLASS_OVERRIDES,
  classifyAgentRoute,
  isAgentActionClass,
  resolveAgentRouteClasses,
} from './route-capabilities.js';

const WRITE_POLICIES = new Set([
  'project:write',
  'project:maintain',
  'task:write',
  'idea:write',
  'question:write',
]);

describe('agent route capability classification', () => {
  it('classifies every released JSON route without a silent default', () => {
    const classes = resolveAgentRouteClasses(JSON_API_ROUTE_POLICIES);
    expect(Object.keys(classes).sort()).toEqual(
      Object.keys(JSON_API_ROUTE_POLICIES).sort(),
    );
  });

  it('keeps every override on a released route', () => {
    for (const operation of Object.keys(ROUTE_CLASS_OVERRIDES))
      expect(JSON_API_ROUTE_POLICIES[operation]).toBeDefined();
  });

  it('maps every action class to a known domain action', () => {
    const classes = resolveAgentRouteClasses(JSON_API_ROUTE_POLICIES);
    for (const value of Object.values(classes))
      if (isAgentActionClass(value))
        expect(value).toMatch(
          /^(read|idea\.|task\.|dependency\.|link\.|reference\.|evidence\.|question\.|comment\.|claim$|release$|complete$|recover$|progress$|result$|handoff$|decision\.|project\.|member\.|export$|import$|inbox\.preview$)/,
        );
  });

  it('never lets a mutating route inherit the read class', () => {
    expect(() =>
      classifyAgentRoute(
        'POST /api/v1/projects/:project_id/context',
        'project:read',
      ),
    ).toThrow(/Unclassified mutating JSON route/);
    expect(() =>
      classifyAgentRoute(
        'PATCH /api/v1/projects/:project_id/activity',
        'project:read',
      ),
    ).toThrow(/Unclassified mutating JSON route/);
  });

  it('only treats write-policy GETs as reads when they are visibility reads', () => {
    const classes = resolveAgentRouteClasses(JSON_API_ROUTE_POLICIES);
    const visibilityReads = Object.entries(classes)
      .filter(([operation, value]) => {
        const policy = JSON_API_ROUTE_POLICIES[operation];
        return (
          value === 'read' && policy !== undefined && WRITE_POLICIES.has(policy)
        );
      })
      .map(([operation]) => operation)
      .sort();
    expect(visibilityReads).toEqual([
      'GET /api/v1/projects/:project_id/question-recipients',
      'GET /api/v1/tasks/ready',
    ]);
  });

  it('pins the non-read classifications that must not drift', () => {
    const classes = resolveAgentRouteClasses(JSON_API_ROUTE_POLICIES);
    expect(classes['GET /api/v1/projects/:project_id/grants/:agent_id']).toBe(
      'owner-only',
    );
    expect(classes['POST /api/v1/projects/:project_id/import']).toBe(
      'owner-only',
    );
    expect(classes['POST /api/v1/projects/import']).toBe('owner-only');
    expect(classes['GET /api/v1/projects/:project_id/inbox-preview']).toBe(
      'human-only',
    );
    expect(classes['POST /api/v1/tasks/:task_id/recover']).toBe('human-only');
    expect(classes['POST /api/v1/tasks/:task_id/complete']).toBe('complete');
    expect(classes['POST /api/v1/tasks/:task_id/links/:link_id/sync']).toBe(
      'link.sync',
    );
    expect(classes['POST /api/v1/tasks/:task_id/references']).toBe(
      'reference.add',
    );
    expect(classes['POST /api/v1/tasks/:task_id/submissions']).toBe(
      'evidence.submit',
    );
    expect(classes['POST /api/v1/tasks/:task_id/evidence']).toBe(
      'evidence.record',
    );
    expect(classes['POST /api/v1/tasks/:task_id/evidence/observations']).toBe(
      'evidence.record',
    );
    expect(classes['POST /api/v1/tasks/:task_id/evidence/verifications']).toBe(
      'human-only',
    );
    expect(classes['GET /api/v1/tasks/:task_id/evidence']).toBe('read');
    expect(classes['POST /api/v1/projects/:project_id/saved-views']).toBe(
      'caller-scoped',
    );
    expect(classes['PATCH /api/v1/projects/:project_id/view-preferences']).toBe(
      'caller-scoped',
    );
    expect(classes['GET /api/v1/projects/:project_id/members']).toBe(
      'human-only',
    );
    expect(
      classes[
        'POST /api/v1/projects/:project_id/decisions/:decision_id/accept'
      ],
    ).toBe('human-only');
    expect(classes['GET /api/v1/projects']).toBe('read');
    expect(classes['POST /api/v1/projects']).toBe('owner-only');
    expect(classes['GET /api/v1/me']).toBe('caller-scoped');
  });
});
