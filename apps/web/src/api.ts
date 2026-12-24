import {
  agentDetailResponseSchema,
  agentGrantCapabilitiesResponseSchema,
  agentGrantResponseSchema,
  agentGrantRevokeResponseSchema,
  agentListResponseSchema,
  agentResponseSchema,
  agentTokenIssueResponseSchema,
  agentTokenRevokeResponseSchema,
} from '@arkebraid/contracts';
import type { AgentPreset } from '@arkebraid/contracts';

interface Schema<T> {
  parse(value: unknown): T;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  version?: number;
  signal?: AbortSignal;
  ignoreUnauthorized?: boolean;
  csrf?: boolean;
  idempotencyKey?: string;
  /**
   * Defaults to true. Disable for one-time disclosures: a 403 retry would
   * repeat an issuance and disclose a second raw token.
   */
  csrfRetry?: boolean;
}

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = 'ApiFailure';
  }
}

export function aborted(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** One browser session owns every request and keeps CSRF material in memory. */
export class ApiClient {
  private generation = 0;
  private controllers = new Set<AbortController>();
  private csrf: string | null = null;
  private csrfRequest: Promise<string> | null = null;
  onUnauthorized: (() => void) | undefined;

  get epoch(): number {
    return this.generation;
  }

  invalidate(): void {
    this.generation += 1;
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.csrf = null;
    this.csrfRequest = null;
  }

  setCsrf(value: string): void {
    this.csrf = value;
  }

  private async token(): Promise<string> {
    if (this.csrf) return this.csrf;
    if (this.csrfRequest) return this.csrfRequest;
    const epoch = this.epoch;
    const pending = this.request(
      '/auth/csrf',
      {
        parse(value: unknown) {
          if (
            typeof value !== 'object' ||
            value === null ||
            !('csrf_token' in value) ||
            typeof value.csrf_token !== 'string' ||
            value.csrf_token.length < 1 ||
            value.csrf_token.length > 1024
          )
            throw new ApiFailure('internal_error', 500);
          return value.csrf_token;
        },
      },
      { ignoreUnauthorized: true },
    ).then((value) => {
      if (epoch !== this.epoch) throw new DOMException('', 'AbortError');
      this.csrf = value;
      return value;
    });
    this.csrfRequest = pending;
    try {
      return await pending;
    } finally {
      if (this.csrfRequest === pending) this.csrfRequest = null;
    }
  }

  async request<T>(
    path: string,
    schema: Schema<T>,
    options: RequestOptions = {},
  ): Promise<T> {
    return this.send(path, schema, options, false);
  }

  private async send<T>(
    path: string,
    schema: Schema<T>,
    options: RequestOptions,
    csrfRetried: boolean,
  ): Promise<T> {
    const epoch = this.epoch;
    const controller = new AbortController();
    this.controllers.add(controller);
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    const current = () => {
      if (epoch !== this.epoch || controller.signal.aborted)
        throw new DOMException('', 'AbortError');
    };
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (options.body !== undefined)
        headers['Content-Type'] = 'application/json';
      if (options.csrf) headers['X-CSRF-Token'] = await this.token();
      if (options.version !== undefined)
        headers['If-Match'] = `"${options.version}"`;
      if (options.idempotencyKey !== undefined)
        headers['Idempotency-Key'] = options.idempotencyKey;
      current();
      const response = await fetch(`/api/v1${path}`, {
        method: options.method ?? 'GET',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        signal: controller.signal,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
      const body: unknown =
        response.status === 204 ? null : await response.json();
      current();
      if (!response.ok) {
        if (
          response.status === 403 &&
          options.csrf &&
          options.csrfRetry !== false &&
          !csrfRetried
        ) {
          // Another tab may have replaced the shared session cookie and CSRF secret.
          // A rejected request made no change; refresh once with identical intent/version.
          if (this.csrf === headers['X-CSRF-Token']) {
            this.csrf = null;
            this.csrfRequest = null;
          }
          current();
          return await this.send(path, schema, options, true);
        }
        let code = 'internal_error';
        if (typeof body === 'object' && body !== null && 'error' in body) {
          const detail = body.error;
          if (
            typeof detail === 'object' &&
            detail !== null &&
            'code' in detail &&
            typeof detail.code === 'string'
          )
            code = detail.code;
        }
        if (response.status === 401 && !options.ignoreUnauthorized)
          this.onUnauthorized?.();
        throw new ApiFailure(code, response.status);
      }
      const parsed = schema.parse(body);
      current();
      return parsed;
    } catch (error) {
      if (aborted(error) || error instanceof ApiFailure) throw error;
      throw new ApiFailure('network_error', 0);
    } finally {
      this.controllers.delete(controller);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  listAgents(options: { signal?: AbortSignal } = {}) {
    return this.request('/agents', agentListResponseSchema, options);
  }

  createAgent(name: string) {
    return this.request('/agents', agentResponseSchema, {
      method: 'POST',
      body: { name },
      csrf: true,
    });
  }

  getAgent(agentId: string) {
    return this.request(`/agents/${agentId}`, agentDetailResponseSchema);
  }

  issueAgentToken(
    agentId: string,
    input: { label: string; expires_at: string },
  ) {
    return this.request(
      `/agents/${agentId}/tokens`,
      agentTokenIssueResponseSchema,
      {
        method: 'POST',
        body: input,
        csrf: true,
        csrfRetry: false,
      },
    );
  }

  revokeAgentToken(agentId: string, tokenId: string) {
    return this.request(
      `/agents/${agentId}/tokens/${tokenId}/revoke`,
      agentTokenRevokeResponseSchema,
      { method: 'POST', csrf: true },
    );
  }

  setProjectGrant(
    projectId: string,
    agentId: string,
    input: {
      level: 'read' | 'write';
      pull_enabled: boolean;
      /** Omit to preserve the stored preset; null clears it to legacy. */
      preset?: AgentPreset | null;
    },
  ) {
    return this.request(
      `/projects/${projectId}/grants/${agentId}`,
      agentGrantResponseSchema,
      { method: 'PUT', body: input, csrf: true },
    );
  }

  /** Explicit owner read of one grant, including its stored preset. */
  getProjectGrant(
    projectId: string,
    agentId: string,
    options: { signal?: AbortSignal } = {},
  ) {
    return this.request(
      `/projects/${projectId}/grants/${agentId}`,
      agentGrantCapabilitiesResponseSchema,
      options,
    );
  }

  revokeProjectGrant(projectId: string, agentId: string) {
    return this.request(
      `/projects/${projectId}/grants/${agentId}`,
      agentGrantRevokeResponseSchema,
      { method: 'DELETE', csrf: true },
    );
  }
}
