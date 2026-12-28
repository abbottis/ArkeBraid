import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDatabase, type Database } from '@arkebraid/db';
import { errorEnvelopeSchema } from '@arkebraid/contracts';
import { buildApp } from './app.js';
import { createOpenApiDocument } from './openapi.js';
import { JSON_API_ROUTE_POLICIES } from './authorization/policies.js';
import { DOMAIN_ERROR_HTTP_STATUS } from './auth/routes.js';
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
    expect(operations()).toHaveLength(190);
    const ids = Object.values(document.paths).flatMap((methods) =>
      Object.values(methods).map((value) => value.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.info.description).toMatch(/automatic HEAD/);
    expect(document.paths['/api/v1/projects/{project_id}']).not.toHaveProperty(
      'delete',
    );
    expect(
      Object.keys(document.paths).some(
        (path) =>
          path !== '/api/v1/auth/oidc/start' &&
          /lifecycle|access|admin|register|\/start$/.test(path),
      ),
    ).toBe(false);
  });

  it('documents evidence transport, opt-in activity and collection locations', () => {
    for (const path of [
      '/api/v1/tasks/{task_id}/submissions',
      '/api/v1/tasks/{task_id}/evidence',
      '/api/v1/tasks/{task_id}/evidence/observations',
      '/api/v1/tasks/{task_id}/evidence/verifications',
    ])
      expect(document.paths[path]).toBeDefined();

    expect(
      document.paths['/api/v1/tasks/{task_id}/submissions']!.post!.responses[
        '201'
      ],
    ).toMatchObject({
      headers: {
        Location: {
          description: 'Canonical URL of the task submission collection.',
        },
      },
    });
    for (const path of [
      '/api/v1/tasks/{task_id}/evidence',
      '/api/v1/tasks/{task_id}/evidence/observations',
    ])
      expect(document.paths[path]!.post!.responses['201']).toMatchObject({
        headers: {
          Location: {
            description: 'Canonical URL of the task evidence collection.',
          },
        },
      });

    const verification =
      document.paths['/api/v1/tasks/{task_id}/evidence/verifications']!.post!;
    expect(Object.keys(verification.responses)).toContain('200');
    expect(JSON.stringify(verification.responses)).not.toContain('Location');

    // Evidence activity is a strictly separate projection: the flag is
    // documented on both activity reads and defaults to false.
    for (const path of [
      '/api/v1/projects/{project_id}/activity',
      '/api/v1/tasks/{task_id}/activity',
    ]) {
      const parameters = (document.paths[path]!.get!.parameters ?? []) as {
        name?: string;
      }[];
      expect(
        parameters.find((entry) => entry.name === 'evidence'),
      ).toMatchObject({ in: 'query', required: false });
    }
  });

  it('documents project human role members and workspace/current role fields', () => {
    const collection = document.paths['/api/v1/projects/{project_id}/members']!;
    expect(Object.keys(collection)).toEqual(['get']);
    expect(collection.get!.operationId).toBe('listProjectMembers');
    expect(collection.get!.parameters).toEqual([
      { $ref: '#/components/parameters/ProjectId' },
    ]);
    expect(collection.get!.responses['200']).toMatchObject({
      headers: { 'Cache-Control': { schema: { const: 'no-store' } } },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectMemberListResponse' },
        },
      },
    });

    const member =
      document.paths['/api/v1/projects/{project_id}/members/{principal_id}']!;
    expect(Object.keys(member)).toEqual(['put', 'delete']);
    expect(member.put!.operationId).toBe('setProjectMemberRole');
    expect(member.delete!.operationId).toBe('removeProjectMember');
    for (const operation of [member.put!, member.delete!])
      expect(operation.parameters).toEqual([
        { $ref: '#/components/parameters/ProjectId' },
        { $ref: '#/components/parameters/PrincipalId' },
        expect.objectContaining({ name: 'X-CSRF-Token', required: true }),
      ]);
    expect(member.put!.requestBody).toMatchObject({
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectMemberGrant' },
        },
      },
    });
    expect(member.put!.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectMember' },
        },
      },
    });
    expect(member.delete!.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectMemberRevokeResponse' },
        },
      },
    });

    const schemas = document.components.schemas;
    expect(
      (schemas.IdentityResponse!.properties as Record<string, unknown>)
        .workspace_role,
    ).toMatchObject({ enum: ['owner', 'member'] });
    expect(
      (schemas.LoginSuccessResponse!.properties as Record<string, unknown>)
        .workspace_role,
    ).toMatchObject({ enum: ['owner', 'member'] });
    const loginVariants = (schemas.LoginResponse!.anyOf ??
      schemas.LoginResponse!.oneOf) as {
      properties: Record<string, unknown>;
    }[];
    expect(
      loginVariants.some((variant) =>
        Object.prototype.hasOwnProperty.call(
          variant.properties,
          'mfa_required',
        ),
      ),
    ).toBe(true);
    expect(
      loginVariants.some((variant) =>
        Object.prototype.hasOwnProperty.call(variant.properties, 'principal'),
      ),
    ).toBe(true);
    expect(
      (schemas.Project!.properties as Record<string, unknown>).current_role,
    ).toMatchObject({
      enum: ['owner', 'maintainer', 'contributor', 'viewer'],
    });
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

  it('documents the MFA and OIDC owner flows with their published schemas', () => {
    for (const [path, method, operationId, schema] of [
      ['/api/v1/auth/mfa', 'get', 'getMfaStatus', 'MfaStatusResponse'],
      ['/api/v1/auth/mfa/enroll', 'post', 'enrollMfa', 'MfaEnrollResponse'],
      [
        '/api/v1/auth/mfa/confirm',
        'post',
        'confirmMfaEnrollment',
        'MfaConfirmResponse',
      ],
      ['/api/v1/auth/mfa/disable', 'post', 'disableMfa', 'MfaDisableResponse'],
      ['/api/v1/auth/mfa/verify', 'post', 'verifyMfa', 'LoginSuccessResponse'],
      [
        '/api/v1/auth/oidc/config',
        'get',
        'getOidcConfig',
        'OidcConfigResponse',
      ],
      ['/api/v1/auth/oidc/start', 'post', 'startOidc', 'OidcStartResponse'],
      ['/api/v1/auth/oidc/callback', 'post', 'completeOidc', 'LoginResponse'],
      ['/api/v1/auth/oidc/unlink', 'post', 'unlinkOidc', 'OidcUnlinkResponse'],
    ] as const) {
      const operation = document.paths[path]![method]!;
      expect(operation.operationId).toBe(operationId);
      expect(operation.responses['200']?.content).toEqual({
        'application/json': {
          schema: { $ref: `#/components/schemas/${schema}` },
        },
      });
    }
  });

  it('documents workspace user administration and notification verification', () => {
    const acceptInvite = document.paths['/api/v1/auth/accept-invite']!.post!;
    expect(acceptInvite.operationId).toBe('acceptInvite');
    expect(acceptInvite.security).toEqual([]);
    expect(acceptInvite.parameters).toContainEqual(
      expect.objectContaining({ name: 'X-CSRF-Token', required: true }),
    );
    expect(acceptInvite.responses['201']?.headers).not.toHaveProperty(
      'Idempotency-Replayed',
    );

    const users = document.paths['/api/v1/users']!;
    expect(Object.keys(users)).toEqual(['get']);
    expect(users.get!.operationId).toBe('listWorkspaceUsers');

    const invitations = document.paths['/api/v1/users/invitations']!.post!;
    expect(invitations.operationId).toBe('issueUserInvitation');
    expect(invitations.parameters).not.toContainEqual({
      $ref: '#/components/parameters/IdempotencyKey',
    });
    expect(invitations.responses['201']?.headers).not.toHaveProperty(
      'Idempotency-Replayed',
    );
    expect(invitations.description).toMatch(/must not retry/);

    const revoke =
      document.paths['/api/v1/users/invitations/{invitation_id}/revoke']!.post!;
    expect(revoke.operationId).toBe('revokeUserInvitation');
    expect(revoke.parameters).toContainEqual({
      $ref: '#/components/parameters/InvitationId',
    });

    const disable =
      document.paths['/api/v1/users/{principal_id}/disable']!.post!;
    expect(disable.operationId).toBe('disableWorkspaceUser');
    expect(disable.parameters).toContainEqual({
      $ref: '#/components/parameters/PrincipalId',
    });

    const binding =
      document.paths['/api/v1/notification-preferences/{channel}/binding']!
        .delete!;
    expect(binding.operationId).toBe('deleteNotificationBinding');

    const verify =
      document.paths['/api/v1/notification-preferences/{channel}/verify']!
        .post!;
    expect(verify.operationId).toBe('startNotificationVerification');

    const confirm =
      document.paths[
        '/api/v1/notification-preferences/{channel}/verify/confirm'
      ]!.post!;
    expect(confirm.operationId).toBe('confirmNotificationVerification');
    expect(confirm.responses['413']).toBeDefined();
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
        'external_link_count',
        'manual_blocker',
        'parent_id',
        'origin_idea_id',
        'child_count',
        'open_child_count',
        'pull_enabled',
        'priority',
        'position',
        'due_date',
        'labels',
        'readiness',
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

  it('documents structured handoff receipts, claim acknowledgements and task activity', () => {
    const schemas = document.components.schemas;
    expect(schemas.HandoffReceipt!.properties).toMatchObject({
      summary: { type: 'string' },
      open_items: { type: 'array' },
      blockers: { type: 'array' },
      suggested_next_actor_id: { default: null },
    });
    expect(
      (schemas.TaskHandoff!.properties as Record<string, unknown>).receipt,
    ).toMatchObject({
      properties: {
        summary: { type: 'string' },
        open_items: { type: 'array' },
        blockers: { type: 'array' },
        suggested_next_actor_id: { default: null },
      },
    });
    expect(schemas.TaskHandoff!.anyOf as unknown[]).toContainEqual({
      required: ['receipt'],
    });
    const handoffReceiptProgress = JSON.stringify(
      (schemas.TaskProgress!.properties as Record<string, unknown>)
        .handoff_receipt,
    );
    expect(handoffReceiptProgress).toContain('"default":null');
    expect(handoffReceiptProgress).toContain('open_items');
    expect(handoffReceiptProgress).toContain('blockers');
    expect(schemas.TaskClaim!.properties).toMatchObject({
      acknowledged_handoff_id: { type: 'string', format: 'uuid' },
    });
    expect(
      JSON.stringify(
        (schemas.Task!.properties as Record<string, unknown>).active_claim,
      ),
    ).toContain('acknowledged_handoff_id');

    const activity = document.paths['/api/v1/tasks/{task_id}/activity']!.get!;
    expect(activity.operationId).toBe('listTaskActivity');
    expect(activity.parameters).toEqual(
      expect.arrayContaining([
        { $ref: '#/components/parameters/TaskId' },
        expect.objectContaining({ name: 'limit', in: 'query' }),
        expect.objectContaining({ name: 'cursor', in: 'query' }),
      ]),
    );
    expect(activity.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ActivityListResponse' },
        },
      },
    });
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
    expect(document.paths['/api/v1/tasks/ready']!.get!.description).toMatch(
      /readiness policy is strict/,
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
      'review',
      'reminders',
    ]);
    expect(read.parameters?.map((value) => value.name)).toContain('review');
    expect(read.parameters?.map((value) => value.name)).toContain('reminders');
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

  it('documents owner-only outgoing webhooks and delivery ledger routes', () => {
    const webhooks = document.paths['/api/v1/webhooks']!;
    const endpoint = document.paths['/api/v1/webhooks/{webhook_id}']!;
    const rotate =
      document.paths['/api/v1/webhooks/{webhook_id}/rotate-secret']!;
    const ping = document.paths['/api/v1/webhooks/{webhook_id}/ping']!;
    const deliveries = document.paths['/api/v1/webhook-deliveries']!;
    const retry =
      document.paths['/api/v1/webhook-deliveries/{delivery_id}/retry']!;

    expect(Object.keys(webhooks)).toEqual(['get', 'post']);
    expect(Object.keys(endpoint)).toEqual(['patch', 'delete']);
    expect(Object.keys(rotate)).toEqual(['post']);
    expect(Object.keys(ping)).toEqual(['post']);
    expect(Object.keys(deliveries)).toEqual(['get']);
    expect(Object.keys(retry)).toEqual(['post']);

    expect(document.components.parameters.WebhookId).toMatchObject({
      name: 'webhook_id',
      in: 'path',
      required: true,
    });
    expect(document.components.parameters.WebhookDeliveryId).toMatchObject({
      name: 'delivery_id',
      in: 'path',
      required: true,
    });

    for (const operation of [
      webhooks.get!,
      webhooks.post!,
      endpoint.patch!,
      endpoint.delete!,
      rotate.post!,
      ping.post!,
      deliveries.get!,
      retry.post!,
    ])
      expect(operation.security).toEqual([{ cookieAuth: [] }]);

    expect(webhooks.get!.parameters).toHaveLength(1);
    expect(webhooks.get!.parameters?.[0]).toMatchObject({
      name: 'project_id',
      in: 'query',
      required: false,
    });
    expect(webhooks.get!.description).toMatch(
      /Secret ciphertexts are never returned/,
    );

    expect(webhooks.post!.responses['201']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/WebhookSecretResponse' },
        },
      },
    });
    expect(webhooks.post!.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/WebhookEndpointCreate' },
        },
      },
    });
    expect(webhooks.post!.parameters).toEqual([
      { $ref: '#/components/parameters/IdempotencyKey' },
      expect.objectContaining({ name: 'X-CSRF-Token', required: true }),
    ]);

    for (const operation of [
      endpoint.patch!,
      endpoint.delete!,
      rotate.post!,
      ping.post!,
    ])
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/WebhookId',
      });
    for (const operation of [endpoint.delete!, rotate.post!, ping.post!])
      expect(operation.requestBody).toMatchObject({
        required: false,
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/EmptyCommand' },
          },
        },
      });
    expect(endpoint.patch!.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/WebhookEndpointPatch' },
        },
      },
    });

    expect(endpoint.patch!.responses['200']?.headers).toHaveProperty('ETag');
    for (const operation of [endpoint.delete!, rotate.post!, ping.post!])
      expect(operation.responses['200']?.headers).toHaveProperty(
        'Idempotency-Replayed',
      );
    expect(endpoint.delete!.responses['200']?.headers).toHaveProperty('ETag');
    expect(rotate.post!.responses['200']?.headers).toHaveProperty('ETag');

    expect(retry.post!.parameters).toContainEqual({
      $ref: '#/components/parameters/WebhookDeliveryId',
    });
    expect(retry.post!.requestBody).toMatchObject({
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/EmptyCommand' },
        },
      },
    });
    expect(deliveries.get!.description).toMatch(
      /Signing secrets and full payloads are never exposed/,
    );

    for (const operation of [
      webhooks.post!,
      endpoint.patch!,
      rotate.post!,
      ping.post!,
      retry.post!,
    ])
      expect(operation.description).toMatch(/webhook_not_configured/);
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

  it('documents project labels, task label writes and task triage filters', () => {
    const labels = document.paths['/api/v1/projects/{project_id}/labels']!;
    expect(Object.keys(labels)).toEqual(['get', 'post']);
    expect(labels.get!.operationId).toBe('listProjectLabels');
    expect(labels.get!.parameters).toEqual([
      { $ref: '#/components/parameters/ProjectId' },
    ]);
    expect(labels.post!.responses['201']).toMatchObject({
      headers: expect.objectContaining({
        Location: expect.any(Object),
        ETag: expect.any(Object),
        'Idempotency-Replayed': expect.any(Object),
      }),
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectLabel' },
        },
      },
    });
    expect(labels.post!.description).toMatch(/conflict_label_exists/);

    const label =
      document.paths['/api/v1/projects/{project_id}/labels/{label_id}']!;
    expect(label.patch!.parameters).toContainEqual({
      $ref: '#/components/parameters/LabelId',
    });
    expect(label.patch!.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectLabelPatch' },
        },
      },
    });
    expect(label.patch!.responses['200']).toMatchObject({
      headers: { ETag: expect.any(Object) },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectLabel' },
        },
      },
    });
    expect(label.delete!.requestBody).toMatchObject({
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/EmptyCommand' },
        },
      },
    });
    expect(label.delete!.responses['200']?.headers).toHaveProperty(
      'Idempotency-Replayed',
    );

    const taskLabels = document.paths['/api/v1/tasks/{task_id}/labels']!;
    expect(taskLabels.put!.operationId).toBe('setTaskLabels');
    expect(taskLabels.put!.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskLabelsWrite' },
        },
      },
    });
    expect(taskLabels.put!.description).toMatch(/foreign-project/);
    const taskFilters = document.paths['/api/v1/tasks']!.get!.parameters;
    expect(taskFilters).toContainEqual(
      expect.objectContaining({
        name: 'label_id',
        in: 'query',
        required: false,
      }),
    );
    expect(taskFilters).toContainEqual(
      expect.objectContaining({
        name: 'triage',
        in: 'query',
        required: false,
        schema: {
          type: 'string',
          enum: ['ready_for_handoff', 'waiting_clarification', 'blocked'],
        },
      }),
    );
  });

  it('documents lightweight GitHub task link routes and schemas', () => {
    const routes = document.paths;
    const collection = routes['/api/v1/tasks/{task_id}/links']!;
    expect(Object.keys(collection)).toEqual(['get', 'post']);
    expect(collection.get!.operationId).toBe('listTaskLinks');
    expect(collection.get!.parameters).toEqual([
      { $ref: '#/components/parameters/TaskId' },
    ]);
    expect(collection.get!.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskExternalLinkListResponse' },
        },
      },
    });
    expect(collection.get!.description).toMatch(
      /never affect execution, claims or readiness/,
    );

    expect(collection.post!.operationId).toBe('addTaskLink');
    expect(collection.post!.parameters).toEqual([
      { $ref: '#/components/parameters/TaskId' },
      { $ref: '#/components/parameters/IfMatch' },
      { $ref: '#/components/parameters/IdempotencyKey' },
      { $ref: '#/components/parameters/CsrfToken' },
    ]);
    expect(collection.post!.requestBody).toMatchObject({
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskExternalLinkCreate' },
        },
      },
    });
    expect(collection.post!.responses['201']).toMatchObject({
      headers: {
        Location: { description: 'Canonical URL of the link resource.' },
        'Idempotency-Replayed': expect.any(Object),
      },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskExternalLink' },
        },
      },
    });
    expect(collection.post!.description).toMatch(/conflict_link_exists/);
    expect(collection.post!.description).toMatch(/4096 bytes/);
    expect(collection.post!['x-csrf-required-for-cookie-auth']).toBe(true);
    expect(collection.post!.responses).toHaveProperty('409');
    expect(collection.post!.responses).toHaveProperty('413');

    const detail = routes['/api/v1/tasks/{task_id}/links/{link_id}']!;
    expect(Object.keys(detail)).toEqual(['delete']);
    expect(detail.delete!.operationId).toBe('removeTaskLink');
    expect(detail.delete!.parameters).toEqual([
      { $ref: '#/components/parameters/TaskId' },
      { $ref: '#/components/parameters/LinkId' },
      { $ref: '#/components/parameters/IfMatch' },
      { $ref: '#/components/parameters/IdempotencyKey' },
      { $ref: '#/components/parameters/CsrfToken' },
    ]);
    expect(detail.delete!.requestBody).toMatchObject({
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/EmptyCommand' },
        },
      },
    });
    expect(detail.delete!.responses['200']).toMatchObject({
      headers: { 'Idempotency-Replayed': expect.any(Object) },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskExternalLink' },
        },
      },
    });
    expect(detail.delete!.responses).toHaveProperty('409');
    expect(detail.delete!.responses).toHaveProperty('413');

    const sync = routes['/api/v1/tasks/{task_id}/links/{link_id}/sync']!;
    expect(Object.keys(sync)).toEqual(['post']);
    expect(sync.post!.operationId).toBe('syncTaskLinkStatus');
    expect(sync.post!.parameters).toEqual([
      { $ref: '#/components/parameters/TaskId' },
      { $ref: '#/components/parameters/LinkId' },
    ]);
    expect(sync.post!.requestBody).toMatchObject({
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/EmptyCommand' },
        },
      },
    });
    expect(sync.post!.responses['200']).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TaskExternalLink' },
        },
      },
    });
    expect(sync.post!.description).toMatch(/cached_state and cached_synced_at/);
    expect(sync.post!.responses).toHaveProperty('409');
    expect(sync.post!.responses).toHaveProperty('413');

    expect(document.components.parameters.LinkId).toMatchObject({
      name: 'link_id',
      in: 'path',
      required: true,
    });
    const schemas = document.components.schemas;
    expect(schemas.TaskExternalLink).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining([
        'id',
        'task_id',
        'provider',
        'kind',
        'url',
      ]),
      properties: { provider: { const: 'github' } },
    });
    expect(schemas.TaskExternalLinkCreate).toMatchObject({
      additionalProperties: false,
      required: ['ref'],
      properties: {
        progress_id: { default: null },
        title: { default: '' },
      },
    });
    expect(schemas.TaskExternalLinkListResponse).toMatchObject({
      additionalProperties: false,
      required: ['links', 'returned'],
    });
  });

  it('documents versioned project export and conservative import routes', () => {
    const routes = document.paths;
    const exportOperation =
      routes['/api/v1/projects/{project_id}/export']!.get!;
    expect(exportOperation.operationId).toBe('exportProject');
    expect(exportOperation.responses['200']).toMatchObject({
      headers: {
        'Content-Disposition': {
          description: 'Attachment filename for the JSON export.',
          schema: { type: 'string' },
        },
        'Cache-Control': { schema: { const: 'no-store' } },
      },
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectExportVersioned' },
        },
      },
    });
    expect(exportOperation.description).toMatch(/repeatable-read snapshot/);
    expect(exportOperation.description).toMatch(/format=v3/);
    expect(exportOperation.description).toMatch(/format=v6/);
    expect(exportOperation.description).toMatch(/format=v7/);
    expect(exportOperation.description).toMatch(/format=v8/);
    expect(document.components!.schemas!.ProjectExportVersioned).toMatchObject({
      anyOf: [
        { $ref: '#/components/schemas/ProjectExport' },
        { $ref: '#/components/schemas/ProjectExportV2' },
        { $ref: '#/components/schemas/ProjectExportV3' },
        { $ref: '#/components/schemas/ProjectExportV4' },
        { $ref: '#/components/schemas/ProjectExportV5' },
        { $ref: '#/components/schemas/ProjectExportV6' },
        { $ref: '#/components/schemas/ProjectExportV7' },
        { $ref: '#/components/schemas/ProjectExportV8' },
      ],
    });
    for (const name of [
      'ProjectExportV2',
      'ProjectExportV3',
      'ProjectExportV4',
      'ProjectExportV5',
      'ProjectExportV6',
      'ProjectExportV7',
      'ProjectExportV8',
    ]) {
      expect(document.components!.schemas![name]).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    }
    expect(document.components!.schemas!.ProjectExportV3).toHaveProperty(
      'properties.artifact_references',
    );
    expect(document.components!.schemas!.ProjectExportV3).not.toHaveProperty(
      'properties.external_links',
    );
    expect(document.components!.schemas!.ProjectExportV4).toHaveProperty(
      'properties.task_submissions',
    );
    expect(document.components!.schemas!.ProjectExportV4).toHaveProperty(
      'properties.task_evidence',
    );
    expect(document.components!.schemas!.ProjectExportV6).toHaveProperty(
      'properties.recurrence_series',
    );
    expect(document.components!.schemas!.ProjectExportV6).toHaveProperty(
      'properties.recurrence_series_revisions',
    );
    expect(document.components!.schemas!.ProjectExportV6).toHaveProperty(
      'properties.recurrence_occurrences',
    );
    expect(document.components!.schemas!.ProjectExportV7).toHaveProperty(
      'properties.milestones',
    );
    expect(document.components!.schemas!.ProjectExportV7).toHaveProperty(
      'properties.task_milestone_links',
    );
    expect(document.components!.schemas!.ProjectExportV8).toHaveProperty(
      'properties.tasks',
    );
    expect(document.components!.schemas!.ProjectExportV8).not.toHaveProperty(
      'properties.external_links',
    );

    for (const [path, operationId, schema] of [
      [
        '/api/v1/projects/import',
        'importProjectCreate',
        'ProjectImportCreateRequest',
      ],
      [
        '/api/v1/projects/{project_id}/import',
        'importProjectMerge',
        'ProjectImportMergeRequest',
      ],
    ] as const) {
      const operation = routes[path]!.post!;
      expect(operation.operationId).toBe(operationId);
      expect(operation.security).toEqual([{ cookieAuth: [] }]);
      expect(operation.parameters).toContainEqual({
        $ref: '#/components/parameters/IdempotencyKey',
      });
      expect(operation['x-csrf-required-for-cookie-auth']).toBe(true);
      expect(operation.requestBody).toMatchObject({
        required: true,
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      });
      expect(operation.responses['200']).toMatchObject({
        headers: { 'Idempotency-Replayed': expect.any(Object) },
        content: {
          'application/json': {
            schema: {
              $ref: '#/components/schemas/ProjectImportResponseVersioned',
            },
          },
        },
      });
      expect(operation.description).toMatch(/validation_failed/);
      expect(operation.responses).toHaveProperty('409');
      expect(operation.responses).toHaveProperty('413');
      expect(operation.description).toMatch(/10485760 bytes/);
    }
    expect(
      document.components!.schemas!.ProjectImportResponseVersioned,
    ).toMatchObject({
      anyOf: [
        { $ref: '#/components/schemas/ProjectImportResponse' },
        { $ref: '#/components/schemas/ProjectImportResponseV2' },
        { $ref: '#/components/schemas/ProjectImportResponseV3' },
        { $ref: '#/components/schemas/ProjectImportResponseV4' },
        { $ref: '#/components/schemas/ProjectImportResponseV5' },
        { $ref: '#/components/schemas/ProjectImportResponseV6' },
        { $ref: '#/components/schemas/ProjectImportResponseV7' },
        { $ref: '#/components/schemas/ProjectImportResponseV8' },
      ],
    });
    expect(
      document.components!.schemas!.ProjectImportResponseV2,
    ).toHaveProperty('properties.created.properties.decisions');
    expect(
      document.components!.schemas!.ProjectImportResponseV3,
    ).toHaveProperty('properties.created.properties.artifact_references');
    expect(
      document.components!.schemas!.ProjectImportResponseV4,
    ).toHaveProperty('properties.created.properties.task_evidence');
    expect(
      document.components!.schemas!.ProjectImportResponseV6,
    ).toHaveProperty('properties.created.properties.recurrence_series');
    expect(
      document.components!.schemas!.ProjectImportResponseV6,
    ).toHaveProperty('properties.created.properties.recurrence_occurrences');
    expect(
      document.components!.schemas!.ProjectImportResponseV7,
    ).toHaveProperty('properties.created.properties.milestones');
    expect(
      document.components!.schemas!.ProjectImportResponseV7,
    ).toHaveProperty('properties.created.properties.task_milestone_links');
  });
});

