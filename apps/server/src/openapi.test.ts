import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDatabase, type Database } from '@arkebraid/db';
import { buildApp } from './app.js';
import { createOpenApiDocument } from './openapi.js';
import { JSON_API_ROUTE_POLICIES } from './authorization/policies.js';
import type { AuthConfig } from './auth/config.js';

const config: AuthConfig = {
  origin: 'https://api.example.test',
  sessionSecret: 'fixture-only-session-secret-private-0123456789',
  cookieSecure: true,
  trustedProxies: [],
};
const document = createOpenApiDocument(config);
const sorted = (values: Iterable<string>): string[] => [...values].sort();

function operations(): string[] {
  return Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map(
      (method) =>
        `${method.toUpperCase()} ${path.replace(/\{([^}]+)\}/g, ':$1')}`,
    ),
  );
}

describe('released OpenAPI transport contract', () => {
  it('matches the exact fail-closed policy inventory', () => {
    expect(document.openapi).toBe('3.1.0');
    expect(sorted(operations())).toEqual(
      sorted(Object.keys(JSON_API_ROUTE_POLICIES)),
    );
    expect(operations()).toHaveLength(84);
    const ids = Object.values(document.paths).flatMap((methods) =>
      Object.values(methods).map((value) => value.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.info.description).toMatch(/automatic HEAD/);
    expect(document.paths['/api/v1/projects/{project_id}']).not.toHaveProperty(
      'delete',
    );
    expect(
      Object.keys(document.paths).some((path) =>
        /lifecycle|access|admin|register|\/start$/.test(path),
      ),
    ).toBe(false);
  });

  it('documents private project view preferences and their virtual initial version', () => {
    const path =
      document.paths['/api/v1/projects/{project_id}/view-preferences']!;
    const { get, patch } = path;
    expect(get!.parameters).toEqual([
      { $ref: '#/components/parameters/ProjectId' },
    ]);
    expect(patch!.parameters).toEqual([
      { $ref: '#/components/parameters/ProjectId' },
      { $ref: '#/components/parameters/ProjectViewIfMatch' },
      { $ref: '#/components/parameters/CsrfToken' },
    ]);
    expect(patch!['x-csrf-required-for-cookie-auth']).toBe(true);
    const parameters = document.components.parameters;
    expect(parameters.ProjectViewIfMatch).toMatchObject({
      name: 'If-Match',
      required: true,
      schema: { pattern: '^"(?:0|[1-9][0-9]{0,9})"$' },
    });
    expect(parameters.IfMatch).toMatchObject({
      schema: { pattern: '^"[1-9][0-9]{0,9}"$' },
    });
    for (const operation of [get!, patch!]) {
      expect(operation.responses['200']).toMatchObject({
        headers: {
          ETag: { schema: { pattern: '^"(?:0|[1-9][0-9]{0,9})"$' } },
          'Cache-Control': { schema: { const: 'no-store' } },
        },
        content: {
          'application/json': {
            schema: {
              $ref: '#/components/schemas/ProjectViewPreferencesResponse',
            },
          },
        },
      });
    }
    expect(
      document.components.schemas.ProjectViewPreferencesPatch,
    ).toMatchObject({
      additionalProperties: false,
      minProperties: 1,
      properties: {
        expanded_task_ids: { maxItems: 500, uniqueItems: true },
      },
    });
  });

  it('exposes versioned project lifecycle commands with strict request bodies', () => {
    for (const action of ['pause', 'resume', 'archive', 'unarchive']) {
      const operation =
        document.paths[`/api/v1/projects/{project_id}/${action}`]!.post!;
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/IfMatch',
      });
      expect(operation.parameters).not.toContainEqual({
        $ref: '#/components/parameters/IdempotencyKey',
      });
      expect(operation['x-csrf-required-for-cookie-auth']).toBe(true);
      expect(operation.responses['200']?.headers).toHaveProperty('ETag');
      expect(operation.requestBody?.required).toBe(action === 'unarchive');
    }
    expect(document.components.schemas.ProjectUnarchive).toMatchObject({
      additionalProperties: false,
      required: ['status'],
      properties: { status: { enum: ['active', 'paused'] } },
    });
    expect(document.components.schemas.ProjectLifecycleEmpty).toMatchObject({
      additionalProperties: false,
      properties: {},
    });
  });

  it('documents comments without a target version or execution credentials', () => {
    for (const target of ['task', 'question']) {
      const path =
        document.paths[`/api/v1/${target}s/{${target}_id}/comments`]!;
      expect(path.get!.responses['200']?.content).toMatchObject({
        'application/json': {
          schema: { $ref: '#/components/schemas/CommentListResponse' },
        },
      });
      expect(path.post!.parameters).toContainEqual({
        $ref: '#/components/parameters/IdempotencyKey',
      });
      expect(path.post!.parameters).not.toContainEqual({
        $ref: '#/components/parameters/IfMatch',
      });
      expect(path.post!.responses['201']?.headers).toHaveProperty(
        'Idempotency-Replayed',
      );
      expect(path.post!['x-csrf-required-for-cookie-auth']).toBe(true);
    }
    expect(document.components.schemas.CommentCreate).toMatchObject({
      additionalProperties: false,
      required: ['text'],
    });
    const activity = document.paths['/api/v1/projects/{project_id}/activity']!;
    expect(Object.keys(activity)).toEqual(['get']);
    expect(activity.get!.responses['200']?.content).toMatchObject({
      'application/json': {
        schema: { $ref: '#/components/schemas/ActivityListResponse' },
      },
    });
  });

  it('documents the runtime cookie name without disclosing configuration secrets', () => {
    expect(document.servers).toEqual([{ url: config.origin }]);
    expect(document.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
    expect(document.components.securitySchemes.cookieAuth).toMatchObject({
      in: 'cookie',
      name: '__Host-arkebraid-session',
    });
    expect(
      createOpenApiDocument({ ...config, cookieSecure: false }).components
        .securitySchemes.cookieAuth,
    ).toHaveProperty('name', 'arkebraid-session');
    expect(JSON.stringify(document)).not.toContain(config.sessionSecret);
    expect(document.paths['/api/v1/auth/csrf']!.get!.security).toEqual([]);
    for (const path of ['/api/v1/auth/login', '/api/v1/auth/logout']) {
      const operation = document.paths[path]!.post!;
      expect(operation.security).toEqual([{ cookieAuth: [] }]);
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({ name: 'X-CSRF-Token', required: true }),
      );
    }
    expect(
      document.paths['/api/v1/openapi.json']!.get!.security,
    ).toBeUndefined();
  });

  it('maps login requests, successes and throttling to the published wire schemas', () => {
    const { requestBody, responses } =
      document.paths['/api/v1/auth/login']!.post!;
    const jsonSchemaRef = (schema: string) => ({
      'application/json': {
        schema: { $ref: `#/components/schemas/${schema}` },
      },
    });
    expect(requestBody).toMatchObject({
      required: true,
      content: jsonSchemaRef('LoginRequest'),
    });
    expect(responses['200']?.content).toEqual(jsonSchemaRef('LoginResponse'));
    for (const status of ['400', '401', '403', '413', '429']) {
      expect(responses[status]?.content).toEqual(
        jsonSchemaRef('ErrorEnvelope'),
      );
    }
    expect(responses['429']?.headers).toMatchObject({
      'Retry-After': { schema: { type: 'integer', minimum: 1 } },
    });
  });

  it('describes conditional cookie CSRF, strong versions, and scoped 24-hour idempotency', () => {
    const parameters = document.components.parameters;
    expect(parameters.CsrfToken).toMatchObject({
      required: false,
      'x-required-for-cookie-auth': true,
    });
    expect(parameters.IfMatch).toMatchObject({ in: 'header', required: true });
    expect(parameters.IfMatch!.description).toMatch(/weak, wildcard.*409/);
    expect(parameters.IdempotencyKey!.description).toMatch(
      /24 hours.*409 idempotency_conflict/,
    );
    for (const [path, method] of [
      ['/api/v1/projects', 'post'],
      ['/api/v1/projects/{project_id}/ideas', 'post'],
      ['/api/v1/ideas/{idea_id}', 'delete'],
      ['/api/v1/ideas/{idea_id}/convert', 'post'],
      ['/api/v1/ideas/{idea_id}/restore', 'post'],
      ['/api/v1/tasks', 'post'],
      ['/api/v1/tasks/{task_id}', 'delete'],
      ['/api/v1/tasks/{task_id}/dependencies', 'post'],
      ['/api/v1/tasks/{task_id}/dependencies', 'delete'],
      ['/api/v1/tasks/{task_id}/blocker', 'put'],
      ['/api/v1/tasks/{task_id}/blocker', 'delete'],
      ['/api/v1/tasks/{task_id}/restore', 'post'],
      ['/api/v1/tasks/{task_id}/move', 'post'],
      ['/api/v1/tasks/{task_id}/cancel', 'post'],
      ['/api/v1/tasks/{task_id}/reopen', 'post'],
      ['/api/v1/tasks/{task_id}/claim', 'post'],
      ['/api/v1/tasks/{task_id}/release', 'post'],
      ['/api/v1/tasks/{task_id}/complete', 'post'],
      ['/api/v1/tasks/{task_id}/recover', 'post'],
    ] as const) {
      const operation = document.paths[path]![method]!;
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/IdempotencyKey',
      });
      expect(operation['x-csrf-required-for-cookie-auth']).toBe(true);
      const response =
        operation.responses[operation.responses['201'] ? '201' : '200']!;
      expect(response.headers).toHaveProperty('Idempotency-Replayed');
      expect(response.headers).toHaveProperty('ETag');
      expect(operation.description).toMatch(
        /original result\/version before current state, version or generation checks/,
      );
    }
  });

  it('declares the delivery ledger limit default separately from other lists', () => {
    const parameters =
      document.paths['/api/v1/notification-deliveries']!.get!.parameters!;
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'limit',
        required: false,
        schema: expect.objectContaining({ type: 'string', default: '100' }),
      }),
    );
    expect(parameters).toContainEqual(
      expect.objectContaining({ name: 'state', in: 'query' }),
    );
  });

  it('keeps parsed query output out of wire parameter schemas', () => {
    const parameters = document.paths['/api/v1/tasks']!.get!.parameters!;
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'project_id',
        in: 'query',
        required: true,
      }),
    );
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'limit',
        required: false,
        schema: expect.objectContaining({ type: 'string', default: '25' }),
      }),
    );
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'trashed',
        required: false,
        schema: expect.objectContaining({
          type: 'string',
          enum: ['true', 'false'],
          default: 'false',
        }),
      }),
    );
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'cursor',
        schema: expect.objectContaining({ maxLength: 1024 }),
      }),
    );
    expect(parameters).toContainEqual(
      expect.objectContaining({
        name: 'parent_id',
        required: false,
        schema: {
          anyOf: [
            expect.objectContaining({ type: 'string', format: 'uuid' }),
            { type: 'string', const: 'root' },
          ],
        },
      }),
    );
    expect(
      document.paths['/api/v1/tasks/ready']!.get!.parameters!.map(
        (value) => value.name,
      ),
    ).toEqual(['project_id', 'limit', 'cursor']);
    expect(document.paths['/api/v1/tasks/ready']!.get!.description).toMatch(
      /Write ACL required/,
    );
  });

  it('exposes strict ordinary fields and the actual released task projection', () => {
    const schemas = document.components.schemas;
    expect(schemas.ProjectCreate).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['name'],
    });
    expect(schemas.TaskCreate).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['project_id', 'title'],
      dependentRequired: {
        parent_id: ['parent_version'],
        parent_version: ['parent_id'],
      },
    });
    expect(schemas.TaskPatch).toMatchObject({
      additionalProperties: false,
      minProperties: 1,
    });
    expect(schemas.TaskCreate!.properties).toMatchObject({
      title: {
        type: 'string',
        maxLength: 200,
        description: expect.stringContaining('Unicode code points'),
      },
      description: { type: 'string', maxLength: 20_000 },
      acceptance_criteria: { type: 'string', maxLength: 20_000 },
    });
    const editable = [
      'title',
      'description',
      'acceptance_criteria',
      'assignee_id',
      'pull_enabled',
      'priority',
      'position',
      'due_date',
    ];
    expect(
      sorted(Object.keys(schemas.TaskPatch!.properties as object)),
    ).toEqual(sorted(editable));
    expect(sorted(Object.keys(schemas.Task!.properties as object))).toEqual(
      sorted([
        'id',
        'workspace_id',
        'project_id',
        'number',
        'title',
        'description',
        'acceptance_criteria',
        'lifecycle',
        'assignee_id',
        'assignee',
        'active_claim',
        'completion',
        'blocking_question_count',
        'blocking_prerequisite_count',
        'manual_blocker',
        'parent_id',
        'origin_idea_id',
        'child_count',
        'open_child_count',
        'pull_enabled',
        'priority',
        'position',
        'due_date',
        'version',
        'created_by_id',
        'trashed_at',
        'trashed_by_id',
        'created_at',
        'updated_at',
      ]),
    );
    expect(schemas.EmptyCommand).toMatchObject({
      type: 'object',
      maxProperties: 0,
      additionalProperties: false,
    });
    expect(
      (schemas.ReadyTaskResponse!.properties as Record<string, unknown>).scope,
    ).toMatchObject({ const: 'eligible_flat_leaf' });
    expect(JSON.stringify(schemas.ReadyTaskResponse)).toContain(
      'selection_reason',
    );
    const codes = (
      (
        schemas.ErrorEnvelope!.properties as Record<
          string,
          Record<string, unknown>
        >
      ).error!.properties as Record<string, { enum: string[] }>
    ).code!.enum;
    expect(codes).toEqual(
      expect.arrayContaining([
        'idempotency_conflict',
        'task_trashed',
        'idea_trashed',
        'conflict_idea_converted',
        'invalid_transition',
        'conflict_stale_version',
        'project_paused',
        'conflict_existing_claim',
        'conflict_foreign_claim',
        'claim_required',
        'claim_invalid_generation',
        'blocked_question',
        'blocked_prerequisite',
        'blocked_manual',
        'conflict_dependency_cycle',
        'conflict_dependency_exists',
        'conflict_cross_project_dependency',
        'task_grouping',
        'conflict_open_children',
        'conflict_hierarchy',
      ]),
    );
  });

  it('documents strict execution inputs, human quick completion and owner recovery', () => {
    const schemas = document.components.schemas;
    expect(schemas.TaskClaim).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {},
    });
    expect(schemas.TaskRelease).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['generation'],
      properties: { generation: { type: 'string', format: 'uuid' } },
    });
    for (const [schema, discriminator, variants] of [
      ['TaskComplete', 'mode', ['claimed', 'quick', 'grouping']],
      ['TaskRecover', 'action', ['release', 'start', 'complete']],
    ] as const) {
      const definition = schemas[schema]!;
      const options = (definition.oneOf ?? definition.anyOf) as {
        additionalProperties: boolean;
        required: string[];
        properties: Record<string, Record<string, unknown>>;
      }[];
      expect(options).toHaveLength(variants.length);
      expect(
        options.map((option) => option.properties[discriminator]!.const),
      ).toEqual(variants);
      for (const option of options) {
        expect(option.additionalProperties).toBe(false);
        if (schema === 'TaskRecover') {
          expect(option.required).toEqual(
            expect.arrayContaining(['action', 'generation', 'reason']),
          );
          expect(option.properties.reason).toMatchObject({
            type: 'string',
            maxLength: 1000,
          });
        }
        if ('result' in option.properties) {
          expect(option.properties.result).toMatchObject({
            type: 'string',
            maxLength: 20_000,
            default: '',
          });
          expect(option.required).not.toContain('result');
        }
      }
    }
    for (const [action, schema] of [
      ['claim', 'TaskClaim'],
      ['release', 'TaskRelease'],
      ['complete', 'TaskComplete'],
      ['recover', 'TaskRecover'],
    ] as const) {
      const operation =
        document.paths[`/api/v1/tasks/{task_id}/${action}`]!.post!;
      expect(operation.parameters).toEqual(
        expect.arrayContaining([
          { $ref: '#/components/parameters/TaskId' },
          { $ref: '#/components/parameters/IfMatch' },
          { $ref: '#/components/parameters/IdempotencyKey' },
        ]),
      );
      expect(operation.requestBody).toMatchObject({
        required: action !== 'claim',
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      });
      expect(operation.responses['200']).toMatchObject({
        headers: {
          ETag: expect.any(Object),
          'Idempotency-Replayed': expect.any(Object),
        },
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Task' },
          },
        },
      });
      expect(operation.responses).toHaveProperty('409');
      expect(operation.responses).toHaveProperty('413');
    }
    const complete = document.paths['/api/v1/tasks/{task_id}/complete']!.post!;
    expect(complete.description).toMatch(/human session.*403 forbidden/);
    expect(complete.description).toMatch(/Grouping mode.*null generation/);
    const recover = document.paths['/api/v1/tasks/{task_id}/recover']!.post!;
    expect(recover.security).toEqual([{ cookieAuth: [] }]);
    expect(recover.description).toMatch(
      /full-write agents receive 403 forbidden/,
    );
    expect(recover.description).toMatch(/explicit expected generation/);
    expect(recover.description).toMatch(/does not stop an external process/);
  });

  it('documents the conditional destination version and hierarchy commands', () => {
    expect(document.components.schemas.TaskMove).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['parent_id'],
      if: { properties: { parent_id: { type: 'null' } } },
      then: { not: { required: ['parent_version'] } },
      else: { required: ['parent_version'] },
    });
    for (const [action, schema] of [
      ['move', 'TaskMove'],
      ['cancel', 'EmptyCommand'],
      ['reopen', 'EmptyCommand'],
    ] as const) {
      const operation =
        document.paths[`/api/v1/tasks/{task_id}/${action}`]!.post!;
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/IfMatch',
      });
      expect(operation.requestBody).toEqual({
        required: action === 'move',
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      });
      expect(operation.responses).toHaveProperty('409');
      expect(operation.responses).toHaveProperty('413');
    }
    expect(document.paths['/api/v1/tasks/ready']!.get!.description).toMatch(
      /grouping tasks.*excluded before ordering and pagination/i,
    );
  });

  it('documents versioned idea edits and one-task conversion', () => {
    const inbox = document.paths['/api/v1/projects/{project_id}/ideas']!;
    const idea = document.paths['/api/v1/ideas/{idea_id}']!;
    const convert = document.paths['/api/v1/ideas/{idea_id}/convert']!.post!;
    expect(inbox.get!.parameters).toContainEqual({
      name: 'state',
      in: 'query',
      required: false,
      schema: {
        type: 'string',
        enum: ['open', 'converted', 'trashed'],
        default: 'open',
      },
    });
    expect(idea.patch!.parameters).toContainEqual({
      $ref: '#/components/parameters/IfMatch',
    });
    expect(idea.patch!.parameters).not.toContainEqual({
      $ref: '#/components/parameters/IdempotencyKey',
    });
    expect(convert.parameters).toContainEqual({
      $ref: '#/components/parameters/IfMatch',
    });
    expect(convert.requestBody).toMatchObject({
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/IdeaConvert' },
        },
      },
    });
    expect(convert.responses['201']).toMatchObject({
      headers: {
        ETag: expect.any(Object),
        Location: expect.any(Object),
        'Idempotency-Replayed': expect.any(Object),
      },
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/Task' } },
      },
    });
    expect(convert.responses).toHaveProperty('409');
    expect(convert.description).toMatch(
      /one open task.*conflict_idea_converted/,
    );
    const schemas = document.components.schemas;
    expect(schemas.IdeaPatch).toMatchObject({
      additionalProperties: false,
      minProperties: 1,
    });
    expect(schemas.IdeaConvert).toMatchObject({
      additionalProperties: false,
      properties: {
        priority: { default: 'normal' },
        due_date: { default: null },
      },
    });
    for (const contract of [schemas.TaskCreate, schemas.TaskPatch])
      expect(contract!.properties).not.toHaveProperty('origin_idea_id');
  });

  it('documents bounded dependency reads and explicit keyed blocker commands', () => {
    const routes = document.paths;
    const dependencies = routes['/api/v1/tasks/{task_id}/dependencies']!;
    const blocker = routes['/api/v1/tasks/{task_id}/blocker']!;
    expect(dependencies.get!.parameters).toContainEqual({
      name: 'direction',
      in: 'query',
      required: false,
      schema: {
        type: 'string',
        enum: ['prerequisites', 'dependents'],
        default: 'prerequisites',
      },
    });
    expect(dependencies.get!.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskDependencyListResponse' },
        },
      },
    });
    expect(dependencies.get).not.toHaveProperty('requestBody');
    for (const [command, schema, required] of [
      [dependencies.post!, 'TaskDependencyWrite', true],
      [dependencies.delete!, 'TaskDependencyWrite', true],
      [blocker.put!, 'TaskManualBlockerWrite', true],
      [blocker.delete!, 'EmptyCommand', false],
    ] as const) {
      expect(command.parameters).toContainEqual({
        $ref: '#/components/parameters/IfMatch',
      });
      expect(command.requestBody).toEqual({
        required,
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      });
      expect(command.responses).toHaveProperty('409');
    }
    expect(document.components.schemas.TaskDependencyWrite).toMatchObject({
      additionalProperties: false,
      required: ['prerequisite_task_id', 'prerequisite_version'],
    });
    expect(document.components.schemas.TaskManualBlockerWrite).toMatchObject({
      additionalProperties: false,
      required: ['reason'],
      properties: { reason: { type: 'string', minLength: 1, maxLength: 1000 } },
    });
    expect(routes['/api/v1/tasks/ready']!.get!.description).toMatch(
      /unsatisfied prerequisites, manual blockers or open blocking questions.*excluded before ordering and pagination/,
    );
  });

  it('distinguishes task preconditions, question preconditions and response versions', () => {
    const projectCreate =
      document.paths['/api/v1/projects/{project_id}/questions']!.post!;
    const taskCreate =
      document.paths['/api/v1/tasks/{task_id}/questions']!.post!;
    for (const created of [projectCreate, taskCreate]) {
      expect(created.parameters).toContainEqual({
        $ref: '#/components/parameters/IdempotencyKey',
      });
      expect(created.responses['201']).toMatchObject({
        headers: {
          ETag: expect.any(Object),
          Location: expect.any(Object),
          'Idempotency-Replayed': expect.any(Object),
        },
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/QuestionWriteResponse' },
          },
        },
      });
    }
    expect(projectCreate.parameters).not.toContainEqual({
      $ref: '#/components/parameters/IfMatch',
    });
    expect(projectCreate.description).toMatch(/task is selected.*no If-Match/);
    expect(taskCreate.parameters).toContainEqual({
      $ref: '#/components/parameters/IfMatch',
    });
    expect(taskCreate.description).toMatch(
      /current TASK version.*no generation/,
    );
    expect(taskCreate.description).toMatch(/ETag is question.version/);
    for (const action of ['answers', 'withdraw', 'reopen', 'reassign']) {
      const operation =
        document.paths[`/api/v1/questions/{question_id}/${action}`]!.post!;
      expect(operation.parameters).toEqual(
        expect.arrayContaining([
          { $ref: '#/components/parameters/QuestionId' },
          { $ref: '#/components/parameters/IfMatch' },
          { $ref: '#/components/parameters/IdempotencyKey' },
        ]),
      );
      expect(operation['x-csrf-required-for-cookie-auth']).toBe(true);
      expect(operation.description).toMatch(/current question version/);
      expect(operation.responses['200']).toMatchObject({
        description: expect.stringContaining('ETag is the question version'),
        headers: {
          ETag: expect.any(Object),
          'Idempotency-Replayed': expect.any(Object),
        },
      });
      expect(operation.responses).toHaveProperty('409');
      expect(operation.responses).toHaveProperty('413');
    }
  });

  it('documents strict question and handoff unions without accepting empty semantic commands', () => {
    const schemas = document.components.schemas;
    expect(schemas.ProjectQuestionCreate).toMatchObject({
      additionalProperties: false,
      required: ['addressee_id', 'text'],
      properties: { blocking: { const: false, default: false } },
    });
    expect(schemas.ProjectQuestionCreate!.properties).not.toHaveProperty(
      'task_id',
    );
    expect(schemas.TaskQuestionCreate).toMatchObject({
      additionalProperties: false,
      properties: {
        choices: { type: 'array', maxItems: 20 },
        text: { maxLength: 20_000 },
        blocking: { default: false },
      },
    });
    expect(schemas.QuestionAnswer!.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ required: ['answer'] }),
        expect.objectContaining({ required: ['choice'] }),
      ]),
    );
    expect(schemas.QuestionAnswer!.description).toMatch(
      /valid zero-based choice index/,
    );
    expect(schemas.QuestionReason).toMatchObject({
      additionalProperties: false,
      required: ['reason'],
      properties: { reason: { maxLength: 1000 } },
    });
    expect(schemas.TaskHandoff).toMatchObject({
      additionalProperties: false,
      required: ['generation'],
      properties: {
        release: { default: true },
        note: { maxLength: 20_000, default: '' },
      },
    });
    expect(schemas.TaskHandoff!.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ required: ['note'] }),
        expect.objectContaining({ required: ['question'] }),
      ]),
    );
    expect(schemas.TaskResult).toMatchObject({
      additionalProperties: false,
      required: ['generation', 'result'],
    });
    expect(schemas.Question!.description).toMatch(
      /Reopening retains the latest answer/,
    );
    expect(schemas.Task!.description).toMatch(
      /open blocking questions and unsatisfied prerequisites have independent counts/i,
    );
  });

  it('keeps durable histories and addressed question filters behind bounded scoped reads', () => {
    const questions =
      document.paths['/api/v1/projects/{project_id}/questions']!.get!;
    expect(questions.parameters).toContainEqual(
      expect.objectContaining({
        name: 'addressee_id',
        in: 'query',
        required: false,
      }),
    );
    expect(questions.description).toMatch(/addressee_id=me/);
    for (const path of [
      '/api/v1/questions/{question_id}/answers',
      '/api/v1/questions/{question_id}/history',
      '/api/v1/tasks/{task_id}/progress',
    ]) {
      const operation = document.paths[path]!.get!;
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({
          name: 'limit',
          schema: expect.objectContaining({ type: 'string', default: '25' }),
        }),
      );
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({
          name: 'cursor',
          schema: expect.objectContaining({ maxLength: 1024 }),
        }),
      );
      expect(operation.responses['200']!.headers).toHaveProperty(
        'Cache-Control',
      );
      expect(operation.security).toBeUndefined();
    }
    expect(
      document.paths['/api/v1/questions/{question_id}/answers']!.get!.summary,
    ).toMatch(/ascending revision/);
    expect(
      document.paths['/api/v1/questions/{question_id}/history']!.get!.summary,
    ).toMatch(/ascending question-version/);
    expect(
      document.paths['/api/v1/tasks/{task_id}/progress']!.get!.responses['200']!
        .description,
    ).toMatch(/descending exact creation-time/);
  });

  it('describes execution progress and question blockers while separating pending delivery obligations', () => {
    for (const action of ['results', 'handoff']) {
      const operation =
        document.paths[`/api/v1/tasks/{task_id}/${action}`]!.post!;
      expect(operation.parameters).toEqual(
        expect.arrayContaining([
          { $ref: '#/components/parameters/TaskId' },
          { $ref: '#/components/parameters/IfMatch' },
          { $ref: '#/components/parameters/IdempotencyKey' },
        ]),
      );
      expect(operation.description).toMatch(/caller-bound active generation/);
      expect(operation.description).toMatch(/Paused/);
      expect(operation.description).toMatch(/ETag is task.version/);
    }
    expect(
      document.paths['/api/v1/tasks/{task_id}/handoff']!.post!.description,
    ).toMatch(/No external message or agent execution is started/);
    expect(document.paths['/api/v1/tasks/ready']!.get!.description).toMatch(
      /blocking questions are excluded before ordering and pagination/,
    );
    expect(
      document.paths['/api/v1/tasks/{task_id}/complete']!.post!.description,
    ).toMatch(
      /satisfied prerequisites and no manual or open question blockers/,
    );
    expect(
      document.paths['/api/v1/tasks/{task_id}/recover']!.post!.description,
    ).toMatch(
      /satisfied prerequisites and no manual or open question blockers/,
    );
    expect(document.info.description).toMatch(
      /obligations stored in the same transaction/,
    );
  });

  it('documents private inbox reads and explicit read and channel mutations', () => {
    const list = document.paths['/api/v1/notifications']!.get!;
    const read =
      document.paths['/api/v1/notifications/{notification_id}/read']!.put!;
    const prefs = document.paths['/api/v1/notification-preferences']!.get!;
    const change =
      document.paths['/api/v1/notification-preferences/{channel}']!.patch!;
    for (const op of [list, read, prefs, change]) {
      expect(op.security).toEqual([{ cookieAuth: [] }]);
      expect(op.responses['200']?.headers).toHaveProperty('Cache-Control');
    }
    expect(list.parameters?.map((value) => value.name)).toEqual([
      'limit',
      'cursor',
      'state',
    ]);
    for (const op of [read, change]) {
      expect(op.parameters).toContainEqual(
        expect.objectContaining({
          in: 'header',
          name: 'X-CSRF-Token',
          required: true,
        }),
      );
    }
    expect(read.requestBody).toBeUndefined();
    expect(change.responses['409']).toBeDefined();
    expect(change.responses['200']?.headers).toHaveProperty('ETag');
    expect(
      document.components.schemas.NotificationPreferencePatch,
    ).toMatchObject({
      additionalProperties: false,
      required: ['enabled'],
    });
  });

  it('documents a bounded recipient selector and an owner-only inbox preview', () => {
    const recipients =
      document.paths['/api/v1/projects/{project_id}/question-recipients']!;
    const inbox =
      document.paths['/api/v1/projects/{project_id}/inbox-preview']!;
    expect(Object.keys(recipients)).toEqual(['get']);
    expect(Object.keys(inbox)).toEqual(['get']);
    for (const [operation, schema] of [
      [recipients.get!, 'QuestionRecipientListResponse'],
      [inbox.get!, 'InboxPreviewResponse'],
    ] as const) {
      expect(operation.parameters?.map((parameter) => parameter.name)).toEqual([
        undefined,
        'limit',
        'cursor',
      ]);
      expect(operation.responses['200']!.content).toEqual({
        'application/json': {
          schema: { $ref: `#/components/schemas/${schema}` },
        },
      });
    }
    expect(recipients.get!.description).toMatch(/project write grant/);
    expect(inbox.get!.security).toEqual([{ cookieAuth: [] }]);
    expect(inbox.get!.description).toMatch(/preserves notification read state/);
  });

  it('documents bare creation responses, versioned patches, and empty command bodies', () => {
    for (const [path, schema] of [
      ['/api/v1/projects', 'Project'],
      ['/api/v1/tasks', 'Task'],
    ] as const) {
      expect(document.paths[path]!.post!.responses['201']).toMatchObject({
        headers: expect.objectContaining({
          Location: expect.any(Object),
          ETag: expect.any(Object),
        }),
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      });
    }
    for (const [path, method] of [
      ['/api/v1/tasks/{task_id}', 'patch'],
      ['/api/v1/tasks/{task_id}', 'delete'],
      ['/api/v1/tasks/{task_id}/restore', 'post'],
    ] as const) {
      const operation = document.paths[path]![method]!;
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/IfMatch',
      });
      expect(operation.responses).toHaveProperty('409');
      if (method !== 'patch')
        expect(operation.requestBody).toMatchObject({
          required: false,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/EmptyCommand' },
            },
          },
        });
    }
  });
});

