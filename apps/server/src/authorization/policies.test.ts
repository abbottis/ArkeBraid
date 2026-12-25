import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { installRoutePolicies, JSON_API_ROUTE_POLICIES } from './policies.js';

describe('explicit route access policies', () => {
  it('rejects a route without an access classification', async () => {
    const app = fastify();
    installRoutePolicies(app);
    expect(() => app.get('/accidental', async () => 'exposed')).toThrow(
      /explicit access policy/,
    );
    await app.close();
  });
  it('rejects an accidental public API route', async () => {
    const app = fastify();
    installRoutePolicies(app);
    expect(() =>
      app.get(
        '/api/v1/projects',
        { config: { accessPolicy: 'public' } },
        async () => 'exposed',
      ),
    ).toThrow(/Public access/);
    await app.close();
  });
  it('rejects protected routes outside the authentication hook scope', async () => {
    const app = fastify();
    installRoutePolicies(app);
    expect(() =>
      app.get(
        '/api/v1/unguarded',
        { config: { accessPolicy: 'identity' } },
        async () => 'exposed',
      ),
    ).toThrow(/authentication hooks/);
    await app.close();
  });
  it('applies registration checks to nested plugins', async () => {
    const app = fastify();
    installRoutePolicies(app);
    app.register(async (child) => {
      child.get('/forgotten', async () => 'exposed');
    });
    await expect(app.ready()).rejects.toThrow(/explicit access policy/);
    await app.close();
  });
  it('retains the public health policy on generated HEAD routes', async () => {
    const app = fastify();
    installRoutePolicies(app);
    app.get(
      '/health/live',
      { config: { accessPolicy: 'public' } },
      async () => ({ ok: true }),
    );
    const response = await app.inject({ method: 'HEAD', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('');
    await app.close();
  });
  it('accepts the released API inventory and generated HEAD policies', async () => {
    expect(Object.keys(JSON_API_ROUTE_POLICIES)).toHaveLength(147);
    expect(
      JSON_API_ROUTE_POLICIES[
        'GET /api/v1/projects/:project_id/grants/:agent_id'
      ],
    ).toBe('owner');
    const app = fastify();
    installRoutePolicies(app);
    app.decorate('authenticatedScope', true);
    const registered = new Map<string, string>();
    app.addHook('onRoute', (route) => {
      for (const method of Array.isArray(route.method)
        ? route.method
        : [route.method]) {
        registered.set(
          `${method} ${route.url}`,
          route.config?.accessPolicy ?? 'missing',
        );
      }
    });
    for (const [operation, policy] of Object.entries(JSON_API_ROUTE_POLICIES)) {
      const [method, url] = operation.split(' ');
      app.route({
        method: method as 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
        url: url!,
        config: { accessPolicy: policy },
        handler: async () => ({}),
      });
    }
    await app.ready();
    for (const [operation, policy] of Object.entries(JSON_API_ROUTE_POLICIES)) {
      expect(registered.get(operation)).toBe(policy);
      if (operation.startsWith('GET '))
        expect(registered.get(operation.replace(/^GET /, 'HEAD '))).toBe(
          policy,
        );
    }
    await app.close();
  });
  it.each([
    ['GET', '/api/v1/tasks', 'identity'],
    ['POST', '/api/v1/tasks', 'workspace'],
    ['GET', '/api/v1/tasks/ready', 'task:read'],
    ['HEAD', '/api/v1/tasks/ready', 'task:read'],
    ['PATCH', '/api/v1/tasks/:task_id', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/claim', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/release', 'identity'],
    ['POST', '/api/v1/tasks/:task_id/complete', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/recover', 'project:write'],
    ['POST', '/api/v1/tasks/:task_id/move', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/cancel', 'identity'],
    ['POST', '/api/v1/tasks/:task_id/reopen', 'project:write'],
    ['GET', '/api/v1/tasks/:task_id/dependencies', 'identity'],
    ['POST', '/api/v1/tasks/:task_id/dependencies', 'task:read'],
    ['DELETE', '/api/v1/tasks/:task_id/dependencies', 'task:read'],
    ['PUT', '/api/v1/tasks/:task_id/blocker', 'task:read'],
    ['DELETE', '/api/v1/tasks/:task_id/blocker', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/start', 'task:write'],
    ['GET', '/api/v1/projects/:project_id/questions', 'identity'],
    ['GET', '/api/v1/projects/:project_id/question-recipients', 'project:read'],
    ['HEAD', '/api/v1/projects/:project_id/inbox-preview', 'identity'],
    ['POST', '/api/v1/tasks/:task_id/questions', 'task:read'],
    ['GET', '/api/v1/questions/:question_id', 'identity'],
    ['HEAD', '/api/v1/questions/:question_id/history', 'task:read'],
    ['POST', '/api/v1/questions/:question_id/answers', 'question:read'],
    ['POST', '/api/v1/questions/:question_id/reassign', 'identity'],
    ['POST', '/api/v1/tasks/:task_id/results', 'task:read'],
    ['POST', '/api/v1/tasks/:task_id/handoff', 'identity'],
    ['DELETE', '/api/v1/questions/:question_id', 'question:write'],
    ['POST', '/api/v1/tasks/:task_id/lifecycle', 'task:write'],
    ['DELETE', '/api/v1/projects/:project_id', 'project:write'],
    ['POST', '/api/v1/access', 'identity'],
    ['POST', '/api/v1/admin', 'identity'],
  ] as const)(
    'rejects unreleased or misclassified %s %s',
    async (method, url, policy) => {
      const app = fastify();
      installRoutePolicies(app);
      app.decorate('authenticatedScope', true);
      expect(() =>
        app.route({
          method,
          url,
          config: { accessPolicy: policy },
          handler: async () => ({}),
        }),
      ).toThrow(/released access policy/);
      await app.close();
    },
  );
  it.each([
    ['GET', '/api/v1/private'],
    ['GET', '/health/secret'],
    ['GET', '/assets/*'],
    ['GET', '/assets/source.js.map'],
    ['POST', '/'],
  ] as const)('rejects UI policy on %s %s', async (method, url) => {
    const app = fastify();
    installRoutePolicies(app);
    expect(() =>
      app.route({
        method,
        url,
        config: { accessPolicy: 'ui' },
        handler: async () => 'exposed',
      }),
    ).toThrow(/explicit static GET\/HEAD/);
    await app.close();
  });
});
