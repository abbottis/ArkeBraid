import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VERSION = 2_147_483_647;
const DEFAULT_TIMEOUT_MS = 15_000;
const PRINCIPAL_FIELDS = ['id', 'workspace_id', 'kind', 'display_name'];
const PROJECT_FIELDS = [
  'id',
  'workspace_id',
  'name',
  'description',
  'objective',
  'working_rules',
  'status',
  'version',
  'created_at',
  'updated_at',
];
const PROJECT_REPOSITORY_FIELDS = [
  'repo_url',
  'repo_default_branch',
  'repo_monorepo_dir',
];
const PREFERENCE_FIELDS = [
  'locale',
  'theme',
  'timezone',
  'version',
  'timezone_fallback',
];

function object(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function keys(value, expected, optional = []) {
  assert.ok(object(value), 'Runtime response has unexpected fields');
  const present = Object.keys(value);
  const allowed = new Set([...expected, ...optional]);
  assert.ok(
    expected.every((field) => field in value) &&
      present.every((field) => allowed.has(field)),
    'Runtime response has unexpected fields',
  );
}
function positiveVersion(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_VERSION;
}
function originUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Runtime fixture requires an HTTP(S) origin');
  }
  assert.ok(
    ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash,
    'Runtime fixture requires an HTTP(S) origin',
  );
  return url;
}
function principal(value) {
  keys(value, PRINCIPAL_FIELDS);
  assert.ok(
    UUID.test(value.id) &&
      UUID.test(value.workspace_id) &&
      ['human', 'agent'].includes(value.kind) &&
      typeof value.display_name === 'string',
    'Runtime principal response is invalid',
  );
  return value;
}
function project(value) {
  keys(
    value,
    [...PROJECT_FIELDS, ...PROJECT_REPOSITORY_FIELDS],
    ['readiness_policy', 'current_role'],
  );
  assert.ok(
    PROJECT_REPOSITORY_FIELDS.every(
      (field) => value[field] === null || typeof value[field] === 'string',
    ),
  );
  assert.ok(
    UUID.test(value.id) &&
      UUID.test(value.workspace_id) &&
      positiveVersion(value.version) &&
      ['active', 'paused', 'archived'].includes(value.status),
    'Runtime project response is invalid',
  );
  assert.ok(
    ['name', 'description', 'objective', 'working_rules'].every(
      (field) => typeof value[field] === 'string',
    ),
    'Runtime project text fields are invalid',
  );
  assert.ok(
    ['created_at', 'updated_at'].every(
      (field) =>
        typeof value[field] === 'string' &&
        Number.isFinite(Date.parse(value[field])),
    ),
    'Runtime project timestamps are invalid',
  );
  return value;
}
function preferences(value) {
  keys(value, ['preferences']);
  const current = value.preferences;
  keys(current, PREFERENCE_FIELDS);
  assert.ok(
    ['en', 'de', 'es', 'fr'].includes(current.locale) &&
      ['light', 'dark', 'system'].includes(current.theme) &&
      positiveVersion(current.version) &&
      typeof current.timezone === 'string' &&
      current.timezone.length > 0 &&
      typeof current.timezone_fallback === 'boolean',
    'Runtime preference response is invalid',
  );
  return value;
}
function viewPreferences(value, etag) {
  keys(value, ['preferences']);
  const current = value.preferences;
  keys(current, [
    'surface',
    'list_mode',
    'board_order',
    'expanded_task_ids',
    'version',
  ]);
  assert.ok(
    ['list', 'board'].includes(current.surface) &&
      ['tree', 'flat'].includes(current.list_mode) &&
      ['manual', 'priority'].includes(current.board_order) &&
      Array.isArray(current.expanded_task_ids) &&
      current.expanded_task_ids.every((id) => UUID.test(id)) &&
      (current.version === 0 || positiveVersion(current.version)) &&
      etag === `"${current.version}"`,
    'Runtime project view preference response is invalid',
  );
  return value;
}
function notification(item) {
  keys(item, [
    'id',
    'project_id',
    'project_name',
    'question_id',
    'task_id',
    'event',
    'created_at',
    'read_at',
  ]);
  const assignment = item.event === 'task_assigned';
  assert.ok(
    UUID.test(item.id) &&
      UUID.test(item.project_id) &&
      typeof item.project_name === 'string' &&
      (assignment
        ? item.question_id === null && UUID.test(item.task_id)
        : [
            'question_created',
            'question_reopened',
            'question_reassigned',
            'question_answered',
          ].includes(item.event) &&
          UUID.test(item.question_id) &&
          (item.task_id === null || UUID.test(item.task_id))) &&
      Number.isFinite(Date.parse(item.created_at)) &&
      (item.read_at === null || Number.isFinite(Date.parse(item.read_at))),
    'Runtime inbox item is invalid',
  );
  return item;
}
function notificationPreference(preference) {
  keys(preference, ['enabled', 'verified', 'version']);
  assert.ok(
    typeof preference.enabled === 'boolean' &&
      typeof preference.verified === 'boolean' &&
      (preference.version === 0 || positiveVersion(preference.version)),
    'Runtime notification preference is invalid',
  );
  return preference;
}
function notificationDelivery(delivery) {
  keys(delivery, [
    'id',
    'notification_id',
    'channel',
    'state',
    'locale',
    'template_version',
    'attempts',
    'created_at',
    'last_attempt_at',
    'next_attempt_at',
    'sent_at',
    'last_error_code',
  ]);
  assert.ok(
    UUID.test(delivery.id) &&
      UUID.test(delivery.notification_id) &&
      ['email', 'telegram'].includes(delivery.channel) &&
      ['pending', 'processing', 'sent', 'failed', 'dead_letter'].includes(
        delivery.state,
      ) &&
      ['en', 'de', 'es', 'fr'].includes(delivery.locale) &&
      positiveVersion(delivery.template_version) &&
      Number.isInteger(delivery.attempts) &&
      delivery.attempts >= 0 &&
      delivery.attempts <= MAX_VERSION &&
      Number.isFinite(Date.parse(delivery.created_at)) &&
      (delivery.last_attempt_at === null ||
        Number.isFinite(Date.parse(delivery.last_attempt_at))) &&
      (delivery.next_attempt_at === null ||
        Number.isFinite(Date.parse(delivery.next_attempt_at))) &&
      (delivery.sent_at === null ||
        Number.isFinite(Date.parse(delivery.sent_at))) &&
      (delivery.last_error_code === null ||
        (typeof delivery.last_error_code === 'string' &&
          delivery.last_error_code.length <= 64)),
    'Runtime notification delivery item is invalid',
  );
  return delivery;
}
async function fetchBounded(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  try {
    return await fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Runtime HTTP request failed or timed out');
  }
}
async function expectStatus(response, expected, operation) {
  if (response.status !== expected) {
    await response.body?.cancel().catch(() => {});
    throw new Error(
      `Runtime ${operation} returned HTTP ${response.status}; expected ${expected}`,
    );
  }
}
async function json(response) {
  assert.ok(
    /^application\/json(?:;|$)/i.test(
      response.headers.get('content-type') ?? '',
    ),
    'Runtime API response must be JSON',
  );
  try {
    return await response.json();
  } catch {
    throw new Error('Runtime API returned invalid JSON');
  }
}

