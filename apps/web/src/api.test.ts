import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiFailure } from './api.js';

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const schema = { parse: (value: unknown) => value };
const forbidden = () => response({ error: { code: 'forbidden' } }, 403);

afterEach(() => vi.unstubAllGlobals());

describe('browser session request boundary', () => {
  it('refreshes a cross-tab stale CSRF token once, preserving intent and version', async () => {
    const client = new ApiClient();
    client.setCsrf('previous-session-token');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(forbidden())
      .mockResolvedValueOnce(response({ csrf_token: 'current-session-token' }))
      .mockResolvedValueOnce(response({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    await expect(
      client.request('/preferences', schema, {
        method: 'PATCH',
        body: { locale: 'fr' },
        version: 8,
        csrf: true,
      }),
    ).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(3);
    const first = fetch.mock.calls[0]?.[1];
    const retry = fetch.mock.calls[2]?.[1];
    expect(first?.headers).toMatchObject({
      'X-CSRF-Token': 'previous-session-token',
      'If-Match': '"8"',
    });
    expect(fetch.mock.calls[1]?.[0]).toBe('/api/v1/auth/csrf');
    expect(retry?.headers).toMatchObject({
      'X-CSRF-Token': 'current-session-token',
      'If-Match': '"8"',
    });
    expect(retry?.method).toBe(first?.method);
    expect(retry?.body).toBe(first?.body);
  });

  it('stops after a second forbidden response', async () => {
    const client = new ApiClient();
    client.setCsrf('old');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(forbidden())
      .mockResolvedValueOnce(response({ csrf_token: 'fresh' }))
      .mockResolvedValueOnce(forbidden());
    vi.stubGlobal('fetch', fetch);
    await expect(
      client.request('/preferences', schema, {
        method: 'PATCH',
        body: { theme: 'dark' },
        version: 4,
        csrf: true,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not retry a failed logout audit or other server failure', async () => {
    const client = new ApiClient();
    client.setCsrf('current');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        response({ error: { code: 'internal_error' } }, 500),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(
      client.request('/auth/logout', schema, { method: 'POST', csrf: true }),
    ).rejects.toEqual(new ApiFailure('internal_error', 500));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves DELETE method and idempotency key across a CSRF refresh', async () => {
    const client = new ApiClient();
    client.setCsrf('old');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(forbidden())
      .mockResolvedValueOnce(response({ csrf_token: 'fresh' }))
      .mockResolvedValueOnce(response({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    await expect(
      client.request('/tasks/00000000-0000-0000-0000-000000000000', schema, {
        method: 'DELETE',
        body: {},
        csrf: true,
        idempotencyKey: 'intent-key-1',
      }),
    ).resolves.toEqual({ ok: true });
    const first = fetch.mock.calls[0]?.[1];
    const retry = fetch.mock.calls[2]?.[1];
    expect(first?.method).toBe('DELETE');
    expect(first?.headers).toMatchObject({ 'Idempotency-Key': 'intent-key-1' });
    expect(retry?.method).toBe('DELETE');
    expect(retry?.headers).toMatchObject({ 'Idempotency-Key': 'intent-key-1' });
    expect(retry?.body).toBe(first?.body);
  });

  it('discards a refresh response arriving after the session epoch changes', async () => {
    const client = new ApiClient();
    client.setCsrf('old');
    let release: ((value: Response) => void) | undefined;
    let started: (() => void) | undefined;
    const refreshing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(forbidden())
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
            started?.();
          }),
      );
    vi.stubGlobal('fetch', fetch);
    const pending = client.request('/preferences', schema, {
      method: 'PATCH',
      body: { locale: 'de' },
      version: 1,
      csrf: true,
    });
    await refreshing;
    client.invalidate();
    release?.(response({ csrf_token: 'late-secret' }));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('explicit agent grant read', () => {
  it('reads the stored preset and capabilities without a CSRF token', async () => {
    const client = new ApiClient();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      response({
        grant: {
          project_id: '00000000-0000-4000-8000-000000000001',
          project_name: 'Apollo',
          level: 'read',
          pull_enabled: false,
          preset: 'worker',
          capabilities: ['read'],
        },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    await expect(client.getProjectGrant('p1', 'a1')).resolves.toMatchObject({
      grant: { preset: 'worker', capabilities: ['read'] },
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/v1/projects/p1/grants/a1');
    expect(init?.method).toBe('GET');
    expect(init?.headers).not.toHaveProperty('X-CSRF-Token');
  });
});
