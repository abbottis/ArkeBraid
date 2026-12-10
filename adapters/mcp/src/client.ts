import {
  errorEnvelopeSchema,
  idempotencyKeySchema,
} from '@arkebraid/contracts';

const timeoutMs = 15_000;
const maxResponseBytes = 4 * 1024 * 1024;
const apiPrefix = '/api/v1';
// eslint-disable-next-line no-control-regex -- Reject characters that URL parsing can strip.
const controlOrSpace = /[\u0000-\u0020\u007f]/u;

interface ResponseSchema<T> {
  parse(value: unknown): T;
}

export interface ApiConfig {
  readonly origin: string;
  readonly token: string;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  body?: unknown;
  version?: number;
  idempotencyKey?: string;
}

export interface ApiResult<T> {
  data: T;
  replayed: boolean | null;
}

/** Only the stable code and HTTP status cross the tool boundary. */
export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
  ) {
    super(code);
    this.name = 'ApiClientError';
  }

  toJSON(): { code: string; status: number | null } {
    return { code: this.code, status: this.status };
  }
}

function apiOrigin(value: string | undefined): string {
  if (
    value === undefined ||
    !/^https?:\/\/[^/?#@\\\s]+\/?$/u.test(value) ||
    controlOrSpace.test(value)
  )
    throw new ApiClientError('invalid_api_url');

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ApiClientError('invalid_api_url');
  }
  if (
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw new ApiClientError('invalid_api_url');
  return url.origin;
}

function apiToken(value: string | undefined): string {
  if (!value || value.length !== 46 || !/^ab_[A-Za-z0-9_-]{43}$/u.test(value))
    throw new ApiClientError('invalid_api_token');
  return value;
}

export function readApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  return {
    origin: apiOrigin(env.ARKEBRAID_API_URL),
    token: apiToken(env.ARKEBRAID_API_TOKEN),
  };
}

function endpoint(origin: string, path: string): URL {
  const pathname = path.split('?', 1)[0];
  if (
    !pathname ||
    !/^\/(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)*[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(
      pathname,
    ) ||
    /[#\\]/u.test(path) ||
    controlOrSpace.test(path)
  )
    throw new ApiClientError('invalid_request');
  return new URL(apiPrefix + path, origin);
}

function requestHeaders(options: RequestOptions, token: string): Headers {
  const headers = new Headers({
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    'Cache-Control': 'no-store',
  });
  if (options.version !== undefined) {
    if (
      !Number.isSafeInteger(options.version) ||
      options.version < 0 ||
      options.version > 2_147_483_647
    )
      throw new ApiClientError('invalid_request');
    headers.set('If-Match', `"${options.version}"`);
  }
  if (options.idempotencyKey !== undefined) {
    if (!idempotencyKeySchema.safeParse(options.idempotencyKey).success)
      throw new ApiClientError('invalid_request');
    headers.set('Idempotency-Key', options.idempotencyKey);
  }
  if (options.body !== undefined)
    headers.set('Content-Type', 'application/json');
  return headers;
}

function encodeBody(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  try {
    const json = JSON.stringify(body);
    if (json !== undefined) return json;
  } catch {
    // Serialization errors can contain user input.
  }
  throw new ApiClientError('invalid_request');
}

async function responseText(response: Response): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) {
    void response.body?.cancel().catch(() => {});
    throw new ApiClientError('response_too_large', response.status);
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  let totalBytes = 0;
  const decode = (bytes?: Uint8Array) => {
    try {
      return decoder.decode(bytes, { stream: bytes !== undefined });
    } catch {
      void reader.cancel().catch(() => {});
      throw new ApiClientError('invalid_response', response.status);
    }
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      totalBytes += chunk.value.byteLength;
      if (totalBytes > maxResponseBytes) {
        void reader.cancel().catch(() => {});
        throw new ApiClientError('response_too_large', response.status);
      }
      parts.push(decode(chunk.value));
    }
    parts.push(decode());
    return parts.join('');
  } finally {
    reader.releaseLock();
  }
}

function parseJson(response: Response, body: string): unknown {
  if (!body && response.status === 204) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiClientError(
      response.ok ? 'invalid_response' : 'http_error',
      response.status,
    );
  }
}

export class ApiClient {
  readonly #origin: string;
  readonly #token: string;

  constructor(config: ApiConfig) {
    this.#origin = apiOrigin(config.origin);
    this.#token = apiToken(config.token);
  }

  async request<T>(
    path: string,
    schema: ResponseSchema<T>,
    options: RequestOptions = {},
  ): Promise<ApiResult<T>> {
    const target = endpoint(this.#origin, path);
    const headers = requestHeaders(options, this.#token);
    const body = encodeBody(options.body);
    const signal = AbortSignal.timeout(timeoutMs);
    let status: number | null = null;
    try {
      const response = await fetch(target, {
        method: options.method ?? 'GET',
        headers,
        ...(body !== undefined ? { body } : {}),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'manual',
        signal,
      });
      status = response.status;
      if (status >= 300 && status < 400) {
        void response.body?.cancel().catch(() => {});
        throw new ApiClientError('redirect_blocked', status);
      }
      const value = parseJson(response, await responseText(response));
      if (!response.ok) {
        const decoded = errorEnvelopeSchema.safeParse(value);
        throw new ApiClientError(
          decoded.success ? decoded.data.error.code : 'http_error',
          status,
        );
      }
      let data: T;
      try {
        data = schema.parse(value);
      } catch {
        throw new ApiClientError('invalid_response', status);
      }
      const replayed = response.headers.get('idempotency-replayed');
      return {
        data,
        replayed:
          replayed === 'true' ? true : replayed === 'false' ? false : null,
      };
    } catch (error) {
      if (error instanceof ApiClientError) throw error;
      throw new ApiClientError(
        signal.aborted ? 'request_timeout' : 'network_error',
        status,
      );
    }
  }
}