describe('automated OpenAPI contract matrix', () => {
  type Json = Record<string, unknown>;
  type MatrixOperation = {
    operationId: string;
    parameters?: unknown;
    requestBody?: unknown;
    responses: Record<string, Json>;
    [extension: `x-${string}`]: unknown;
  };
  const isJson = (value: unknown): value is Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const collectRefs = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(collectRefs);
    if (!isJson(value)) return [];
    return Object.entries(value).flatMap(([key, child]) =>
      key === '$ref' && typeof child === 'string'
        ? [child]
        : collectRefs(child),
    );
  };
  const allOperations = (): {
    operationId: string;
    method: string;
    path: string;
    operation: MatrixOperation;
  }[] =>
    Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, operation]) => ({
        operationId: operation.operationId,
        method,
        path,
        operation: operation as MatrixOperation,
      })),
    );
  const policyFor = (method: string, path: string): string | undefined =>
    JSON_API_ROUTE_POLICIES[
      `${method.toUpperCase()} ${path.replace(/\{([^}]+)\}/g, ':$1')}`
    ];
  const parameterNames = (operation: MatrixOperation): string[] => {
    if (!Array.isArray(operation.parameters)) return [];
    return operation.parameters.flatMap((entry) => {
      if (!isJson(entry)) return [];
      if (typeof entry.$ref === 'string') {
        const ref = entry.$ref;
        if (!ref.startsWith('#/components/parameters/')) return [];
        const component =
          document.components.parameters[
            ref.slice('#/components/parameters/'.length)
          ];
        return component && typeof component.name === 'string'
          ? [component.name]
          : [];
      }
      return typeof entry.name === 'string' ? [entry.name] : [];
    });
  };
  const responseRef = (response: Json | undefined): string | undefined => {
    const content = response?.content;
    if (!isJson(content)) return undefined;
    const json = content['application/json'];
    if (!isJson(json)) return undefined;
    const schema = json.schema;
    return isJson(schema) && typeof schema.$ref === 'string'
      ? schema.$ref
      : undefined;
  };
  const schemaName = (ref: string | undefined): string | undefined =>
    ref?.startsWith('#/components/schemas/')
      ? ref.slice('#/components/schemas/'.length)
      : undefined;
  const expectErrorEnvelope = (response: Json | undefined, label: string) => {
    expect(responseRef(response), label).toBe(
      '#/components/schemas/ErrorEnvelope',
    );
  };

  it('resolves every schema and parameter reference and leaves no orphans', () => {
    const refs = collectRefs(document);
    const schemaRefs = refs.filter((ref) =>
      ref.startsWith('#/components/schemas/'),
    );
    const parameterRefs = refs.filter((ref) =>
      ref.startsWith('#/components/parameters/'),
    );
    expect(
      refs.filter(
        (ref) =>
          !ref.startsWith('#/components/schemas/') &&
          !ref.startsWith('#/components/parameters/'),
      ),
    ).toEqual([]);
    // z.toJSONSchema inlines nested entity schemas, so unused component schemas
    // are expected; every emitted schema $ref must still resolve.
    for (const ref of schemaRefs) {
      const name = ref.slice('#/components/schemas/'.length);
      expect(document.components.schemas[name], ref).toBeDefined();
    }
    const usedParameters = new Set<string>();
    for (const ref of parameterRefs) {
      const name = ref.slice('#/components/parameters/'.length);
      expect(document.components.parameters[name], ref).toBeDefined();
      usedParameters.add(name);
    }
    // Parameters are authored as shared components, so none may be orphaned.
    expect(sorted(usedParameters)).toEqual(
      sorted(Object.keys(document.components.parameters)),
    );
  });

  it('keeps domain, contract and OpenAPI error codes in exact parity', () => {
    const expected = sorted([
      ...Object.keys(DOMAIN_ERROR_HTTP_STATUS),
      'rate_limited',
      'internal_error',
    ]);
    expect(
      sorted([...errorEnvelopeSchema.shape.error.shape.code.options]),
    ).toEqual(expected);
    const envelope = document.components.schemas.ErrorEnvelope as Json;
    const error = (envelope.properties as Json).error as Json;
    const code = (error.properties as Json).code as Json;
    expect(sorted([...(code.enum as string[])])).toEqual(expected);
    for (const [code, status] of Object.entries(DOMAIN_ERROR_HTTP_STATUS)) {
      if (/^(?:conflict_|blocked_|claim_)/.test(code))
        expect(status, code).toBe(409);
    }
    for (const code of [
      'project_paused',
      'project_archived',
      'task_trashed',
      'idea_trashed',
      'task_grouping',
      'idempotency_conflict',
      'invalid_transition',
      'notification_binding_unavailable',
    ] as const)
      expect(DOMAIN_ERROR_HTTP_STATUS[code], code).toBe(409);
  });

  it('gives every operation exactly one 2xx response with a schema ref and no-store', () => {
    const bodyless: string[] = [];
    for (const { operationId, method, path, operation } of allOperations()) {
      const label = `${operationId} (${method.toUpperCase()} ${path})`;
      const successes = Object.keys(operation.responses).filter((status) =>
        /^2\d\d$/.test(status),
      );
      expect(successes, label).toHaveLength(1);
      const status = successes[0]!;
      const response = operation.responses[status]!;
      if (status === '204') {
        // Logout and saved-view deletion are the only bodyless 2xx results.
        bodyless.push(operationId);
        expect(response).not.toHaveProperty('content');
        continue;
      }
      expect(status, label).toMatch(/^(?:200|201)$/);
      expect(
        (response.headers as Json)?.['Cache-Control'],
        `${label} Cache-Control`,
      ).toMatchObject({ schema: { const: 'no-store' } });
      const name = schemaName(responseRef(response));
      expect(name, label).toBeDefined();
      expect(document.components.schemas[name!], label).toBeDefined();
    }
    expect(sorted(bodyless)).toEqual(['deleteSavedView', 'logout']);
  });

  it('declares 413 with a valid body schema for every request body', () => {
    for (const { operationId, method, path, operation } of allOperations()) {
      if (operation.requestBody === undefined) continue;
      const label = `${operationId} (${method.toUpperCase()} ${path})`;
      expectErrorEnvelope(operation.responses['413'], `${label} 413`);
      const body = operation.requestBody;
      expect(isJson(body), label).toBe(true);
      const json = (body as Json).content as Json;
      expect(isJson(json), label).toBe(true);
      const schema = (json['application/json'] as Json | undefined)?.schema;
      const name = schemaName(
        isJson(schema) && typeof schema.$ref === 'string'
          ? schema.$ref
          : undefined,
      );
      expect(name, label).toBeDefined();
      expect(document.components.schemas[name!], label).toBeDefined();
    }
  });

  it('declares 409 for versioned and idempotency-keyed operations', () => {
    for (const { operationId, method, path, operation } of allOperations()) {
      const names = parameterNames(operation);
      if (!names.some((name) => ['If-Match', 'Idempotency-Key'].includes(name)))
        continue;
      const label = `${operationId} (${method.toUpperCase()} ${path})`;
      expectErrorEnvelope(operation.responses['409'], `${label} 409`);
    }
    const retry = allOperations().find(
      (entry) => entry.operationId === 'retryNotificationDelivery',
    );
    expect(retry, 'retryNotificationDelivery').toBeDefined();
    expectErrorEnvelope(
      retry!.operation.responses['409'],
      'retryNotificationDelivery 409',
    );
  });

  it('declares Idempotency-Replayed on every keyed 2xx response', () => {
    for (const { operationId, method, path, operation } of allOperations()) {
      if (!parameterNames(operation).includes('Idempotency-Key')) continue;
      const status = Object.keys(operation.responses).find((value) =>
        /^2\d\d$/.test(value),
      )!;
      const headers = operation.responses[status]?.headers;
      expect(
        isJson(headers) && headers['Idempotency-Replayed'] !== undefined,
        `${operationId} (${method.toUpperCase()} ${path}) ${status}`,
      ).toBe(true);
    }
  });

  it('declares the full protected error surface for every non-public operation', () => {
    for (const { operationId, method, path, operation } of allOperations()) {
      const policy = policyFor(method, path);
      if (policy === undefined || policy === 'public') continue;
      const label = `${operationId} (${method.toUpperCase()} ${path})`;
      const required = ['401', '403', '429', '500', '503'];
      if (policy.includes(':')) required.push('404');
      for (const status of required)
        expectErrorEnvelope(operation.responses[status], `${label} ${status}`);
    }
  });

  it('marks every protected mutation as CSRF-protected for cookie auth', () => {
    for (const { operationId, method, path, operation } of allOperations()) {
      if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(method.toUpperCase()))
        continue;
      const policy = policyFor(method, path);
      if (policy === undefined || policy === 'public') continue;
      const label = `${operationId} (${method.toUpperCase()} ${path})`;
      const parameters = Array.isArray(operation.parameters)
        ? operation.parameters
        : [];
      const requiredCsrf = parameters.some(
        (entry) =>
          isJson(entry) &&
          entry.name === 'X-CSRF-Token' &&
          entry.required === true,
      );
      expect(
        operation['x-csrf-required-for-cookie-auth'] === true || requiredCsrf,
        label,
      ).toBe(true);
    }
  });

  it('keeps 201 Location headers consistent for resource creation routes', () => {
    const withLocation = [
      'createProject',
      'createWebhook',
      'createProjectLabel',
      'createIdea',
      'createTask',
      'addTaskLink',
      'addTaskArtifactReference',
      'convertIdea',
      'createSavedView',
      'createProjectQuestion',
      'createTaskQuestion',
      'createDecision',
      'createRecurrenceSeries',
      'captureProjectTaskTemplate',
      'captureProjectProjectTemplate',
      'importProjectTemplate',
      'applyProjectTemplate',
      'createProjectMilestone',
      'recordTaskSubmission',
      'recordTaskEvidence',
      'observeTaskEvidence',
    ];
    const withoutLocation = [
      'createTaskComment',
      'createQuestionComment',
      'acceptInvite',
      'issueUserInvitation',
    ];
    // Every 201 operation must be classified here. createAgent and
    // issueAgentToken intentionally return 200, so they are not listed; a future
    // 201 response on any route fails until it is added to one of the lists.
    const created = allOperations()
      .filter((entry) => entry.operation.responses['201'] !== undefined)
      .map((entry) => entry.operationId);
    expect(sorted(created)).toEqual(
      sorted([...withLocation, ...withoutLocation]),
    );
    for (const operationId of withLocation) {
      const found = allOperations().find(
        (entry) => entry.operationId === operationId,
      );
      expect(found, operationId).toBeDefined();
      expect(
        found!.operation.responses['201']?.headers,
        operationId,
      ).toHaveProperty('Location');
    }
    for (const operationId of withoutLocation) {
      const found = allOperations().find(
        (entry) => entry.operationId === operationId,
      );
      expect(found, operationId).toBeDefined();
      expect(found!.operation.responses['201']?.headers).not.toHaveProperty(
        'Location',
      );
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