/** Fixture-only HTTP client. Cookies and CSRF material remain in private memory. */
export class RuntimeClient {
  #origin;
  #timeoutMs;
  #cookies = new Map();
  #csrfToken = null;

  constructor(origin, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.#origin = originUrl(origin);
    assert.ok(
      Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60_000,
      'Runtime HTTP timeout is invalid',
    );
    this.#timeoutMs = timeoutMs;
  }

  #rememberCookies(response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...parts] = line.split(';');
      const separator = pair.indexOf('=');
      if (separator < 1) continue;
      const name = pair.slice(0, separator).trim();
      if (!['arkebraid-session', '__Host-arkebraid-session'].includes(name))
        continue;
      const value = pair.slice(separator + 1).trim();
      const attributes = new Map(
        parts.map((part) => {
          const index = part.indexOf('=');
          return index < 0
            ? [part.trim().toLowerCase(), '']
            : [
                part.slice(0, index).trim().toLowerCase(),
                part.slice(index + 1).trim(),
              ];
        }),
      );
      const domain = attributes.get('domain')?.replace(/^\./, '').toLowerCase();
      if (
        domain &&
        this.#origin.hostname !== domain &&
        !this.#origin.hostname.endsWith(`.${domain}`)
      )
        continue;
      const path = attributes.get('path') || '/';
      const secure = attributes.has('secure');
      if (name.startsWith('__Host-') && (!secure || path !== '/' || domain))
        continue;
      let expires = Date.parse(attributes.get('expires') ?? '');
      const age = attributes.get('max-age');
      if (age !== undefined && /^-?\d+$/.test(age))
        expires = Date.now() + Number(age) * 1000;
      const old = this.#cookies.get(name);
      if (!value || (Number.isFinite(expires) && expires <= Date.now()))
        this.#cookies.delete(name);
      else this.#cookies.set(name, { value, path, secure, expires });
      if (old?.value !== this.#cookies.get(name)?.value) this.#csrfToken = null;
    }
  }

  async #request(
    operation,
    method,
    path,
    { body, version, idempotencyKey, csrf = false, expected = 200 } = {},
  ) {
    if (csrf && !this.#csrfToken) await this.csrf();
    const url = new URL(path, this.#origin);
    assert.ok(
      url.origin === this.#origin.origin,
      'Runtime API request must remain on its origin',
    );
    const headers = { Accept: 'application/json' };
    const cookies = [];
    for (const [name, cookie] of this.#cookies) {
      if (Number.isFinite(cookie.expires) && cookie.expires <= Date.now()) {
        this.#cookies.delete(name);
        continue;
      }
      if (cookie.secure && url.protocol !== 'https:') continue;
      if (
        url.pathname !== cookie.path &&
        !url.pathname.startsWith(
          cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`,
        )
      )
        continue;
      cookies.push(`${name}=${cookie.value}`);
    }
    if (cookies.length) headers.Cookie = cookies.join('; ');
    if (csrf) {
      headers['X-CSRF-Token'] = this.#csrfToken;
      headers.Origin = this.#origin.origin;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (version !== undefined) headers['If-Match'] = `"${version}"`;
    if (idempotencyKey !== undefined)
      headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetchBounded(
      url,
      {
        method,
        headers,
        cache: 'no-store',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      this.#timeoutMs,
    );
    this.#rememberCookies(response);
    await expectStatus(response, expected, operation);
    assert.ok(
      response.headers.get('cache-control') === 'no-store',
      'Runtime API responses must not be cached',
    );
    if (expected === 204) {
      await response.arrayBuffer();
      return null;
    }
    return { value: await json(response), etag: response.headers.get('etag') };
  }

  async csrf() {
    const { value } = await this.#request(
      'CSRF setup',
      'GET',
      '/api/v1/auth/csrf',
    );
    keys(value, ['csrf_token']);
    assert.ok(
      typeof value.csrf_token === 'string' &&
        value.csrf_token.length > 0 &&
        value.csrf_token.length <= 1024,
      'Runtime CSRF response is invalid',
    );
    this.#csrfToken = value.csrf_token;
  }

  async login(username, password) {
    assert.ok(
      typeof username === 'string' && typeof password === 'string',
      'Runtime login requires credentials in memory',
    );
    await this.csrf();
    const { value } = await this.#request(
      'login',
      'POST',
      '/api/v1/auth/login',
      { body: { login: username, password }, csrf: true },
    );
    keys(value, ['principal', 'csrf_token'], ['workspace_role']);
    assert.ok(
      typeof value.csrf_token === 'string' && value.csrf_token.length > 0,
      'Runtime login CSRF response is invalid',
    );
    this.#csrfToken = value.csrf_token;
    return { principal: principal(value.principal) };
  }

  async me() {
    const { value } = await this.#request('identity read', 'GET', '/api/v1/me');
    keys(value, ['principal'], ['workspace_role']);
    principal(value.principal);
    return value;
  }

  async projects({ limit = 25, cursor } = {}) {
    assert.ok(
      Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 100 &&
        (cursor === undefined || UUID.test(cursor)),
      'Runtime project pagination is invalid',
    );
    const query = new URLSearchParams({
      limit: String(limit),
      ...(cursor === undefined ? {} : { cursor }),
    });
    const { value } = await this.#request(
      'project list',
      'GET',
      `/api/v1/projects?${query}`,
    );
    keys(value, ['projects', 'returned', 'next_cursor']);
    assert.ok(
      Array.isArray(value.projects) &&
        value.projects.length <= limit &&
        value.returned === value.projects.length &&
        (value.next_cursor === null || UUID.test(value.next_cursor)),
      'Runtime project pagination response is invalid',
    );
    for (const item of value.projects) project(item);
    return value;
  }

  async project(id) {
    assert.ok(
      typeof id === 'string' && UUID.test(id),
      'Runtime project selector is invalid',
    );
    const { value, etag } = await this.#request(
      'project read',
      'GET',
      `/api/v1/projects/${id}`,
    );
    project(value);
    assert.ok(
      value.id === id.toLowerCase() && etag === `"${value.version}"`,
      'Runtime project selector/version response is inconsistent',
    );
    return value;
  }

  async projectViewPreferences(id) {
    assert.ok(UUID.test(id));
    const { value, etag } = await this.#request(
      'project view preference read',
      'GET',
      `/api/v1/projects/${id}/view-preferences`,
    );
    return viewPreferences(value, etag);
  }

  async updateProjectViewPreferences(id, body, version) {
    assert.ok(UUID.test(id) && (version === 0 || positiveVersion(version)));
    const { value, etag } = await this.#request(
      'project view preference update',
      'PATCH',
      `/api/v1/projects/${id}/view-preferences`,
      { body, version, csrf: true },
    );
    return viewPreferences(value, etag);
  }

  async inbox(state = 'all') {
    assert.ok(['all', 'unread'].includes(state));
    const { value } = await this.#request(
      'inbox read',
      'GET',
      `/api/v1/notifications?state=${state}`,
    );
    keys(value, ['notifications', 'returned', 'next_cursor']);
    assert.ok(Array.isArray(value.notifications));
    assert.equal(value.returned, value.notifications.length);
    assert.equal(value.next_cursor, null);
    return value.notifications.map(notification);
  }

  async markNotificationRead(id) {
    assert.ok(UUID.test(id));
    const { value } = await this.#request(
      'explicit mark read',
      'PUT',
      `/api/v1/notifications/${id}/read`,
      { csrf: true },
    );
    keys(value, ['notification']);
    assert.equal(value.notification.id, id);
    assert.notEqual(value.notification.read_at, null);
    return notification(value.notification);
  }

  async notificationPreferences() {
    const { value } = await this.#request(
      'notification preference read',
      'GET',
      '/api/v1/notification-preferences',
    );
    keys(value, ['channels']);
    keys(value.channels, ['email', 'telegram']);
    return {
      email: notificationPreference(value.channels.email),
      telegram: notificationPreference(value.channels.telegram),
    };
  }

  async updateNotificationPreference(channel, enabled, version) {
    assert.ok(
      ['email', 'telegram'].includes(channel) &&
        typeof enabled === 'boolean' &&
        (version === 0 || positiveVersion(version)),
    );
    const { value, etag } = await this.#request(
      'notification preference update',
      'PATCH',
      `/api/v1/notification-preferences/${channel}`,
      { body: { enabled }, version, csrf: true },
    );
    keys(value, ['channel', 'preference']);
    assert.equal(value.channel, channel);
    assert.equal(etag, `"${value.preference.version}"`);
    return notificationPreference(value.preference);
  }

  async notificationDeliveries(state = 'all', limit = 100) {
    assert.ok(
      [
        'all',
        'pending',
        'processing',
        'sent',
        'failed',
        'dead_letter',
      ].includes(state) &&
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 100,
      'Runtime delivery ledger query is invalid',
    );
    const query = new URLSearchParams({ limit: String(limit), state });
    const { value } = await this.#request(
      'notification delivery list',
      'GET',
      `/api/v1/notification-deliveries?${query}`,
    );
    keys(value, ['deliveries', 'returned']);
    assert.ok(
      Array.isArray(value.deliveries) &&
        value.deliveries.length <= limit &&
        value.returned === value.deliveries.length,
      'Runtime delivery ledger response is invalid',
    );
    return value.deliveries.map(notificationDelivery);
  }

  async retryNotificationDelivery(id) {
    assert.ok(UUID.test(id), 'Runtime delivery selector is invalid');
    const { value } = await this.#request(
      'notification delivery retry',
      'POST',
      `/api/v1/notification-deliveries/${id}/retry`,
      { csrf: true },
    );
    keys(value, ['delivery']);
    return notificationDelivery(value.delivery);
  }

  async createComment(kind, id, text) {
    assert.ok(['task', 'question'].includes(kind) && UUID.test(id));
    const { value } = await this.#request(
      'comment creation',
      'POST',
      `/api/v1/${kind}s/${id}/comments`,
      {
        body: { text },
        idempotencyKey: randomUUID(),
        csrf: true,
        expected: 201,
      },
    );
    return value;
  }

  async comments(kind, id) {
    assert.ok(['task', 'question'].includes(kind) && UUID.test(id));
    const { value } = await this.#request(
      'comment list',
      'GET',
      `/api/v1/${kind}s/${id}/comments`,
    );
    keys(value, ['comments', 'returned', 'next_cursor']);
    assert.ok(Array.isArray(value.comments));
    assert.equal(value.returned, value.comments.length);
    assert.equal(value.next_cursor, null);
    return value.comments;
  }

  async preferences() {
    const { value, etag } = await this.#request(
      'preference read',
      'GET',
      '/api/v1/preferences',
    );
    preferences(value);
    assert.ok(
      etag === `"${value.preferences.version}"`,
      'Runtime preference ETag is inconsistent',
    );
    return value;
  }

  async updatePreferences(patch, version) {
    assert.ok(
      object(patch) && positiveVersion(version),
      'Runtime preference update requires a patch and current version',
    );
    const { value, etag } = await this.#request(
      'preference update',
      'PATCH',
      '/api/v1/preferences',
      { body: patch, version, csrf: true },
    );
    preferences(value);
    assert.ok(
      value.preferences.version === version + 1 &&
        etag === `"${value.preferences.version}"`,
      'Runtime preference update version is inconsistent',
    );
    return value;
  }

  async logout() {
    await this.#request('logout', 'POST', '/api/v1/auth/logout', {
      csrf: true,
      expected: 204,
    });
    this.#csrfToken = null;
    this.#cookies.clear();
  }
}

/** Verify production same-origin delivery using only assets declared by its HTML. */
export async function assertStaticOrigin(origin, { privateStrings = [] } = {}) {
  const base = originUrl(origin);
  assert.ok(
    Array.isArray(privateStrings) &&
      privateStrings.every((value) => typeof value === 'string'),
    'Runtime private fixture values are invalid',
  );
  const secretFree = (text) =>
    assert.ok(
      privateStrings.every(
        (value) => value.length === 0 || !text.includes(value),
      ),
      'Runtime static response contains private fixture material',
    );
  const response = await fetchBounded(base, {
    headers: { Accept: 'text/html' },
    cache: 'no-store',
  });
  await expectStatus(response, 200, 'HTML read');
  assert.ok(
    /^text\/html(?:;|$)/i.test(response.headers.get('content-type') ?? ''),
    'Runtime root must serve HTML',
  );
  assert.ok(
    response.headers.get('cache-control') === 'no-store',
    'Runtime HTML must not be cached',
  );
  const csp = response.headers.get('content-security-policy') ?? '';
  for (const directive of [
    'default-src',
    'script-src',
    'style-src',
    'connect-src',
  ])
    assert.ok(
      csp.split(';').some((part) => part.trim() === `${directive} 'self'`),
      'Runtime CSP must restrict resources to its origin',
    );
  assert.ok(
    !/script-src[^;]*'unsafe-(?:inline|eval)'/.test(csp),
    'Runtime scripts require a strict CSP',
  );
  const html = await response.text();
  secretFree(html);
  assert.ok(
    !/\/@vite\/|\/@react-refresh|\/src\/main\.[jt]sx?/.test(html),
    'Runtime HTML must not require a Vite development server',
  );
  const attribute = (tag, name) =>
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
      .exec(tag)
      ?.slice(1)
      .find((value) => value !== undefined);
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].map(([tag]) =>
    attribute(tag, 'src'),
  );
  assert.ok(
    scripts.length >= 2 && scripts.every((value) => typeof value === 'string'),
    'Runtime scripts must be explicit external assets',
  );
  const styles = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => ({
      rel: attribute(tag, 'rel'),
      href: attribute(tag, 'href'),
    }))
    .filter((tag) => tag.rel?.split(/\s+/).includes('stylesheet'))
    .map((tag) => tag.href);
  assert.ok(
    styles.length > 0 && styles.every((value) => typeof value === 'string'),
    'Runtime stylesheets must be declared by HTML',
  );
  const assets = [...new Set([...scripts, ...styles])].map((reference) => {
    const url = new URL(reference, base);
    assert.ok(
      url.origin === base.origin &&
        !url.search &&
        !url.hash &&
        (url.pathname === '/bootstrap.js' ||
          /^\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(
            url.pathname,
          )),
      'Runtime HTML may only reference its declared build assets',
    );
    return url;
  });
  assert.ok(
    assets.some(
      (url) =>
        url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'),
    ) && assets.some((url) => url.pathname.endsWith('.css')),
    'Runtime HTML requires a built script and stylesheet',
  );
  await Promise.all(
    assets.map(async (url) => {
      const asset = await fetchBounded(url);
      await expectStatus(asset, 200, 'asset read');
      const javascript = url.pathname.endsWith('.js');
      assert.ok(
        (javascript
          ? /^(?:text|application)\/javascript(?:;|$)/i
          : /^text\/css(?:;|$)/i
        ).test(asset.headers.get('content-type') ?? ''),
        'Runtime build asset MIME is invalid',
      );
      const cache = asset.headers.get('cache-control') ?? '';
      assert.ok(
        url.pathname === '/bootstrap.js'
          ? cache === 'no-store'
          : /\bpublic\b/.test(cache) &&
              /\bmax-age=31536000\b/.test(cache) &&
              /\bimmutable\b/.test(cache),
        'Runtime asset cache policy is invalid',
      );
      const body = await asset.text();
      secretFree(body);
      assert.ok(
        body.length > 0 &&
          !/^\s*<!doctype html/i.test(body) &&
          !/\/@vite\/client|\/@react-refresh/.test(body),
        'Runtime build assets must not use the development server or HTML fallback',
      );
    }),
  );
  await Promise.all(
    [
      '/api/v1/runtime-missing',
      '/health/runtime-missing',
      '/.env',
      '/package.json',
      '/src/main.tsx',
      '/assets/runtime-missing.js',
      '/missing-runtime-page',
    ].map(async (path) => {
      const missing = await fetchBounded(new URL(path, base));
      await expectStatus(missing, 404, 'private/unknown path');
      const body = await json(missing);
      assert.ok(
        body.error === 'not_found' ||
          (object(body.error) && body.error.code === 'not_found'),
        'Runtime unknown paths must return bounded JSON errors',
      );
    }),
  );
  return { scripts, styles };
}

/** The worker promises idle process liveness, not notification/database readiness. */
export function assertWorkerHealth(value) {
  keys(value, ['status', 'service', 'scope', 'pid', 'uptime']);
  assert.ok(
    value.status === 'ok' &&
      value.service === 'arkebraid-worker' &&
      value.scope === 'idle_lifecycle',
    'Runtime worker health must describe idle lifecycle liveness',
  );
  assert.ok(
    Number.isInteger(value.pid) &&
      value.pid > 0 &&
      Number.isFinite(value.uptime) &&
      value.uptime >= 0,
    'Runtime worker process health is invalid',
  );
  return value;
}