describe('registered API versus documentation inventory', () => {
  let app: FastifyInstance;
  let database: Database;
  const registered = new Map<string, string>();
  beforeAll(async () => {
    // Registration must not connect to PostgreSQL; the real SQL suite tests requests.
    database = createDatabase(
      'postgresql://fixture:fixture@127.0.0.1:1/fixture',
    );
    app = buildApp({ logger: false, auth: { pool: database.pool, config } });
    app.addHook('onRoute', (route) => {
      if (!route.url.startsWith('/api/v1/')) return;
      for (const method of Array.isArray(route.method)
        ? route.method
        : [route.method])
        registered.set(
          `${method} ${route.url}`,
          route.config?.accessPolicy ?? 'missing',
        );
    });
    await app.ready();
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });
  it('contains every actual JSON method exactly once, excluding automatic HEAD', () => {
    expect(
      sorted(
        [...registered.keys()].filter(
          (operation) => !operation.startsWith('HEAD '),
        ),
      ),
    ).toEqual(sorted(operations()));
    expect(database.pool.totalCount).toBe(0);
    for (const [operation, policy] of Object.entries(JSON_API_ROUTE_POLICIES)) {
      expect(registered.get(operation)).toBe(policy);
      if (operation.startsWith('GET '))
        expect(registered.get(operation.replace(/^GET /, 'HEAD '))).toBe(
          policy,
        );
    }
  });
});
